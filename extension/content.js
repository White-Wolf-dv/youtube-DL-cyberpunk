(() => {
  "use strict";

  const BTN_ID = "pulsefetch-inline-btn";
  const SHORTS_BTN_ID = "pulsefetch-inline-btn-shorts";
  const HOST_ID = "pf-modal-host";

  let modalHost = null;
  let activeEscHandler = null;
  let modalPollTimer = null;
  let injectTimer = null;

  const statusWaiters = new Map();
  const exportPorts = new Map();
  let reqSeq = 1;

  function nextReqId() {
    return `r-${Date.now().toString(36)}-${reqSeq++}`;
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return "0 KB";
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function sendMsg(message) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(message, (resp) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
            return;
          }
          resolve(resp || { ok: false, error: "پاسخی دریافت نشد." });
        });
      } catch (err) {
        resolve({ ok: false, error: String(err) });
      }
    });
  }

  function getMseStatus() {
    return new Promise((resolve) => {
      const reqId = nextReqId();
      const timer = setTimeout(() => {
        statusWaiters.delete(reqId);
        resolve(null);
      }, 1200);
      statusWaiters.set(reqId, (status) => {
        clearTimeout(timer);
        resolve(status);
      });
      window.postMessage({ type: "PF_MSE_GET_STATUS", reqId }, "*");
    });
  }

  function triggerMseExport(format = "video", container = "mp4", autoBuffer = false, onFeedback = null) {
    const reqId = nextReqId();
    const port = chrome.runtime.connect({ name: "pf-mse-stream" });
    exportPorts.set(reqId, { port, onFeedback });

    port.onMessage.addListener((msg) => {
      if (msg.type === "DONE") {
        exportPorts.delete(reqId);
        try { port.disconnect(); } catch {}
        if (onFeedback) {
          onFeedback(msg.ok ? "ok" : "err", msg.ok ? "در حال ذخیره فایل در Downloads/PulseFetch..." : (msg.error || "خطا در ذخیره."));
        }
      }
    });
    port.onDisconnect.addListener(() => {
      exportPorts.delete(reqId);
    });

    window.postMessage(
      {
        type: autoBuffer ? "PF_MSE_AUTO_BUFFER_START" : "PF_MSE_EXPORT",
        reqId,
        format,
        container,
      },
      "*"
    );
    return reqId;
  }

  // Listen for responses & streamed chunks from MAIN-world mse_hook.js.
  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || typeof event.data.type !== "string") return;
    const msg = event.data;

    if (msg.type === "PF_MSE_STATUS" && statusWaiters.has(msg.reqId)) {
      const cb = statusWaiters.get(msg.reqId);
      statusWaiters.delete(msg.reqId);
      cb(msg.status);
    } else if (msg.type === "PF_MSE_EXPORT_START") {
      const entry = exportPorts.get(msg.reqId);
      if (entry) {
        if (entry.onFeedback) entry.onFeedback("info", "در حال انتقال بافر به موتور ffmpeg.wasm...");
        try { entry.port.postMessage({ type: "START", meta: msg.meta }); } catch {}
      }
    } else if (msg.type === "PF_MSE_EXPORT_CHUNK") {
      const entry = exportPorts.get(msg.reqId);
      if (entry) {
        try { entry.port.postMessage({ type: "CHUNK", track: msg.track, b64: msg.b64 }); } catch {}
      }
    } else if (msg.type === "PF_MSE_EXPORT_END") {
      const entry = exportPorts.get(msg.reqId);
      if (entry) {
        try { entry.port.postMessage({ type: "END" }); } catch {}
      }
    } else if (msg.type === "PF_MSE_EXPORT_ERROR") {
      const entry = exportPorts.get(msg.reqId);
      if (entry) {
        exportPorts.delete(msg.reqId);
        try { entry.port.postMessage({ type: "ABORT" }); } catch {}
        try { entry.port.disconnect(); } catch {}
        if (entry.onFeedback) entry.onFeedback("err", msg.error || "خطا در ضبط بافر.");
      }
    }
  });

  // Allow Popup / Side Panel to query & trigger MSE capture on this tab.
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg.type !== "string") return false;

    if (msg.type === "PF_TAB_MSE_STATUS") {
      getMseStatus().then((status) => sendResponse({ ok: Boolean(status), status }));
      return true;
    }
    if (msg.type === "PF_TAB_MSE_EXPORT") {
      triggerMseExport(msg.format || "video", msg.container || "mp4", Boolean(msg.autoBuffer));
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === "PF_TAB_MSE_STOP") {
      window.postMessage({ type: "PF_MSE_AUTO_BUFFER_STOP", reqId: nextReqId() }, "*");
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === "PF_TAB_MSE_RESET") {
      window.postMessage({ type: "PF_MSE_RESET", reqId: nextReqId() }, "*");
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === "PF_TAB_SET_PREFER_H264") {
      window.postMessage({ type: "PF_MSE_SET_PREFER_H264", reqId: nextReqId(), enabled: Boolean(msg.enabled) }, "*");
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });

  function createDownloadSvg() {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2.6");
    svg.setAttribute("stroke-linecap", "square");
    svg.setAttribute("stroke-linejoin", "miter");

    const p1 = document.createElementNS(ns, "path");
    p1.setAttribute("d", "M12 3v12");
    const p2 = document.createElementNS(ns, "path");
    p2.setAttribute("d", "m7 10 5 5 5-5");
    const p3 = document.createElementNS(ns, "path");
    p3.setAttribute("d", "M4 20h16");
    svg.append(p1, p2, p3);
    return svg;
  }

  function isWatchPage() {
    return location.pathname === "/watch" && new URLSearchParams(location.search).has("v");
  }

  function isShortsPage() {
    return /^\/shorts\/[A-Za-z0-9_-]{11}/.test(location.pathname);
  }

  function closeModal() {
    if (modalPollTimer) {
      clearInterval(modalPollTimer);
      modalPollTimer = null;
    }
    if (activeEscHandler) {
      window.removeEventListener("keydown", activeEscHandler);
      activeEscHandler = null;
    }
    if (modalHost) {
      modalHost.remove();
      modalHost = null;
    }
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function buildShadowStyles() {
    const style = document.createElement("style");
    style.textContent = `
      :host { all: initial; }
      @keyframes modalSnap {
        from { opacity: 0; transform: translate3d(0, 12px, 0) scale(0.98); }
        to { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
      }
      .backdrop {
        position: fixed;
        inset: 0;
        background: rgba(7, 8, 13, 0.78);
        backdrop-filter: blur(7px);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
        font-family: "Segoe UI", Tahoma, system-ui, sans-serif;
        direction: rtl;
      }
      .card {
        width: 100%;
        max-width: 490px;
        max-height: 88vh;
        display: flex;
        flex-direction: column;
        background: #0e121a;
        color: #f3f6fb;
        border: 1px solid #232c3d;
        border-bottom: 2px solid #fcee0a;
        clip-path: polygon(0 0, calc(100% - 14px) 0, 100% 14px, 100% 100%, 14px 100%, 0 calc(100% - 14px));
        box-shadow: 0 24px 64px rgba(0, 0, 0, 0.7);
        overflow: hidden;
        animation: modalSnap 220ms cubic-bezier(0.16, 1, 0.3, 1);
      }
      .hazard {
        height: 4px;
        flex-shrink: 0;
        background: repeating-linear-gradient(-45deg, #fcee0a 0px, #fcee0a 9px, #0a0c12 9px, #0a0c12 18px);
      }
      .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 12px 15px;
        background: #0a0c12;
        border-bottom: 2px solid #fcee0a;
      }
      .brand-wrap { display: flex; flex-direction: column; gap: 2px; }
      .eyebrow { font-family: "Cascadia Mono", Consolas, monospace; font-size: 9.5px; font-weight: 800; letter-spacing: 0.08em; color: #00f0ff; direction: ltr; text-align: right; }
      .brand { font-family: "Bahnschrift", "Segoe UI", Tahoma, sans-serif; font-weight: 800; font-size: 15px; letter-spacing: 0.06em; color: #fcee0a; }
      .head-actions { display: flex; align-items: center; gap: 6px; }
      .pill-btn {
        height: 28px; padding: 0 10px; border: 1px solid #00f0ff; background: rgba(0, 240, 255, 0.12);
        color: #00f0ff; font-size: 11px; font-weight: 700; cursor: pointer;
        clip-path: polygon(0 0, calc(100% - 6px) 0, 100% 6px, 100% 100%, 6px 100%, 0 calc(100% - 6px));
      }
      .pill-btn:hover { background: #00f0ff; color: #041014; }
      .close-btn {
        width: 28px; height: 28px; border: 1px solid #2b3549; background: #141a25; color: #98a6bb;
        clip-path: polygon(0 0, calc(100% - 6px) 0, 100% 6px, 100% 100%, 6px 100%, 0 calc(100% - 6px));
        cursor: pointer; font-size: 16px; line-height: 1;
      }
      .close-btn:hover { color: #07080d; background: #ff2a5f; border-color: #ff2a5f; }
      .body { padding: 14px 15px; overflow-y: auto; display: flex; flex-direction: column; gap: 10px; }
      .video-title { font-size: 13px; font-weight: 700; line-height: 1.5; color: #ffffff; border-inline-start: 3px solid #fcee0a; padding-inline-start: 9px; }
      .mse-box {
        background: #141a25;
        border: 1px solid #232c3d;
        border-inline-start: 3px solid #fcee0a;
        padding: 11px 12px;
        clip-path: polygon(0 0, calc(100% - 8px) 0, 100% 8px, 100% 100%, 8px 100%, 0 calc(100% - 8px));
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      .mse-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .mse-title { font-size: 12px; font-weight: 800; color: #fcee0a; }
      .mse-meta { font-family: "Cascadia Mono", Consolas, monospace; font-size: 10px; color: #00f0ff; direction: ltr; }
      .mse-track { height: 5px; background: #0a0c12; overflow: hidden; direction: ltr; }
      .mse-fill { height: 100%; background: linear-gradient(90deg, #00f0ff, #fcee0a); width: 0%; transition: width 260ms linear; }
      .mse-note { font-size: 11px; color: #98a6bb; line-height: 1.5; }
      .btn-row { display: flex; flex-wrap: wrap; gap: 6px; }
      .btn-primary {
        flex: 1; min-width: 140px; height: 32px; border: none; background: #fcee0a; color: #07080d;
        font-size: 11.5px; font-weight: 800; cursor: pointer;
        clip-path: polygon(0 0, calc(100% - 7px) 0, 100% 7px, 100% 100%, 7px 100%, 0 calc(100% - 7px));
      }
      .btn-primary:hover:not(:disabled) { filter: brightness(1.08); }
      .btn-primary:disabled { opacity: 0.45; cursor: not-allowed; }
      .btn-sec {
        height: 32px; padding: 0 11px; border: 1px solid #00f0ff; background: rgba(0, 240, 255, 0.12);
        color: #00f0ff; font-size: 11px; font-weight: 700; cursor: pointer;
        clip-path: polygon(0 0, calc(100% - 6px) 0, 100% 6px, 100% 100%, 6px 100%, 0 calc(100% - 6px));
      }
      .btn-sec:hover:not(:disabled) { background: #00f0ff; color: #041014; }
      .btn-sec:disabled { opacity: 0.45; cursor: not-allowed; }
      .btn-danger {
        height: 32px; padding: 0 11px; border: 1px solid #ff2a5f; background: rgba(255, 42, 95, 0.15);
        color: #ff6b91; font-size: 11px; font-weight: 700; cursor: pointer;
      }
      .seg-group { display: inline-flex; gap: 4px; }
      .seg {
        height: 24px; padding: 0 8px; border: 1px solid #2b3549; background: #0e121a; color: #98a6bb;
        font-family: "Cascadia Mono", Consolas, monospace; font-size: 9.5px; font-weight: 800; cursor: pointer;
      }
      .seg.active { background: #00f0ff; color: #041014; border-color: #00f0ff; }
      .section-label { font-family: "Cascadia Mono", Consolas, "Segoe UI", Tahoma, monospace; font-size: 10.5px; font-weight: 800; color: #00f0ff; }
      .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; }
      .item {
        display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 9px 11px;
        background: #141a25; border: 1px solid #232c3d; border-left: 2px solid #00f0ff;
        clip-path: polygon(0 0, calc(100% - 7px) 0, 100% 7px, 100% 100%, 7px 100%, 0 calc(100% - 7px));
        color: #f3f6fb; cursor: pointer; font-size: 12px; direction: ltr; text-align: left;
      }
      .item:hover { border-color: #fcee0a; border-left-color: #fcee0a; background: #1c2433; }
      .item strong { font-family: "Bahnschrift", "Segoe UI", sans-serif; font-weight: 800; font-size: 13px; color: #fcee0a; }
      .meta { font-family: "Cascadia Mono", Consolas, monospace; font-size: 9.8px; color: #98a6bb; }
      .status {
        padding: 10px 12px; font-size: 11.5px; font-weight: 700; text-align: center;
        background: #141a25; border: 1px solid #232c3d; border-inline-start: 3px solid #00f0ff;
      }
      .status.ok { border-color: #00ff9f; color: #00ff9f; background: rgba(0, 255, 159, 0.11); }
      .status.err { border-color: #ff2a5f; color: #ff6b91; background: rgba(255, 42, 95, 0.13); }
    `;
    return style;
  }

  async function openQuickModal() {
    closeModal();
    const currentUrl = location.href;
    let selectedContainer = "mp4";

    modalHost = document.createElement("div");
    modalHost.id = HOST_ID;
    const shadow = modalHost.attachShadow({ mode: "open" });
    shadow.appendChild(buildShadowStyles());

    const backdrop = el("div", "backdrop");
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeModal();
    });

    const card = el("div", "card");
    const header = el("div", "header");
    const brandWrap = el("div", "brand-wrap");
    brandWrap.append(
      el("span", "eyebrow", "PURE CHROME // MSE + WASM"),
      el("span", "brand", "PULSEFETCH")
    );
    const headActions = el("div", "head-actions");
    const sideBtn = el("button", "pill-btn", "پنل کناری");
    sideBtn.type = "button";
    sideBtn.addEventListener("click", () => {
      sendMsg({ type: "PF_OPEN_SIDEPANEL" });
      closeModal();
    });
    const closeBtn = el("button", "close-btn", "×");
    closeBtn.addEventListener("click", closeModal);
    headActions.append(sideBtn, closeBtn);
    header.append(brandWrap, headActions);

    const body = el("div", "body");
    const feedback = el("div", "status", "در حال بررسی بافر پخش...");
    const mseBox = el("div", "mse-box");
    const mseHead = el("div", "mse-head");
    const mseTitle = el("span", "mse-title", "01 // ضبط باکیفیت بدون 403 (MSE)");
    const mseMeta = el("span", "mse-meta", "0% · 0 KB");
    mseHead.append(mseTitle, mseMeta);
    const mseTrack = el("div", "mse-track");
    const mseFill = el("div", "mse-fill");
    mseTrack.appendChild(mseFill);
    const mseNote = el("div", "mse-note", "ابتدا کیفیت دلخواه (مثلاً 1080p) را در پخش‌کننده یوتیوب انتخاب کنید، سپس یکی از دکمه‌های زیر را بزنید.");

    const segRow = el("div", "seg-group");
    const containerBtns = ["mp4", "mkv", "webm"].map((c) => {
      const b = el("button", `seg ${c === selectedContainer ? "active" : ""}`, c.toUpperCase());
      b.type = "button";
      b.addEventListener("click", () => {
        selectedContainer = c;
        containerBtns.forEach((other) => other.classList.toggle("active", other === b));
      });
      segRow.appendChild(b);
      return b;
    });

    const showFeedback = (kind, text) => {
      feedback.className = `status ${kind === "ok" ? "ok" : kind === "err" ? "err" : ""}`;
      feedback.textContent = text;
    };

    const btnRow = el("div", "btn-row");
    const autoBtn = el("button", "btn-primary", "تکمیل بافر و ذخیره");
    autoBtn.type = "button";
    const saveNowBtn = el("button", "btn-sec", "ذخیره بافر فعلی");
    saveNowBtn.type = "button";
    const stopBtn = el("button", "btn-danger", "توقف");
    stopBtn.type = "button";
    stopBtn.style.display = "none";

    const audioRow = el("div", "btn-row");
    const mp3Btn = el("button", "btn-sec", "MP3 320k از بافر");
    mp3Btn.type = "button";
    const audRawBtn = el("button", "btn-sec", "صوت مستقیم از بافر");
    audRawBtn.type = "button";
    audioRow.append(mp3Btn, audRawBtn);

    autoBtn.addEventListener("click", () => {
      showFeedback("info", "در حال تکمیل بی‌صدای بافر... پس از اتمام خودکار ذخیره می‌شود.");
      triggerMseExport("video", selectedContainer, true, showFeedback);
    });
    saveNowBtn.addEventListener("click", () => {
      showFeedback("info", "در حال انتقال بافر به ffmpeg.wasm...");
      triggerMseExport("video", selectedContainer, false, showFeedback);
    });
    stopBtn.addEventListener("click", () => {
      window.postMessage({ type: "PF_MSE_AUTO_BUFFER_STOP", reqId: nextReqId() }, "*");
      showFeedback("info", "تکمیل بافر متوقف شد.");
    });
    mp3Btn.addEventListener("click", () => {
      showFeedback("info", "در حال انتقال صوت و تبدیل به MP3...");
      triggerMseExport("mp3-320", "mp3", false, showFeedback);
    });
    audRawBtn.addEventListener("click", () => {
      showFeedback("info", "در حال ذخیره صوت مستقیم...");
      triggerMseExport("audio-direct", "m4a", false, showFeedback);
    });

    btnRow.append(autoBtn, saveNowBtn, stopBtn);
    mseBox.append(mseHead, mseTrack, mseNote, segRow, btnRow, audioRow);

    const directWrap = el("div", "body");
    directWrap.style.padding = "0";
    body.append(feedback, mseBox, directWrap);
    card.append(el("div", "hazard"), header, body);
    backdrop.appendChild(card);
    shadow.appendChild(backdrop);
    document.documentElement.appendChild(modalHost);

    activeEscHandler = (e) => {
      if (e.key === "Escape") closeModal();
    };
    window.addEventListener("keydown", activeEscHandler);

    const refreshMse = async () => {
      const s = await getMseStatus();
      if (!s) return;
      mseFill.style.width = `${Math.min(100, s.bufferedPct || 0)}%`;
      const totalBytes = (s.videoBytes || 0) + (s.audioBytes || 0);
      mseMeta.textContent = `${s.resolutionLabel || "—"} · ${s.bufferedPct}% · ${formatBytes(totalBytes)}`;
      stopBtn.style.display = s.autoBuffering ? "inline-block" : "none";
      autoBtn.disabled = s.drmBlocked || s.autoBuffering;
      saveNowBtn.disabled = s.drmBlocked || !s.videoReady;
      mp3Btn.disabled = s.drmBlocked || !s.audioReady;
      audRawBtn.disabled = s.drmBlocked || !s.audioReady;

      if (s.drmBlocked) {
        mseNote.textContent = "این ویدیو دارای محافظت DRM است و ضبط آن پشتیبانی نمی‌شود.";
      } else if (s.videoCapped) {
        mseNote.textContent = "سقف ایمن RAM (350 MB) پر شد — می‌توانید بافر فعلی را ذخیره کنید.";
      } else if (s.qualityResets > 0) {
        mseNote.textContent = "تغییر کیفیت تشخیص داده شد؛ بافر با کیفیت جدید بازنشانی شد. کیفیت را در پلیر ثابت نگه دارید.";
      } else if (s.autoBuffering) {
        mseNote.textContent = "در حال تکمیل خودکار و بی‌صدای بافر... در پایان فایل خودکار ذخیره می‌شود.";
      } else if (!s.videoReady && s.diag) {
        mseNote.textContent = `منتظر بافر پخش (SB:${s.diag.sourceBuffers} APP:${s.diag.totalAppends} NoMeta:${s.diag.skippedNoMeta} NoInit:${s.diag.skippedNoInit})${s.diag.lastError ? ` · ERR: ${s.diag.lastError}` : ""}`;
      } else {
        const cLabel = [s.videoCodec, s.audioCodec].filter(Boolean).join("/");
        const wmpLabel = s.wmpNative ? "WMP-OK" : "MP4 تبدیل به H.264";
        mseNote.textContent = `تصویر: ${formatBytes(s.videoBytes)} (${s.videoExt}) · صدا: ${formatBytes(s.audioBytes)} (${s.audioExt})${cLabel ? ` · ${cLabel}` : ""} · ${wmpLabel}`;
      }
    };

    await refreshMse();
    modalPollTimer = setInterval(refreshMse, 700);

    // Also load direct progressive streams (e.g. 360p) + SRT subtitles.
    const res = await sendMsg({ type: "PF_FORMATS", url: currentUrl });
    if (res.ok && res.data && res.data.data) {
      const info = res.data.data;
      if (info.title) body.prepend(el("div", "video-title", info.title));
      if (!feedback.textContent.includes("خطا") && !feedback.textContent.includes("ذخیره")) {
        showFeedback("ok", "آماده است! برای کیفیت بالا از بافر MSE و برای دانلود فوری از DIRECT استفاده کنید.");
      }

      if ((info.video_formats || []).length) {
        directWrap.appendChild(el("div", "section-label", "02 // DIRECT INSTANT (NO 403)"));
        const grid = el("div", "grid");
        for (const fmt of info.video_formats) {
          const btn = el("button", "item");
          btn.type = "button";
          const left = el("div");
          left.append(el("strong", "", fmt.label), el("div", "meta", `${fmt.tier} · DIRECT · ${fmt.codec}`));
          btn.append(left, el("span", "meta", formatBytes(fmt.filesize_bytes)));
          btn.addEventListener("click", async () => {
            showFeedback("info", "در حال شروع دانلود مستقیم...");
            const dl = await sendMsg({ type: "PF_DOWNLOAD", payload: { url: info.url, info, mode: "video", format_id: fmt.id } });
            showFeedback(dl.ok ? "ok" : "err", dl.ok ? "دانلود مستقیم آغاز شد!" : (dl.error || "خطا"));
          });
          grid.appendChild(btn);
        }
        directWrap.appendChild(grid);
      }

      if ((info.subtitles || []).length) {
        directWrap.appendChild(el("div", "section-label", "03 // SUBTITLES (SRT)"));
        const subGrid = el("div", "grid");
        for (const sub of info.subtitles.slice(0, 4)) {
          const btn = el("button", "item");
          btn.type = "button";
          btn.append(el("strong", "", sub.code.toUpperCase()), el("span", "meta", sub.auto ? "AUTO · SRT" : "SRT"));
          btn.addEventListener("click", async () => {
            const dl = await sendMsg({ type: "PF_DOWNLOAD", payload: { url: info.url, info, mode: "subtitle", subtitle_lang: sub.code } });
            showFeedback(dl.ok ? "ok" : "err", dl.ok ? `زیرنویس ${sub.code} ذخیره شد!` : (dl.error || "خطا"));
          });
          subGrid.appendChild(btn);
        }
        directWrap.appendChild(subGrid);
      }
    }
  }

  function injectButton() {
    if (isWatchPage()) {
      if (document.getElementById(BTN_ID)) return;
      const container =
        document.querySelector("ytd-watch-metadata #actions #top-level-buttons-computed") ||
        document.querySelector("#actions-inner #top-level-buttons-computed") ||
        document.querySelector("#top-level-buttons-computed");
      if (!container) return;

      const btn = document.createElement("button");
      btn.id = BTN_ID;
      btn.type = "button";
      btn.className = "pf-action-btn";
      btn.title = "دانلود داخل کروم (MSE + DIRECT) با PulseFetch";
      btn.append(createDownloadSvg(), el("span", "", "دانلود"));
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        openQuickModal();
      });
      container.appendChild(btn);
      return;
    }

    if (isShortsPage()) {
      const activeReel = document.querySelector("ytd-reel-video-renderer[is-active] #actions");
      if (!activeReel || activeReel.querySelector(`#${SHORTS_BTN_ID}`)) return;
      const btn = document.createElement("button");
      btn.id = SHORTS_BTN_ID;
      btn.type = "button";
      btn.className = "pf-shorts-btn";
      btn.title = "دانلود این Short با PulseFetch";
      btn.appendChild(createDownloadSvg());
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        openQuickModal();
      });
      activeReel.prepend(btn);
    }
  }

  function scheduleInject() {
    clearTimeout(injectTimer);
    injectTimer = setTimeout(injectButton, 350);
  }

  window.addEventListener("yt-navigate-finish", scheduleInject);
  window.addEventListener("popstate", scheduleInject);

  const observer = new MutationObserver(() => {
    if (isWatchPage() && !document.getElementById(BTN_ID)) {
      scheduleInject();
    } else if (isShortsPage()) {
      const activeReel = document.querySelector("ytd-reel-video-renderer[is-active] #actions");
      if (activeReel && !activeReel.querySelector(`#${SHORTS_BTN_ID}`)) scheduleInject();
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  scheduleInject();
})();
