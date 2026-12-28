// Pure-JS YouTube public non-DRM stream inspector for Chrome MV3.
// Runs 100% inside the browser — no Python, no .exe, no external backend.

export const ALLOWED_YT_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
]);

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const FORBIDDEN_FILENAME_RE = /[<>:"/\\|?*\x00-\x1f]/g;

export const AUDIO_PRESETS = [
  { id: "m4a", label: "M4A · AAC (مستقیم)", ext: "m4a", abr: 128, badge: "سریع‌ترین · بدون تبدیل", needsFfmpeg: false },
  { id: "webm-opus", label: "OPUS · WebM (مستقیم)", ext: "webm", abr: 160, badge: "اصل یوتیوب · مستقیم", needsFfmpeg: false },
  { id: "mp3-320", label: "MP3 · 320 kbps", ext: "mp3", abr: 320, badge: "بالاترین سازگاری", needsFfmpeg: true },
  { id: "mp3-192", label: "MP3 · 192 kbps", ext: "mp3", abr: 192, badge: "متعادل", needsFfmpeg: true },
  { id: "mp3-128", label: "MP3 · 128 kbps", ext: "mp3", abr: 128, badge: "کم‌حجم", needsFfmpeg: true },
  { id: "flac", label: "FLAC · بدون افت", ext: "flac", abr: 900, badge: "آرشیو", needsFfmpeg: true },
  { id: "wav", label: "WAV · PCM", ext: "wav", abr: 1411, badge: "ویرایش صوت", needsFfmpeg: true },
];

export function extractVideoId(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") {
    throw new Error("آدرس ویدیو خالی است.");
  }
  const url = rawUrl.trim();
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("آدرس واردشده معتبر نیست.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("فقط آدرس‌های http/https پشتیبانی می‌شوند.");
  }
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_YT_HOSTS.has(host)) {
    throw new Error("فقط لینک‌های معتبر یوتیوب (youtube.com / youtu.be) مجاز هستند.");
  }

  let vid = null;
  const parts = parsed.pathname.split("/").filter(Boolean);
  if (host === "youtu.be") {
    vid = parts[0] || null;
  } else if (parsed.pathname === "/watch") {
    vid = parsed.searchParams.get("v");
  } else if (parts.length >= 2 && ["shorts", "embed", "live", "v"].includes(parts[0])) {
    vid = parts[1];
  }

  if (!vid || !VIDEO_ID_RE.test(vid)) {
    throw new Error("شناسه ویدیوی یوتیوب در این لینک پیدا نشد.");
  }
  return vid;
}

export function sanitizeFilename(name, maxLen = 110) {
  let cleaned = String(name || "")
    .replace(FORBIDDEN_FILENAME_RE, "_")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "");
  if (!cleaned) cleaned = "youtube_media";
  if (cleaned.length > maxLen) cleaned = cleaned.slice(0, maxLen).replace(/[.\s]+$/g, "");
  return cleaned;
}

function parseMime(mimeType) {
  const raw = String(mimeType || "");
  const [typePart, codecPart] = raw.split(";");
  const ext = (typePart.split("/")[1] || "mp4").trim().toLowerCase();
  const codecMatch = (codecPart || "").match(/codecs="([^"]+)"/i);
  const codecs = codecMatch ? codecMatch[1].split(",").map((c) => c.trim()) : [];
  return { mime: typePart.trim().toLowerCase(), ext, codecs };
}

function codecLabel(codecStr) {
  const lower = String(codecStr || "").toLowerCase();
  if (lower.startsWith("av01")) return "AV1";
  if (lower.startsWith("vp09") || lower.startsWith("vp9")) return "VP9";
  if (lower.startsWith("avc1") || lower.startsWith("h264")) return "H.264";
  if (lower.startsWith("hev1") || lower.startsWith("hvc1")) return "HEVC";
  if (lower.startsWith("mp4a")) return "AAC";
  if (lower.startsWith("opus")) return "OPUS";
  return lower.split(".")[0].toUpperCase();
}

function tierLabel(height) {
  if (height >= 4320) return "8K";
  if (height >= 2160) return "4K";
  if (height >= 1440) return "2K";
  if (height >= 1080) return "Full HD";
  if (height >= 720) return "HD";
  return "SD";
}

function estimateBytes(fmt, durationSec) {
  const cl = Number(fmt.contentLength);
  if (Number.isFinite(cl) && cl > 0) return Math.round(cl);
  const br = Number(fmt.bitrate || fmt.averageBitrate);
  if (Number.isFinite(br) && br > 0 && Number.isFinite(durationSec) && durationSec > 0) {
    return Math.round((br / 8) * durationSec);
  }
  return null;
}

function checkPlayability(playerResp) {
  const statusObj = playerResp && playerResp.playabilityStatus;
  if (!statusObj) return { ok: false, reason: "پاسخ معتبری از یوتیوب دریافت نشد." };
  if (statusObj.status === "OK") return { ok: true };
  return {
    ok: false,
    reason: statusObj.reason || `وضعیت پخش: ${statusObj.status || "نامشخص"}`,
  };
}

function getDirectStats(playerResp) {
  const sd = playerResp && playerResp.streamingData;
  if (!sd) return { videoHeights: new Set(), maxHeight: 0, audioCount: 0, progCount: 0 };
  const prog = Array.isArray(sd.formats) ? sd.formats : [];
  const adap = Array.isArray(sd.adaptiveFormats) ? sd.adaptiveFormats : [];
  const videoHeights = new Set();
  let maxHeight = 0;
  let audioCount = 0;
  let progCount = 0;

  for (const f of prog) {
    if (!f.url || f.drmFamilies || f.hasDrm) continue;
    progCount += 1;
    const h = Number(f.height) || 0;
    if (h >= 144) {
      videoHeights.add(h);
      if (h > maxHeight) maxHeight = h;
    }
  }
  for (const f of adap) {
    if (!f.url || f.drmFamilies || f.hasDrm) continue;
    const mime = String(f.mimeType || "").toLowerCase();
    if (mime.startsWith("audio/")) {
      audioCount += 1;
    } else if (mime.startsWith("video/")) {
      const h = Number(f.height) || 0;
      if (h >= 144) {
        videoHeights.add(h);
        if (h > maxHeight) maxHeight = h;
      }
    }
  }
  return { videoHeights, maxHeight, audioCount, progCount };
}

function mergePlayerResponses(primary, secondary) {
  if (!primary) return secondary;
  if (!secondary) return primary;

  const pSd = primary.streamingData || {};
  const sSd = secondary.streamingData || {};

  const seenProg = new Set();
  const formats = [];
  for (const f of [...(pSd.formats || []), ...(sSd.formats || [])]) {
    if (!f || !f.url || f.drmFamilies || f.hasDrm) continue;
    const key = `${f.itag}|${f.mimeType || ""}`;
    if (seenProg.has(key)) continue;
    seenProg.add(key);
    formats.push(f);
  }

  const seenAdap = new Set();
  const adaptiveFormats = [];
  for (const f of [...(pSd.adaptiveFormats || []), ...(sSd.adaptiveFormats || [])]) {
    if (!f || !f.url || f.drmFamilies || f.hasDrm) continue;
    const key = `${f.itag}|${f.mimeType || ""}`;
    if (seenAdap.has(key)) continue;
    seenAdap.add(key);
    adaptiveFormats.push(f);
  }

  return {
    ...primary,
    videoDetails: primary.videoDetails || secondary.videoDetails,
    captions:
      (primary.captions?.playerCaptionsTracklistRenderer?.captionTracks?.length ? primary.captions : null) ||
      secondary.captions,
    streamingData: {
      ...pSd,
      formats,
      adaptiveFormats,
    },
  };
}

// Public non-DRM InnerTube client contexts (standard players, no DRM/cookie bypass).
const INNERTUBE_CLIENTS = [
  {
    label: "ANDROID",
    clientNameId: "3",
    clientVersion: "20.10.38",
    context: {
      client: {
        clientName: "ANDROID",
        clientVersion: "20.10.38",
        androidSdkVersion: 34,
        hl: "en",
        gl: "US",
      },
    },
  },
  {
    label: "IOS",
    clientNameId: "5",
    clientVersion: "20.10.4",
    context: {
      client: {
        clientName: "IOS",
        clientVersion: "20.10.4",
        deviceMake: "Apple",
        deviceModel: "iPhone16,2",
        hl: "en",
        gl: "US",
        osName: "iPhone",
        osVersion: "18.3.2.22D82",
      },
    },
  },
  {
    label: "WEB",
    clientNameId: "1",
    clientVersion: "2.20250401.00.00",
    context: {
      client: {
        clientName: "WEB",
        clientVersion: "2.20250401.00.00",
        hl: "en",
        gl: "US",
      },
    },
  },
];

async function fetchInnerTubePlayer(videoId) {
  let lastError = null;
  let bestResp = null;
  let bestScore = -1;

  for (const clientDef of INNERTUBE_CLIENTS) {
    try {
      const resp = await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-YouTube-Client-Name": clientDef.clientNameId,
          "X-YouTube-Client-Version": clientDef.clientVersion,
        },
        body: JSON.stringify({
          videoId,
          context: clientDef.context,
          contentCheckOk: true,
          racyCheckOk: true,
        }),
      });
      if (!resp.ok) {
        lastError = `HTTP ${resp.status} (${clientDef.label})`;
        continue;
      }
      const data = await resp.json();
      const check = checkPlayability(data);
      if (!check.ok) {
        lastError = check.reason;
        continue;
      }
      const stats = getDirectStats(data);
      const score = stats.videoHeights.size * 100 + stats.maxHeight + (stats.audioCount > 0 ? 500 : 0);
      if (score > bestScore) {
        bestScore = score;
        bestResp = bestResp ? mergePlayerResponses(data, bestResp) : data;
      } else if (stats.videoHeights.size > 0 || stats.audioCount > 0) {
        bestResp = mergePlayerResponses(bestResp, data);
      }

      // Stop early once we have full adaptive HD+ streams AND direct audio.
      if (stats.maxHeight >= 1080 && stats.audioCount > 0 && stats.videoHeights.size >= 4) {
        break;
      }
    } catch (err) {
      lastError = err && err.message ? err.message : String(err);
    }
  }

  if (bestResp) return bestResp;
  throw new Error(lastError || "امکان دریافت اطلاعات ویدیو از یوتیوب وجود ندارد.");
}

export function buildSummaryFromPlayerResponse(playerResp, videoId) {
  const details = playerResp.videoDetails || {};
  const sd = playerResp.streamingData || {};
  const check = checkPlayability(playerResp);
  if (!check.ok) throw new Error(check.reason);

  const rawProgressive = Array.isArray(sd.formats) ? sd.formats : [];
  const rawAdaptive = Array.isArray(sd.adaptiveFormats) ? sd.adaptiveFormats : [];
  const allRaw = [...rawProgressive, ...rawAdaptive];

  const nonDrm = allRaw.filter((f) => !f.drmFamilies && !f.hasDrm);
  if (allRaw.length > 0 && nonDrm.length === 0) {
    throw new Error("این محتوا دارای محافظت DRM است و دانلود آن پشتیبانی نمی‌شود.");
  }

  const duration = Number(details.lengthSeconds) || 0;
  const thumbs = (details.thumbnail && details.thumbnail.thumbnails) || [];
  const thumbnail = thumbs.length ? thumbs[thumbs.length - 1].url : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

  // Pick direct audio-only streams for muxing or direct audio downloads.
  const audioStreams = [];
  for (const f of rawAdaptive) {
    if (!f.url || f.drmFamilies) continue;
    const { mime, ext, codecs } = parseMime(f.mimeType);
    if (!mime.startsWith("audio/")) continue;
    const bitrate = Number(f.bitrate || f.averageBitrate || 0);
    audioStreams.push({
      itag: f.itag,
      url: f.url,
      ext: ext === "mp4" ? "m4a" : ext,
      codec: codecLabel(codecs[0] || ext),
      bitrate,
      abr: Math.round(bitrate / 1000) || 128,
      filesize_bytes: estimateBytes(f, duration),
      mime,
    });
  }
  audioStreams.sort((a, b) => b.bitrate - a.bitrate);

  const bestM4a = audioStreams.find((a) => a.ext === "m4a" && a.codec === "AAC") || null;
  const bestOpus = audioStreams.find((a) => a.ext === "webm") || null;
  const bestAnyAudio = bestOpus || bestM4a || audioStreams[0] || null;

  // Build video options (progressive + adaptive with direct URL).
  const byHeight = new Map();

  function considerVideo(f, isProgressive) {
    if (!f.url || f.drmFamilies) return;
    const { mime, ext, codecs } = parseMime(f.mimeType);
    if (!mime.startsWith("video/")) return;
    const rawHeight = Number(f.height) || 0;
    const rawWidth = Number(f.width) || 0;
    // Normalize vertical Shorts (e.g. 1080x1920) to standard resolution tier (1080p).
    const height = rawWidth > 0 && rawHeight > rawWidth ? rawWidth : rawHeight;
    if (height < 144) return;
    const fps = Math.round(Number(f.fps) || 0);
    const vcodec = codecLabel(codecs[0] || ext);
    const qualityLabel = String(f.qualityLabel || "").toUpperCase();
    const hdr = qualityLabel.includes("HDR") || String(f.colorInfo?.transferCharacteristics || "").includes("SMPTE2084");
    const vSize = estimateBytes(f, duration);

    // Match best compatible audio for fast -c copy mux in ffmpeg.wasm.
    let matchedAudio = null;
    if (!isProgressive) {
      if (ext === "mp4" && vcodec === "H.264" && bestM4a) {
        matchedAudio = bestM4a;
      } else if (ext === "webm" && bestOpus) {
        matchedAudio = bestOpus;
      } else {
        matchedAudio = bestM4a || bestOpus || bestAnyAudio;
      }
    }

    const estTotal = isProgressive
      ? vSize
      : vSize && matchedAudio && matchedAudio.filesize_bytes
        ? vSize + matchedAudio.filesize_bytes
        : vSize;

    // Prefer H.264+AAC MP4 for fastest WMP-compatible stream-copy muxing, then higher FPS/HDR.
    const score =
      (isProgressive ? 10 : 0) +
      (vcodec === "H.264" ? 5 : vcodec === "VP9" ? 3 : 1) +
      (fps >= 50 ? 2 : 0) +
      (hdr ? 1 : 0);

    const candidate = {
      id: `v-${f.itag}`,
      itag: f.itag,
      height,
      width: rawWidth,
      label: `${height}p`,
      tier: tierLabel(height),
      fps,
      hdr,
      codec: vcodec,
      ext,
      is_progressive: isProgressive,
      requires_merge: !isProgressive,
      wmp_native: vcodec === "H.264" && (isProgressive || (matchedAudio && matchedAudio.codec === "AAC")),
      filesize_bytes: estTotal,
      video_url: f.url,
      video_bytes: vSize,
      audio_url: matchedAudio ? matchedAudio.url : null,
      audio_ext: matchedAudio ? matchedAudio.ext : null,
      audio_bytes: matchedAudio ? matchedAudio.filesize_bytes : null,
      audio_codec: matchedAudio ? matchedAudio.codec : null,
      score,
    };

    const existing = byHeight.get(height);
    // Keep highest score; if same height & progressive isn't replacing a higher-fps adaptive stream, prefer better.
    if (!existing || candidate.score > existing.score || (isProgressive && !existing.is_progressive && height <= 720)) {
      byHeight.set(height, candidate);
    }
  }

  for (const f of rawProgressive) considerVideo(f, true);
  for (const f of rawAdaptive) considerVideo(f, false);

  const videoFormats = Array.from(byHeight.values())
    .sort((a, b) => b.height - a.height)
    .map(({ score: _score, ...rest }) => rest);

  // Build audio options (direct native streams + ffmpeg.wasm conversions).
  const audioFormats = AUDIO_PRESETS.map((preset) => {
    let source = null;
    if (preset.id === "m4a") source = bestM4a || bestAnyAudio;
    else if (preset.id === "webm-opus") source = bestOpus || bestAnyAudio;
    else source = bestAnyAudio;

    const estSize = preset.needsFfmpeg
      ? duration > 0
        ? Math.round((preset.abr * 1000 / 8) * duration)
        : null
      : source?.filesize_bytes || null;

    return {
      id: preset.id,
      label: preset.label,
      ext: preset.ext,
      abr: preset.abr,
      badge: preset.badge,
      needs_ffmpeg: preset.needsFfmpeg,
      available: Boolean(source),
      filesize_bytes: estSize,
      audio_url: source ? source.url : null,
      source_ext: source ? source.ext : "webm",
      source_bytes: source ? source.filesize_bytes : null,
    };
  });

  // Subtitles (public caption tracks only).
  const captions = playerResp?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
  const subtitles = captions.slice(0, 25).map((t) => ({
    code: t.languageCode || "",
    label: (t.name && (t.name.simpleText || (t.name.runs && t.name.runs.map((r) => r.text).join("")))) || t.languageCode || "Sub",
    auto: t.kind === "asr",
    url: t.baseUrl ? `${t.baseUrl}&fmt=vtt` : "",
  })).filter((s) => s.code && s.url);

  const hasEncryptedOnly = videoFormats.length === 0 && audioStreams.length === 0 && allRaw.some((f) => f.signatureCipher);

  return {
    video_id: videoId,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    title: details.title || `YouTube (${videoId})`,
    channel: details.author || "",
    duration,
    is_live: Boolean(details.isLiveContent && duration === 0),
    thumbnail,
    mode: "browser-standalone",
    video_formats: videoFormats,
    audio_formats: audioFormats,
    subtitles,
    encrypted_only: hasEncryptedOnly,
  };
}

export function convertVttToSrt(vttText) {
  const lines = String(vttText || "").replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let idx = 1;
  let inHeader = true;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (inHeader) {
      if (!line) inHeader = false;
      continue;
    }
    if (line.includes("-->")) {
      let timing = line.replace(/(\d{2}:\d{2})\.(\d{3})/g, "$1,$2");
      timing = timing.replace(/(?<![\d:])(\d{2}:\d{2},\d{3})/g, "00:$1");
      out.push(String(idx++));
      out.push(timing.split(/\s+/).slice(0, 3).join(" "));
      while (i + 1 < lines.length && lines[i + 1].trim().length > 0) {
        i += 1;
        out.push(lines[i].replace(/<[^>]+>/g, ""));
      }
      out.push("");
    }
  }
  return out.join("\n").trim() + "\n";
}

// Short in-memory cache so re-opening popup/modal is instant.
const formatCache = new Map();
const CACHE_TTL_MS = 4 * 60 * 1000;

export async function inspectYouTubeUrl(rawUrl, options = {}) {
  const videoId = extractVideoId(rawUrl);
  const now = Date.now();
  if (!options.forceRefresh) {
    const hit = formatCache.get(videoId);
    if (hit && hit.expiresAt > now) {
      return { ...hit.data, cached: true };
    }
  }

  let pageResp = null;
  if (options.pagePlayerResponse && options.pagePlayerResponse.videoDetails?.videoId === videoId) {
    pageResp = options.pagePlayerResponse;
  }

  const pageStats = getDirectStats(pageResp);
  let playerResp = pageResp;

  // Never stop at a WEB player response that only exposes 360p progressive (itag 18)!
  // Fetch ANDROID / IOS InnerTube clients whenever adaptive HD+ or audio streams are missing.
  if (!pageResp || pageStats.maxHeight < 720 || pageStats.audioCount === 0 || pageStats.videoHeights.size < 3) {
    try {
      const apiResp = await fetchInnerTubePlayer(videoId);
      playerResp = pageResp ? mergePlayerResponses(apiResp, pageResp) : apiResp;
    } catch (err) {
      console.warn("[PulseFetch] InnerTube fallback failed:", err);
      if (!pageResp || pageStats.videoHeights.size === 0) throw err;
    }
  }

  const summary = buildSummaryFromPlayerResponse(playerResp, videoId);
  if (summary.encrypted_only) {
    throw new Error("یوتیوب برای این ویدیو فعلاً لینک مستقیم ارائه نداد (فقط جریان رمزگذاری‌شده در دسترس بود).");
  }

  if (formatCache.size >= 40) {
    const oldestKey = formatCache.keys().next().value;
    formatCache.delete(oldestKey);
  }
  formatCache.set(videoId, { expiresAt: now + CACHE_TTL_MS, data: summary });
  return { ...summary, cached: false };
}
