(() => {
  "use strict";

  const BTN_ID = "pulsefetch-inline-btn";
  const HOST_ID = "pf-modal-host";

  let modalHost = null;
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
        max-width: 460px;
        max-height: 84vh;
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
      .brand-wrap {
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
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
      .body {
        padding: 14px 15px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 11px;
      }
      .video-title {
        font-size: 13px;
        font-weight: 700;
        line-height: 1.5;
        color: #ffffff;
        border-inline-start: 3px solid #fcee0a;
        padding-inline-start: 9px;
      }
      .section-label {
        font-family: "Cascadia Mono", Consolas, "Segoe UI", Tahoma, monospace;
        font-size: 10.5px;
        font-weight: 800;
        color: #00f0ff;
        letter-spacing: 0.04em;
        margin-top: 2px;
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 7px;
      }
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
      .item:hover {
        border-color: #fcee0a;
        border-left-color: #fcee0a;
        background: #1c2433;
        transform: translate3d(0, -1px, 0);
      }
      .item:disabled {
        opacity: 0.42;
        cursor: not-allowed;
      }
      .item strong {
        font-family: "Bahnschrift", "Segoe UI", sans-serif;
        font-weight: 800;
        font-size: 13px;
        color: #fcee0a;
      }
      .meta {
        font-family: "Cascadia Mono", Consolas, monospace;
        font-size: 9.8px;
        color: #98a6bb;
      }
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
      el("span", "eyebrow", "NC-DL // QUICK EXTRACT"),
      el("span", "brand", "PULSEFETCH")
    );
    const closeBtn = el("button", "close-btn", "×");
    closeBtn.setAttribute("aria-label", "بستن");
    closeBtn.addEventListener("click", closeModal);
    header.append(brandWrap, closeBtn);

    const body = el("div", "body");
    body.appendChild(el("div", "status", "در حال اسکن ماتریس کیفیت‌ها..."));
    card.append(el("div", "hazard"), header, body);
    backdrop.appendChild(card);
    shadow.appendChild(backdrop);
    document.documentElement.appendChild(modalHost);

    const onEsc = (e) => {
      if (e.key === "Escape") {
        closeModal();
        window.removeEventListener("keydown", onEsc);
      }
    };
    window.addEventListener("keydown", onEsc);

    const res = await sendMsg({ type: "PF_FORMATS", url: currentUrl });
    body.replaceChildren();
    if (!res.ok) {
      body.appendChild(el("div", "status err", res.error || "خطا در ارتباط با سرور محلی."));
      return;
    }

    const info = res.data.data;
    body.appendChild(el("div", "video-title", info.title));

    const startDownload = async (mode, formatId, container = "mp4") => {
      const feedback = el("div", "status", "در حال ثبت در صف استخراج...");
      body.prepend(feedback);
      const dlRes = await sendMsg({
        type: "PF_DOWNLOAD",
        payload: {
          url: info.url,
          mode,
          format_id: formatId,
          container,
          title: info.title,
          thumbnail: info.thumbnail,
          embed_thumbnail: true,
        },
      });
      if (dlRes.ok) {
        feedback.className = "status ok";
        feedback.textContent = "به صف اضافه شد! پیشرفت را از آیکون PulseFetch ببینید.";
        setTimeout(closeModal, 1400);
      } else {
        feedback.className = "status err";
        feedback.textContent = dlRes.error || "خطا در شروع دانلود.";
      }
    };

    body.appendChild(el("div", "section-label", "01 // VIDEO — MP4 (WMP-SAFE H.264/AAC)"));
    const vGrid = el("div", "grid");
    for (const fmt of info.video_formats || []) {
      const btn = el("button", "item");
      const left = el("div");
      const titleText = fmt.fps >= 50 ? `${fmt.label}${fmt.fps}` : fmt.label;
      left.append(el("strong", "", titleText));
      const sub = [fmt.tier, fmt.hdr ? "HDR" : ""].filter(Boolean).join(" · ");
      if (sub) left.append(el("div", "meta", sub));
      btn.append(left, el("span", "meta", formatBytes(fmt.filesize_bytes)));
      btn.addEventListener("click", () => startDownload("video", fmt.id, "mp4"));
      vGrid.appendChild(btn);
    }
    body.appendChild(vGrid);

    body.appendChild(el("div", "section-label", "02 // AUDIO EXTRACT"));
    const aGrid = el("div", "grid");
    for (const fmt of info.audio_formats || []) {
      const btn = el("button", "item");
      btn.disabled = !fmt.available;
      const left = el("div");
      left.append(el("strong", "", fmt.ext.toUpperCase()));
      left.append(el("div", "meta", `${fmt.abr} kbps`));
      btn.append(left, el("span", "meta", formatBytes(fmt.filesize_bytes)));
      btn.addEventListener("click", () => startDownload("audio", fmt.id));
      aGrid.appendChild(btn);
    }
    body.appendChild(aGrid);
  }

  function injectButton() {
    if (isWatchPage()) {
      const container =
        document.querySelector("ytd-watch-metadata #actions #top-level-buttons-computed") ||
        document.querySelector("#actions-inner #top-level-buttons-computed") ||
        document.querySelector("#top-level-buttons-computed");
      if (!container || document.getElementById(BTN_ID)) return;

      const btn = document.createElement("button");
      btn.id = BTN_ID;
      btn.type = "button";
      btn.className = "pf-action-btn";
      btn.title = "دانلود سریع با PulseFetch HUD";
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
      if (!activeReel || activeReel.querySelector(`#${BTN_ID}-shorts`)) return;

      const btn = document.createElement("button");
      btn.id = `${BTN_ID}-shorts`;
      btn.type = "button";
      btn.className = "pf-shorts-btn";
      btn.title = "دانلود این Short با PulseFetch HUD";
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
    if ((isWatchPage() && !document.getElementById(BTN_ID)) || isShortsPage()) {
      scheduleInject();
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  scheduleInject();
})();
