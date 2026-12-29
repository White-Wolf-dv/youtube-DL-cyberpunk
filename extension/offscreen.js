/* Offscreen Document worker for PulseFetch v3.1 (100% browser-only).
 * Receives chunked non-DRM MSE video/audio buffers via background Port relay,
 * muxes/converts them locally using bundled offline single-thread ffmpeg.wasm,
 * and hands back a Blob URL for chrome.downloads saving.
 */
(() => {
  "use strict";

  const activeBlobUrls = new Map();
  const mseSessions = new Map();

  let ffmpegInstance = null;
  let ffmpegLoadingPromise = null;
  let activeJobId = null;
  let lastLogs = [];

  function emitProgress(jobId, payload) {
    chrome.runtime
      .sendMessage({
        type: "PF_OFFSCREEN_PROGRESS",
        jobId,
        ...payload,
      })
      .catch(() => {});
  }

  async function ensureFfmpeg(jobId) {
    if (ffmpegInstance && ffmpegInstance.loaded) return ffmpegInstance;
    if (ffmpegLoadingPromise) return ffmpegLoadingPromise;

    ffmpegLoadingPromise = (async () => {
      emitProgress(jobId, {
        status: "processing",
        stage_label: "در حال بارگذاری موتور داخلی ffmpeg.wasm...",
        percent: 10,
      });

      if (!self.FFmpegWASM || !self.FFmpegWASM.FFmpeg) {
        throw new Error("کتابخانه محلی ffmpeg.wasm بارگذاری نشد.");
      }

      const ff = new self.FFmpegWASM.FFmpeg();
      ff.on("log", ({ message }) => {
        if (!message) return;
        lastLogs.push(message);
        if (lastLogs.length > 20) lastLogs.shift();
      });
      ff.on("progress", ({ progress }) => {
        if (!activeJobId) return;
        const pct = Math.max(0, Math.min(99, Number(progress || 0) * 100));
        emitProgress(activeJobId, {
          status: "processing",
          percent: Math.round(pct * 10) / 10,
          stage_label: `در حال ترکیب/تبدیل با ffmpeg.wasm (${Math.round(pct)}%)...`,
        });
      });

      await ff.load({
        coreURL: chrome.runtime.getURL("vendor/ffmpeg/ffmpeg-core.js"),
        wasmURL: chrome.runtime.getURL("vendor/ffmpeg/ffmpeg-core.wasm"),
      });

      ffmpegInstance = ff;
      return ff;
    })().finally(() => {
      ffmpegLoadingPromise = null;
    });

    return ffmpegLoadingPromise;
  }

  function base64ToUint8(b64) {
    const bin = atob(b64);
    const len = bin.length;
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  }

  function concatChunks(chunks) {
    let total = 0;
    for (const c of chunks) total += c.byteLength;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.byteLength;
    }
    return out;
  }

  async function finalizeMseSession(session) {
    const { jobId, meta, videoChunks, audioChunks } = session;
    const format = meta.format || "video"; // "video" | "mp3-320" | "mp3-192" | "audio-direct"
    const vExt = meta.videoExt || "mp4";
    const aExt = meta.audioExt || "m4a";

    const vBytes = videoChunks.length ? concatChunks(videoChunks) : null;
    const aBytes = audioChunks.length ? concatChunks(audioChunks) : null;

    // Free chunk arrays promptly to minimize peak RAM.
    videoChunks.length = 0;
    audioChunks.length = 0;

    if (format === "audio-direct") {
      if (!aBytes || !aBytes.byteLength) throw new Error("داده صوتی دریافت نشد.");
      const mime = aExt === "webm" ? "audio/webm" : "audio/mp4";
      return { bytes: aBytes, ext: aExt, mime };
    }

    const ff = await ensureFfmpeg(jobId);
    activeJobId = jobId;

    if (format.startsWith("mp3-")) {
      if (!aBytes || !aBytes.byteLength) throw new Error("داده صوتی برای تبدیل به MP3 موجود نیست.");
      const bitrate = format.split("-")[1] || "192";
      const inAud = `mse_in_a_${jobId}.${aExt}`;
      const outAud = `mse_out_a_${jobId}.mp3`;
      emitProgress(jobId, {
        status: "processing",
        percent: 25,
        stage_label: `در حال تبدیل صوت بافرشده به MP3 (${bitrate} kbps)...`,
      });
      try {
        lastLogs = [];
        await ff.writeFile(inAud, aBytes);
        const ret = await ff.exec(["-fflags", "+genpts", "-err_detect", "ignore_err", "-i", inAud, "-vn", "-c:a", "libmp3lame", "-b:a", `${bitrate}k`, "-y", outAud]);
        if (ret !== 0) throw new Error(`تبدیل صوت به MP3 ناموفق بود: ${lastLogs.slice(-2).join(" | ")}`);
        const outBytes = await ff.readFile(outAud);
        return { bytes: outBytes, ext: "mp3", mime: "audio/mpeg" };
      } finally {
        activeJobId = null;
        try { await ff.deleteFile(inAud); } catch {}
        try { await ff.deleteFile(outAud); } catch {}
      }
    }

    // Video mux — guarantee Windows Media Player playback (H.264/yuv420p + AAC + faststart) for MP4!
    if (!vBytes || !vBytes.byteLength) throw new Error("داده تصویر دریافت نشد.");

    const inVid = `mse_in_v_${jobId}.${vExt}`;
    const inAud = `mse_in_a_${jobId}.${aExt}`;
    const outExt = meta.container || "mp4";
    const outVid = `mse_out_v_${jobId}.${outExt}`;

    const vMime = String(meta.videoMime || "").toLowerCase();
    const aMime = String(meta.audioMime || "").toLowerCase();
    const isH264 = meta.videoCodec === "H.264" || vMime.includes("avc1") || vMime.includes("h264");
    const isAac = meta.audioCodec === "AAC" || aMime.includes("mp4a") || aMime.includes("aac");
    const needWmpVideoTranscode = outExt === "mp4" && !isH264;
    const needWmpAudioTranscode = outExt === "mp4" && Boolean(aBytes && aBytes.byteLength) && !isAac;

    emitProgress(jobId, {
      status: "processing",
      percent: 20,
      stage_label:
        needWmpVideoTranscode
          ? "تبدیل VP9/AV1 به H.264 سازگار با Windows Media Player..."
          : needWmpAudioTranscode
            ? "تبدیل صدا به AAC سازگار با Windows Media Player..."
            : `در حال ترکیب بدون افت صدا و تصویر (${outExt.toUpperCase()})...`,
    });

    try {
      lastLogs = [];
      await ff.writeFile(inVid, vBytes);
      const args = ["-fflags", "+genpts", "-err_detect", "ignore_err", "-i", inVid];
      if (aBytes && aBytes.byteLength) {
        await ff.writeFile(inAud, aBytes);
        args.push("-fflags", "+genpts", "-err_detect", "ignore_err", "-i", inAud);
      }

      if (needWmpVideoTranscode) {
        args.push("-c:v", "libx264", "-preset", "ultrafast", "-crf", "23", "-pix_fmt", "yuv420p");
      } else {
        args.push("-c:v", "copy");
      }

      if (aBytes && aBytes.byteLength) {
        if (needWmpAudioTranscode) {
          args.push("-c:a", "aac", "-b:a", "128k");
        } else {
          args.push("-c:a", "copy");
        }
      }

      if (outExt === "mp4") args.push("-movflags", "+faststart");
      args.push("-y", outVid);

      let ret = await ff.exec(args);
      if (ret !== 0 && outExt === "mp4") {
        // Fallback: lossless MKV container if MP4 mux fails for any codec quirk.
        lastLogs = [];
        const fallbackOut = `mse_out_v_${jobId}.mkv`;
        const fbArgs = ["-fflags", "+genpts", "-err_detect", "ignore_err", "-i", inVid];
        if (aBytes && aBytes.byteLength) fbArgs.push("-fflags", "+genpts", "-err_detect", "ignore_err", "-i", inAud);
        fbArgs.push("-c", "copy", "-y", fallbackOut);
        ret = await ff.exec(fbArgs);
        if (ret !== 0) throw new Error(`ترکیب بافر ناموفق بود: ${lastLogs.slice(-2).join(" | ")}`);
        const outBytes = await ff.readFile(fallbackOut);
        try { await ff.deleteFile(fallbackOut); } catch {}
        return { bytes: outBytes, ext: "mkv", mime: "video/x-matroska" };
      }

      if (ret !== 0) throw new Error(`ترکیب بافر ناموفق بود: ${lastLogs.slice(-2).join(" | ")}`);
      const outBytes = await ff.readFile(outVid);
      const mime = outExt === "webm" ? "video/webm" : outExt === "mkv" ? "video/x-matroska" : "video/mp4";
      return { bytes: outBytes, ext: outExt, mime };
    } finally {
      activeJobId = null;
      try { await ff.deleteFile(inVid); } catch {}
      try { await ff.deleteFile(inAud); } catch {}
      try { await ff.deleteFile(outVid); } catch {}
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg.type !== "string") return false;

    if (msg.type === "PF_OFFSCREEN_PING") {
      sendResponse({ ok: true, loaded: Boolean(ffmpegInstance && ffmpegInstance.loaded) });
      return false;
    }

    if (msg.type === "PF_OFFSCREEN_REVOKE") {
      const url = activeBlobUrls.get(msg.jobId);
      if (url) {
        try { URL.revokeObjectURL(url); } catch {}
        activeBlobUrls.delete(msg.jobId);
      }
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === "PF_OFFSCREEN_MSE_INIT") {
      mseSessions.set(msg.jobId, {
        jobId: msg.jobId,
        meta: msg.meta || {},
        videoChunks: [],
        audioChunks: [],
        receivedBytes: 0,
        totalBytes: (msg.meta?.videoSize || 0) + (msg.meta?.audioSize || 0),
      });
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === "PF_OFFSCREEN_MSE_CHUNK") {
      const session = mseSessions.get(msg.jobId);
      if (!session) {
        sendResponse({ ok: false, error: "Session not found" });
        return false;
      }
      const bytes = base64ToUint8(msg.b64);
      if (msg.track === "video") session.videoChunks.push(bytes);
      else session.audioChunks.push(bytes);
      session.receivedBytes += bytes.byteLength;
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === "PF_OFFSCREEN_MSE_ABORT") {
      mseSessions.delete(msg.jobId);
      sendResponse({ ok: true });
      return false;
    }

    if (msg.type === "PF_OFFSCREEN_MSE_FINISH") {
      const session = mseSessions.get(msg.jobId);
      if (!session) {
        sendResponse({ ok: false, error: "نشست بافر پیدا نشد." });
        return false;
      }
      mseSessions.delete(msg.jobId);

      (async () => {
        try {
          const result = await finalizeMseSession(session);
          const blob = new Blob([result.bytes], { type: result.mime });
          const blobUrl = URL.createObjectURL(blob);
          activeBlobUrls.set(session.jobId, blobUrl);
          sendResponse({
            ok: true,
            blobUrl,
            ext: result.ext,
            sizeBytes: result.bytes.byteLength,
          });
        } catch (err) {
          sendResponse({
            ok: false,
            error: err && err.message ? err.message : String(err),
          });
        }
      })();

      return true;
    }

    return false;
  });
})();
