// Pure-JS public non-DRM YouTube metadata & DIRECT progressive stream helper for Chrome MV3.
// Note: Adaptive ANDROID/IOS direct URLs are blocked mid-download by YouTube's PO Token / SABR
// enforcement (HTTP 403). High-resolution downloads are now handled cleanly via passive MSE capture
// + local ffmpeg.wasm (-c copy), with zero HTTP 403 errors and zero external apps!

export const ALLOWED_YT_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtu.be",
]);

const VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const FORBIDDEN_FILENAME_RE = /[<>:"/\\|?*\x00-\x1f]/g;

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

export function buildSummaryFromPlayerResponse(playerResp, videoId) {
  const details = playerResp?.videoDetails || {};
  const sd = playerResp?.streamingData || {};
  const statusObj = playerResp?.playabilityStatus;
  if (statusObj && statusObj.status !== "OK") {
    throw new Error(statusObj.reason || `وضعیت پخش: ${statusObj.status}`);
  }

  const rawProgressive = Array.isArray(sd.formats) ? sd.formats : [];
  const duration = Number(details.lengthSeconds) || 0;
  const thumbs = (details.thumbnail && details.thumbnail.thumbnails) || [];
  const thumbnail = thumbs.length ? thumbs[thumbs.length - 1].url : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

  // Only include genuinely directly-downloadable progressive streams (zero 403!).
  const byHeight = new Map();
  for (const f of rawProgressive) {
    if (!f.url || f.drmFamilies || f.hasDrm) continue;
    const { mime, ext, codecs } = parseMime(f.mimeType);
    if (!mime.startsWith("video/")) continue;
    const rawH = Number(f.height) || 0;
    const rawW = Number(f.width) || 0;
    const height = rawW > 0 && rawH > rawW ? rawW : rawH;
    if (height < 144) continue;

    const item = {
      id: `v-${f.itag}`,
      itag: f.itag,
      height,
      width: rawW,
      label: `${height}p`,
      tier: tierLabel(height),
      fps: Math.round(Number(f.fps) || 0),
      codec: codecLabel(codecs[0] || ext),
      ext,
      is_progressive: true,
      filesize_bytes: estimateBytes(f, duration),
      video_url: f.url,
    };
    const prev = byHeight.get(height);
    if (!prev || (item.fps > prev.fps)) byHeight.set(height, item);
  }

  const videoFormats = Array.from(byHeight.values()).sort((a, b) => b.height - a.height);

  const captions = playerResp?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
  const subtitles = captions
    .slice(0, 25)
    .map((t) => ({
      code: t.languageCode || "",
      label:
        (t.name && (t.name.simpleText || (t.name.runs && t.name.runs.map((r) => r.text).join("")))) ||
        t.languageCode ||
        "Sub",
      auto: t.kind === "asr",
      url: t.baseUrl ? `${t.baseUrl}&fmt=vtt` : "",
    }))
    .filter((s) => s.code && s.url);

  return {
    video_id: videoId,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    title: details.title || `YouTube (${videoId})`,
    channel: details.author || "",
    duration,
    is_live: Boolean(details.isLiveContent && duration === 0),
    thumbnail,
    video_formats: videoFormats,
    subtitles,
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

export async function inspectYouTubeUrl(rawUrl, options = {}) {
  const videoId = extractVideoId(rawUrl);
  if (options.pagePlayerResponse && options.pagePlayerResponse.videoDetails?.videoId === videoId) {
    return buildSummaryFromPlayerResponse(options.pagePlayerResponse, videoId);
  }
  // Minimal metadata fallback when user scans a URL not currently open in a tab.
  return {
    video_id: videoId,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    title: `YouTube (${videoId})`,
    channel: "",
    duration: 0,
    is_live: false,
    thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    video_formats: [],
    subtitles: [],
    needs_tab_open: true,
  };
}
