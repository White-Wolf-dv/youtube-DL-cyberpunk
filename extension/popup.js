(() => {
  "use strict";

  const state = {
    activeTab: "capture",
    activeChromeTabId: null,
    activeChromeTabUrl: "",
    selectedContainer: "mp4",
    fxEnabled: true,
    jobs: [],
    currentInfo: null,
    pollTimer: null,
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
        resolve(resp || { ok: false, error: "پاسخی دریافت نشد." });
      });
    });
  }

  function sendTabMsg(tabId, message) {
    return new Promise((resolve) => {
      if (!tabId) {
        resolve({ ok: false });
        return;
      }
      chrome.tabs.sendMessage(tabId, message, (resp) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false });
          return;
        }
        resolve(resp || { ok: false });
      });
    });
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return "0 KB";
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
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
    $("toast-text").textContent = text;
    toast.className = `toast ${kind}`;
    const bar = toast.querySelector(".toast-bar");
    if (bar) {
      bar.style.animation = "none";
      void bar.offsetWidth;
      bar.style.animation = "";
    }
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => toast.classList.add("hidden"), 3200);
  }

  async function applySavedPreferences() {
    const stored = await chrome.storage.local.get(["theme", "fxEnabled"]);
    const theme = stored.theme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", theme);
    $("footer-mode").textContent = theme === "light" ? "CORP LIGHT" : "NIGHT CITY";

    state.fxEnabled = stored.fxEnabled !== false;
    document.documentElement.setAttribute("data-fx", state.fxEnabled ? "on" : "off");
    $("btn-fx").classList.toggle("fx-active", state.fxEnabled);
    $("btn-fx").setAttribute("aria-pressed", String(state.fxEnabled));
  }

  function switchTab(tabName) {
    if (state.activeTab !== tabName) triggerSandevistan();
    state.activeTab = tabName;
    document.querySelectorAll(".tab").forEach((btn) => {
      const active = btn.dataset.tab === tabName;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", String(active));
    });
    $("panel-capture").classList.toggle("hidden", tabName !== "capture");
    $("panel-direct").classList.toggle("hidden", tabName !== "direct");
    $("panel-queue").classList.toggle("hidden", tabName !== "queue");
    if (tabName === "queue") refreshJobs();
    if (tabName === "capture") refreshMseStatus();
  }

  function isYouTubeVideoUrl(url) {
    if (!url) return false;
    return /youtube\.com\/(watch|shorts|live)|youtu\.be\//.test(url);
  }

  async function refreshMseStatus() {
    if (!isYouTubeVideoUrl(state.activeChromeTabUrl)) {
      $("mse-empty").classList.remove("hidden");
      $("mse-card").classList.add("hidden");
      return;
    }

    const res = await sendTabMsg(state.activeChromeTabId, { type: "PF_TAB_MSE_STATUS" });
    if (!res.ok || !res.status) {
      $("mse-empty").classList.remove("hidden");
      $("mse-card").classList.add("hidden");
      return;
    }

    const s = res.status;
    $("mse-empty").classList.add("hidden");
    $("mse-card").classList.remove("hidden");
    $("mse-title").textContent = s.title || "YouTube Video";
    $("mse-fill").style.transform = `scaleX(${Math.max(0, Math.min(1, (s.bufferedPct || 0) / 100)).toFixed(4)})`;
    $("mse-pct").textContent = `${s.resolutionLabel || "—"} · ${s.bufferedPct}%`;
    $("mse-sizes").textContent = `V: ${formatBytes(s.videoBytes)} (${s.videoExt}) | A: ${formatBytes(s.audioBytes)} (${s.audioExt})`;

    const badge = $("mse-badge");
    badge.textContent = s.drmBlocked ? "DRM" : s.autoBuffering ? "BUFFERING" : s.videoReady ? (s.resolutionLabel || "READY") : "WAIT";
    badge.className = `mini-chip ltr ${s.drmBlocked ? "warn" : "ok"}`;

    $("btn-mse-stop").classList.toggle("hidden", !s.autoBuffering);
    const h264Btn = $("btn-prefer-h264");
    if (h264Btn) {
      h264Btn.textContent = s.preferH264 ? "WMP H.264: ON" : "4K VP9/AV1";
      h264Btn.dataset.enabled = s.preferH264 ? "1" : "0";
    }
    $("btn-mse-auto").disabled = s.drmBlocked || s.autoBuffering;
    $("btn-mse-save").disabled = s.drmBlocked || !s.videoReady;
    $("btn-mse-mp3").disabled = s.drmBlocked || !s.audioReady;
    $("btn-mse-audio").disabled = s.drmBlocked || !s.audioReady;

    const noteSpan = $("mse-note").querySelector("span:last-child");
    if (s.drmBlocked) {
      noteSpan.textContent = "این ویدیو دارای محافظت DRM است و ضبط نمی‌شود.";
    } else if (s.videoCapped) {
      noteSpan.textContent = "سقف ایمن RAM (350 MB) پر شد — بافر فعلی آماده ذخیره است.";
    } else if (s.qualityResets > 0) {
      noteSpan.textContent = "تغییر کیفیت تشخیص داده شد و بافر بازنشانی شد. کیفیت را روی مقدار ثابت بگذارید.";
    } else if (s.autoBuffering) {
      noteSpan.textContent = "در حال تکمیل بی‌صدای بافر... در پایان به‌صورت خودکار ترکیب و ذخیره می‌شود.";
    } else if (!s.videoReady && s.diag) {
      noteSpan.textContent = `منتظر بافر پخش (SB:${s.diag.sourceBuffers} APP:${s.diag.totalAppends} NoMeta:${s.diag.skippedNoMeta} NoInit:${s.diag.skippedNoInit})${s.diag.lastError ? ` · ERR: ${s.diag.lastError}` : ""}`;
    } else {
      const cLabel = [s.videoCodec, s.audioCodec].filter(Boolean).join("/");
      const wmpStatus = s.wmpNative
        ? "سازگار مستقیم با Windows Media Player (سریع · بدون تبدیل)"
        : "کدک فعلی VP9/AV1 است؛ در MP4 خودکار به H.264 تبدیل می‌شود (برای سرعت بیشتر، تب را یک‌بار Refresh بزنید تا H.264 بگیرد).";
      noteSpan.textContent = cLabel ? `${cLabel} · ${wmpStatus}` : wmpStatus;
    }
  }

  async function loadDirectFormats() {
    const vList = $("direct-video-list");
    const sList = $("direct-sub-list");
    vList.replaceChildren();
    sList.replaceChildren();
    if (!isYouTubeVideoUrl(state.activeChromeTabUrl)) {
      vList.appendChild(el("div", "state-box", "ابتدا یک صفحه ویدیوی یوتیوب باز کنید."));
      return;
    }

    const res = await sendMsg({ type: "PF_FORMATS", url: state.activeChromeTabUrl });
    if (!res.ok || !res.data || !res.data.data) return;
    const info = res.data.data;
    state.currentInfo = info;

    for (const fmt of info.video_formats || []) {
      const card = el("div", "format-card");
      const main = el("div", "fmt-main");
      const top = el("div", "fmt-top");
      top.append(el("span", "fmt-res", fmt.label), el("span", "tag", "DIRECT"), el("span", "tag", fmt.codec));
      main.append(top, el("div", "fmt-sub", `حجم تقریبی: ${formatBytes(fmt.filesize_bytes)}`));
      const btn = el("button", "dl-btn", "دانلود فوری");
      btn.type = "button";
      btn.addEventListener("click", async () => {
        const dl = await sendMsg({ type: "PF_DOWNLOAD", payload: { url: info.url, info, mode: "video", format_id: fmt.id } });
        if (dl.ok) {
          showToast("دانلود مستقیم آغاز شد!", "ok");
          switchTab("queue");
        } else {
          showToast(dl.error || "خطا", "err");
        }
      });
      card.append(main, btn);
      vList.appendChild(card);
    }

    if (!(info.video_formats || []).length) {
      vList.appendChild(el("div", "state-box", "برای این ویدیو لینک مستقیم 360p موجود نیست؛ از تب «01 بافر HD» استفاده کنید."));
    }

    for (const sub of (info.subtitles || []).slice(0, 6)) {
      const card = el("div", "format-card");
      const main = el("div", "fmt-main");
      const top = el("div", "fmt-top");
      top.append(el("span", "fmt-res", `${sub.code.toUpperCase()} · SRT`), el("span", "tag", sub.auto ? "AUTO" : "SUB"));
      main.append(top, el("div", "fmt-sub", sub.label));
      const btn = el("button", "dl-btn", "دانلود زیرنویس");
      btn.type = "button";
      btn.addEventListener("click", async () => {
        const dl = await sendMsg({ type: "PF_DOWNLOAD", payload: { url: info.url, info, mode: "subtitle", subtitle_lang: sub.code } });
        showToast(dl.ok ? `زیرنویس ${sub.code} ذخیره شد!` : (dl.error || "خطا"), dl.ok ? "ok" : "err");
      });
      card.append(main, btn);
      sList.appendChild(card);
    }
  }

  function buildVuMeter(pct, status) {
    const meter = el("div", "vu-meter");
    const litCount = Math.round((pct / 100) * 20);
    for (let i = 0; i < 20; i += 1) {
      const bar = el("span", "vu-bar");
      if (i < litCount) {
        bar.classList.add("lit");
        if (status === "completed") bar.classList.add("done");
        else if (i >= 17) bar.classList.add("peak");
        else if (i >= 13) bar.classList.add("high");
      }
      meter.appendChild(bar);
    }
    return meter;
  }

  function renderJobs() {
    const activeCount = state.jobs.filter(
      (j) => j.status === "queued" || j.status === "downloading" || j.status === "processing"
    ).length;
    const badge = $("queue-badge");
    badge.textContent = String(activeCount);
    badge.classList.toggle("hidden", activeCount === 0);
    $("queue-summary").textContent = state.jobs.length ? `${state.jobs.length} TOTAL // ${activeCount} ACTIVE` : "QUEUE EMPTY";

    const list = $("queue-list");
    list.replaceChildren();
    if (!state.jobs.length) {
      list.appendChild(el("div", "state-box", "صف دانلود خالی است."));
      return;
    }

    for (const job of state.jobs) {
      const card = el("div", `job-card ${job.status}`);
      const head = el("div", "job-head");
      head.append(el("div", "job-title", job.title || job.video_id), el("span", "job-quality ltr", job.quality_label || ""));
      const pct = Math.max(0, Math.min(100, Number(job.percent) || 0));
      const track = el("div", "progress-track");
      const fill = el("div", `progress-fill ${job.status}`);
      fill.style.transform = `scaleX(${(pct / 100).toFixed(4)})`;
      track.appendChild(fill);

      const foot = el("div", "job-foot");
      const actions = el("div", "job-actions");
      if (job.status === "completed") {
        const openBtn = el("button", "tiny-btn", "نمایش فایل");
        openBtn.type = "button";
        openBtn.addEventListener("click", () => sendMsg({ type: "PF_OPEN_FOLDER", downloadId: job.chrome_download_id || null }));
        actions.appendChild(openBtn);
      } else if (job.status === "downloading" || job.status === "processing") {
        const cancelBtn = el("button", "tiny-btn", "لغو");
        cancelBtn.type = "button";
        cancelBtn.addEventListener("click", async () => { await sendMsg({ type: "PF_CANCEL", jobId: job.id }); refreshJobs(); });
        actions.appendChild(cancelBtn);
      }
      const rmBtn = el("button", "tiny-btn", "×");
      rmBtn.type = "button";
      rmBtn.addEventListener("click", async () => { await sendMsg({ type: "PF_REMOVE", jobId: job.id }); refreshJobs(); });
      actions.appendChild(rmBtn);

      foot.append(el("span", "", `${job.stage_label || job.status} (${pct.toFixed(0)}%)`), actions);
      card.append(head, buildVuMeter(pct, job.status), track, foot);
      if (job.error) card.appendChild(el("div", "job-error", job.error));
      list.appendChild(card);
    }
  }

  async function refreshJobs() {
    const res = await sendMsg({ type: "PF_JOBS" });
    if (res.ok && res.data && Array.isArray(res.data.jobs)) {
      state.jobs = res.data.jobs;
      renderJobs();
    }
  }

  function bindEvents() {
    $("btn-sidepanel").addEventListener("click", async () => {
      await sendMsg({ type: "PF_OPEN_SIDEPANEL" });
      window.close();
    });
    $("btn-fx").addEventListener("click", async () => {
      state.fxEnabled = !state.fxEnabled;
      document.documentElement.setAttribute("data-fx", state.fxEnabled ? "on" : "off");
      $("btn-fx").classList.toggle("fx-active", state.fxEnabled);
      await chrome.storage.local.set({ fxEnabled: state.fxEnabled });
    });
    $("btn-theme").addEventListener("click", async () => {
      const next = (document.documentElement.getAttribute("data-theme") || "dark") === "dark" ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", next);
      $("footer-mode").textContent = next === "light" ? "CORP LIGHT" : "NIGHT CITY";
      await chrome.storage.local.set({ theme: next });
      triggerSandevistan();
    });
    $("btn-folder").addEventListener("click", () => sendMsg({ type: "PF_OPEN_FOLDER" }));

    document.querySelectorAll(".tab").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    document.querySelectorAll(".mini-seg").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.selectedContainer = btn.dataset.container;
        document.querySelectorAll(".mini-seg").forEach((b) => b.classList.toggle("active", b === btn));
      });
    });

    $("btn-mse-auto").addEventListener("click", async () => {
      await sendTabMsg(state.activeChromeTabId, { type: "PF_TAB_MSE_EXPORT", format: "video", container: state.selectedContainer, autoBuffer: true });
      showToast("تکمیل بی‌صدای بافر آغاز شد...", "ok");
      refreshMseStatus();
    });
    $("btn-mse-save").addEventListener("click", async () => {
      await sendTabMsg(state.activeChromeTabId, { type: "PF_TAB_MSE_EXPORT", format: "video", container: state.selectedContainer, autoBuffer: false });
      showToast("در حال ترکیب بافر در ffmpeg.wasm...", "ok");
      switchTab("queue");
    });
    $("btn-mse-stop").addEventListener("click", async () => {
      await sendTabMsg(state.activeChromeTabId, { type: "PF_TAB_MSE_STOP" });
      refreshMseStatus();
    });
    $("btn-mse-reset").addEventListener("click", async () => {
      await sendTabMsg(state.activeChromeTabId, { type: "PF_TAB_MSE_RESET" });
      showToast("بافر پاکسازی شد.", "ok");
      refreshMseStatus();
    });
    $("btn-prefer-h264").addEventListener("click", async () => {
      const btn = $("btn-prefer-h264");
      const next = btn.dataset.enabled !== "1";
      await sendTabMsg(state.activeChromeTabId, { type: "PF_TAB_SET_PREFER_H264", enabled: next });
      showToast(
        next
          ? "حالت WMP H.264 فعال شد — تب یوتیوب را Refresh بزنید تا H.264 بگیرد."
          : "حالت 4K VP9/AV1 فعال شد — تب یوتیوب را Refresh بزنید.",
        "ok"
      );
      refreshMseStatus();
    });
    $("btn-mse-mp3").addEventListener("click", async () => {
      await sendTabMsg(state.activeChromeTabId, { type: "PF_TAB_MSE_EXPORT", format: "mp3-320", container: "mp3", autoBuffer: false });
      showToast("در حال تبدیل صوت بافرشده به MP3...", "ok");
      switchTab("queue");
    });
    $("btn-mse-audio").addEventListener("click", async () => {
      await sendTabMsg(state.activeChromeTabId, { type: "PF_TAB_MSE_EXPORT", format: "audio-direct", container: "m4a", autoBuffer: false });
      showToast("در حال ذخیره صوت خام...", "ok");
      switchTab("queue");
    });

    $("btn-clear-done").addEventListener("click", async () => {
      await sendMsg({ type: "PF_CLEAR_FINISHED" });
      refreshJobs();
    });
  }

  async function init() {
    if (window.innerWidth > 430 || window.innerHeight > 610) {
      document.documentElement.classList.add("is-sidepanel");
    }
    await applySavedPreferences();
    bindEvents();

    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (activeTab) {
      state.activeChromeTabId = activeTab.id;
      state.activeChromeTabUrl = activeTab.url || "";
    }

    await refreshMseStatus();
    await loadDirectFormats();
    await refreshJobs();

    state.pollTimer = setInterval(() => {
      if (document.hidden) return;
      if (state.activeTab === "capture") refreshMseStatus();
      else if (state.activeTab === "queue") refreshJobs();
    }, 800);
  }

  init();
})();
