"""Core media inspection and download manager for PulseFetch.

Uses yt-dlp (Python API) + ffmpeg locally for non-DRM YouTube videos/audio.
Strictly refuses DRM-protected streams and validates URLs against an explicit
YouTube hostname allowlist.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import threading
import time
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Callable
from urllib.parse import parse_qs, urlparse

ALLOWED_YOUTUBE_HOSTS = frozenset(
    {
        "youtube.com",
        "www.youtube.com",
        "m.youtube.com",
        "music.youtube.com",
        "youtu.be",
    }
)

VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
FORBIDDEN_FILENAME_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
AUDIO_CODECS_PRIORITY = ("opus", "mp4a", "aac", "vorbis", "mp3", "flac")
ALLOWED_CONTAINERS = frozenset({"mp4", "mkv", "webm"})
ALLOWED_AUDIO_FORMATS = frozenset(
    {"mp3-320", "mp3-192", "mp3-128", "m4a", "opus", "flac", "wav"}
)

AUDIO_PRESETS: tuple[dict[str, Any], ...] = (
    {
        "id": "mp3-320",
        "label": "MP3 · 320 kbps",
        "ext": "mp3",
        "abr": 320,
        "badge": "بالاترین سازگاری",
        "requires_ffmpeg": True,
    },
    {
        "id": "mp3-192",
        "label": "MP3 · 192 kbps",
        "ext": "mp3",
        "abr": 192,
        "badge": "متعادل",
        "requires_ffmpeg": True,
    },
    {
        "id": "mp3-128",
        "label": "MP3 · 128 kbps",
        "ext": "mp3",
        "abr": 128,
        "badge": "کم‌حجم",
        "requires_ffmpeg": True,
    },
    {
        "id": "m4a",
        "label": "M4A · AAC",
        "ext": "m4a",
        "abr": 160,
        "badge": "مناسب موبایل / Apple",
        "requires_ffmpeg": False,
    },
    {
        "id": "opus",
        "label": "OPUS · بهترین کیفیت/حجم",
        "ext": "opus",
        "abr": 160,
        "badge": "اصل یوتیوب",
        "requires_ffmpeg": True,
    },
    {
        "id": "flac",
        "label": "FLAC · بدون افت",
        "ext": "flac",
        "abr": 900,
        "badge": "آرشیو",
        "requires_ffmpeg": True,
    },
    {
        "id": "wav",
        "label": "WAV · PCM",
        "ext": "wav",
        "abr": 1411,
        "badge": "ویرایش صوت",
        "requires_ffmpeg": True,
    },
)


class DownloaderError(Exception):
    """Base error for user-facing downloader failures."""

    status_code: int = 400


class InvalidURLError(DownloaderError):
    status_code = 400


class DRMProtectedError(DownloaderError):
    status_code = 403


class DependencyMissingError(DownloaderError):
    status_code = 503


class DownloadCancelledError(Exception):
    """Internal signal raised from yt-dlp progress hook when cancelled."""


def _import_ytdlp() -> Any:
    try:
        import yt_dlp  # type: ignore

        return yt_dlp
    except ImportError as exc:
        raise DependencyMissingError(
            "کتابخانه yt-dlp نصب نیست. فایل start_server.bat را اجرا کنید یا دستور pip install yt-dlp را بزنید."
        ) from exc


def get_ytdlp_version() -> str | None:
    try:
        import yt_dlp  # type: ignore

        return getattr(yt_dlp.version, "__version__", "unknown")
    except Exception:
        return None


def is_ffmpeg_available() -> bool:
    return shutil.which("ffmpeg") is not None


def extract_video_id(raw_url: str) -> str:
    """Validate and extract the 11-char YouTube video ID from a URL."""
    if not isinstance(raw_url, str) or not raw_url.strip():
        raise InvalidURLError("آدرس ویدیو خالی است.")

    url = raw_url.strip()
    if len(url) > 2048:
        raise InvalidURLError("آدرس ویدیو بیش از حد طولانی است.")

    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"}:
        raise InvalidURLError("فقط آدرس‌های http/https پشتیبانی می‌شوند.")

    host = (parsed.hostname or "").lower()
    if host not in ALLOWED_YOUTUBE_HOSTS:
        raise InvalidURLError("فقط لینک‌های معتبر یوتیوب (youtube.com / youtu.be) مجاز هستند.")

    video_id: str | None = None
    path_parts = [p for p in parsed.path.split("/") if p]

    if host == "youtu.be":
        if path_parts:
            video_id = path_parts[0]
    else:
        if parsed.path == "/watch":
            qs = parse_qs(parsed.query)
            values = qs.get("v")
            if values:
                video_id = values[0]
        elif len(path_parts) >= 2 and path_parts[0] in {"shorts", "embed", "live", "v"}:
            video_id = path_parts[1]

    if not video_id or not VIDEO_ID_RE.match(video_id):
        raise InvalidURLError("شناسه ویدیوی یوتیوب در این لینک پیدا نشد (فقط تک‌ویدیو پشتیبانی می‌شود).")

    return video_id


def normalize_youtube_url(raw_url: str) -> tuple[str, str]:
    """Return (canonical_url, video_id) for a validated YouTube video URL."""
    video_id = extract_video_id(raw_url)
    return f"https://www.youtube.com/watch?v={video_id}", video_id


def sanitize_filename(name: str, max_len: int = 120) -> str:
    cleaned = FORBIDDEN_FILENAME_RE.sub("_", name or "").strip(" .")
    cleaned = re.sub(r"\s+", " ", cleaned)
    if not cleaned:
        cleaned = "youtube_media"
    if len(cleaned) > max_len:
        cleaned = cleaned[:max_len].rstrip(" .")
    return cleaned


def _format_codec_label(codec: str | None) -> str:
    if not codec or codec == "none":
        return ""
    lower = codec.lower()
    if lower.startswith("av01"):
        return "AV1"
    if lower.startswith("vp09") or lower.startswith("vp9"):
        return "VP9"
    if lower.startswith("avc1") or lower.startswith("h264"):
        return "H.264"
    if lower.startswith("hev1") or lower.startswith("hvc1"):
        return "HEVC"
    if lower.startswith("mp4a"):
        return "AAC"
    if lower.startswith("opus"):
        return "OPUS"
    return lower.split(".")[0].upper()


def _estimate_size_bytes(fmt: dict[str, Any], duration: float | None) -> int | None:
    size = fmt.get("filesize") or fmt.get("filesize_approx")
    if isinstance(size, (int, float)) and size > 0:
        return int(size)
    tbr = fmt.get("tbr") or fmt.get("vbr") or fmt.get("abr")
    if isinstance(tbr, (int, float)) and tbr > 0 and isinstance(duration, (int, float)) and duration > 0:
        return int((tbr * 1000.0 / 8.0) * duration)
    return None


def _resolution_label(height: int) -> str:
    if height >= 4320:
        return "8K"
    if height >= 2160:
        return "4K"
    if height >= 1440:
        return "2K"
    if height >= 1080:
        return "Full HD"
    if height >= 720:
        return "HD"
    return "SD"


def _pick_best_audio_stream(formats: list[dict[str, Any]]) -> dict[str, Any] | None:
    audio_only = [
        f
        for f in formats
        if f.get("acodec") not in (None, "none")
        and f.get("vcodec") in (None, "none")
        and not f.get("has_drm")
    ]
    if not audio_only:
        return None
    audio_only.sort(key=lambda f: (f.get("abr") or f.get("tbr") or 0), reverse=True)
    return audio_only[0]


def _pick_best_progressive_streams(formats: list[dict[str, Any]]) -> dict[int, dict[str, Any]]:
    by_height: dict[int, dict[str, Any]] = {}
    for f in formats:
        if f.get("has_drm"):
            continue
        if f.get("vcodec") in (None, "none") or f.get("acodec") in (None, "none"):
            continue
        height = f.get("height")
        if not isinstance(height, int) or height <= 0:
            continue
        current = by_height.get(height)
        if not current or (f.get("tbr") or 0) > (current.get("tbr") or 0):
            by_height[height] = f
    return by_height


def _extract_subtitle_options(info: dict[str, Any]) -> list[dict[str, Any]]:
    manual = info.get("subtitles") or {}
    auto = info.get("automatic_captions") or {}
    preferred = ["fa", "en", "en-US", "en-GB", "de", "fr", "es", "ar", "tr", "ru", "ja", "zh-Hans"]
    seen: set[str] = set()
    items: list[dict[str, Any]] = []

    def add_lang(code: str, is_auto: bool) -> None:
        if code in seen or code == "live_chat":
            return
        source = auto.get(code) if is_auto else manual.get(code)
        if not source:
            return
        seen.add(code)
        label = source[0].get("name") or code
        items.append({"code": code, "label": label, "auto": is_auto})

    for code in preferred:
        if code in manual:
            add_lang(code, False)
    for code in sorted(manual.keys()):
        add_lang(code, False)
    for code in preferred:
        if code in auto and code not in seen:
            add_lang(code, True)
    return items[:25]


def build_formats_summary(info: dict[str, Any], ffmpeg_ready: bool) -> dict[str, Any]:
    """Normalize raw yt-dlp info dict into clean UI-ready quality options."""
    if info.get("drm"):
        raise DRMProtectedError("این محتوا دارای محافظت DRM است و دانلود آن پشتیبانی نمی‌شود.")

    raw_formats = info.get("formats") or []
    usable = [f for f in raw_formats if not f.get("has_drm")]
    if raw_formats and not usable:
        raise DRMProtectedError("همه جریان‌های این ویدیو دارای محافظت DRM هستند و پشتیبانی نمی‌شوند.")

    duration = info.get("duration")
    best_audio = _pick_best_audio_stream(usable)
    best_audio_size = _estimate_size_bytes(best_audio, duration) if best_audio else None

    # Group best video option per height (favoring higher fps, then H.264/VP9/AV1 bitrate)
    by_height: dict[int, dict[str, Any]] = {}
    for f in usable:
        vcodec = f.get("vcodec")
        if vcodec in (None, "none"):
            continue
        height = f.get("height")
        if not isinstance(height, int) or height < 144:
            continue
        is_adaptive = f.get("acodec") in (None, "none")
        if not ffmpeg_ready and is_adaptive:
            continue
        fps = int(round(f.get("fps") or 0))
        vsize = _estimate_size_bytes(f, duration)
        est_size = (vsize + best_audio_size) if (is_adaptive and vsize and best_audio_size) else vsize

        dynamic_range = str(f.get("dynamic_range") or "SDR").upper()
        is_hdr = dynamic_range not in {"", "SDR", "NONE"}
        score = (
            1 if fps >= 50 else 0,
            1 if is_hdr else 0,
            1 if f.get("ext") == "mp4" else 0,
            float(f.get("tbr") or f.get("vbr") or 0),
        )
        candidate = {
            "id": f"video-{height}",
            "height": height,
            "width": f.get("width") or 0,
            "label": f"{height}p",
            "tier": _resolution_label(height),
            "fps": fps,
            "hdr": is_hdr,
            "codec": _format_codec_label(vcodec),
            "ext": f.get("ext") or "mp4",
            "filesize_bytes": est_size,
            "requires_merge": is_adaptive,
            "score": score,
        }
        prev = by_height.get(height)
        if not prev or candidate["score"] > prev["score"]:
            by_height[height] = candidate

    video_options = []
    for height in sorted(by_height.keys(), reverse=True):
        item = dict(by_height[height])
        item.pop("score", None)
        video_options.append(item)

    audio_options = []
    for preset in AUDIO_PRESETS:
        abr = preset["abr"]
        est_size = None
        if isinstance(duration, (int, float)) and duration > 0:
            est_size = int((abr * 1000.0 / 8.0) * duration)
        audio_options.append(
            {
                "id": preset["id"],
                "label": preset["label"],
                "ext": preset["ext"],
                "abr": abr,
                "badge": preset["badge"],
                "filesize_bytes": est_size,
                "available": ffmpeg_ready or not preset["requires_ffmpeg"],
                "requires_ffmpeg": preset["requires_ffmpeg"],
            }
        )

    thumbnail = info.get("thumbnail")
    if not thumbnail and info.get("thumbnails"):
        thumbnail = info["thumbnails"][-1].get("url")

    return {
        "video_id": info.get("id") or "",
        "url": f"https://www.youtube.com/watch?v={info.get('id') or ''}",
        "title": info.get("title") or "بدون عنوان",
        "channel": info.get("uploader") or info.get("channel") or "",
        "duration": int(duration) if isinstance(duration, (int, float)) else None,
        "view_count": info.get("view_count"),
        "is_live": bool(info.get("is_live")),
        "thumbnail": thumbnail or "",
        "ffmpeg_available": ffmpeg_ready,
        "video_formats": video_options,
        "audio_formats": audio_options,
        "subtitles": _extract_subtitle_options(info),
    }


def _build_video_format_selector(height: int, container: str, ffmpeg_ready: bool) -> str:
    if not ffmpeg_ready:
        return (
            f"best[height<={height}][vcodec^=avc1][ext=mp4][acodec!=none][vcodec!=none]/"
            f"best[height<={height}][ext=mp4][acodec!=none][vcodec!=none]/"
            f"best[height<={height}][acodec!=none][vcodec!=none]"
        )

    if container == "mp4":
        # Prefer H.264 (avc1) + AAC (mp4a) first for native Windows Media Player playback.
        return (
            f"bestvideo[height<={height}][vcodec^=avc1][ext=mp4]+bestaudio[acodec^=mp4a]/"
            f"bestvideo[height<={height}][vcodec^=avc1]+bestaudio[ext=m4a]/"
            f"bestvideo[height<={height}][vcodec^=avc1]+bestaudio/"
            f"best[height<={height}][vcodec^=avc1][acodec!=none]/"
            f"bestvideo[height<={height}]+bestaudio/"
            f"best[height<={height}]"
        )
    if container == "webm":
        return (
            f"bestvideo[height<={height}][ext=webm]+bestaudio[ext=webm]/"
            f"bestvideo[height<={height}]+bestaudio/"
            f"best[height<={height}]"
        )
    return f"bestvideo[height<={height}]+bestaudio/best[height<={height}]"


def _probe_media_codecs(filepath: str) -> tuple[str, str, str]:
    """Return (video_codec, pix_fmt, audio_codec) using ffprobe, or empty strings."""
    ffprobe = shutil.which("ffprobe")
    if not ffprobe or not os.path.exists(filepath):
        return "", "", ""
    try:
        proc = subprocess.run(
            [
                ffprobe,
                "-v",
                "error",
                "-print_format",
                "json",
                "-show_streams",
                filepath,
            ],
            capture_output=True,
            text=True,
            timeout=20,
            check=False,
        )
        if proc.returncode != 0 or not proc.stdout:
            return "", "", ""
        payload = json.loads(proc.stdout)
        vcodec = pix_fmt = acodec = ""
        for stream in payload.get("streams") or []:
            codec_type = stream.get("codec_type")
            if codec_type == "video" and not vcodec:
                vcodec = str(stream.get("codec_name") or "").lower()
                pix_fmt = str(stream.get("pix_fmt") or "").lower()
            elif codec_type == "audio" and not acodec:
                acodec = str(stream.get("codec_name") or "").lower()
        return vcodec, pix_fmt, acodec
    except Exception:
        return "", "", ""


def ensure_wmp_compatible_mp4(filepath: str) -> bool:
    """Transcode non-H.264/non-AAC MP4 files so Windows Media Player plays video+audio.

    Returns True if the file was converted, False if it was already compatible or skipped.
    """
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg or not filepath.lower().endswith(".mp4") or not os.path.exists(filepath):
        return False

    vcodec, pix_fmt, acodec = _probe_media_codecs(filepath)
    if not vcodec:
        return False

    video_ok = vcodec == "h264" and pix_fmt == "yuv420p"
    audio_ok = acodec in {"", "aac"}
    if video_ok and audio_ok:
        return False

    src = Path(filepath)
    tmp_out = src.with_name(f"{src.stem}.compat.mp4")
    cmd = [ffmpeg, "-y", "-hide_banner", "-loglevel", "error", "-i", str(src)]
    if video_ok:
        cmd.extend(["-c:v", "copy"])
    else:
        cmd.extend(
            [
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "20",
                "-pix_fmt",
                "yuv420p",
            ]
        )

    if acodec == "aac":
        cmd.extend(["-c:a", "copy"])
    elif acodec:
        cmd.extend(["-c:a", "aac", "-b:a", "192k"])

    cmd.extend(["-movflags", "+faststart", str(tmp_out)])

    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=1800, check=False)
    if proc.returncode == 0 and tmp_out.exists() and tmp_out.stat().st_size > 0:
        os.replace(tmp_out, src)
        return True
    if tmp_out.exists():
        tmp_out.unlink(missing_ok=True)
    return False


@dataclass
class DownloadJob:
    id: str
    url: str
    video_id: str
    title: str
    thumbnail: str
    mode: str
    format_id: str
    quality_label: str
    container: str = "mp4"
    embed_thumbnail: bool = True
    subtitle_lang: str | None = None
    status: str = "queued"
    percent: float = 0.0
    speed_bps: float | None = None
    eta_seconds: int | None = None
    downloaded_bytes: int = 0
    total_bytes: int | None = None
    stage_label: str = "در صف دانلود..."
    output_path: str | None = None
    filename: str | None = None
    error: str | None = None
    created_at: float = field(default_factory=time.time)
    updated_at: float = field(default_factory=time.time)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


class DownloadManager:
    """Thread-safe local download queue powered by yt-dlp."""

    def __init__(
        self,
        download_dir: Path | None = None,
        max_concurrent: int = 2,
        max_history: int = 50,
    ) -> None:
        default_dir = Path.home() / "Downloads" / "PulseFetch"
        self.download_dir = (download_dir or default_dir).resolve()
        self.download_dir.mkdir(parents=True, exist_ok=True)
        self._semaphore = threading.Semaphore(max(1, max_concurrent))
        self._max_history = max_history
        self._lock = threading.Lock()
        self._jobs: dict[str, DownloadJob] = {}
        self._cancel_events: dict[str, threading.Event] = {}

    def set_download_dir(self, new_dir: str) -> Path:
        candidate = Path(new_dir).expanduser().resolve()
        candidate.mkdir(parents=True, exist_ok=True)
        with self._lock:
            self.download_dir = candidate
        return candidate

    def inspect_url(self, raw_url: str) -> dict[str, Any]:
        canonical_url, _ = normalize_youtube_url(raw_url)
        yt_dlp = _import_ytdlp()
        ydl_opts = {
            "quiet": True,
            "no_warnings": True,
            "noplaylist": True,
            "skip_download": True,
            "extract_flat": False,
            "socket_timeout": 20,
        }
        try:
            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                info = ydl.extract_info(canonical_url, download=False)
        except Exception as exc:
            msg = str(exc)
            if "DRM" in msg.upper():
                raise DRMProtectedError("این محتوا دارای محافظت DRM است و پشتیبانی نمی‌شود.") from exc
            raise DownloaderError(f"خطا در دریافت اطلاعات ویدیو: {msg[:240]}") from exc

        if not isinstance(info, dict):
            raise DownloaderError("اطلاعات معتبری برای این ویدیو دریافت نشد.")

        return build_formats_summary(info, is_ffmpeg_available())

    def enqueue(
        self,
        *,
        url: str,
        mode: str,
        format_id: str,
        container: str = "mp4",
        title: str = "",
        thumbnail: str = "",
        embed_thumbnail: bool = True,
        subtitle_lang: str | None = None,
    ) -> dict[str, Any]:
        canonical_url, video_id = normalize_youtube_url(url)
        _import_ytdlp()

        if mode not in {"video", "audio"}:
            raise DownloaderError("حالت دانلود باید video یا audio باشد.")

        ffmpeg_ready = is_ffmpeg_available()
        container = (container or "mp4").lower()
        if container not in ALLOWED_CONTAINERS:
            container = "mp4"

        if subtitle_lang:
            subtitle_lang = subtitle_lang.strip()
            if not re.match(r"^[A-Za-z0-9-]{2,15}$", subtitle_lang):
                subtitle_lang = None

        if mode == "video":
            match = re.match(r"^video-(\d{3,4})$", format_id or "")
            if not match:
                raise DownloaderError("کیفیت ویدیوی انتخاب‌شده نامعتبر است.")
            height = int(match.group(1))
            if not (144 <= height <= 4320):
                raise DownloaderError("رزولوشن انتخاب‌شده خارج از محدوده مجاز است.")
            quality_label = f"{height}p · {container.upper()}"
        else:
            if format_id not in ALLOWED_AUDIO_FORMATS:
                raise DownloaderError("فرمت صوتی انتخاب‌شده نامعتبر است.")
            preset = next(p for p in AUDIO_PRESETS if p["id"] == format_id)
            if preset["requires_ffmpeg"] and not ffmpeg_ready:
                raise DependencyMissingError(
                    "برای تبدیل به این فرمت صوتی، نصب ffmpeg روی سیستم الزامی است."
                )
            quality_label = preset["label"]

        job_id = uuid.uuid4().hex[:12]
        job = DownloadJob(
            id=job_id,
            url=canonical_url,
            video_id=video_id,
            title=title.strip() or f"YouTube ({video_id})",
            thumbnail=thumbnail.strip(),
            mode=mode,
            format_id=format_id,
            quality_label=quality_label,
            container=container,
            embed_thumbnail=bool(embed_thumbnail),
            subtitle_lang=subtitle_lang,
        )
        cancel_event = threading.Event()

        with self._lock:
            self._jobs[job_id] = job
            self._cancel_events[job_id] = cancel_event
            self._prune_history_locked()

        worker = threading.Thread(
            target=self._run_job,
            args=(job_id, cancel_event),
            daemon=True,
            name=f"pulsefetch-{job_id}",
        )
        worker.start()
        return job.to_dict()

    def _prune_history_locked(self) -> None:
        if len(self._jobs) <= self._max_history:
            return
        finished = [
            j
            for j in self._jobs.values()
            if j.status in {"completed", "cancelled", "error"}
        ]
        finished.sort(key=lambda j: j.updated_at)
        while len(self._jobs) > self._max_history and finished:
            victim = finished.pop(0)
            self._jobs.pop(victim.id, None)
            self._cancel_events.pop(victim.id, None)

    def list_jobs(self) -> list[dict[str, Any]]:
        with self._lock:
            jobs = sorted(self._jobs.values(), key=lambda j: j.created_at, reverse=True)
            return [j.to_dict() for j in jobs]

    def get_job(self, job_id: str) -> dict[str, Any] | None:
        with self._lock:
            job = self._jobs.get(job_id)
            return job.to_dict() if job else None

    def cancel(self, job_id: str) -> dict[str, Any]:
        with self._lock:
            job = self._jobs.get(job_id)
            event = self._cancel_events.get(job_id)
            if not job or not event:
                raise DownloaderError("تسک موردنظر پیدا نشد.")
            if job.status in {"completed", "cancelled", "error"}:
                return job.to_dict()
            event.set()
            job.status = "cancelled"
            job.stage_label = "لغو شد"
            job.updated_at = time.time()
            return job.to_dict()

    def clear_finished(self) -> int:
        with self._lock:
            to_delete = [
                jid
                for jid, job in self._jobs.items()
                if job.status in {"completed", "cancelled", "error"}
            ]
            for jid in to_delete:
                self._jobs.pop(jid, None)
                self._cancel_events.pop(jid, None)
            return len(to_delete)

    def resolve_safe_path(self, raw_path: str | None) -> Path:
        with self._lock:
            base_dir = self.download_dir
        if not raw_path:
            return base_dir
        candidate = Path(raw_path).resolve()
        try:
            candidate.relative_to(base_dir)
        except ValueError as exc:
            raise DownloaderError("مسیر فایل خارج از پوشه مجاز دانلود است.") from exc
        if not candidate.exists():
            return base_dir
        return candidate

    def _update_job(self, job_id: str, updater: Callable[[DownloadJob], None]) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return
            updater(job)
            job.updated_at = time.time()

    def _run_job(self, job_id: str, cancel_event: threading.Event) -> None:
        acquired = False
        try:
            self._semaphore.acquire()
            acquired = True

            if cancel_event.is_set():
                raise DownloadCancelledError()

            with self._lock:
                job = self._jobs.get(job_id)
                if not job:
                    return
                snapshot = asdict(job)
                output_dir = self.download_dir

            output_dir.mkdir(parents=True, exist_ok=True)
            yt_dlp = _import_ytdlp()
            ffmpeg_ready = is_ffmpeg_available()

            final_paths: list[str] = []

            def progress_hook(data: dict[str, Any]) -> None:
                if cancel_event.is_set():
                    raise DownloadCancelledError()
                status = data.get("status")
                if status == "downloading":
                    downloaded = int(data.get("downloaded_bytes") or 0)
                    total = data.get("total_bytes") or data.get("total_bytes_estimate")
                    total_int = int(total) if total else None
                    pct = (downloaded / total_int * 100.0) if total_int else 0.0
                    speed = data.get("speed")
                    eta = data.get("eta")

                    def apply_dl(j: DownloadJob) -> None:
                        j.status = "downloading"
                        j.downloaded_bytes = downloaded
                        j.total_bytes = total_int
                        j.percent = round(min(99.5, max(0.0, pct)), 1)
                        j.speed_bps = float(speed) if speed else None
                        j.eta_seconds = int(eta) if eta is not None else None
                        j.stage_label = "در حال دانلود..."

                    self._update_job(job_id, apply_dl)
                elif status == "finished":
                    filename = data.get("filename")
                    if filename:
                        final_paths.append(filename)

                    def apply_fin(j: DownloadJob) -> None:
                        j.status = "processing"
                        j.percent = 99.0
                        j.speed_bps = None
                        j.eta_seconds = 0
                        j.stage_label = "در حال ترکیب و نهایی‌سازی با FFmpeg..."

                    self._update_job(job_id, apply_fin)

            def postprocessor_hook(data: dict[str, Any]) -> None:
                if cancel_event.is_set():
                    raise DownloadCancelledError()
                if data.get("status") == "finished":
                    info_dict = data.get("info_dict") or {}
                    filepath = info_dict.get("filepath")
                    if filepath:
                        final_paths.append(filepath)

            self._update_job(
                job_id,
                lambda j: (
                    setattr(j, "status", "downloading"),
                    setattr(j, "stage_label", "در حال اتصال به یوتیوب..."),
                ),
            )

            outtmpl = str(output_dir / "%(title).120B [%(id)s].%(ext)s")
            ydl_opts: dict[str, Any] = {
                "outtmpl": outtmpl,
                "noplaylist": True,
                "quiet": True,
                "no_warnings": True,
                "progress_hooks": [progress_hook],
                "postprocessor_hooks": [postprocessor_hook],
                "retries": 3,
                "fragment_retries": 3,
                "concurrent_fragment_downloads": 4,
                "socket_timeout": 20,
                "restrictfilenames": False,
                "windowsfilenames": True,
            }

            postprocessors: list[dict[str, Any]] = []
            if snapshot["mode"] == "video":
                height = int(snapshot["format_id"].split("-", 1)[1])
                container = snapshot["container"]
                ydl_opts["format"] = _build_video_format_selector(height, container, ffmpeg_ready)
                if ffmpeg_ready:
                    ydl_opts["merge_output_format"] = container
                    if container == "mp4":
                        ydl_opts["postprocessor_args"] = {
                            "merger": ["-movflags", "+faststart"],
                        }
                    postprocessors.append({"key": "FFmpegMetadata", "add_metadata": True})
            else:
                preset_id = snapshot["format_id"]
                if preset_id.startswith("mp3-"):
                    bitrate = preset_id.split("-", 1)[1]
                    ydl_opts["format"] = "bestaudio/best"
                    postprocessors.append(
                        {
                            "key": "FFmpegExtractAudio",
                            "preferredcodec": "mp3",
                            "preferredquality": bitrate,
                        }
                    )
                elif preset_id == "m4a":
                    ydl_opts["format"] = "bestaudio[ext=m4a]/bestaudio/best"
                    if ffmpeg_ready:
                        postprocessors.append(
                            {
                                "key": "FFmpegExtractAudio",
                                "preferredcodec": "m4a",
                                "preferredquality": "192",
                            }
                        )
                elif preset_id in {"opus", "flac", "wav"}:
                    ydl_opts["format"] = "bestaudio/best"
                    postprocessors.append(
                        {
                            "key": "FFmpegExtractAudio",
                            "preferredcodec": preset_id,
                        }
                    )

                if ffmpeg_ready:
                    postprocessors.append({"key": "FFmpegMetadata", "add_metadata": True})
                    if snapshot["embed_thumbnail"] and preset_id != "wav":
                        ydl_opts["writethumbnail"] = True
                        postprocessors.append({"key": "EmbedThumbnail"})

            if snapshot["subtitle_lang"]:
                ydl_opts["writesubtitles"] = True
                ydl_opts["writeautomaticsub"] = True
                ydl_opts["subtitleslangs"] = [snapshot["subtitle_lang"]]
                ydl_opts["subtitlesformat"] = "srt/vtt/best"

            if postprocessors:
                ydl_opts["postprocessors"] = postprocessors

            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                info = ydl.extract_info(snapshot["url"], download=True)
                if isinstance(info, dict) and info.get("drm"):
                    raise DRMProtectedError("این محتوا دارای محافظت DRM است و پشتیبانی نمی‌شود.")
                if isinstance(info, dict):
                    resolved_title = info.get("title") or snapshot["title"]
                    self._update_job(job_id, lambda j: setattr(j, "title", resolved_title))
                    if not final_paths:
                        prepared = ydl.prepare_filename(info)
                        if prepared:
                            final_paths.append(prepared)

            if cancel_event.is_set():
                raise DownloadCancelledError()

            chosen_path = None
            for candidate in reversed(final_paths):
                if candidate and os.path.exists(candidate):
                    chosen_path = str(Path(candidate).resolve())
                    break

            # Guarantee Windows Media Player playback (H.264 + yuv420p + AAC + faststart) for MP4.
            if (
                chosen_path
                and snapshot["mode"] == "video"
                and snapshot["container"] == "mp4"
                and ffmpeg_ready
                and not cancel_event.is_set()
            ):
                self._update_job(
                    job_id,
                    lambda j: (
                        setattr(j, "status", "processing"),
                        setattr(j, "percent", 99.5),
                        setattr(j, "stage_label", "بررسی سازگاری H.264/AAC برای Windows Media Player..."),
                    ),
                )
                ensure_wmp_compatible_mp4(chosen_path)

            if cancel_event.is_set():
                raise DownloadCancelledError()

            def mark_done(j: DownloadJob) -> None:
                j.status = "completed"
                j.percent = 100.0
                j.speed_bps = None
                j.eta_seconds = 0
                j.stage_label = "دانلود کامل شد"
                j.output_path = chosen_path
                j.filename = Path(chosen_path).name if chosen_path else None

            self._update_job(job_id, mark_done)
        except DownloadCancelledError:
            self._update_job(
                job_id,
                lambda j: (
                    setattr(j, "status", "cancelled"),
                    setattr(j, "stage_label", "لغو شد"),
                    setattr(j, "speed_bps", None),
                ),
            )
        except DRMProtectedError as exc:
            self._update_job(
                job_id,
                lambda j: (
                    setattr(j, "status", "error"),
                    setattr(j, "stage_label", "خطا (DRM)"),
                    setattr(j, "error", str(exc)),
                ),
            )
        except Exception as exc:
            self._update_job(
                job_id,
                lambda j: (
                    setattr(j, "status", "error"),
                    setattr(j, "stage_label", "خطا در دانلود"),
                    setattr(j, "error", str(exc)[:300]),
                ),
            )
        finally:
            if acquired:
                self._semaphore.release()
