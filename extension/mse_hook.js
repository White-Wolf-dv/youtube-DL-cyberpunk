/* PulseFetch v3.1 — Passive non-DRM MSE / SourceBuffer capture hook (MAIN world).
 * Captures unencrypted video/audio chunks already fetched by YouTube's own player,
 * with zero network modification, zero PO-token forging, and strict DRM refusal.
 */
(() => {
  "use strict";

  if (window.__PF_MSE_HOOK_INSTALLED__) return;
  window.__PF_MSE_HOOK_INSTALLED__ = true;

  const MAX_VIDEO_BYTES = 350 * 1024 * 1024; // 350 MB safety cap per tab
  const MAX_AUDIO_BYTES = 80 * 1024 * 1024;  // 80 MB safety cap per tab
  const EXPORT_CHUNK_BYTES = 1024 * 1024;    // 1 MB slices over chrome.runtime Port

  const state = {
    videoId: null,
    drmBlocked: false,
    qualityResets: 0,
    video: {
      mime: "",
      ext: "mp4",
      initSegment: null,
      chunks: [],
      hashes: new Set(),
      bytes: 0,
      capped: false,
    },
    audio: {
      mime: "",
      ext: "m4a",
      initSegment: null,
      chunks: [],
      hashes: new Set(),
      bytes: 0,
      capped: false,
    },
    autoBuffering: false,
    autoBufferTimer: null,
    savedPlayerState: null,
    autoBufferExportFormat: null,
    autoBufferContainer: "mp4",
  };

  function currentVideoId() {
    try {
      const p = location.pathname;
      if (p === "/watch") return new URLSearchParams(location.search).get("v") || null;
      const m = p.match(/^\/(shorts|live|embed)\/([A-Za-z0-9_-]{11})/);
      return m ? m[2] : null;
    } catch {
      return null;
    }
  }

  function resetTrack(track) {
    track.mime = "";
    track.initSegment = null;
    track.chunks = [];
    track.hashes.clear();
    track.bytes = 0;
    track.capped = false;
  }

  function ensureVideoContext() {
    const vid = currentVideoId();
    if (vid !== state.videoId) {
      stopAutoBuffer(false);
      state.videoId = vid;
      state.drmBlocked = false;
      state.qualityResets = 0;
      resetTrack(state.video);
      resetTrack(state.audio);
      state.video.ext = "mp4";
      state.audio.ext = "m4a";
    }
  }

  const mseStats = {
    sourceBuffers: 0,
    totalAppends: 0,
    skippedNoMeta: 0,
    skippedNoInit: 0,
    videoChunks: 0,
    audioChunks: 0,
    lastMime: "",
    lastError: "",
  };

  function toUint8(data) {
    if (!data) return null;
    if (data instanceof Uint8Array) return data.slice();
    if (data instanceof ArrayBuffer) return new Uint8Array(data.slice(0));
    if (ArrayBuffer.isView(data)) {
      return new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
    }
    return null;
  }

  function isMp4Ftyp(u8) {
    return u8.byteLength >= 8 && u8[4] === 0x66 && u8[5] === 0x74 && u8[6] === 0x79 && u8[7] === 0x70;
  }

  function isMp4Moov(u8) {
    return u8.byteLength >= 8 && u8[4] === 0x6d && u8[5] === 0x6f && u8[6] === 0x6f && u8[7] === 0x76;
  }

  function isMp4Init(u8) {
    return isMp4Ftyp(u8) || isMp4Moov(u8);
  }

  function isWebmInit(u8) {
    return u8.byteLength >= 4 && u8[0] === 0x1a && u8[1] === 0x45 && u8[2] === 0xdf && u8[3] === 0xa3;
  }

  function isInitSegment(u8, ext) {
    return ext === "webm" ? isWebmInit(u8) : isMp4Init(u8);
  }

  // Fast FNV-1a fingerprint over length + head/mid/tail samples to avoid duplicating re-appended segments.
  function fingerprint(u8) {
    let h = 0x811c9dc5;
    const len = u8.byteLength;
    const mix = (val) => {
      h ^= val;
      h = Math.imul(h, 0x01000193) >>> 0;
    };
    mix(len & 0xff);
    mix((len >>> 8) & 0xff);
    mix((len >>> 16) & 0xff);

    const sampleRange = (start, count) => {
      const end = Math.min(len, start + count);
      for (let i = start; i < end; i += 1) mix(u8[i]);
    };
    sampleRange(0, 96);
    if (len > 256) sampleRange(Math.floor(len / 2) - 48, 96);
    if (len > 128) sampleRange(len - 96, 96);
    return `${len}:${h.toString(16)}`;
  }

  function detectDrmOnVideo() {
    const v = document.querySelector("video.html5-main-video") || document.querySelector("video");
    if (v && v.mediaKeys) {
      state.drmBlocked = true;
    }
    return v;
  }

  function bindDrmListener() {
    document.addEventListener(
      "encrypted",
      () => {
        state.drmBlocked = true;
        resetTrack(state.video);
        resetTrack(state.audio);
      },
      true
    );
  }
  bindDrmListener();

  function extFromMime(mime, kind) {
    const lower = String(mime || "").toLowerCase();
    if (lower.includes("webm")) return "webm";
    return kind === "audio" ? "m4a" : "mp4";
  }

  // Wrap MediaSource.addSourceBuffer and SourceBuffer.appendBuffer.
  const sbMeta = new WeakMap();
  const PREFER_H264_KEY = "pf_wmp_prefer_h264";

  function isPreferH264() {
    try {
      const val = localStorage.getItem(PREFER_H264_KEY);
      // Default ON so YouTube streams native H.264 + AAC (instant WMP-safe MP4 without slow re-encode!).
      return val !== "0";
    } catch {
      return true;
    }
  }

  function setPreferH264(enabled) {
    try {
      localStorage.setItem(PREFER_H264_KEY, enabled ? "1" : "0");
    } catch {}
  }

  function codecNameFromMime(mime) {
    const lower = String(mime || "").toLowerCase();
    if (lower.includes("avc1") || lower.includes("h264")) return "H.264";
    if (lower.includes("vp09") || lower.includes("vp9") || lower.includes("vp8")) return "VP9";
    if (lower.includes("av01")) return "AV1";
    if (lower.includes("mp4a") || lower.includes("aac")) return "AAC";
    if (lower.includes("opus")) return "OPUS";
    return "";
  }

  // Ask YouTube's player to prefer native H.264/AAC when WMP-SAFE mode is enabled (zero slow re-encode!).
  function hookIsTypeSupported(MsCtor) {
    if (!MsCtor || typeof MsCtor.isTypeSupported !== "function") return;
    const orig = MsCtor.isTypeSupported.bind(MsCtor);
    MsCtor.isTypeSupported = function (mimeType) {
      if (isPreferH264()) {
        const lower = String(mimeType || "").toLowerCase();
        if (lower.startsWith("video/") && (lower.includes("vp09") || lower.includes("vp9") || lower.includes("vp8") || lower.includes("av01"))) {
          return false;
        }
        if (lower.startsWith("audio/") && lower.includes("opus")) {
          return false;
        }
      }
      return orig(mimeType);
    };
  }

  hookIsTypeSupported(typeof MediaSource !== "undefined" ? MediaSource : null);
  hookIsTypeSupported(typeof ManagedMediaSource !== "undefined" ? ManagedMediaSource : null);

  function hookMediaSourceProto(MsCtor) {
    if (!MsCtor || !MsCtor.prototype || !MsCtor.prototype.addSourceBuffer) return;
    const origAdd = MsCtor.prototype.addSourceBuffer;
    MsCtor.prototype.addSourceBuffer = function (mimeType) {
      const sb = origAdd.call(this, mimeType);
      try {
        const lower = String(mimeType || "").toLowerCase();
        mseStats.sourceBuffers += 1;
        mseStats.lastMime = String(mimeType || "");
        if (lower.startsWith("video/")) {
          sbMeta.set(sb, { kind: "video", mime: String(mimeType), ext: extFromMime(mimeType, "video") });
        } else if (lower.startsWith("audio/")) {
          sbMeta.set(sb, { kind: "audio", mime: String(mimeType), ext: extFromMime(mimeType, "audio") });
        }
      } catch (err) {
        mseStats.lastError = String(err && err.message ? err.message : err);
      }
      return sb;
    };
  }

  hookMediaSourceProto(typeof MediaSource !== "undefined" ? MediaSource : null);
  hookMediaSourceProto(typeof ManagedMediaSource !== "undefined" ? ManagedMediaSource : null);

  if (typeof SourceBuffer !== "undefined" && SourceBuffer.prototype.appendBuffer) {
    const origAppend = SourceBuffer.prototype.appendBuffer;
    SourceBuffer.prototype.appendBuffer = function (data) {
      try {
        ensureVideoContext();
        mseStats.totalAppends += 1;
        const meta = sbMeta.get(this);
        if (!meta) {
          mseStats.skippedNoMeta += 1;
        } else if (state.videoId && !state.drmBlocked) {
          const videoEl = detectDrmOnVideo();
          if (!state.drmBlocked && !(videoEl && videoEl.mediaKeys)) {
            const u8 = toUint8(data);
            if (u8 && u8.byteLength > 0) {
              const track = meta.kind === "video" ? state.video : state.audio;
              const maxBytes = meta.kind === "video" ? MAX_VIDEO_BYTES : MAX_AUDIO_BYTES;
              const looksInit = isInitSegment(u8, meta.ext);

              if (looksInit) {
                const initFp = fingerprint(u8);
                const prevFp = track.initSegment ? fingerprint(track.initSegment) : null;
                if (meta.ext !== "webm" && isMp4Moov(u8) && track.initSegment && isMp4Ftyp(track.initSegment) && track.chunks.length === 0) {
                  // Handle split ftyp + moov initialization without discarding ftyp!
                  const combined = new Uint8Array(track.initSegment.byteLength + u8.byteLength);
                  combined.set(track.initSegment, 0);
                  combined.set(u8, track.initSegment.byteLength);
                  track.initSegment = combined;
                  track.bytes += u8.byteLength;
                } else if (prevFp && prevFp !== initFp && track.chunks.length > 0) {
                  // Quality/codec changed mid-video — restart track cleanly so output won't corrupt.
                  track.chunks = [];
                  track.hashes.clear();
                  track.bytes = u8.byteLength;
                  track.capped = false;
                  track.initSegment = u8;
                  state.qualityResets += 1;
                } else {
                  if (!prevFp) track.bytes += u8.byteLength;
                  track.initSegment = u8;
                }
                track.mime = meta.mime;
                track.ext = meta.ext;
              } else if (!track.initSegment) {
                mseStats.skippedNoInit += 1;
              } else if (!track.capped) {
                if (track.bytes + u8.byteLength > maxBytes) {
                  track.capped = true;
                } else {
                  const fp = fingerprint(u8);
                  if (!track.hashes.has(fp)) {
                    track.hashes.add(fp);
                    track.chunks.push(u8);
                    track.bytes += u8.byteLength;
                    if (meta.kind === "video") mseStats.videoChunks += 1;
                    else mseStats.audioChunks += 1;
                  }
                }
              }
            }
          }
        }
      } catch (err) {
        mseStats.lastError = String(err && err.message ? err.message : err);
      }
      return origAppend.call(this, data);
    };
  }

  function getBufferedInfo() {
    const v = document.querySelector("video.html5-main-video") || document.querySelector("video");
    if (!v || !Number.isFinite(v.duration) || v.duration <= 0) {
      return {
        duration: 0,
        bufferedSeconds: 0,
        bufferedPct: 0,
        width: v ? v.videoWidth || 0 : 0,
        height: v ? v.videoHeight || 0 : 0,
      };
    }
    let total = 0;
    const b = v.buffered;
    for (let i = 0; i < b.length; i += 1) {
      total += Math.max(0, b.end(i) - b.start(i));
    }
    return {
      duration: v.duration,
      bufferedSeconds: Math.min(v.duration, total),
      bufferedPct: Math.min(100, (total / v.duration) * 100),
      width: v.videoWidth || 0,
      height: v.videoHeight || 0,
    };
  }

  function getTitle() {
    const mp = document.getElementById("movie_player");
    try {
      if (mp && typeof mp.getVideoData === "function") {
        const d = mp.getVideoData();
        if (d && d.title) return d.title;
      }
    } catch {}
    return document.title.replace(/\s*-\s*YouTube$/i, "").trim() || "YouTube Video";
  }

  function getStatus() {
    ensureVideoContext();
    detectDrmOnVideo();
    const buf = getBufferedInfo();
    const rawH = buf.height;
    const rawW = buf.width;
    const normRes = rawW > 0 && rawH > rawW ? rawW : rawH;
    return {
      videoId: state.videoId,
      title: getTitle(),
      drmBlocked: state.drmBlocked,
      autoBuffering: state.autoBuffering,
      qualityResets: state.qualityResets,
      resolutionLabel: normRes > 0 ? `${normRes}p` : "",
      duration: buf.duration,
      bufferedPct: Math.round(buf.bufferedPct * 10) / 10,
      bufferedSeconds: Math.round(buf.bufferedSeconds),
      videoBytes: state.video.bytes,
      videoExt: state.video.ext,
      videoMime: state.video.mime,
      videoReady: Boolean(state.video.initSegment && state.video.chunks.length > 0),
      videoCapped: state.video.capped,
      audioBytes: state.audio.bytes,
      audioExt: state.audio.ext,
      audioMime: state.audio.mime,
      audioReady: Boolean(state.audio.initSegment && state.audio.chunks.length > 0),
      audioCapped: state.audio.capped,
      videoCodec: codecNameFromMime(state.video.mime),
      audioCodec: codecNameFromMime(state.audio.mime),
      preferH264: isPreferH264(),
      wmpNative:
        codecNameFromMime(state.video.mime) === "H.264" &&
        (!state.audio.mime || codecNameFromMime(state.audio.mime) === "AAC"),
      diag: { ...mseStats },
    };
  }

  function mergeTrackBytes(track) {
    if (!track.initSegment) return null;
    let total = track.initSegment.byteLength;
    for (const c of track.chunks) total += c.byteLength;
    const out = new Uint8Array(total);
    out.set(track.initSegment, 0);
    let offset = track.initSegment.byteLength;
    for (const c of track.chunks) {
      out.set(c, offset);
      offset += c.byteLength;
    }
    return out;
  }

  function uint8ToBase64(u8) {
    let bin = "";
    const step = 0x8000;
    for (let i = 0; i < u8.length; i += step) {
      bin += String.fromCharCode.apply(null, u8.subarray(i, i + step));
    }
    return btoa(bin);
  }

  function exportCaptured(reqId, format = "video", container = "mp4") {
    ensureVideoContext();
    if (state.drmBlocked) {
      window.postMessage({ type: "PF_MSE_EXPORT_ERROR", reqId, error: "این ویدیو دارای محافظت DRM است و ضبط نمی‌شود." }, "*");
      return;
    }
    const wantVideo = format === "video";
    const vBytes = wantVideo ? mergeTrackBytes(state.video) : null;
    const aBytes = mergeTrackBytes(state.audio);

    if (wantVideo && !vBytes) {
      window.postMessage({ type: "PF_MSE_EXPORT_ERROR", reqId, error: "هنوز بافر تصویر ذخیره نشده است. چند ثانیه ویدیو را پخش کنید یا تکمیل خودکار را بزنید." }, "*");
      return;
    }
    if (!wantVideo && !aBytes) {
      window.postMessage({ type: "PF_MSE_EXPORT_ERROR", reqId, error: "هنوز بافر صدا ذخیره نشده است. چند ثانیه ویدیو را پخش کنید یا تکمیل خودکار را بزنید." }, "*");
      return;
    }

    const status = getStatus();
    window.postMessage(
      {
        type: "PF_MSE_EXPORT_START",
        reqId,
        meta: {
          videoId: state.videoId,
          title: status.title,
          format,
          container,
          resolutionLabel: status.resolutionLabel || "HD",
          videoExt: state.video.ext,
          audioExt: state.audio.ext,
          videoMime: state.video.mime,
          audioMime: state.audio.mime,
          videoCodec: status.videoCodec,
          audioCodec: status.audioCodec,
          hasVideo: Boolean(vBytes),
          hasAudio: Boolean(aBytes),
          videoSize: vBytes ? vBytes.byteLength : 0,
          audioSize: aBytes ? aBytes.byteLength : 0,
        },
      },
      "*"
    );

    const streamTrack = (trackName, bytes, done) => {
      if (!bytes) {
        done();
        return;
      }
      let offset = 0;
      const sendNext = () => {
        if (offset >= bytes.byteLength) {
          done();
          return;
        }
        const slice = bytes.subarray(offset, Math.min(bytes.byteLength, offset + EXPORT_CHUNK_BYTES));
        offset += slice.byteLength;
        window.postMessage(
          {
            type: "PF_MSE_EXPORT_CHUNK",
            reqId,
            track: trackName,
            b64: uint8ToBase64(slice),
          },
          "*"
        );
        setTimeout(sendNext, 0);
      };
      sendNext();
    };

    streamTrack("video", vBytes, () => {
      streamTrack("audio", aBytes, () => {
        window.postMessage({ type: "PF_MSE_EXPORT_END", reqId }, "*");
      });
    });
  }

  function findNextUnbufferedTime(video) {
    const dur = video.duration;
    if (!Number.isFinite(dur) || dur <= 0) return null;
    const b = video.buffered;
    if (b.length === 0) return 0;

    // Build sorted ranges and find the first uncovered gap.
    const ranges = [];
    for (let i = 0; i < b.length; i += 1) ranges.push([b.start(i), b.end(i)]);
    ranges.sort((a, b2) => a[0] - b2[0]);

    if (ranges[0][0] > 1.5) return 0;
    let coveredEnd = ranges[0][1];
    for (let i = 1; i < ranges.length; i += 1) {
      if (ranges[i][0] > coveredEnd + 1.5) return coveredEnd;
      if (ranges[i][1] > coveredEnd) coveredEnd = ranges[i][1];
    }
    return coveredEnd < dur - 2.0 ? coveredEnd : null;
  }

  function stopAutoBuffer(restorePlayer = true) {
    if (state.autoBufferTimer) {
      clearInterval(state.autoBufferTimer);
      state.autoBufferTimer = null;
    }
    const wasRunning = state.autoBuffering;
    state.autoBuffering = false;
    if (restorePlayer && wasRunning && state.savedPlayerState) {
      const v = document.querySelector("video.html5-main-video") || document.querySelector("video");
      if (v) {
        try {
          v.muted = state.savedPlayerState.muted;
          v.playbackRate = state.savedPlayerState.playbackRate;
          v.currentTime = state.savedPlayerState.currentTime;
          if (state.savedPlayerState.paused) v.pause();
        } catch {}
      }
      state.savedPlayerState = null;
    }
  }

  function startAutoBuffer(reqId, format = "video", container = "mp4") {
    ensureVideoContext();
    if (state.drmBlocked) {
      window.postMessage({ type: "PF_MSE_EXPORT_ERROR", reqId, error: "این ویدیو دارای محافظت DRM است." }, "*");
      return;
    }
    const v = document.querySelector("video.html5-main-video") || document.querySelector("video");
    if (!v || !Number.isFinite(v.duration) || v.duration <= 0) {
      window.postMessage({ type: "PF_MSE_EXPORT_ERROR", reqId, error: "پخش‌کننده ویدیو آماده نیست." }, "*");
      return;
    }

    stopAutoBuffer(false);
    state.autoBuffering = true;
    state.autoBufferExportFormat = format;
    state.autoBufferContainer = container;
    state.savedPlayerState = {
      muted: v.muted,
      playbackRate: v.playbackRate,
      currentTime: v.currentTime,
      paused: v.paused,
    };

    try {
      v.muted = true;
      v.playbackRate = 4;
      const firstGap = findNextUnbufferedTime(v);
      if (firstGap !== null) v.currentTime = firstGap;
      v.play().catch(() => {});
    } catch {}

    let lastGap = -1;
    let stuckTicks = 0;

    state.autoBufferTimer = setInterval(() => {
      if (!state.autoBuffering) return;
      ensureVideoContext();
      if (state.drmBlocked) {
        stopAutoBuffer(true);
        window.postMessage({ type: "PF_MSE_EXPORT_ERROR", reqId, error: "DRM شناسایی شد." }, "*");
        return;
      }
      if (state.video.capped || state.audio.capped) {
        stopAutoBuffer(true);
        exportCaptured(reqId, state.autoBufferExportFormat, state.autoBufferContainer);
        return;
      }
      const nextGap = findNextUnbufferedTime(v);
      if (nextGap === null) {
        stopAutoBuffer(true);
        exportCaptured(reqId, state.autoBufferExportFormat, state.autoBufferContainer);
        return;
      }
      if (Math.abs(nextGap - lastGap) < 0.5) {
        stuckTicks += 1;
        if (stuckTicks > 25) {
          // Give up gracefully after ~15s stuck and save whatever was buffered.
          stopAutoBuffer(true);
          exportCaptured(reqId, state.autoBufferExportFormat, state.autoBufferContainer);
          return;
        }
      } else {
        stuckTicks = 0;
        lastGap = nextGap;
      }
      // Step playhead gently onto the unbuffered boundary if far behind it.
      if (Math.abs(v.currentTime - nextGap) > 4) {
        try {
          v.currentTime = nextGap;
          v.play().catch(() => {});
        } catch {}
      }
    }, 600);
  }

  // Listen for commands from content.js (isolated world).
  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || typeof event.data.type !== "string") return;
    const msg = event.data;

    if (msg.type === "PF_MSE_GET_STATUS") {
      window.postMessage({ type: "PF_MSE_STATUS", reqId: msg.reqId, status: getStatus() }, "*");
    } else if (msg.type === "PF_MSE_EXPORT") {
      exportCaptured(msg.reqId, msg.format || "video", msg.container || "mp4");
    } else if (msg.type === "PF_MSE_AUTO_BUFFER_START") {
      startAutoBuffer(msg.reqId, msg.format || "video", msg.container || "mp4");
    } else if (msg.type === "PF_MSE_AUTO_BUFFER_STOP") {
      stopAutoBuffer(true);
      window.postMessage({ type: "PF_MSE_STATUS", reqId: msg.reqId, status: getStatus() }, "*");
    } else if (msg.type === "PF_MSE_RESET") {
      stopAutoBuffer(true);
      resetTrack(state.video);
      resetTrack(state.audio);
      state.qualityResets = 0;
      window.postMessage({ type: "PF_MSE_STATUS", reqId: msg.reqId, status: getStatus() }, "*");
    } else if (msg.type === "PF_MSE_SET_PREFER_H264") {
      setPreferH264(Boolean(msg.enabled));
      window.postMessage({ type: "PF_MSE_STATUS", reqId: msg.reqId, status: getStatus() }, "*");
    }
  });
})();
