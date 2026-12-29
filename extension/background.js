import {
  convertVttToSrt,
  extractVideoId,
  inspectYouTubeUrl,
  sanitizeFilename,
} from "./youtube_extractor.js";

const JOBS_KEY = "pf_standalone_jobs_v3";
const POLL_ALARM = "pf-download-poll";
const MAX_HISTORY = 60;

let pollTimer = null;
let offscreenCreating = null;

async function loadJobs() {
  try {
    const stored = await chrome.storage.local.get([JOBS_KEY]);
    return Array.isArray(stored[JOBS_KEY]) ? stored[JOBS_KEY] : [];
  } catch {
    return [];
  }
}

async function saveJobs(jobs) {
  const trimmed = jobs.slice(0, MAX_HISTORY);
  try {
    await chrome.storage.local.set({ [JOBS_KEY]: trimmed });
  } catch {}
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
      justification: "Mux/convert captured non-DRM MSE buffers locally using bundled ffmpeg.wasm with zero external apps.",
    })
    .finally(() => {
      offscreenCreating = null;
    });

  await offscreenCreating;

  // Wait until offscreen.js finishes executing and registers its runtime listener.
  for (let i = 0; i < 20; i += 1) {
    try {
      const ping = await chrome.runtime.sendMessage({ type: "PF_OFFSCREEN_PING" });
      if (ping && ping.ok) return;
    } catch {
      // Offscreen document script still initializing.
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("پاسخی از صفحه پردازش پس‌زمینه (offscreen) دریافت نشد.");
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
            if (resp && resp.videoDetails && resp.videoDetails.videoId === vid) return resp;
          }
          const init = window.ytInitialPlayerResponse;
          if (init && init.videoDetails && init.videoDetails.videoId === vid) return init;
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

async function inspectUrl(rawUrl, tabId = null) {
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
    } catch {}
  }
  return inspectYouTubeUrl(rawUrl, { pagePlayerResponse: pageResp });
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
      const dtSec = Math.max(0.25, Date.now() / 1000 - (job.updated_at || Date.now() / 1000));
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
  await chrome.downloads.download({ url: dataUrl, filename, conflictAction: "uniquify", saveAs: false });
}

async function startDirectJob(payload, senderTabId = null) {
  const info = payload.info || (await inspectUrl(payload.url, senderTabId));
  const mode = payload.mode || "video";
  const jobId = `pf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const now = Date.now() / 1000;

  if (payload.subtitle_lang && mode === "video") {
    const subObj = (info.subtitles || []).find((s) => s.code === payload.subtitle_lang);
    if (subObj && subObj.url) downloadSubtitleFile(subObj, info.title).catch(() => {});
  }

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

  const fmt = (info.video_formats || []).find((v) => v.id === payload.format_id) || info.video_formats[0];
  if (!fmt) throw new Error("این ویدیو نسخه مستقیم (DIRECT) ندارد؛ از دکمه «ذخیره بافر MSE» استفاده کنید.");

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
    quality_label: `${fmt.label} · DIRECT`,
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
  const jobs = await loadJobs();
  jobs.unshift(job);
  await saveJobs(jobs);
  ensureDownloadPolling();
  return job;
}

// Relay chunked MSE captures from content.js over a long-lived Port -> offscreen.js -> ffmpeg.wasm.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "pf-mse-stream") return;

  let jobId = null;
  let meta = null;
  let queue = Promise.resolve();
  let aborted = false;

  const runStep = (fn) => {
    queue = queue.then(fn).catch(async (err) => {
      aborted = true;
      const errMsg = err && err.message ? err.message : String(err);
      console.error("[PulseFetch MSE relay error]", errMsg);
      if (jobId) {
        chrome.runtime.sendMessage({ type: "PF_OFFSCREEN_MSE_ABORT", jobId }).catch(() => {});
        await mutateJob(jobId, (j) => {
          j.status = "error";
          j.error = errMsg;
          j.stage_label = "خطا در پردازش MSE";
        });
      }
      try { port.postMessage({ type: "DONE", ok: false, error: errMsg }); } catch {}
    });
  };

  port.onMessage.addListener((msg) => {
    if (aborted) return;

    if (msg.type === "START") {
      jobId = `mse-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      meta = msg.meta || {};
      const qLabel =
        meta.format === "audio-direct"
          ? `AUDIO · ${(meta.audioExt || "m4a").toUpperCase()} (MSE)`
          : meta.format && meta.format.startsWith("mp3-")
            ? `MP3 · ${meta.format.split("-")[1]}k (MSE)`
            : `${meta.resolutionLabel || "HD"} · ${(meta.container || "mp4").toUpperCase()} (MSE)`;

      runStep(async () => {
        const now = Date.now() / 1000;
        const job = {
          id: jobId,
          video_id: meta.videoId || "",
          title: meta.title || "YouTube Video",
          mode: meta.format === "video" ? "video" : "audio",
          quality_label: qLabel,
          engine: "mse-wasm",
          status: "processing",
          percent: 5,
          total_bytes: (meta.videoSize || 0) + (meta.audioSize || 0),
          downloaded_bytes: 0,
          stage_label: "در حال انتقال بافر به موتور ffmpeg.wasm...",
          created_at: now,
          updated_at: now,
        };
        const jobs = await loadJobs();
        jobs.unshift(job);
        await saveJobs(jobs);

        await ensureOffscreenDocument();
        const initRes = await chrome.runtime.sendMessage({ type: "PF_OFFSCREEN_MSE_INIT", jobId, meta });
        if (!initRes || !initRes.ok) {
          throw new Error((initRes && initRes.error) || "مقداردهی اولیه offscreen ناموفق بود.");
        }
      });
    } else if (msg.type === "CHUNK" && jobId) {
      runStep(async () => {
        if (aborted) return;
        const ckRes = await chrome.runtime.sendMessage({
          type: "PF_OFFSCREEN_MSE_CHUNK",
          jobId,
          track: msg.track,
          b64: msg.b64,
        });
        if (!ckRes || !ckRes.ok) {
          throw new Error((ckRes && ckRes.error) || "انتقال قطعه بافر ناموفق بود.");
        }
      });
    } else if (msg.type === "END" && jobId) {
      runStep(async () => {
        if (aborted) return;
        const res = await chrome.runtime.sendMessage({ type: "PF_OFFSCREEN_MSE_FINISH", jobId });
        if (!res || !res.ok) {
          throw new Error((res && res.error) || "خطا در ترکیب بافر.");
        }

        const tag = meta.format === "video" ? (meta.resolutionLabel || "HD") : meta.format === "audio-direct" ? "AUDIO" : meta.format;
        const filename = buildJobFilename(meta.title, tag, res.ext || "mp4");
        const dlId = await chrome.downloads.download({
          url: res.blobUrl,
          filename,
          conflictAction: "uniquify",
          saveAs: false,
        });

        await mutateJob(jobId, (j) => {
          j.chrome_download_id = dlId;
          j.status = "downloading";
          j.percent = 100;
          j.stage_label = "در حال ذخیره در Downloads/PulseFetch...";
        });

        const checkRevoke = setInterval(async () => {
          const items = await chrome.downloads.search({ id: dlId });
          const dl = items && items[0];
          if (!dl || dl.state === "complete" || dl.state === "interrupted") {
            clearInterval(checkRevoke);
            chrome.runtime.sendMessage({ type: "PF_OFFSCREEN_REVOKE", jobId }).catch(() => {});
            await syncNativeDownloads();
          }
        }, 700);

        ensureDownloadPolling();
        try { port.postMessage({ type: "DONE", ok: true, jobId, ext: res.ext }); } catch {}
      });
    } else if (msg.type === "ABORT") {
      aborted = true;
      if (jobId) {
        chrome.runtime.sendMessage({ type: "PF_OFFSCREEN_MSE_ABORT", jobId }).catch(() => {});
        mutateJob(jobId, (j) => {
          j.status = "cancelled";
          j.stage_label = "لغو شد";
        }).catch(() => {});
      }
    }
  });
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === POLL_ALARM) await syncNativeDownloads();
});

chrome.downloads.onChanged.addListener(() => {
  syncNativeDownloads().catch(() => {});
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "pf-open-sidepanel",
      title: "باز کردن پنل کناری PulseFetch",
      contexts: ["page"],
      documentUrlPatterns: [
        "https://www.youtube.com/*",
        "https://m.youtube.com/*",
        "https://music.youtube.com/*",
      ],
    });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "pf-open-sidepanel" && tab && tab.id) {
    try { await chrome.sidePanel.open({ tabId: tab.id }); } catch {}
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== "string") return false;

  if (message.type === "PF_OFFSCREEN_PROGRESS") {
    mutateJob(message.jobId, (j) => {
      if (j.status === "cancelled" || j.status === "error" || j.status === "completed") return;
      if (message.status) j.status = message.status;
      if (typeof message.percent === "number") j.percent = message.percent;
      if (message.stage_label) j.stage_label = message.stage_label;
    }).catch(() => {});
    return false;
  }

  if (message.type.startsWith("PF_OFFSCREEN_")) return false;

  (async () => {
    try {
      switch (message.type) {
        case "PF_HEALTH":
          sendResponse({
            ok: true,
            data: { runtime: "browser-mse-wasm", version: "3.1.0", ffmpeg_available: true },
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
          const data = await inspectUrl(message.url, sender.tab && sender.tab.id ? sender.tab.id : null);
          sendResponse({ ok: true, data: { data } });
          break;
        }
        case "PF_DOWNLOAD": {
          const job = await startDirectJob(message.payload || {}, sender.tab ? sender.tab.id : null);
          sendResponse({ ok: true, data: { job } });
          break;
        }
        case "PF_JOBS": {
          await syncNativeDownloads();
          sendResponse({ ok: true, data: { jobs: await loadJobs() } });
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
          if (job && job.chrome_download_id) {
            try { await chrome.downloads.cancel(job.chrome_download_id); } catch {}
          }
          await mutateJob(message.jobId, (j) => {
            j.status = "cancelled";
            j.speed_bps = null;
            j.eta_seconds = null;
            j.stage_label = "لغو شد";
          });
          sendResponse({ ok: true });
          break;
        }
        case "PF_REMOVE": {
          const jobs = await loadJobs();
          await saveJobs(jobs.filter((j) => j.id !== message.jobId));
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
          if (message.downloadId) chrome.downloads.show(message.downloadId);
          else chrome.downloads.showDefaultFolder();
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
