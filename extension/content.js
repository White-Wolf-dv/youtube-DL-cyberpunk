(() => {
  "use strict";

  const BTN_ID = "pulsefetch-inline-btn";
  const SHORTS_BTN_ID = "pulsefetch-inline-btn-shorts";
  const HOST_ID = "pf-modal-host";

  let modalHost = null;
  let activeEscHandler = null;
  let injectTimer = null;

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

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return "—";
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function closeModal() {
    if (activeEscHandler) {
      window.removeEventListener("keydown", activeEscHandler);
      activeEscHandler = null;
    }
    if (modalHost) {
      modalHost.remove();
      modalHost = null;
    }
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
        max-width: 480px;
        max-height: 86vh;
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
      .eyebrow {
        font-family: "Cascadia Mono", Consolas, monospace;
        font-size: 9.5px;
        font-weight: 800;
        letter-spacing: 0.08em;
        color: #00f0ff;
        direction: ltr;
        text-align: right;
      }
      .brand {
        font-family: "Bahnschrift", "Segoe UI", Tahoma, sans-serif;
        font-weight: 800;
        font-size: 15px;
        letter-spacing: 0.06em;
        color: #fcee0a;
      }
      .head-actions { display: flex; align-items: center; gap: 6px; }
      .pill-btn {
        height: 28px;
        padding: 0 10px;
        border: 1px solid #00f0ff;
        background: rgba(0, 240, 255, 0.12);
        color: #00f0ff;
        font-size: 11px;
        font-weight: 700;
        cursor: pointer;
        clip-path: polygon(0 0, calc(100% - 6px) 0, 100% 6px, 100% 100%, 6px 100%, 0 calc(100% - 6px));
      }
      .pill-btn:hover { background: #00f0ff; color: #041014; }
      .close-btn {
        width: 28px;
        height: 28px;
        border: 1px solid #2b3549;
        background: #141a25;
        color: #98a6bb;
        clip-path: polygon(0 0, calc(100% - 6px) 0, 100% 6px, 100% 100%, 6px 100%, 0 calc(100% - 6px));
        cursor: pointer;
        font-size: 16px;
        line-height: 1;
      }
      .close-btn:hover { color: #07080d; background: #ff2a5f; border-color: #ff2a5f; }
      .body { padding: 14px 15px; overflow-y: auto; display: flex; flex-direction: column; gap: 10px; }
      .video-title {
        font-size: 13px;
        font-weight: 700;
        line-height: 1.5;
        color: #ffffff;
        border-inline-start: 3px solid #fcee0a;
        padding-inline-start: 9px;
      }
      .controls-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .seg-group { display: inline-flex; gap: 4px; }
      .seg {
        height: 26px;
        padding: 0 9px;
        border: 1px solid #2b3549;
        background: #141a25;
        color: #98a6bb;
        font-family: "Cascadia Mono", Consolas, monospace;
        font-size: 10px;
        font-weight: 800;
        cursor: pointer;
      }
      .seg.active { background: #fcee0a; color: #07080d; border-color: #fcee0a; }
      .sub-select {
        flex: 1;
        max-width: 210px;
        height: 26px;
        background: #141a25;
        color: #f3f6fb;
        border: 1px solid #2b3549;
        padding: 0 6px;
        font-size: 11px;
      }
      .section-label {
        font-family: "Cascadia Mono", Consolas, "Segoe UI", Tahoma, monospace;
        font-size: 10.5px;
        font-weight: 800;
        color: #00f0ff;
        letter-spacing: 0.04em;
        margin-top: 2px;
      }
      .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; }
      .item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        padding: 9px 11px;
        background: #141a25;
        border: 1px solid #232c3d;
        border-left: 2px solid #00f0ff;
        clip-path: polygon(0 0, calc(100% - 7px) 0, 100% 7px, 100% 100%, 7px 100%, 0 calc(100% - 7px));
        color: #f3f6fb;
        cursor: pointer;
        font-size: 12px;
        direction: ltr;
        text-align: left;
        transition: transform 140ms cubic-bezier(0.22, 1.35, 0.36, 1), border-color 140ms ease, background 140ms ease;
      }
      .item:hover { border-color: #fcee0a; border-left-color: #fcee0a; background: #1c2433; transform: translate3d(0, -1px, 0); }
      .item:disabled { opacity: 0.42; cursor: not-allowed; }
      .item strong { font-family: "Bahnschrift", "Segoe UI", sans-serif; font-weight: 800; font-size: 13px; color: #fcee0a; }
      .meta { font-family: "Cascadia Mono", Consolas, monospace; font-size: 9.8px; color: #98a6bb; }
      .status {
        padding: 11px 12px;
        clip-path: polygon(0 0, calc(100% - 7px) 0, 100% 7px, 100% 100%, 7px 100%, 0 calc(100% - 7px));
        font-size: 12px;
        font-weight: 700;
        line-height: 1.55;
        background: #141a25;
        border: 1px solid #232c3d;
        border-inline-start: 3px solid #00f0ff;
        text-align: center;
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
      el("span", "eyebrow", "PURE CHROME // ZERO-SERVER"),
      el("span", "brand", "PULSEFETCH")
    );
    const headActions = el("div", "head-actions");
    const openHubBtn = el("button", "pill-btn", "پنل کناری");
    openHubBtn.type = "button";
    openHubBtn.addEventListener("click", () => {
      sendMsg({ type: "PF_OPEN_SIDEPANEL" });
      closeModal();
    });
    const closeBtn = el("button", "close-btn", "×");
    closeBtn.setAttribute("aria-label", "بستن");
    closeBtn.addEventListener("click", closeModal);
    headActions.append(openHubBtn, closeBtn);
    header.append(brandWrap, headActions);

    const body = el("div", "body");
    body.appendChild(el("div", "status", "در حال اسکن کیفیت‌ها داخل کروم..."));
    card.append(el("div", "hazard"), header, body);
    backdrop.appendChild(card);
    shadow.appendChild(backdrop);
    document.documentElement.appendChild(modalHost);

    activeEscHandler = (e) => {
      if (e.key === "Escape") closeModal();
    };
    window.addEventListener("keydown", activeEscHandler);

    const res = await sendMsg({ type: "PF_FORMATS", url: currentUrl });
    body.replaceChildren();
    if (!res.ok) {
      body.appendChild(el("div", "status err", res.error || "خطا در دریافت کیفیت‌ها."));
      return;
    }

    const info = res.data.data;
    body.appendChild(el("div", "video-title", info.title));

    const controlsRow = el("div", "controls-row");
    const segGroup = el("div", "seg-group");
    const containerBtns = ["mp4", "mkv", "webm"].map((c) => {
      const b = el("button", `seg ${c === selectedContainer ? "active" : ""}`, c.toUpperCase());
      b.type = "button";
      b.addEventListener("click", () => {
        selectedContainer = c;
        containerBtns.forEach((other) => other.classList.toggle("active", other === b));
      });
      segGroup.appendChild(b);
      return b;
    });

    const subSelect = el("select", "sub-select");
    const noneOpt = el("option", "", "بدون زیرنویس");
    noneOpt.value = "";
    subSelect.appendChild(noneOpt);
    for (const sub of info.subtitles || []) {
      const opt = el("option", "", sub.auto ? `${sub.label} (خودکار)` : sub.label);
      opt.value = sub.code;
      subSelect.appendChild(opt);
    }
    controlsRow.append(segGroup, subSelect);
    body.appendChild(controlsRow);

    const startDownload = async (mode, formatId) => {
      const feedback = el("div", "status", "در حال شروع دانلود داخل کروم...");
      body.prepend(feedback);
      const dlRes = await sendMsg({
        type: "PF_DOWNLOAD",
        payload: {
          url: info.url,
          info,
          mode,
          format_id: formatId,
          container: selectedContainer,
          subtitle_lang: mode === "video" ? subSelect.value || null : null,
        },
      });
      if (dlRes.ok) {
        feedback.className = "status ok";
        feedback.textContent = "دانلود داخل کروم آغاز شد! پیشرفت را از آیکون یا پنل کناری ببینید.";
        setTimeout(closeModal, 1400);
      } else {
        feedback.className = "status err";
        feedback.textContent = dlRes.error || "خطا در شروع دانلود.";
      }
    };

    body.appendChild(el("div", "section-label", "01 // VIDEO (DIRECT / WASM)"));
    const vGrid = el("div", "grid");
    for (const fmt of info.video_formats || []) {
      const btn = el("button", "item");
      btn.type = "button";
      const left = el("div");
      const titleText = fmt.fps >= 50 ? `${fmt.label}${fmt.fps}` : fmt.label;
      left.append(el("strong", "", titleText));
      const modeTag = fmt.is_progressive ? "DIRECT" : "WASM";
      const sub = [fmt.tier, modeTag, fmt.codec || ""].filter(Boolean).join(" · ");
      left.append(el("div", "meta", sub));
      btn.append(left, el("span", "meta", formatBytes(fmt.filesize_bytes)));
      btn.addEventListener("click", () => startDownload("video", fmt.id));
      vGrid.appendChild(btn);
    }
    body.appendChild(vGrid);

    body.appendChild(el("div", "section-label", "02 // AUDIO EXTRACT"));
    const aGrid = el("div", "grid");
    for (const fmt of info.audio_formats || []) {
      const btn = el("button", "item");
      btn.type = "button";
      btn.disabled = !fmt.available;
      const left = el("div");
      left.append(el("strong", "", fmt.ext.toUpperCase()));
      left.append(el("div", "meta", `${fmt.abr}k · ${fmt.needs_ffmpeg ? "WASM" : "DIRECT"}`));
      btn.append(left, el("span", "meta", formatBytes(fmt.filesize_bytes)));
      btn.addEventListener("click", () => startDownload("audio", fmt.id));
      aGrid.appendChild(btn);
    }
    body.appendChild(aGrid);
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
      btn.title = "دانلود مستقیم داخل کروم با PulseFetch";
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
      btn.title = "دانلود این Short داخل کروم با PulseFetch";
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
      if (activeReel && !activeReel.querySelector(`#${SHORTS_BTN_ID}`)) {
        scheduleInject();
      }
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  scheduleInject();
})();
