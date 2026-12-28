# PulseFetch — YouTube Media Downloader (Chrome MV3 + Cyberpunk HUD)

A **Manifest V3** Chrome extension paired with a lightweight local companion server (**Python stdlib + `yt-dlp` + `FFmpeg`**) for downloading public, non-DRM YouTube videos in **all available qualities** (`8K / 4K / 2K / 1080p60 / 720p / 480p / 360p / 240p / 144p`) and extracting audio (`MP3 / M4A / OPUS / FLAC / WAV`), styled with a high-contrast **Cyberpunk: Edgerunners-inspired tactical HUD**.

---

## Highlights

- **All Video Qualities & HDR:** Automatic inspection up to `8K / 4K / 2K / 1080p60`, codec badges (`AV1`, `VP9`, `H.264`), `HDR` indicator, estimated file size, and optional subtitle download.
- **Windows Media Player Compatible (`WMP-SAFE`):** `MP4` downloads prioritize native `H.264 (avc1) + AAC (mp4a)` streams and automatically transcode non-H.264/non-AAC streams (via `ffprobe` + `ffmpeg` with `yuv420p` and `+faststart`) so video + audio play cleanly in **Windows Media Player**, QuickTime, mobile players, and TVs — no blank video screen!
  - Choose `MKV` or `WEBM` whenever you want raw original codecs without re-encoding.
- **Pro Audio Extraction:** `MP3 (320 / 192 / 128 kbps)`, `M4A (AAC)`, `OPUS`, `FLAC`, and `WAV` with optional embedded thumbnail cover art and metadata tags.
- **Cyberpunk Tactical HUD (`Night City` / `Corp Light`):**
  - Chamfered 45° polygon geometry (`clip-path`), hazard-yellow `#fcee0a` / cyan `#00f0ff` / obsidian `#07080d` palette, plus high-contrast **Corp Light** theme.
  - GPU-composited motion (`transform`, `opacity`, `clip-path`): drifting grid, CRT scanlines, **Sandevistan sweep**, title glitch, **20-bar segmented VU progress meter**, manual `FX` toggle, and `prefers-reduced-motion` support.
  - Local-first typography (zero external CDN requests) and pure vector SVG icons.
- **Seamless YouTube Integration:** Injects a chamfered **Download** button on YouTube Watch & Shorts pages with an isolated `Shadow DOM` quick-extract modal, plus a right-click context menu for one-click `MP3 320 kbps` extraction.
- **Zero Heavy Server Dependencies:** Runs on Python's built-in `ThreadingHTTPServer` — the only Python package required is `yt-dlp`.

## Architecture

```mermaid
flowchart LR
    YT["YouTube / Shorts Page"] --> CS["Content Script (Button + Shadow DOM Modal)"]
    Popup["Popup HUD (Night City / Corp Light)"] --> SW["Background Service Worker (MV3)"]
    CS --> SW
    SW --> API["Local Server 127.0.0.1:47821 (Python stdlib)"]
    API --> YD["yt-dlp (non-DRM only)"]
    YD --> FF["FFmpeg / ffprobe (Mux, WMP H.264/AAC, Audio, Cover Art)"]
    FF --> Disk["~/Downloads/PulseFetch"]
```

## Security & Scope

- Local server binds exclusively to `127.0.0.1:47821`.
- Enforces `Origin` allowlisting (`chrome-extension://`, `localhost`, `127.0.0.1`) and a required `X-PulseFetch-Client: 1` header on mutating endpoints.
- Strict YouTube hostname allowlist (`youtube.com`, `youtu.be`, `m.youtube.com`, `music.youtube.com`) and single-video canonicalization (`noplaylist: true`).
- Path traversal protection when revealing downloaded files.
- No `innerHTML` with untrusted data, no `eval`, no external telemetry, no browser cookie reading.
- **Explicitly refuses DRM-protected streams** (no Widevine / paywall circumvention).

## Quick Start (60 seconds)

### 1. Start the local companion server

- **Windows:** Double-click `server\start_server.bat` (automatically creates `.venv`, installs/updates `yt-dlp`, checks `ffmpeg`, and starts the server on `http://127.0.0.1:47821`).
- **macOS / Linux:**

```bash
cd server
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python3 server.py
```

> `FFmpeg` (`ffmpeg` + `ffprobe`) is recommended for `1080p+/4K` merging, `WMP-SAFE` H.264/AAC conversion, and `MP3/OPUS/FLAC/WAV` extraction (`winget install Gyan.FFmpeg` on Windows). Without `FFmpeg`, progressive streams (typically up to `720p`) and `M4A` remain available.

### 2. Load the extension in Chrome

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked** and select the `extension/` folder.

### 3. Run tests

```bash
python -m unittest discover -s tests -v
```

## Project Structure

```text
├── extension/
│   ├── manifest.json       # Chrome Manifest V3
│   ├── background.js       # Service worker, badge counter, notifications, context menu
│   ├── content.js / .css   # YouTube & Shorts button + Shadow DOM quick-extract modal
│   ├── popup.html / .css / .js
│   └── icons/              # 16 / 48 / 128px chamfered HUD icons
├── server/
│   ├── server.py           # Local HTTP API (Python stdlib)
│   ├── downloader.py       # yt-dlp wrapper, WMP H.264/AAC guard, async queue
│   ├── requirements.txt
│   └── start_server.bat    # One-click Windows launcher
└── tests/
    └── test_downloader.py  # Unit & live HTTP security tests
```

---

## راهنمای کوتاه فارسی

- **هدف:** دانلود شخصی محتوای عمومی غیردارای `DRM` با تمام کیفیت‌ها (`8K/4K/1080p60` و صوت `MP3/M4A/OPUS/FLAC/WAV`) و رابط کاربری الهام‌گرفته از `Cyberpunk: Edgerunners`.
- **سازگار با `Windows Media Player`:** خروجی `MP4` به‌طور خودکار با `H.264 + yuv420p + AAC + faststart` ذخیره می‌شود تا بدون نیاز به `KMPlayer/PotPlayer` هم تصویر و صدا پخش شوند.
- **راه‌اندازی سریع:** فایل `server\start_server.bat` را اجرا کنید، سپس در `chrome://extensions` حالت `Developer mode` را روشن کرده و پوشه `extension/` را با `Load unpacked` بارگذاری کنید.

## Disclaimer

This tool is intended for personal, offline viewing of public non-DRM content (such as educational videos, Creative Commons media, or your own uploads). It does not bypass DRM, paywalls, or access controls. Please respect content creators' rights and platform terms of service.

## License

[MIT](LICENSE)
