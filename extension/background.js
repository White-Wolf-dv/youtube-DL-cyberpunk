import {
  convertVttToSrt,
  extractVideoId,
  inspectYouTubeUrl,
  sanitizeFilename,
} from "./youtube_extractor.js";

const JOBS_KEY = "pf_standalone_jobs_v3";
const POLL_ALARM = "pf-download-poll";
const MAX_HISTORY = 60;
const DNR_RULE_ID = 1001;

let pollTimer = null;
let offscreenCreating = null;

// Chrome attaches `Origin: chrome-extension://<id>` to extension POSTs, which YouTube's
// public InnerTube endpoint rejects with HTTP 403. Remove it strictly for this extension's
// own requests to /youtubei/v1/player (never touches normal web traffic).
async function ensureInnerTubeHeaderRule() {
  if (!chrome.declarativeNetRequest || !chrome.declarativeNetRequest.updateSessionRules) return;
  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [DNR_RULE_ID],
      addRules: [
        {
          id: DNR_RULE_ID,
          priority: 1,
          action: {
            type: "modifyHeaders",
            requestHeaders: [
              { header: "Origin", operation: "remove" },
            ],
          },
          condition: {
            urlFilter: "||www.youtube.com/youtubei/v1/player",
            initiatorDomains: [chrome.runtime.id],
            resourceTypes: ["xmlhttprequest", "other"],
          },
        },
      ],
    });
  } catch (err) {
    console.warn("[PulseFetch] DNR session rule failed:", err);
  }
}

ensureInnerTubeHeaderRule();

// Map chrome.downloads ID -> jobId for live progress tracking.
const downloadIdToJobId = new Map();

async function loadJobs() {
  try {
    const stored = await chrome.storage.local.get([JOBS_KEY]);
    const list = Array.isArray(stored[JOBS_KEY]) ? stored[JOBS_KEY] : [];
    return list;
  } catch {
    return [];
  }
}

async function saveJobs(jobs) {
  const trimmed = jobs.slice(0, MAX_HISTORY);
  try {
    await chrome.storage.local.set({ [JOBS_KEY]: trimmed });
  } catch {
    // Ignore storage quota errors.
  }
  await updateBadge(trimmed);
  return trimmed;
}

async function mutateJob(jobId, updater) {
  const jobs = await loadJobs();
  const target = jobs.find((j) => j.id === jobId);
  if (!target) return null;
  updater(target);
  target.updated_at = Date.now() / 1000;
  await saveJobs(jobs);
  return target;
}

async function updateBadge(jobs) {
  const activeCount = jobs.filter(
    (j) => j.status === "queued" || j.status === "downloading" || j.status === "processing"
  ).length;
  if (activeCount > 0) {
    await chrome.action.setBadgeText({ text: String(activeCount) });
    await chrome.action.setBadgeBackgroundColor({ color: "#ff2a5f" });
  } else {
    await chrome.action.setBadgeText({ text: "" });
  }
}

async function ensureOffscreenDocument() {
  const existingUrl = chrome.runtime.getURL("offscreen.html");
  if (chrome.runtime.getContexts) {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [existingUrl],
    });
    if (contexts.length > 0) return;
  }

  if (offscreenCreating) {
    await offscreenCreating;
    return;
  }

  offscreenCreating = chrome.offscreen
    .createDocument({
      url: existingUrl,
      reasons: ["BLOBS", "WORKERS"],
      justification: "Download YouTube adaptive streams and mux/convert them locally using bundled ffmpeg.wasm without any external app.",
    })
    .finally(() => {
      offscreenCreating = null;
    });

  await offscreenCreating;
}

async function readPagePlayerResponse(tabId, expectedVideoId) {
  if (!tabId) return null;
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      args: [expectedVideoId],
      func: (vid) => {
        try {
          const mp = document.getElementById("movie_player");
          if (mp && typeof mp.getPlayerResponse === "function") {
            const resp = mp.getPlayerResponse();
            if (resp && resp.videoDetails && resp.videoDetails.videoId === vid) {
              return resp;
            }
          }
          const init = window.ytInitialPlayerResponse;
          if (init && init.videoDetails && init.videoDetails.videoId === vid) {
            return init;
          }
        } catch {
          return null;
        }
        return null;
      },
    });
    return results && results[0] ? results[0].result : null;
  } catch {
    return null;
  }
}

async function inspectUrl(rawUrl, tabId = null, forceRefresh = false) {
  await ensureInnerTubeHeaderRule();
  const videoId = extractVideoId(rawUrl);
  let pageResp = null;

  if (tabId) {
    pageResp = await readPagePlayerResponse(tabId, videoId);
  } else {
    try {
      const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (activeTab && activeTab.id && activeTab.url && activeTab.url.includes(videoId)) {
        pageResp = await readPagePlayerResponse(activeTab.id, videoId);
      }
    } catch {
      // Ignore tab query errors.
    }
  }

  return inspectYouTubeUrl(rawUrl, { pagePlayerResponse: pageResp, forceRefresh });
}

function buildJobFilename(title, qualityTag, ext) {
  const safeTitle = sanitizeFilename(title, 95);
  const safeTag = sanitizeFilename(qualityTag, 24).replace(/\s+/g, "_");
  return `PulseFetch/${safeTitle} [${safeTag}].${ext}`;
}

function notifyDone(title, qualityLabel) {
  chrome.notifications.create(`pf-done-${Date.now()}`, {
    type: "basic",
    iconUrl: "icons/icon128.png",
    title: "دانلود کامل شد — PulseFetch",
    message: `${title} (${qualityLabel})`,
  });
}

function ensureDownloadPolling() {
  chrome.alarms.create(POLL_ALARM, { periodInMinutes: 0.5 });
  if (pollTimer) return;
  pollTimer = setInterval(syncNativeDownloads, 1000);
}

function stopDownloadPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  chrome.alarms.clear(POLL_ALARM);
}

async function syncNativeDownloads() {
  const jobs = await loadJobs();
  let hasActive = false;
  let changed = false;

  for (const job of jobs) {
    if (job.status === "queued" || job.status === "downloading" || job.status === "processing") {
      hasActive = true;
    }
    if (!job.chrome_download_id || job.status === "completed" || job.status === "cancelled" || job.status === "error") {
      continue;
    }
    const items = await chrome.downloads.search({ id: job.chrome_download_id });
    const dl = items && items[0];
    if (!dl) continue;

    if (dl.state === "in_progress") {
      const received = Number(dl.bytesReceived) || 0;
      const total = Number(dl.totalBytes) || job.total_bytes || 0;
      const pct = total > 0 ? Math.min(99.5, (received / total) * 100) : job.percent;
      const dtSec = Math.max(0.25, (Date.now() / 1000) - (job.updated_at || Date.now() / 1000));
      const speed = received >= (job.downloaded_bytes || 0)
        ? (received - (job.downloaded_bytes || 0)) / dtSec
        : job.speed_bps;

      job.status = dl.paused ? "paused" : "downloading";
      job.downloaded_bytes = received;
      job.total_bytes = total || null;
      job.percent = Math.round(pct * 10) / 10;
      job.speed_bps = dl.paused ? null : speed || null;
      job.eta_seconds = !dl.paused && speed > 0 && total > received ? Math.ceil((total - received) / speed) : null;
      job.stage_label = dl.paused ? "متوقف شد" : "در حال دانلود در کروم...";
      job.updated_at = Date.now() / 1000;
      changed = true;
    } else if (dl.state === "complete") {
      job.status = "completed";
      job.percent = 100;
      job.speed_bps = null;
      job.eta_seconds = 0;
      job.filename = dl.filename || job.filename;
      job.stage_label = "دانلود کامل شد";
      job.updated_at = Date.now() / 1000;
      changed = true;
      notifyDone(job.title, job.quality_label);
    } else if (dl.state === "interrupted") {
      job.status = dl.error === "USER_CANCELED" ? "cancelled" : "error";
      job.speed_bps = null;
      job.eta_seconds = null;
      job.error = dl.error === "USER_CANCELED" ? null : `خطای دانلود کروم: ${dl.error || "UNKNOWN"}`;
      job.stage_label = dl.error === "USER_CANCELED" ? "لغو شد" : "خطا در دانلود";
      job.updated_at = Date.now() / 1000;
      changed = true;
    }
  }

  if (changed) await saveJobs(jobs);
  if (!hasActive) stopDownloadPolling();
}

async function downloadSubtitleFile(sub, title) {
  const resp = await fetch(sub.url);
  if (!resp.ok) throw new Error(`خطا در دریافت زیرنویس (HTTP ${resp.status})`);
  const vtt = await resp.text();
  const srt = convertVttToSrt(vtt);
  const dataUrl = `data:text/plain;charset=utf-8,${encodeURIComponent(srt)}`;
  const filename = buildJobFilename(title, `sub_${sub.code}`, "srt");
  await chrome.downloads.download({
    url: dataUrl,
    filename,
    conflictAction: "uniquify",
    saveAs: false,
  });
}

async function startJob(payload, senderTabId = null) {
  const info = payload.info || (await inspectUrl(payload.url, senderTabId, false));
  const mode = payload.mode || "video";
  const formatId = payload.format_id || "";
  const container = payload.container || "mp4";

  // Optional sidecar subtitle download.
  if (payload.subtitle_lang && mode === "video") {
    const subObj = (info.subtitles || []).find((s) => s.code === payload.subtitle_lang);
    if (subObj && subObj.url) {
      downloadSubtitleFile(subObj, info.title).catch(() => {});
    }
  }

  const jobId = `pf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const now = Date.now() / 1000;

  if (mode === "subtitle") {
    const subObj = (info.subtitles || []).find((s) => s.code === payload.subtitle_lang) || (info.subtitles || [])[0];
    if (!subObj) throw new Error("زیرنویسی برای این ویدیو پیدا نشد.");
    await downloadSubtitleFile(subObj, info.title);
    const doneJob = {
      id: jobId,
      video_id: info.video_id,
      url: info.url,
      title: info.title,
      mode: "subtitle",
      quality_label: `SUB · ${subObj.code.toUpperCase()} (SRT)`,
      status: "completed",
      percent: 100,
      stage_label: "زیرنویس ذخیره شد",
      engine: "direct",
      created_at: now,
      updated_at: now,
    };
    const jobs = await loadJobs();
    jobs.unshift(doneJob);
    await saveJobs(jobs);
    return doneJob;
  }

  if (mode === "video") {
    const fmt = (info.video_formats || []).find((v) => v.id === formatId) || info.video_formats[0];
    if (!fmt) throw new Error("فرمت ویدیوی انتخاب‌شده پیدا نشد.");

    const qLabel = `${fmt.fps >= 50 ? fmt.label + fmt.fps : fmt.label} · ${fmt.is_progressive ? fmt.ext.toUpperCase() : container.toUpperCase()}`;

    // Case 1: Direct progressive download via chrome.downloads (zero RAM / zero WASM!).
    if (fmt.is_progressive) {
      const filename = buildJobFilename(info.title, fmt.label, fmt.ext || "mp4");
      const dlId = await chrome.downloads.download({
        url: fmt.video_url,
        filename,
        conflictAction: "uniquify",
        saveAs: false,
      });

      const job = {
        id: jobId,
        video_id: info.video_id,
        url: info.url,
        title: info.title,
        mode: "video",
        quality_label: qLabel,
        engine: "direct",
        chrome_download_id: dlId,
        status: "downloading",
        percent: 0,
        total_bytes: fmt.filesize_bytes || null,
        downloaded_bytes: 0,
        stage_label: "در حال دانلود مستقیم در کروم...",
        created_at: now,
        updated_at: now,
      };
      downloadIdToJobId.set(dlId, jobId);
      const jobs = await loadJobs();
      jobs.unshift(job);
      await saveJobs(jobs);
      ensureDownloadPolling();
      return job;
    }

    // Case 2: Adaptive high-res video+audio -> Offscreen Document + bundled ffmpeg.wasm (-c copy mux!).
    if (!fmt.audio_url) {
      throw new Error("جریان صوتی سازگار برای ترکیب با این کیفیت پیدا نشد.");
    }

    const job = {
      id: jobId,
      video_id: info.video_id,
      url: info.url,
      title: info.title,
      mode: "video",
      quality_label: qLabel,
      engine: "ffmpeg-wasm",
      container,
      video_url: fmt.video_url,
      video_ext: fmt.ext || "mp4",
      video_bytes: fmt.video_bytes || 0,
      audio_url: fmt.audio_url,
      audio_ext: fmt.audio_ext || "m4a",
      audio_bytes: fmt.audio_bytes || 0,
      status: "queued",
      percent: 0,
      total_bytes: fmt.filesize_bytes || null,
      downloaded_bytes: 0,
      stage_label: "آماده‌سازی موتور ffmpeg.wasm...",
      created_at: now,
      updated_at: now,
    };

    const jobs = await loadJobs();
    jobs.unshift(job);
    await saveJobs(jobs);
    runOffscreenJob(job);
    return job;
  }

  // Audio mode
  const preset = (info.audio_formats || []).find((a) => a.id === formatId) || info.audio_formats[0];
  if (!preset || !preset.available || !preset.audio_url) {
    throw new Error("جریان صوتی برای این ویدیو در دسترس نیست.");
  }

  // Case 1: Direct M4A / WebM-OPUS download (zero conversion, instant!).
  if (!preset.needs_ffmpeg) {
    const filename = buildJobFilename(info.title, preset.ext.toUpperCase(), preset.ext);
    const dlId = await chrome.downloads.download({
      url: preset.audio_url,
      filename,
      conflictAction: "uniquify",
      saveAs: false,
    });
    const job = {
      id: jobId,
      video_id: info.video_id,
      url: info.url,
      title: info.title,
      mode: "audio",
      quality_label: preset.label,
      engine: "direct",
      chrome_download_id: dlId,
      status: "downloading",
      percent: 0,
      total_bytes: preset.filesize_bytes || null,
      downloaded_bytes: 0,
      stage_label: "در حال دانلود صوت مستقیم...",
      created_at: now,
      updated_at: now,
    };
    downloadIdToJobId.set(dlId, jobId);
    const jobs = await loadJobs();
    jobs.unshift(job);
    await saveJobs(jobs);
    ensureDownloadPolling();
    return job;
  }

  // Case 2: MP3 / FLAC / WAV conversion via local ffmpeg.wasm inside Offscreen Document.
  const job = {
    id: jobId,
    video_id: info.video_id,
    url: info.url,
    title: info.title,
    mode: "audio",
    format_id: preset.id,
    quality_label: preset.label,
    engine: "ffmpeg-wasm",
    audio_url: preset.audio_url,
    source_ext: preset.source_ext || "webm",
    audio_bytes: preset.source_bytes || 0,
    status: "queued",
    percent: 0,
    total_bytes: preset.filesize_bytes || null,
    downloaded_bytes: 0,
    stage_label: "آماده‌سازی موتور صوتی ffmpeg.wasm...",
    created_at: now,
    updated_at: now,
  };
  const jobs = await loadJobs();
  jobs.unshift(job);
  await saveJobs(jobs);
  runOffscreenJob(job);
  return job;
}

async function runOffscreenJob(job) {
  try {
    await ensureOffscreenDocument();
    const res = await chrome.runtime.sendMessage({
      type: "PF_OFFSCREEN_PROCESS",
      job,
    });

    if (!res || !res.ok) {
      await mutateJob(job.id, (j) => {
        j.status = res && res.cancelled ? "cancelled" : "error";
        j.speed_bps = null;
        j.eta_seconds = null;
        j.error = res && res.cancelled ? null : (res && res.error) || "خطا در پردازش مرورگر.";
        j.stage_label = res && res.cancelled ? "لغو شد" : "خطا در پردازش";
      });
      return;
    }

    const tag = job.mode === "audio" ? job.format_id || job.quality_label : job.quality_label.split("·")[0].trim();
    const filename = buildJobFilename(job.title, tag, res.ext || "mp4");
    const dlId = await chrome.downloads.download({
      url: res.blobUrl,
      filename,
      conflictAction: "uniquify",
      saveAs: false,
    });

    await mutateJob(job.id, (j) => {
      j.chrome_download_id = dlId;
      j.percent = 100;
      j.status = "downloading";
      j.stage_label = "در حال ذخیره در پوشه Downloads...";
      // Strip giant signed URLs once processed.
      delete j.video_url;
      delete j.audio_url;
    });

    // Wait briefly and revoke blob URL once Chrome saves it to disk.
    const checkRevoke = setInterval(async () => {
      const items = await chrome.downloads.search({ id: dlId });
      const dl = items && items[0];
      if (!dl || dl.state === "complete" || dl.state === "interrupted") {
        clearInterval(checkRevoke);
        chrome.runtime.sendMessage({ type: "PF_OFFSCREEN_REVOKE", jobId: job.id }).catch(() => {});
        await syncNativeDownloads();
      }
    }, 800);

    ensureDownloadPolling();
  } catch (err) {
    await mutateJob(job.id, (j) => {
      j.status = "error";
      j.error = err && err.message ? err.message : String(err);
      j.stage_label = "خطا در موتور داخلی";
    });
  }
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === POLL_ALARM) await syncNativeDownloads();
});

chrome.downloads.onChanged.addListener(() => {
  syncNativeDownloads().catch(() => {});
});

chrome.runtime.onInstalled.addListener(() => {
  ensureInnerTubeHeaderRule();
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "pf-root",
      title: "PulseFetch (مستقل در کروم)",
      contexts: ["page", "link"],
      documentUrlPatterns: [
        "https://www.youtube.com/*",
        "https://m.youtube.com/*",
        "https://music.youtube.com/*",
      ],
    });
    chrome.contextMenus.create({
      id: "pf-quick-m4a",
      parentId: "pf-root",
      title: "دانلود سریع صوت (M4A مستقیم)",
      contexts: ["page", "link"],
    });
    chrome.contextMenus.create({
      id: "pf-quick-mp3",
      parentId: "pf-root",
      title: "دانلود صوت MP3 320k (ffmpeg.wasm)",
      contexts: ["page", "link"],
    });
    chrome.contextMenus.create({
      id: "pf-open-sidepanel",
      parentId: "pf-root",
      title: "باز کردن پنل کناری (Side Panel)",
      contexts: ["page"],
    });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "pf-open-sidepanel" && tab && tab.id) {
    try {
      await chrome.sidePanel.open({ tabId: tab.id });
    } catch {}
    return;
  }
  const url = info.linkUrl || info.pageUrl || (tab && tab.url) || "";
  try {
    extractVideoId(url);
  } catch {
    return;
  }
  const formatId = info.menuItemId === "pf-quick-mp3" ? "mp3-320" : "m4a";
  try {
    await startJob({ url, mode: "audio", format_id: formatId }, tab ? tab.id : null);
    chrome.notifications.create(`pf-start-${Date.now()}`, {
      type: "basic",
      iconUrl: "icons/icon128.png",
      title: "دانلود در کروم آغاز شد",
      message: `فرمت ${formatId.toUpperCase()} به صف اضافه شد.`,
    });
  } catch (err) {
    chrome.notifications.create(`pf-err-${Date.now()}`, {
      type: "basic",
      iconUrl: "icons/icon128.png",
      title: "خطا در PulseFetch",
      message: err && err.message ? err.message : String(err),
    });
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== "string") return false;

  // Progress push from offscreen.js
  if (message.type === "PF_OFFSCREEN_PROGRESS") {
    mutateJob(message.jobId, (j) => {
      if (j.status === "cancelled") return;
      if (message.status) j.status = message.status;
      if (typeof message.percent === "number") j.percent = message.percent;
      if (message.downloaded_bytes !== undefined) j.downloaded_bytes = message.downloaded_bytes;
      if (message.total_bytes !== undefined) j.total_bytes = message.total_bytes;
      if (message.speed_bps !== undefined) j.speed_bps = message.speed_bps;
      if (message.eta_seconds !== undefined) j.eta_seconds = message.eta_seconds;
      if (message.stage_label) j.stage_label = message.stage_label;
    }).catch(() => {});
    return false;
  }

  // Ignore messages targeted at offscreen.js
  if (message.type.startsWith("PF_OFFSCREEN_")) return false;

  (async () => {
    try {
      switch (message.type) {
        case "PF_HEALTH":
          sendResponse({
            ok: true,
            data: {
              runtime: "browser-standalone",
              version: "3.0.0",
              ffmpeg_available: true,
            },
          });
          break;
        case "PF_OPEN_SIDEPANEL": {
          const tabId = (sender.tab && sender.tab.id) || message.tabId;
          if (tabId) {
            await chrome.sidePanel.open({ tabId });
          } else {
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
            if (tab && tab.id) await chrome.sidePanel.open({ tabId: tab.id });
          }
          sendResponse({ ok: true });
          break;
        }
        case "PF_FORMATS": {
          const data = await inspectUrl(
            message.url,
            sender.tab && sender.tab.id ? sender.tab.id : null,
            Boolean(message.forceRefresh)
          );
          sendResponse({ ok: true, data: { data } });
          break;
        }
        case "PF_DOWNLOAD": {
          const job = await startJob(message.payload || {}, sender.tab ? sender.tab.id : null);
          sendResponse({ ok: true, data: { job } });
          break;
        }
        case "PF_JOBS": {
          await syncNativeDownloads();
          const jobs = await loadJobs();
          sendResponse({ ok: true, data: { jobs } });
          break;
        }
        case "PF_PAUSE": {
          const jobs = await loadJobs();
          const job = jobs.find((j) => j.id === message.jobId);
          if (job && job.chrome_download_id) {
            await chrome.downloads.pause(job.chrome_download_id);
            await syncNativeDownloads();
          }
          sendResponse({ ok: true });
          break;
        }
        case "PF_RESUME": {
          const jobs = await loadJobs();
          const job = jobs.find((j) => j.id === message.jobId);
          if (job && job.chrome_download_id) {
            await chrome.downloads.resume(job.chrome_download_id);
            ensureDownloadPolling();
            await syncNativeDownloads();
          }
          sendResponse({ ok: true });
          break;
        }
        case "PF_CANCEL": {
          const jobs = await loadJobs();
          const job = jobs.find((j) => j.id === message.jobId);
          if (job) {
            if (job.engine === "ffmpeg-wasm") {
              chrome.runtime.sendMessage({ type: "PF_OFFSCREEN_CANCEL", jobId: job.id }).catch(() => {});
            }
            if (job.chrome_download_id) {
              try { await chrome.downloads.cancel(job.chrome_download_id); } catch {}
            }
            await mutateJob(job.id, (j) => {
              j.status = "cancelled";
              j.speed_bps = null;
              j.eta_seconds = null;
              j.stage_label = "لغو شد";
            });
          }
          sendResponse({ ok: true });
          break;
        }
        case "PF_REMOVE": {
          const jobs = await loadJobs();
          const next = jobs.filter((j) => j.id !== message.jobId);
          await saveJobs(next);
          sendResponse({ ok: true });
          break;
        }
        case "PF_CLEAR_FINISHED": {
          const jobs = await loadJobs();
          const next = jobs.filter((j) => j.status === "queued" || j.status === "downloading" || j.status === "processing");
          await saveJobs(next);
          sendResponse({ ok: true, removed: jobs.length - next.length });
          break;
        }
        case "PF_OPEN_FOLDER": {
          if (message.downloadId) {
            chrome.downloads.show(message.downloadId);
          } else {
            chrome.downloads.showDefaultFolder();
          }
          sendResponse({ ok: true });
          break;
        }
        default:
          sendResponse({ ok: false, error: "دستور ناشناخته است." });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err && err.message ? err.message : String(err) });
    }
  })();

  return true;
});
