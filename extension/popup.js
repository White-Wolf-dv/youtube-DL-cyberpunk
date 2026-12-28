(() => {
  "use strict";

  const CONTAINER_HINTS = {
    mp4: "کانتینر MP4 به‌صورت خودکار با H.264/AAC سازگار می‌شود (WMP-SAFE).",
    mkv: "کانتینر MKV کیفیت خام را بدون تبدیل مجدد نگه می‌دارد.",
    webm: "کانتینر WEBM از کدک اصلی VP9/AV1 و صوت Opus استفاده می‌کند.",
  };

  const state = {
    online: false,
    ffmpegAvailable: false,
    downloadDir: "",
    currentInfo: null,
    selectedContainer: "mp4",
    activeTab: "video",
    fxEnabled: true,
    jobs: [],
    queueTimer: null,
    toastTimer: null,
  };

  const $ = (id) => document.getElementById(id);

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function sendMsg(message) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(message, (resp) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(resp || { ok: false, error: "پاسخی از سرویس پس‌زمینه دریافت نشد." });
      });
    });
  }

  function triggerSandevistan() {
    if (!state.fxEnabled) return;
    const sweep = $("sandy-sweep");
    if (sweep) {
      sweep.classList.remove("run");
      void sweep.offsetWidth;
      sweep.classList.add("run");
    }
    const title = $("brand-title");
    if (title) {
      title.classList.remove("glitch-active");
      void title.offsetWidth;
      title.classList.add("glitch-active");
    }
  }

  function showToast(text, kind = "ok") {
    const toast = $("toast");
    const toastText = $("toast-text");
    toastText.textContent = text;
    toast.className = `toast ${kind}`;
    const bar = toast.querySelector(".toast-bar");
    if (bar) {
      bar.style.animation = "none";
      void bar.offsetWidth;
      bar.style.animation = "";
    }
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      toast.classList.add("hidden");
    }, 3200);
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return "نامشخص";
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function formatDuration(sec) {
    if (!sec || sec <= 0) return "LIVE";
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    if (h > 0) {
      return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
    }
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function formatSpeed(bps) {
    if (!bps || bps <= 0) return "";
    if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(0)} KB/s`;
    return `${(bps / (1024 * 1024)).toFixed(2)} MB/s`;
  }

  function formatEta(sec) {
    if (sec === null || sec === undefined || sec < 0) return "";
    if (sec === 0) return "0s";
    if (sec < 60) return `${sec}s`;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function isLikelyYouTubeUrl(raw) {
    if (!raw) return false;
    try {
      const u = new URL(raw);
      return [
        "youtube.com",
        "www.youtube.com",
        "m.youtube.com",
        "music.youtube.com",
        "youtu.be",
      ].includes(u.hostname.toLowerCase());
    } catch {
      return false;
    }
  }

  async function applySavedPreferences() {
    const stored = await chrome.storage.local.get(["theme", "fxEnabled"]);
    const theme = stored.theme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", theme);
    $("footer-mode").textContent = theme === "light" ? "CORP LIGHT" : "NIGHT CITY";

    state.fxEnabled = stored.fxEnabled !== false;
    document.documentElement.setAttribute("data-fx", state.fxEnabled ? "on" : "off");
    const fxBtn = $("btn-fx");
    fxBtn.classList.toggle("fx-active", state.fxEnabled);
    fxBtn.setAttribute("aria-pressed", String(state.fxEnabled));
  }

  async function toggleTheme() {
    const current = document.documentElement.getAttribute("data-theme") || "dark";
    const next = current === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    $("footer-mode").textContent = next === "light" ? "CORP LIGHT" : "NIGHT CITY";
    await chrome.storage.local.set({ theme: next });
    triggerSandevistan();
  }

  async function toggleFx() {
    state.fxEnabled = !state.fxEnabled;
    document.documentElement.setAttribute("data-fx", state.fxEnabled ? "on" : "off");
    const fxBtn = $("btn-fx");
    fxBtn.classList.toggle("fx-active", state.fxEnabled);
    fxBtn.setAttribute("aria-pressed", String(state.fxEnabled));
    await chrome.storage.local.set({ fxEnabled: state.fxEnabled });
    showToast(state.fxEnabled ? "Sandevistan FX فعال شد" : "Sandevistan FX خاموش شد", "ok");
  }

  function switchTab(tabName) {
    if (state.activeTab !== tabName) {
      triggerSandevistan();
    }
    state.activeTab = tabName;
    document.querySelectorAll(".tab").forEach((btn) => {
      const active = btn.dataset.tab === tabName;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", String(active));
    });
    $("panel-video").classList.toggle("hidden", tabName !== "video");
    $("panel-audio").classList.toggle("hidden", tabName !== "audio");
    $("panel-queue").classList.toggle("hidden", tabName !== "queue");

    const showHero = Boolean(state.currentInfo) && tabName !== "queue";
    $("video-hero").classList.toggle("hidden", !showHero);
    if (tabName === "queue") {
      $("loading-state").classList.add("hidden");
      $("empty-state").classList.add("hidden");
      refreshJobs();
    } else if (!state.currentInfo) {
      $("empty-state").classList.remove("hidden");
    }
  }

  function renderHealth() {
    const pill = $("status-pill");
    const offlineBanner = $("offline-banner");
    if (state.online) {
      pill.textContent = "لینک آنلاین";
      pill.className = "status-pill online";
      offlineBanner.classList.add("hidden");
      if (state.downloadDir) {
        $("input-download-dir").value = state.downloadDir;
      }
    } else {
      pill.textContent = "لینک قطع";
      pill.className = "status-pill offline";
      offlineBanner.classList.remove("hidden");
    }
  }

  function renderHero(info) {
    $("hero-thumb").src = info.thumbnail || "";
    $("hero-duration").textContent = formatDuration(info.duration);
    $("hero-title").textContent = info.title || "بدون عنوان";
    $("hero-channel").textContent = info.channel || "";

    const ffChip = $("ffmpeg-chip");
    if (info.ffmpeg_available) {
      ffChip.textContent = "FF-OK";
      ffChip.className = "mini-chip ok ltr";
    } else {
      ffChip.textContent = "NO-FF";
      ffChip.className = "mini-chip warn ltr";
    }
  }

  function renderSubtitles(subtitles) {
    const select = $("subtitle-select");
    select.replaceChildren();
    const emptyOpt = el("option", "", "بدون زیرنویس");
    emptyOpt.value = "";
    select.appendChild(emptyOpt);
    for (const sub of subtitles || []) {
      const opt = document.createElement("option");
      opt.value = sub.code;
      opt.textContent = sub.auto ? `${sub.label} (خودکار)` : sub.label;
      select.appendChild(opt);
    }
  }

  function renderVideoFormats(info) {
    const list = $("video-list");
    list.replaceChildren();

    const formats = info.video_formats || [];
    if (!formats.length) {
      list.appendChild(el("div", "state-box", "کیفیت ویدیویی مناسبی برای این لینک پیدا نشد."));
      return;
    }

    formats.forEach((fmt, idx) => {
      const card = el("div", "format-card");
      card.style.animationDelay = `${Math.min(idx * 28, 220)}ms`;

      const main = el("div", "fmt-main");
      const top = el("div", "fmt-top");

      const resLabel = fmt.fps >= 50 ? `${fmt.label}${fmt.fps}` : fmt.label;
      top.appendChild(el("span", "fmt-res", resLabel));
      top.appendChild(el("span", `tag ${fmt.height >= 1080 ? "hd" : ""}`, fmt.tier));

      if (fmt.hdr) top.appendChild(el("span", "tag hdr", "HDR"));
      if (fmt.codec) top.appendChild(el("span", "tag", fmt.codec));

      const subParts = [`حجم تقریبی: ${formatBytes(fmt.filesize_bytes)}`];
      if (fmt.requires_merge) subParts.push("MUX");
      const sub = el("div", "fmt-sub", subParts.join(" · "));

      main.append(top, sub);

      const btn = el("button", "dl-btn", "استخراج");
      btn.type = "button";
      btn.addEventListener("click", () => startDownload("video", fmt.id, btn));
      card.append(main, btn);
      list.appendChild(card);
    });
  }

  function renderAudioFormats(info) {
    const list = $("audio-list");
    list.replaceChildren();

    (info.audio_formats || []).forEach((fmt, idx) => {
      const card = el("div", `format-card ${fmt.available ? "" : "disabled"}`);
      card.style.animationDelay = `${Math.min(idx * 28, 200)}ms`;

      const main = el("div", "fmt-main");
      const top = el("div", "fmt-top");
      top.appendChild(el("span", "fmt-res", fmt.label));
      if (fmt.badge) top.appendChild(el("span", "tag", fmt.badge));

      const subText = fmt.available
        ? `حجم تقریبی: ${formatBytes(fmt.filesize_bytes)}`
        : "نیازمند FFmpeg";
      main.append(top, el("div", "fmt-sub", subText));

      const btn = el("button", "dl-btn", fmt.available ? "استخراج صوت" : "غیرفعال");
      btn.type = "button";
      btn.disabled = !fmt.available;
      btn.addEventListener("click", () => startDownload("audio", fmt.id, btn));
      card.append(main, btn);
      list.appendChild(card);
    });
  }

  function buildVuMeter(pct, status) {
    const meter = el("div", "vu-meter");
    const litCount = Math.round((pct / 100) * 20);
    for (let i = 0; i < 20; i += 1) {
      const bar = el("span", "vu-bar");
      if (i < litCount) {
        bar.classList.add("lit");
        if (status === "completed") {
          bar.classList.add("done");
        } else if (i >= 17) {
          bar.classList.add("peak");
        } else if (i >= 13) {
          bar.classList.add("high");
        }
      }
      meter.appendChild(bar);
    }
    return meter;
  }

  function renderJobs() {
    const badge = $("queue-badge");
    const activeCount = state.jobs.filter(
      (j) => j.status === "queued" || j.status === "downloading" || j.status === "processing"
    ).length;

    if (activeCount > 0) {
      badge.textContent = String(activeCount);
      badge.classList.remove("hidden");
    } else {
      badge.classList.add("hidden");
    }

    $("queue-summary").textContent = state.jobs.length
      ? `${state.jobs.length} TOTAL // ${activeCount} ACTIVE`
      : "QUEUE EMPTY";

    const list = $("queue-list");
    list.replaceChildren();

    if (!state.jobs.length) {
      const empty = el("div", "state-box");
      empty.append(
        el("span", "state-code ltr", "STANDBY"),
        el("span", "empty-title", "صف دانلود خالی است"),
        el("span", "empty-desc", "یک کیفیت ویدیویی یا صوتی برای استخراج انتخاب کنید.")
      );
      list.appendChild(empty);
      return;
    }

    for (const job of state.jobs) {
      const card = el("div", `job-card ${job.status}`);
      const head = el("div", "job-head");
      head.append(
        el("div", "job-title", job.title || job.video_id),
        el("span", "job-quality ltr", job.quality_label || "")
      );

      const pct = Math.max(0, Math.min(100, Number(job.percent) || 0));
      const vu = buildVuMeter(pct, job.status);

      const track = el("div", "progress-track");
      const fill = el("div", `progress-fill ${job.status}`);
      fill.style.transform = `scaleX(${(pct / 100).toFixed(4)})`;
      track.appendChild(fill);

      const foot = el("div", "job-foot");
      const metaParts = [job.stage_label || job.status];
      if (job.status === "downloading") {
        metaParts.push(`${pct.toFixed(1)}%`);
        const spd = formatSpeed(job.speed_bps);
        if (spd) metaParts.push(spd);
        const eta = formatEta(job.eta_seconds);
        if (eta) metaParts.push(`ETA ${eta}`);
      } else if (job.status === "completed") {
        metaParts.push("100%");
      }
      const meta = el("span", "", metaParts.join(" · "));

      const actions = el("div", "job-actions");
      if (job.status === "queued" || job.status === "downloading" || job.status === "processing") {
        const cancelBtn = el("button", "tiny-btn", "لغو");
        cancelBtn.type = "button";
        cancelBtn.addEventListener("click", async () => {
          await sendMsg({ type: "PF_CANCEL", jobId: job.id });
          refreshJobs();
        });
        actions.appendChild(cancelBtn);
      } else if (job.status === "completed") {
        const openBtn = el("button", "tiny-btn", "نمایش فایل");
        openBtn.type = "button";
        openBtn.addEventListener("click", () => {
          sendMsg({ type: "PF_OPEN_FOLDER", path: job.output_path || null });
        });
        actions.appendChild(openBtn);
      }

      foot.append(meta, actions);
      card.append(head, vu, track, foot);
      if (job.error) {
        card.appendChild(el("div", "job-error", job.error));
      }
      list.appendChild(card);
    }
  }

  async function checkHealth() {
    const res = await sendMsg({ type: "PF_HEALTH" });
    if (res.ok) {
      state.online = true;
      state.ffmpegAvailable = Boolean(res.data.ffmpeg_available);
      state.downloadDir = res.data.download_dir || "";
    } else {
      state.online = false;
    }
    renderHealth();
    return state.online;
  }

  async function inspectUrl(rawUrl) {
    const url = (rawUrl || "").trim();
    if (!url) return;
    $("url-input").value = url;

    if (!state.online) {
      const ok = await checkHealth();
      if (!ok) {
        $("empty-state").classList.remove("hidden");
        return;
      }
    }

    triggerSandevistan();
    $("empty-state").classList.add("hidden");
    $("video-hero").classList.add("hidden");
    $("loading-state").classList.remove("hidden");
    $("video-list").replaceChildren();
    $("audio-list").replaceChildren();

    const res = await sendMsg({ type: "PF_FORMATS", url });
    $("loading-state").classList.add("hidden");

    if (!res.ok) {
      state.currentInfo = null;
      $("empty-state").classList.remove("hidden");
      showToast(res.error || "خطا در اسکن لینک.", "err");
      return;
    }

    state.currentInfo = res.data.data;
    renderHero(state.currentInfo);
    renderSubtitles(state.currentInfo.subtitles);
    renderVideoFormats(state.currentInfo);
    renderAudioFormats(state.currentInfo);
    if (state.activeTab !== "queue") {
      $("video-hero").classList.remove("hidden");
    }
  }

  async function startDownload(mode, formatId, buttonEl) {
    if (!state.currentInfo) return;
    const prevText = buttonEl.textContent;
    buttonEl.disabled = true;
    buttonEl.textContent = "در حال ثبت...";

    const res = await sendMsg({
      type: "PF_DOWNLOAD",
      payload: {
        url: state.currentInfo.url,
        mode,
        format_id: formatId,
        container: state.selectedContainer,
        title: state.currentInfo.title,
        thumbnail: state.currentInfo.thumbnail,
        embed_thumbnail: $("chk-thumbnail").checked,
        subtitle_lang: mode === "video" ? $("subtitle-select").value || null : null,
      },
    });

    buttonEl.disabled = false;
    buttonEl.textContent = prevText;

    if (!res.ok) {
      showToast(res.error || "خطا در شروع استخراج.", "err");
      return;
    }

    triggerSandevistan();
    showToast("به صف استخراج اضافه شد!", "ok");
    await refreshJobs();
    switchTab("queue");
  }

  async function refreshJobs() {
    if (!state.online) return;
    const res = await sendMsg({ type: "PF_JOBS" });
    if (res.ok) {
      state.jobs = res.data.jobs || [];
      renderJobs();
    }
  }

  function startQueuePolling() {
    clearInterval(state.queueTimer);
    state.queueTimer = setInterval(() => {
      if (state.online && !document.hidden) {
        refreshJobs();
      }
    }, 1500);
  }

  function bindEvents() {
    $("btn-fx").addEventListener("click", toggleFx);
    $("btn-theme").addEventListener("click", toggleTheme);

    $("btn-folder").addEventListener("click", async () => {
      const res = await sendMsg({ type: "PF_OPEN_FOLDER", path: null });
      if (!res.ok) showToast(res.error || "پوشه باز نشد.", "err");
    });

    $("btn-settings").addEventListener("click", () => {
      $("settings-panel").classList.toggle("hidden");
    });

    $("btn-save-settings").addEventListener("click", async () => {
      const dir = $("input-download-dir").value.trim();
      if (!dir) return;
      const res = await sendMsg({ type: "PF_SET_SETTINGS", downloadDir: dir });
      if (res.ok) {
        state.downloadDir = res.data.download_dir;
        showToast("مسیر خروجی ذخیره شد.", "ok");
        $("settings-panel").classList.add("hidden");
      } else {
        showToast(res.error || "خطا در ذخیره تنظیمات.", "err");
      }
    });

    $("btn-retry-health").addEventListener("click", async () => {
      const ok = await checkHealth();
      if (ok) {
        triggerSandevistan();
        showToast("اتصال با سرور برقرار شد!", "ok");
        const val = $("url-input").value.trim();
        if (isLikelyYouTubeUrl(val)) inspectUrl(val);
        refreshJobs();
      }
    });

    $("url-form").addEventListener("submit", (e) => {
      e.preventDefault();
      inspectUrl($("url-input").value);
    });

    document.querySelectorAll(".tab").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    document.querySelectorAll(".mini-seg").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedContainer = btn.dataset.container;
        document.querySelectorAll(".mini-seg").forEach((b) => {
          b.classList.toggle("active", b === btn);
        });
        $("container-hint").textContent = CONTAINER_HINTS[state.selectedContainer] || "";
      });
    });

    $("btn-clear-done").addEventListener("click", async () => {
      await sendMsg({ type: "PF_CLEAR_FINISHED" });
      refreshJobs();
    });
  }

  async function init() {
    await applySavedPreferences();
    bindEvents();

    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const tabUrl = activeTab && activeTab.url ? activeTab.url : "";

    const online = await checkHealth();
    if (online) {
      refreshJobs();
    }
    startQueuePolling();

    if (isLikelyYouTubeUrl(tabUrl)) {
      $("url-input").value = tabUrl;
      if (online) {
        await inspectUrl(tabUrl);
      } else {
        $("empty-state").classList.add("hidden");
      }
    } else {
      $("empty-state").classList.remove("hidden");
    }
  }

  init();
})();
