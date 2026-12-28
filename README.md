<div align="center">

<img src="extension/icons/icon128.png" width="84" alt="PulseFetch Logo" />

<h1>PulseFetch</h1>

<p><strong>100% Standalone Chrome MV3 YouTube Media Downloader — Zero External Apps</strong><br/>
Pure browser extension · Offline bundled <code>ffmpeg.wasm</code> · Side Panel &amp; Cyberpunk: Edgerunners Tactical HUD</p>

<p>
  <img src="https://img.shields.io/badge/Version-3.0.0-fcee0a?style=for-the-badge&labelColor=07080d" alt="Version 3.0.0" />
  <img src="https://img.shields.io/badge/Chrome-Manifest_V3-00ff9f?style=for-the-badge&labelColor=07080d" alt="Chrome Manifest V3" />
  <img src="https://img.shields.io/badge/Engine-ffmpeg.wasm_0.12-00f0ff?style=for-the-badge&labelColor=07080d" alt="ffmpeg.wasm 0.12" />
  <img src="https://img.shields.io/badge/License-MIT-ff2a5f?style=for-the-badge&labelColor=07080d" alt="MIT License" />
</p>

<p>
  <img src="https://github.com/White-Wolf-dv/White-Wolf-dv/blob/main/Gif/101.gif" width="500" alt="Section Divider" />
</p>

</div>

---

## 🚀 Overview

**PulseFetch v3.0** is a **100% standalone Manifest V3 Chrome extension** for downloading public, non-DRM YouTube videos and extracting audio entirely inside your browser. There is **no desktop `.exe`, no Python server, no `FFmpeg` installation, and no terminal window** required — simply load the `extension/` folder once on Windows, macOS, Linux, or ChromeOS and start downloading.

Ready-to-play progressive video streams and native audio tracks (`M4A` / `WEBM-OPUS`) go straight through `chrome.downloads` (`DIRECT` mode) with zero WebAssembly overhead and full Pause/Resume support. Adaptive high-resolution streams (`1080p / 2K / 4K / 8K`) and audio conversions (`MP3 / FLAC / WAV`) are fetched in `4 MB` `Range` chunks and muxed or encoded completely offline inside a hidden **MV3 Offscreen Document** powered by a locally bundled single-thread **`ffmpeg.wasm`** core.

---

## ✨ Key Features

### ⚡ Zero-App Browser-Only Engine
- **100% Standalone MV3:** Runs purely inside Chromium-based browsers — no companion app, no localhost server, no background scripts to run manually.
- **Dual Download Pipeline (`DIRECT` & `WASM`):** Automatically routes ready streams straight to `chrome.downloads` (`DIRECT`) and reserves the local `ffmpeg.wasm` worker (`WASM`) for adaptive muxing and audio transcoding.
- **Lossless High-Res Muxing (`-c copy`):** Combines separate `1080p / 2K / 4K / 8K` video and audio streams quickly without slow CPU re-encoding, with automatic `MP4 → MKV` fallback for `VP9` / `Opus` codec pairs.
- **Chunked Range Downloader:** Fetches `googlevideo.com` media in `4 MB` `Range` chunks with `AbortController` cancellation, live transfer speed, and ETA estimates.
- **Smart Live-Tab Inspection:** Reads the active YouTube tab's public `playerResponse` when available for instant zero-request scanning, with a fallback to YouTube's public InnerTube API (`IOS` / `ANDROID` / `WEB` clients) and a 4-minute in-memory cache.

### 🎧 Audio Extraction & Subtitles
- **Instant Native Audio (`DIRECT`):** Download `M4A (AAC)` and `WEBM (OPUS)` directly with zero conversion and full Pause/Resume controls.
- **Offline Audio Conversion (`WASM`):** Convert to `MP3 (320 / 192 / 128 kbps)`, `FLAC (lossless)`, and `WAV (PCM)` inside Chrome via `ffmpeg.wasm`.
- **Subtitle Extraction (`SRT`):** Downloads public caption tracks (manual or auto-generated) alongside videos or standalone, converting `VTT → SRT` in pure JavaScript.

### 🎨 Cyberpunk: Edgerunners Tactical HUD
- **Popup & Chrome Side Panel:** Works smoothly as both a compact `416px` toolbar popup and a persistent expandable **Side Panel** (`chrome.sidePanel`).
- **Dual High-Contrast Themes:** Switch seamlessly between **`Night City`** (obsidian void `#07080d`, hazard yellow `#fcee0a`, electric cyan `#00f0ff`) and **`Corp Light`** (high-contrast daylight HUD `#eceee6`).
- **GPU-Composited 60–144Hz Motion:** Chamfered 45° polygon geometry (`clip-path`), drifting grid, CRT scanlines, **Sandevistan sweep**, title glitch, **20-bar segmented VU progress meter**, manual `FX` toggle, and `prefers-reduced-motion` support.
- **Zero External Requests:** Local-first typography, pure vector SVG icons, and an isolated `Shadow DOM` modal injected cleanly onto YouTube Watch & Shorts pages.

---

## 📸 Screenshots

<div align="center">

| Extension Popup (`Night City`) | YouTube Quick-Extract Modal |
| :---: | :---: |
| *Screenshot placeholder: `doc/popup-night-city.png`* | *Screenshot placeholder: `doc/youtube-modal.png`* |

| Chrome Side Panel (`Corp Light`) | Download Queue & VU Progress |
| :---: | :---: |
| *Screenshot placeholder: `doc/sidepanel-corp-light.png`* | *Screenshot placeholder: `doc/queue-vu-meter.png`* |

</div>

> Screenshots are ready to be placed under `doc/` and linked above once captured.

---

## 📦 Requirements & Installation

| Requirement | Details |
| :--- | :--- |
| **Browser** | Google Chrome, Microsoft Edge, or Brave (Chromium with Manifest V3 `offscreen` + `sidePanel` support) |
| **Operating System** | Windows, macOS, Linux, or ChromeOS |
| **External Software** | **None** (zero `.exe`, Python, or system `FFmpeg` required) |

### Installation Steps
1. Download or clone this repository:
   ```bash
   git clone https://github.com/White-Wolf-dv/youtube-DL-cyberpunk.git
   ```
2. Open your browser's extension page: `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
3. Toggle **Developer mode** ON in the top-right corner.
4. Click **Load unpacked** and select the **`extension/`** folder inside the cloned repository.
5. Pin **PulseFetch** to your browser toolbar for one-click access.

> **Note on Bundle Size:** `extension/vendor/ffmpeg/ffmpeg-core.wasm` (~32 MB) is bundled locally so `ffmpeg.wasm` runs completely offline under Manifest V3's strict CSP (`script-src 'self' 'wasm-unsafe-eval'`).

---

## ⚡ Quick Usage

### Option 1 — Directly on YouTube (Watch & Shorts)
1. Open any public YouTube video or Short.
2. Click the yellow chamfered **دانلود** button injected next to the video actions (or on the Shorts action bar).
3. In the quick-extract modal, choose your output container (`MP4` / `MKV` / `WEBM`) and optional subtitle (`SRT`).
4. Click any quality card under **01 // VIDEO** (`DIRECT` or `WASM`) or **02 // AUDIO EXTRACT** to begin downloading into `Downloads/PulseFetch/`.

### Option 2 — Toolbar Popup or Side Panel
1. Click the **PulseFetch** toolbar icon (or the Side Panel button inside the header to keep it pinned alongside YouTube).
2. The current tab's YouTube link is scanned automatically — or click **چسباندن** (`Paste`) + **اسکن** (`Scan`) for any other YouTube URL.
3. Switch between **01 ویدیو**, **02 صوت**, and **03 صف** to download, monitor the 20-bar VU progress meter, Pause/Resume (`DIRECT` jobs), Cancel, or reveal saved files.

### Option 3 — Right-Click Context Menu
Right-click any YouTube page or video link to access:
- **دانلود سریع صوت (M4A مستقیم)** — instant native audio download
- **دانلود صوت MP3 320k (ffmpeg.wasm)** — high-bitrate MP3 conversion
- **باز کردن پنل کناری (Side Panel)** — open the persistent Side Panel

---

## ⚙️ Configuration & Controls

All user preferences and download history are persisted locally in `chrome.storage.local` — no account, no cloud sync, no telemetry.

| Control / Setting | Default | Behavior |
| :--- | :--- | :--- |
| **Theme Toggle** | `dark` (`Night City`) | Switches between `Night City` and `Corp Light`; persisted across sessions |
| **FX Toggle (`Sandevistan FX`)** | `on` | Enables or disables grid drift, scanlines, Sandevistan sweep, and glitch effects |
| **Container Selector** | `MP4` | Chooses `MP4`, `MKV`, or `WEBM` for muxed adaptive video (auto-switches `MP4 → MKV` if VP9/Opus cannot stream-copy) |
| **Subtitle Selector** | `None` | Downloads public manual/auto captions converted to `.srt` alongside the video |
| **Side Panel Button** | Popup view | Opens PulseFetch in Chrome's persistent Side Panel with fluid responsive layout |
| **Queue History (`pf_standalone_jobs_v3`)** | Max `60` jobs | Persists job statuses, progress, and download IDs in `chrome.storage.local` |
| **Output Location** | `Downloads/PulseFetch/` | Saved via `chrome.downloads` with `conflictAction: "uniquify"` to prevent overwrites |

---

## 🛠️ Technical Specs

### Download Pipeline Architecture

```mermaid
flowchart LR
    YT["YouTube / Shorts Tab"] --> CS["Content Script (Button + Shadow DOM)"]
    Popup["Popup / Side Panel HUD"] --> SW["Background Service Worker (MV3)"]
    CS --> SW
    SW --> EX["youtube_extractor.js (Live Player / InnerTube)"]
    EX -->|DIRECT: progressive MP4 / M4A / OPUS| DL["chrome.downloads API"]
    EX -->|WASM: adaptive 1080p+ / MP3 / FLAC / WAV| OFF["Offscreen Document (offscreen.html)"]
    OFF -->|4 MB Range chunks| GV["googlevideo.com"]
    OFF -->|Local offline single-thread| FF["vendor/ffmpeg (ffmpeg.wasm)"]
    FF -->|Blob URL -> Revoke on complete| DL
    DL --> Disk["Downloads/PulseFetch/"]
```

### Manifest V3 Permissions & Security

| Permission / Policy | Purpose |
| :--- | :--- |
| `activeTab`, `scripting` | Read active YouTube tab URL and live public `playerResponse` |
| `storage` | Persist theme, FX preference, and download queue history |
| `downloads` | Save files, track transfer progress, Pause/Resume/Cancel, reveal folder |
| `offscreen` | Host the local `ffmpeg.wasm` worker safely outside the Service Worker lifecycle |
| `alarms`, `notifications` | Reliable MV3 background progress polling and download completion alerts |
| `contextMenus`, `sidePanel` | Right-click quick actions and persistent Side Panel UI |
| `declarativeNetRequestWithHostAccess` | Omits the extension's `Origin` header strictly on its own `/youtubei/v1/player` requests so YouTube returns all adaptive qualities instead of `HTTP 403` |
| `host_permissions` | Strictly scoped to `youtube.com`, `m.youtube.com`, `music.youtube.com`, `youtu.be`, `*.googlevideo.com`, `i.ytimg.com` |
| **CSP** | `script-src 'self' 'wasm-unsafe-eval'; object-src 'self';` (no remote scripts, no `eval`, no CDN) |

### Supported Formats Matrix

| Category | Formats | Pipeline | Notes |
| :--- | :--- | :--- | :--- |
| **Progressive Video** | `360p` / `720p` (`MP4`) | `DIRECT` | Instant download, Pause/Resume, zero RAM overhead |
| **Adaptive Video** | `1080p60` / `2K` / `4K` / `8K` (`MP4` / `MKV` / `WEBM`) | `WASM` | Lossless `-c copy` mux via `ffmpeg.wasm` |
| **Native Audio** | `M4A (AAC)`, `WEBM (OPUS)` | `DIRECT` | Zero conversion, Pause/Resume supported |
| **Transcoded Audio** | `MP3 (320 / 192 / 128 kbps)`, `FLAC`, `WAV` | `WASM` | Offline conversion via `ffmpeg.wasm` |
| **Subtitles** | `SRT` (converted from public `VTT`) | `DIRECT` | Manual and auto-generated public captions |

### Design Tokens (`Night City` / `Corp Light`)

| Token | Night City (Dark) | Corp Light | Role |
| :--- | :--- | :--- | :--- |
| `--bg` | `#07080d` | `#eceee6` | Primary void / tactical canvas |
| `--panel` | `#0e121a` | `#f9faf6` | Card and toolbar surface |
| `--yellow` | `#fcee0a` | `#fcee0a` | Hazard primary accent (paired with `#07080d` ink) |
| `--cyan` | `#00f0ff` | `#007387` | Tactical secondary accent & active states |
| `--lime` | `#00ff9f` | `#007a4f` | Online / completed indicator |
| `--crimson` | `#ff2a5f` | `#c4123e` | Error / alert / cancel accent |

---

## 📂 Project Structure

```text
├── extension/
│   ├── manifest.json                   # Chrome Manifest V3 (v3.0.0)
│   ├── youtube_extractor.js            # Pure-JS public non-DRM YouTube inspector & VTT->SRT
│   ├── offscreen.html                  # Hidden MV3 document hosting ffmpeg.wasm
│   ├── offscreen.js                    # Chunked Range fetcher, WASM mux/convert & Blob manager
│   ├── background.js                   # Service worker, queue orchestrator, badge & notifications
│   ├── content.js / content.css        # YouTube Watch & Shorts button + Shadow DOM modal
│   ├── popup.html / popup.css / popup.js # Night City / Corp Light Popup & Side Panel HUD
│   ├── icons/
│   │   ├── icon16.png
│   │   ├── icon48.png
│   │   └── icon128.png
│   └── vendor/
│       └── ffmpeg/                     # Offline single-thread ffmpeg.wasm UMD bundle
│           ├── ffmpeg.js
│           ├── 814.ffmpeg.js
│           ├── ffmpeg-core.js
│           └── ffmpeg-core.wasm
├── .gitignore
├── LICENSE
└── README.md
```

---

## 🔧 Building from Source

No build step or bundler is required — the `extension/` folder is loaded directly as an unpacked Chrome extension.

### Automated CI/CD (GitHub Actions)
This repository currently contains pure static extension assets and does not require a compilation workflow. You can add a lightweight GitHub Actions check to run `node --check` across all scripts and validate `manifest.json` on every push.

### Local Verification
```bash
# Validate JavaScript syntax across all extension modules
node --check extension/youtube_extractor.js
node --check extension/offscreen.js
node --check extension/background.js
node --check extension/content.js
node --check extension/popup.js

# Verify manifest.json parses cleanly
node -e "const m = JSON.parse(require('fs').readFileSync('extension/manifest.json','utf8')); console.log(m.name, m.version);"
```

---

## 🩺 Troubleshooting

| Issue | Cause & Solution |
| :--- | :--- |
| **First `1080p` / `MP3` download takes a few extra seconds** | The local ~32 MB `ffmpeg-core.wasm` binary initializes once per browser session and stays warm for subsequent jobs. |
| **Large `4K / 8K` video fails during muxing** | `ffmpeg.wasm` processes streams inside browser RAM. Very large long videos (`>1 GB`) can hit tab memory limits — try `1080p` or shorter videos. |
| **Error: encrypted stream only (`جریان رمزگذاری‌شده`)** | YouTube periodically serves `signatureCipher`-only URLs for certain videos or regions. Reload the YouTube tab and retry so PulseFetch inspects the active player response. |
| **`MP4` download saved as `.mkv`** | `VP9`/`Opus` streams cannot be stream-copied (`-c copy`) into MP4. PulseFetch switches to `MKV` automatically to preserve lossless quality and avoid slow WASM re-encoding. |
| **YouTube button does not appear after updating** | Reload the extension in `chrome://extensions` and refresh the open YouTube tab. |
| **File location** | All completed files are saved inside your browser's default download folder under `Downloads/PulseFetch/`. |

---

## ⚠️ Disclaimer

This tool is intended strictly for personal, offline viewing of public, non-DRM content (such as educational videos, Creative Commons media, or your own uploads). It explicitly refuses DRM-protected media and does not bypass paywalls, private video access controls, or platform security mechanisms. Please respect content creators' rights and applicable terms of service.

---

<div align="center">
  <img src="https://github.com/White-Wolf-dv/White-Wolf-dv/blob/main/Gif/136.gif" width="500" alt="Section Divider" />
</div>

## 📄 License

This project is licensed under the **MIT License** — see the [LICENSE](LICENSE) file for details.

- You are free to use, copy, modify, merge, publish, and distribute this software subject to preserving the copyright and license notice.
- **Original Author:** `White-Wolf-dv`
- **Copyright:** © 2026 PulseFetch Contributors
