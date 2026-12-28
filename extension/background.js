const DEFAULT_SERVER_URL = "http://127.0.0.1:47821";
const CLIENT_HEADER = { "X-PulseFetch-Client": "1" };

const ALLOWED_YT_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
]);

let pollTimer = null;
const notifiedDoneIds = new Set();

function isYouTubeVideoUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  try {
    const u = new URL(rawUrl);
    if (!ALLOWED_YT_HOSTS.has(u.hostname.toLowerCase())) return false;
    if (u.hostname.toLowerCase() === "youtu.be") {
      return /^\/[A-Za-z0-9_-]{11}/.test(u.pathname);
    }
    if (u.pathname === "/watch") {
      const v = u.searchParams.get("v");
      return Boolean(v && /^[A-Za-z0-9_-]{11}$/.test(v));
    }
    return /^\/(shorts|live|embed)\/[A-Za-z0-9_-]{11}/.test(u.pathname);
  } catch {
    return false;
  }
}

async function getServerUrl() {
  try {
    const stored = await chrome.storage.local.get(["serverUrl"]);
    if (stored.serverUrl && /^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(stored.serverUrl)) {
      return stored.serverUrl;
    }
  } catch {
    // Ignore storage read failures and fall back to default.
  }
  return DEFAULT_SERVER_URL;
}

async function apiRequest(path, options = {}) {
  const baseUrl = await getServerUrl();
  const method = options.method || "GET";
  const headers = {
    ...(method !== "GET" ? { "Content-Type": "application/json", ...CLIENT_HEADER } : {}),
    ...(options.headers || {}),
  };

  const controller = new AbortController();
  const timeoutMs = options.timeoutMs || 25000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      return {
        ok: false,
        status: response.status,
        error: data.error || `خطا در ارتباط با سرور (${response.status})`,
      };
    }
    return { ok: true, status: response.status, data };
  } catch (err) {
    const isAbort = err && err.name === "AbortError";
    return {
      ok: false,
      offline: !isAbort,
      error: isAbort
        ? "زمان پاسخ سرور به پایان رسید."
        : "سرور محلی PulseFetch در دسترس نیست. فایل start_server.bat را اجرا کنید.",
    };
  } finally {
    clearTimeout(timer);
  }
}

async function updateBadgeFromJobs(jobs) {
  const activeCount = jobs.filter(
    (j) => j.status === "queued" || j.status === "downloading" || j.status === "processing"
  ).length;

  if (activeCount > 0) {
    await chrome.action.setBadgeText({ text: String(activeCount) });
    await chrome.action.setBadgeBackgroundColor({ color: "#ff3b5c" });
  } else {
    await chrome.action.setBadgeText({ text: "" });
  }

  for (const job of jobs) {
    if (job.status === "completed" && !notifiedDoneIds.has(job.id)) {
      notifiedDoneIds.add(job.id);
      if (notifiedDoneIds.size > 100) {
        const first = notifiedDoneIds.values().next().value;
        notifiedDoneIds.delete(first);
      }
      chrome.notifications.create(`pf-done-${job.id}`, {
        type: "basic",
        iconUrl: "icons/icon128.png",
        title: "دانلود کامل شد — PulseFetch",
        message: `${job.title} (${job.quality_label})`,
      });
    }
  }

  return activeCount;
}

function ensureBadgePolling() {
  if (pollTimer) return;
  pollTimer = setInterval(async () => {
    const res = await apiRequest("/api/jobs", { timeoutMs: 4000 });
    if (!res.ok) {
      await chrome.action.setBadgeText({ text: "" });
      clearInterval(pollTimer);
      pollTimer = null;
      return;
    }
    const jobs = res.data.jobs || [];
    const active = await updateBadgeFromJobs(jobs);
    if (active === 0) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }, 2000);
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "pulsefetch-quick-audio",
      title: "دانلود صوت (MP3 320k) با PulseFetch",
      contexts: ["page", "link"],
      documentUrlPatterns: [
        "https://www.youtube.com/*",
        "https://m.youtube.com/*",
        "https://music.youtube.com/*",
      ],
    });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== "pulsefetch-quick-audio") return;
  const targetUrl = info.linkUrl || info.pageUrl || (tab && tab.url) || "";
  if (!isYouTubeVideoUrl(targetUrl)) return;

  const res = await apiRequest("/api/download", {
    method: "POST",
    body: {
      url: targetUrl,
      mode: "audio",
      format_id: "mp3-320",
      embed_thumbnail: true,
    },
  });
  if (res.ok) {
    ensureBadgePolling();
    chrome.notifications.create(`pf-start-${Date.now()}`, {
      type: "basic",
      iconUrl: "icons/icon128.png",
      title: "دانلود صوتی آغاز شد",
      message: "فایل MP3 320 kbps به صف PulseFetch اضافه شد.",
    });
  } else {
    chrome.notifications.create(`pf-err-${Date.now()}`, {
      type: "basic",
      iconUrl: "icons/icon128.png",
      title: "خطا در PulseFetch",
      message: res.error || "امکان شروع دانلود وجود ندارد.",
    });
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== "string") {
    return false;
  }

  (async () => {
    switch (message.type) {
      case "PF_HEALTH":
        sendResponse(await apiRequest("/api/health", { timeoutMs: 3500 }));
        break;
      case "PF_FORMATS":
        sendResponse(
          await apiRequest("/api/formats", {
            method: "POST",
            body: { url: message.url },
            timeoutMs: 35000,
          })
        );
        break;
      case "PF_DOWNLOAD": {
        const res = await apiRequest("/api/download", {
          method: "POST",
          body: message.payload,
          timeoutMs: 12000,
        });
        if (res.ok) ensureBadgePolling();
        sendResponse(res);
        break;
      }
      case "PF_JOBS": {
        const res = await apiRequest("/api/jobs", { timeoutMs: 4000 });
        if (res.ok) {
          const active = await updateBadgeFromJobs(res.data.jobs || []);
          if (active > 0) ensureBadgePolling();
        }
        sendResponse(res);
        break;
      }
      case "PF_CANCEL":
        sendResponse(
          await apiRequest("/api/cancel", {
            method: "POST",
            body: { job_id: message.jobId },
          })
        );
        break;
      case "PF_CLEAR_FINISHED":
        sendResponse(
          await apiRequest("/api/clear-finished", {
            method: "POST",
            body: {},
          })
        );
        break;
      case "PF_OPEN_FOLDER":
        sendResponse(
          await apiRequest("/api/open-folder", {
            method: "POST",
            body: { path: message.path || null },
          })
        );
        break;
      case "PF_SET_SETTINGS":
        sendResponse(
          await apiRequest("/api/settings", {
            method: "POST",
            body: { download_dir: message.downloadDir },
          })
        );
        break;
      default:
        sendResponse({ ok: false, error: "دستور ناشناخته است." });
    }
  })();

  return true;
});
