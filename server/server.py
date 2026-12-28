"""Localhost HTTP companion server for the PulseFetch Chrome extension.

Uses only the Python standard library (+ yt-dlp at runtime) for maximum
compatibility and zero fragile wheel dependencies.
"""

from __future__ import annotations

import json
import os
import platform
import subprocess
import sys
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from downloader import (
    DownloaderError,
    DownloadManager,
    get_ytdlp_version,
    is_ffmpeg_available,
)

SERVER_VERSION = "1.0.0"
DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = int(os.environ.get("PULSEFETCH_PORT", "47821"))
MAX_BODY_BYTES = 64 * 1024


def is_allowed_origin(origin: str | None) -> bool:
    """Allow Chrome extensions and localhost; reject arbitrary web origins."""
    if not origin:
        return True
    if origin.startswith("chrome-extension://"):
        return True
    parsed = urlparse(origin)
    return parsed.scheme in {"http", "https"} and (parsed.hostname or "").lower() in {
        "127.0.0.1",
        "localhost",
    }


def open_in_file_manager(target: Path) -> None:
    system = platform.system().lower()
    if system == "windows":
        if target.is_file():
            subprocess.Popen(["explorer", "/select,", str(target)])
        else:
            os.startfile(str(target))  # type: ignore[attr-defined]
    elif system == "darwin":
        if target.is_file():
            subprocess.Popen(["open", "-R", str(target)])
        else:
            subprocess.Popen(["open", str(target)])
    else:
        folder = target.parent if target.is_file() else target
        subprocess.Popen(["xdg-open", str(folder)])


def create_handler(manager: DownloadManager) -> type[BaseHTTPRequestHandler]:
    class PulseFetchHandler(BaseHTTPRequestHandler):
        server_version = f"PulseFetch/{SERVER_VERSION}"

        def log_message(self, format: str, *args: Any) -> None:
            if os.environ.get("PULSEFETCH_QUIET") == "1":
                return
            sys.stdout.write(f"[PulseFetch] {self.address_string()} - {format % args}\n")
            sys.stdout.flush()

        def _origin_ok(self) -> bool:
            return is_allowed_origin(self.headers.get("Origin"))

        def _set_cors_headers(self) -> None:
            origin = self.headers.get("Origin")
            if origin and is_allowed_origin(origin):
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header(
                "Access-Control-Allow-Headers",
                "Content-Type, X-PulseFetch-Client",
            )
            self.send_header("Access-Control-Max-Age", "600")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Cache-Control", "no-store")

        def _send_json(self, status: int, payload: dict[str, Any]) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self._set_cors_headers()
            self.end_headers()
            self.wfile.write(body)

        def _read_json_body(self) -> dict[str, Any]:
            raw_len = self.headers.get("Content-Length")
            if not raw_len:
                return {}
            try:
                length = int(raw_len)
            except ValueError as exc:
                raise DownloaderError("هدر Content-Length نامعتبر است.") from exc
            if length < 0 or length > MAX_BODY_BYTES:
                raise DownloaderError("حجم درخواست بیش از حد مجاز است.")
            raw = self.rfile.read(length)
            if not raw:
                return {}
            try:
                parsed = json.loads(raw.decode("utf-8"))
            except Exception as exc:
                raise DownloaderError("بدنه JSON نامعتبر است.") from exc
            if not isinstance(parsed, dict):
                raise DownloaderError("بدنه درخواست باید یک آبجکت JSON باشد.")
            return parsed

        def _drain_request_body(self) -> None:
            raw_len = self.headers.get("Content-Length")
            if not raw_len:
                return
            try:
                length = int(raw_len)
            except ValueError:
                return
            if 0 < length <= MAX_BODY_BYTES:
                self.rfile.read(length)

        def _require_client_header(self) -> bool:
            if self.headers.get("X-PulseFetch-Client") != "1":
                self._drain_request_body()
                self._send_json(
                    HTTPStatus.FORBIDDEN,
                    {"ok": False, "error": "درخواست نامعتبر است (هدر امنیتی ارسال نشده)."},
                )
                return False
            return True

        def do_OPTIONS(self) -> None:
            if not self._origin_ok():
                self._send_json(HTTPStatus.FORBIDDEN, {"ok": False, "error": "Origin مجاز نیست."})
                return
            self.send_response(HTTPStatus.NO_CONTENT)
            self._set_cors_headers()
            self.end_headers()

        def do_GET(self) -> None:
            if not self._origin_ok():
                self._send_json(HTTPStatus.FORBIDDEN, {"ok": False, "error": "Origin مجاز نیست."})
                return

            path = urlparse(self.path).path
            if path == "/api/health":
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "service": "PulseFetch Companion",
                        "version": SERVER_VERSION,
                        "ytdlp_version": get_ytdlp_version(),
                        "ffmpeg_available": is_ffmpeg_available(),
                        "download_dir": str(manager.download_dir),
                    },
                )
                return

            if path == "/api/jobs":
                self._send_json(HTTPStatus.OK, {"ok": True, "jobs": manager.list_jobs()})
                return

            if path.startswith("/api/jobs/"):
                job_id = path.rsplit("/", 1)[-1]
                job = manager.get_job(job_id)
                if not job:
                    self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "تسک پیدا نشد."})
                    return
                self._send_json(HTTPStatus.OK, {"ok": True, "job": job})
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "مسیر پیدا نشد."})

        def do_POST(self) -> None:
            if not self._origin_ok():
                self._drain_request_body()
                self._send_json(HTTPStatus.FORBIDDEN, {"ok": False, "error": "Origin مجاز نیست."})
                return
            if not self._require_client_header():
                return

            path = urlparse(self.path).path
            try:
                body = self._read_json_body()

                if path == "/api/formats":
                    url = body.get("url", "")
                    info = manager.inspect_url(url)
                    self._send_json(HTTPStatus.OK, {"ok": True, "data": info})
                    return

                if path == "/api/download":
                    job = manager.enqueue(
                        url=str(body.get("url", "")),
                        mode=str(body.get("mode", "video")),
                        format_id=str(body.get("format_id", "")),
                        container=str(body.get("container", "mp4")),
                        title=str(body.get("title", "")),
                        thumbnail=str(body.get("thumbnail", "")),
                        embed_thumbnail=bool(body.get("embed_thumbnail", True)),
                        subtitle_lang=body.get("subtitle_lang") or None,
                    )
                    self._send_json(HTTPStatus.ACCEPTED, {"ok": True, "job": job})
                    return

                if path == "/api/cancel":
                    job_id = str(body.get("job_id", ""))
                    job = manager.cancel(job_id)
                    self._send_json(HTTPStatus.OK, {"ok": True, "job": job})
                    return

                if path == "/api/clear-finished":
                    removed = manager.clear_finished()
                    self._send_json(HTTPStatus.OK, {"ok": True, "removed": removed})
                    return

                if path == "/api/open-folder":
                    raw_path = body.get("path")
                    safe_path = manager.resolve_safe_path(raw_path if isinstance(raw_path, str) else None)
                    open_in_file_manager(safe_path)
                    self._send_json(HTTPStatus.OK, {"ok": True, "path": str(safe_path)})
                    return

                if path == "/api/settings":
                    new_dir = body.get("download_dir")
                    if not isinstance(new_dir, str) or not new_dir.strip():
                        raise DownloaderError("مسیر پوشه دانلود نامعتبر است.")
                    updated = manager.set_download_dir(new_dir.strip())
                    self._send_json(HTTPStatus.OK, {"ok": True, "download_dir": str(updated)})
                    return

                self._send_json(HTTPStatus.NOT_FOUND, {"ok": False, "error": "مسیر پیدا نشد."})
            except DownloaderError as exc:
                self._send_json(exc.status_code, {"ok": False, "error": str(exc)})
            except Exception as exc:
                self._send_json(
                    HTTPStatus.INTERNAL_SERVER_ERROR,
                    {"ok": False, "error": f"خطای داخلی سرور: {str(exc)[:200]}"},
                )

    return PulseFetchHandler


def create_server(
    host: str = DEFAULT_HOST,
    port: int = DEFAULT_PORT,
    manager: DownloadManager | None = None,
) -> ThreadingHTTPServer:
    mgr = manager or DownloadManager()
    handler = create_handler(mgr)
    return ThreadingHTTPServer((host, port), handler)


def main() -> None:
    download_dir_env = os.environ.get("PULSEFETCH_DOWNLOAD_DIR")
    mgr = DownloadManager(Path(download_dir_env) if download_dir_env else None)
    server = create_server(DEFAULT_HOST, DEFAULT_PORT, mgr)
    print("==============================================")
    print(f"  PulseFetch Companion v{SERVER_VERSION}")
    print(f"  Listening : http://{DEFAULT_HOST}:{DEFAULT_PORT}")
    print(f"  Downloads : {mgr.download_dir}")
    print(f"  yt-dlp    : {get_ytdlp_version() or 'MISSING (install requirements.txt)'}")
    print(f"  FFmpeg    : {'OK' if is_ffmpeg_available() else 'NOT FOUND (720p/M4A fallback)'}")
    print("==============================================")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping PulseFetch Companion...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
