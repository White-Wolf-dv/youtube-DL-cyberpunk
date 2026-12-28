"""Unit and HTTP API integration tests for PulseFetch."""

from __future__ import annotations

import json
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

PROJECT_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PROJECT_ROOT / "server"))

from downloader import (  # noqa: E402
    DRMProtectedError,
    DownloaderError,
    DownloadManager,
    InvalidURLError,
    _build_video_format_selector,
    build_formats_summary,
    extract_video_id,
    normalize_youtube_url,
    sanitize_filename,
)
from server import create_server, is_allowed_origin  # noqa: E402


class TestUrlAndFilenameValidation(unittest.TestCase):
    def test_valid_youtube_urls(self) -> None:
        cases = [
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "https://youtube.com/watch?v=dQw4w9WgXcQ&list=PL123&t=30",
            "https://m.youtube.com/watch?v=dQw4w9WgXcQ",
            "https://music.youtube.com/watch?v=dQw4w9WgXcQ",
            "https://youtu.be/dQw4w9WgXcQ?si=abc",
            "https://www.youtube.com/shorts/dQw4w9WgXcQ",
            "https://www.youtube.com/live/dQw4w9WgXcQ",
            "https://www.youtube.com/embed/dQw4w9WgXcQ",
        ]
        for url in cases:
            canonical, vid = normalize_youtube_url(url)
            self.assertEqual(vid, "dQw4w9WgXcQ")
            self.assertEqual(canonical, "https://www.youtube.com/watch?v=dQw4w9WgXcQ")

    def test_rejects_invalid_or_non_youtube_urls(self) -> None:
        bad_urls = [
            "",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "https://evil.example.com/watch?v=dQw4w9WgXcQ",
            "https://www.youtube.com.evil.com/watch?v=dQw4w9WgXcQ",
            "https://www.youtube.com/playlist?list=PL123456",
            "https://www.youtube.com/watch?v=short",
            "https://youtu.be/",
        ]
        for url in bad_urls:
            with self.assertRaises(InvalidURLError, msg=f"Should reject {url}"):
                extract_video_id(url)

    def test_sanitize_filename(self) -> None:
        self.assertEqual(sanitize_filename('My Video: "4K"? / Best*'), "My Video_ _4K__ _ Best_")
        self.assertEqual(sanitize_filename("   ...  "), "youtube_media")
        self.assertLessEqual(len(sanitize_filename("a" * 300, max_len=50)), 50)


class TestFormatsSummary(unittest.TestCase):
    def _sample_info(self) -> dict:
        return {
            "id": "dQw4w9WgXcQ",
            "title": "Sample 4K Video",
            "uploader": "Test Channel",
            "duration": 120,
            "thumbnail": "https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg",
            "formats": [
                {
                    "format_id": "18",
                    "ext": "mp4",
                    "height": 360,
                    "width": 640,
                    "fps": 30,
                    "vcodec": "avc1.42001E",
                    "acodec": "mp4a.40.2",
                    "tbr": 600,
                },
                {
                    "format_id": "22",
                    "ext": "mp4",
                    "height": 720,
                    "width": 1280,
                    "fps": 30,
                    "vcodec": "avc1.64001F",
                    "acodec": "mp4a.40.2",
                    "tbr": 1500,
                },
                {
                    "format_id": "299",
                    "ext": "mp4",
                    "height": 1080,
                    "width": 1920,
                    "fps": 60,
                    "vcodec": "avc1.64002a",
                    "acodec": "none",
                    "vbr": 4500,
                    "tbr": 4500,
                },
                {
                    "format_id": "315",
                    "ext": "webm",
                    "height": 2160,
                    "width": 3840,
                    "fps": 60,
                    "dynamic_range": "HDR10",
                    "vcodec": "vp09.02.51.10",
                    "acodec": "none",
                    "vbr": 16000,
                    "tbr": 16000,
                },
                {
                    "format_id": "251",
                    "ext": "webm",
                    "vcodec": "none",
                    "acodec": "opus",
                    "abr": 160,
                    "tbr": 160,
                },
            ],
            "subtitles": {"en": [{"name": "English"}], "fa": [{"name": "Persian"}]},
            "automatic_captions": {"de": [{"name": "German"}]},
        }

    def test_with_ffmpeg_includes_all_qualities_and_audio(self) -> None:
        summary = build_formats_summary(self._sample_info(), ffmpeg_ready=True)
        heights = [v["height"] for v in summary["video_formats"]]
        self.assertEqual(heights, [2160, 1080, 720, 360])
        self.assertTrue(summary["video_formats"][0]["hdr"])
        self.assertEqual(summary["video_formats"][0]["tier"], "4K")
        self.assertEqual(summary["video_formats"][1]["fps"], 60)
        self.assertTrue(all(a["available"] for a in summary["audio_formats"]))
        self.assertEqual([s["code"] for s in summary["subtitles"][:2]], ["fa", "en"])

    def test_without_ffmpeg_uses_progressive_only(self) -> None:
        summary = build_formats_summary(self._sample_info(), ffmpeg_ready=False)
        heights = [v["height"] for v in summary["video_formats"]]
        self.assertEqual(heights, [720, 360])
        self.assertFalse(any(v["requires_merge"] for v in summary["video_formats"]))
        available_audio = [a["id"] for a in summary["audio_formats"] if a["available"]]
        self.assertEqual(available_audio, ["m4a"])

    def test_refuses_drm_content(self) -> None:
        info = {"id": "abc12345678", "drm": True, "formats": []}
        with self.assertRaises(DRMProtectedError):
            build_formats_summary(info, ffmpeg_ready=True)

        info_all_drm = {
            "id": "abc12345678",
            "formats": [{"format_id": "1", "has_drm": True, "vcodec": "avc1", "acodec": "mp4a"}],
        }
        with self.assertRaises(DRMProtectedError):
            build_formats_summary(info_all_drm, ffmpeg_ready=True)

    def test_mp4_selector_prioritizes_h264_aac_for_wmp(self) -> None:
        selector = _build_video_format_selector(1080, "mp4", ffmpeg_ready=True)
        self.assertTrue(selector.startswith("bestvideo[height<=1080][vcodec^=avc1][ext=mp4]+bestaudio[acodec^=mp4a]/"))
        no_ff = _build_video_format_selector(720, "mp4", ffmpeg_ready=False)
        self.assertIn("vcodec^=avc1", no_ff)


class TestSecurityAndServerAPI(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.manager = DownloadManager(Path(self.tmpdir.name))
        self.server = create_server("127.0.0.1", 0, self.manager)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.tmpdir.cleanup()

    def _req(
        self,
        method: str,
        path: str,
        body: dict | None = None,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, dict]:
        url = f"http://127.0.0.1:{self.port}{path}"
        hdrs = headers.copy() if headers else {}
        data = None
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            hdrs.setdefault("Content-Type", "application/json")
        req = Request(url, data=data, headers=hdrs, method=method)
        try:
            with urlopen(req, timeout=5) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except HTTPError as err:
            with err:
                return err.code, json.loads(err.read().decode("utf-8"))

    def test_origin_allowlist(self) -> None:
        self.assertTrue(is_allowed_origin(None))
        self.assertTrue(is_allowed_origin("chrome-extension://abcdefghijklmnop"))
        self.assertTrue(is_allowed_origin("http://127.0.0.1:47821"))
        self.assertTrue(is_allowed_origin("http://localhost:3000"))
        self.assertFalse(is_allowed_origin("https://evil.example.com"))

    def test_path_traversal_blocked(self) -> None:
        with self.assertRaises(DownloaderError):
            self.manager.resolve_safe_path(str(Path(self.tmpdir.name).parent / "outside.txt"))

    def test_health_and_jobs_endpoints(self) -> None:
        status, data = self._req("GET", "/api/health")
        self.assertEqual(status, 200)
        self.assertTrue(data["ok"])
        self.assertEqual(data["service"], "PulseFetch Companion")

        status, jobs = self._req("GET", "/api/jobs")
        self.assertEqual(status, 200)
        self.assertEqual(jobs["jobs"], [])

    def test_post_requires_client_header_and_valid_origin(self) -> None:
        status, data = self._req("POST", "/api/formats", {"url": "https://youtu.be/dQw4w9WgXcQ"})
        self.assertEqual(status, 403)
        self.assertFalse(data["ok"])

        status, data = self._req(
            "GET",
            "/api/health",
            headers={"Origin": "https://malicious.site"},
        )
        self.assertEqual(status, 403)
        self.assertFalse(data["ok"])

    def test_formats_rejects_invalid_url(self) -> None:
        status, data = self._req(
            "POST",
            "/api/formats",
            {"url": "https://evil.example.com/watch?v=dQw4w9WgXcQ"},
            headers={"X-PulseFetch-Client": "1"},
        )
        self.assertEqual(status, 400)
        self.assertFalse(data["ok"])


if __name__ == "__main__":
    unittest.main()
