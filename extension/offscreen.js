/* Offscreen Document worker for PulseFetch v3.0 (100% browser-only).
 * Handles:
 *  - Chunked Range fetching of googlevideo.com streams (faster & cancellable)
 *  - Local ffmpeg.wasm (single-thread, offline) stream-copy muxing & audio conversion
 *  - Safe Blob URL creation & revocation after chrome.downloads finishes
 */
(() => {
  "use strict";

  const CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB chunks to avoid single-request throttling
  const activeControllers = new Map();
  const activeBlobUrls = new Map();

  let ffmpegInstance = null;
  let ffmpegLoadingPromise = null;
  let activeJobId = null;

  function emitProgress(jobId, payload) {
    chrome.runtime.sendMessage({
      type: "PF_OFFSCREEN_PROGRESS",
      jobId,
      ...payload,
    }).catch(() => {});
  }

  async function ensureFfmpeg(jobId) {
    if (ffmpegInstance && ffmpegInstance.loaded) return ffmpegInstance;
    if (ffmpegLoadingPromise) return ffmpegLoadingPromise;

    ffmpegLoadingPromise = (async () => {
      emitProgress(jobId, {
        status: "processing",
        stage_label: "در حال بارگذاری موتور داخلی ffmpeg.wasm...",
        percent: 5,
      });

      if (!self.FFmpegWASM || !self.FFmpegWASM.FFmpeg) {
        throw new Error("کتابخانه محلی ffmpeg.wasm بارگذاری نشد.");
      }

      const ff = new self.FFmpegWASM.FFmpeg();
      ff.on("progress", ({ progress }) => {
        if (!activeJobId) return;
        const pct = Math.max(0, Math.min(99, Number(progress || 0) * 100));
        emitProgress(activeJobId, {
          status: "processing",
          percent: Math.round(pct * 10) / 10,
          stage_label: `در حال پردازش با ffmpeg.wasm (${Math.round(pct)}%)...`,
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

  async function fetchStreamChunked(url, knownTotal, controller, onBytes) {
    // First try chunked Range requests if total size is known (YouTube throttles full GETs).
    if (knownTotal && knownTotal > CHUNK_SIZE) {
      const parts = [];
      let received = 0;
      const startTime = performance.now();

      while (received < knownTotal) {
        if (controller.signal.aborted) {
          throw new DOMException("Cancelled", "AbortError");
        }
        const end = Math.min(knownTotal - 1, received + CHUNK_SIZE - 1);
        const resp = await fetch(url, {
          headers: { Range: `bytes=${received}-${end}` },
          signal: controller.signal,
        });

        if (!resp.ok && resp.status !== 206) {
          // Fall back to direct full fetch if server rejected Range.
          break;
        }

        const chunk = new Uint8Array(await resp.arrayBuffer());
        if (chunk.byteLength === 0) break;
        parts.push(chunk);
        received += chunk.byteLength;

        const elapsedSec = Math.max(0.1, (performance.now() - startTime) / 1000);
        onBytes(received, knownTotal, received / elapsedSec);

        if (resp.status === 200) {
          // Server sent the entire body in one response.
          break;
        }
      }

      if (received >= knownTotal * 0.99 && parts.length > 0) {
        const merged = new Uint8Array(received);
        let offset = 0;
        for (const p of parts) {
          merged.set(p, offset);
          offset += p.byteLength;
        }
        return merged;
      }
    }

    // Standard streaming fetch fallback.
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) {
      throw new Error(`خطا در دریافت جریان از یوتیوب (HTTP ${resp.status})`);
    }
    const headerLen = Number(resp.headers.get("content-length")) || knownTotal || 0;
    if (!resp.body) {
      const buf = new Uint8Array(await resp.arrayBuffer());
      onBytes(buf.byteLength, buf.byteLength, 0);
      return buf;
    }

    const reader = resp.body.getReader();
    const chunks = [];
    let received = 0;
    const startTime = performance.now();
    let lastEmit = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      const now = performance.now();
      if (now - lastEmit > 250) {
        lastEmit = now;
        const elapsedSec = Math.max(0.1, (now - startTime) / 1000);
        onBytes(received, headerLen || received, received / elapsedSec);
      }
    }

    const merged = new Uint8Array(received);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    return merged;
  }

  async function runMuxVideoJob(job, controller) {
    const vKnown = Number(job.video_bytes) || 0;
    const aKnown = Number(job.audio_bytes) || 0;
    const totalExpected = vKnown + aKnown;

    let vDone = 0;
    let aDone = 0;
    const reportDl = (speed) => {
      const done = vDone + aDone;
      const pct = totalExpected > 0 ? Math.min(92, (done / totalExpected) * 92) : 0;
      const eta = speed > 0 && totalExpected > done ? Math.ceil((totalExpected - done) / speed) : null;
      emitProgress(job.id, {
        status: "downloading",
        downloaded_bytes: done,
        total_bytes: totalExpected || null,
        percent: Math.round(pct * 10) / 10,
        speed_bps: speed,
        eta_seconds: eta,
        stage_label: "در حال دانلود تصویر و صدا در کروم...",
      });
    };

    const [videoData, audioData] = await Promise.all([
      fetchStreamChunked(job.video_url, vKnown, controller, (d, _t, spd) => {
        vDone = d;
        reportDl(spd);
      }),
      fetchStreamChunked(job.audio_url, aKnown, controller, (d, _t, spd) => {
        aDone = d;
        reportDl(spd);
      }),
    ]);

    if (controller.signal.aborted) throw new DOMException("Cancelled", "AbortError");

    const ff = await ensureFfmpeg(job.id);
    activeJobId = job.id;

    const vIn = `in_v_${job.id}.${job.video_ext || "mp4"}`;
    const aIn = `in_a_${job.id}.${job.audio_ext || "m4a"}`;
    let outExt = job.container || "mp4";

    // MP4 muxing with -c copy fails cleanly for VP9/Opus combos; switch to MKV/WebM safely.
    if (outExt === "mp4" && job.video_ext === "webm" && job.audio_ext === "webm") {
      outExt = "mkv";
    }
    const outName = `out_${job.id}.${outExt}`;

    emitProgress(job.id, {
      status: "processing",
      percent: 93,
      speed_bps: null,
      eta_seconds: null,
      stage_label: `در حال ترکیب صدا و تصویر (${outExt.toUpperCase()})...`,
    });

    try {
      await ff.writeFile(vIn, videoData);
      await ff.writeFile(aIn, audioData);

      const args = ["-i", vIn, "-i", aIn, "-c", "copy"];
      if (outExt === "mp4") args.push("-movflags", "+faststart");
      args.push("-y", outName);

      let ret = await ff.exec(args);
      if (ret !== 0 && outExt === "mp4") {
        // Fallback: retry into MKV container with lossless stream-copy.
        outExt = "mkv";
        const fallbackOut = `out_${job.id}.mkv`;
        ret = await ff.exec(["-i", vIn, "-i", aIn, "-c", "copy", "-y", fallbackOut]);
        if (ret !== 0) {
          throw new Error("ترکیب صدا و تصویر با ffmpeg.wasm ناموفق بود.");
        }
        const outBytes = await ff.readFile(fallbackOut);
        try { await ff.deleteFile(fallbackOut); } catch {}
        return { bytes: outBytes, ext: outExt, mime: "video/x-matroska" };
      }

      if (ret !== 0) {
        throw new Error("ترکیب صدا و تصویر با ffmpeg.wasm ناموفق بود.");
      }

      const outBytes = await ff.readFile(outName);
      const mime = outExt === "webm" ? "video/webm" : outExt === "mkv" ? "video/x-matroska" : "video/mp4";
      return { bytes: outBytes, ext: outExt, mime };
    } finally {
      activeJobId = null;
      try { await ff.deleteFile(vIn); } catch {}
      try { await ff.deleteFile(aIn); } catch {}
      try { await ff.deleteFile(outName); } catch {}
    }
  }

  async function runAudioConvertJob(job, controller) {
    const aKnown = Number(job.audio_bytes) || 0;
    const audioData = await fetchStreamChunked(job.audio_url, aKnown, controller, (d, t, spd) => {
      const pct = t > 0 ? Math.min(60, (d / t) * 60) : 0;
      const eta = spd > 0 && t > d ? Math.ceil((t - d) / spd) : null;
      emitProgress(job.id, {
        status: "downloading",
        downloaded_bytes: d,
        total_bytes: t || null,
        percent: Math.round(pct * 10) / 10,
        speed_bps: spd,
        eta_seconds: eta,
        stage_label: "در حال دانلود جریان صوتی در کروم...",
      });
    });

    if (controller.signal.aborted) throw new DOMException("Cancelled", "AbortError");

    const ff = await ensureFfmpeg(job.id);
    activeJobId = job.id;

    const inFile = `in_aud_${job.id}.${job.source_ext || "webm"}`;
    const formatId = String(job.format_id || "mp3-192");
    let ext = "mp3";
    let mime = "audio/mpeg";
    let ffArgs = ["-i", inFile, "-vn"];

    if (formatId.startsWith("mp3-")) {
      const bitrate = formatId.split("-")[1] || "192";
      ext = "mp3";
      mime = "audio/mpeg";
      ffArgs.push("-c:a", "libmp3lame", "-b:a", `${bitrate}k`);
    } else if (formatId === "flac") {
      ext = "flac";
      mime = "audio/flac";
      ffArgs.push("-c:a", "flac");
    } else if (formatId === "wav") {
      ext = "wav";
      mime = "audio/wav";
      ffArgs.push("-c:a", "pcm_s16le");
    } else {
      ext = "m4a";
      mime = "audio/mp4";
      ffArgs.push("-c:a", "aac", "-b:a", "192k");
    }

    const outFile = `out_aud_${job.id}.${ext}`;
    ffArgs.push("-y", outFile);

    emitProgress(job.id, {
      status: "processing",
      percent: 62,
      speed_bps: null,
      eta_seconds: null,
      stage_label: `در حال تبدیل صوت به ${ext.toUpperCase()}...`,
    });

    try {
      await ff.writeFile(inFile, audioData);
      const ret = await ff.exec(ffArgs);
      if (ret !== 0) {
        throw new Error(`تبدیل صوت به ${ext.toUpperCase()} ناموفق بود.`);
      }
      const outBytes = await ff.readFile(outFile);
      return { bytes: outBytes, ext, mime };
    } finally {
      activeJobId = null;
      try { await ff.deleteFile(inFile); } catch {}
      try { await ff.deleteFile(outFile); } catch {}
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg.type !== "string") return false;

    if (msg.type === "PF_OFFSCREEN_PING") {
      sendResponse({ ok: true, loaded: Boolean(ffmpegInstance && ffmpegInstance.loaded) });
      return false;
    }

    if (msg.type === "PF_OFFSCREEN_CANCEL") {
      const ctrl = activeControllers.get(msg.jobId);
      if (ctrl) {
        ctrl.abort();
        activeControllers.delete(msg.jobId);
      }
      sendResponse({ ok: true });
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

    if (msg.type === "PF_OFFSCREEN_PROCESS") {
      const job = msg.job;
      const controller = new AbortController();
      activeControllers.set(job.id, controller);

      (async () => {
        try {
          const result = job.mode === "video"
            ? await runMuxVideoJob(job, controller)
            : await runAudioConvertJob(job, controller);

          const blob = new Blob([result.bytes], { type: result.mime });
          const blobUrl = URL.createObjectURL(blob);
          activeBlobUrls.set(job.id, blobUrl);

          sendResponse({
            ok: true,
            blobUrl,
            ext: result.ext,
            sizeBytes: result.bytes.byteLength,
          });
        } catch (err) {
          const cancelled = err && err.name === "AbortError";
          sendResponse({
            ok: false,
            cancelled,
            error: cancelled ? "لغو شد" : (err && err.message ? err.message : String(err)),
          });
        } finally {
          activeControllers.delete(job.id);
        }
      })();

      return true;
    }

    return false;
  });
})();
