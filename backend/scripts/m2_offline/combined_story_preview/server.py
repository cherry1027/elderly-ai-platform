"""Loopback-only combined-story preview backed by local PostgreSQL fixtures."""

import argparse
import os
from pathlib import Path
import runpy
import sys
from urllib.parse import parse_qs

import httpx
import uvicorn
from fastapi.responses import FileResponse, PlainTextResponse
from starlette.middleware.trustedhost import TrustedHostMiddleware

HERE = Path(__file__).resolve().parent
BACKEND_DIR = HERE.parents[2]
sys.path.insert(0, str(BACKEND_DIR))

from app.core.config import Settings
from app.factory import create_app
from app.services.book_composer import compose_book
from tests.m2_harness import Bridge, MediaTransport, SECRET
from samples import CHAPTERS, ScriptedEditor


class PreviewSettings(Settings):
    @classmethod
    def settings_customise_sources(
        cls, settings_cls, init_settings, env_settings, dotenv_settings, file_secret_settings
    ):
        return (init_settings,)


def run(port: int):
    os.environ["MEMY_M2_OFFLINE"] = "1"
    runpy.run_path(str(HERE.parent / "sitecustomize.py"))

    bridge = Bridge()
    try:
        # Newest drafts are shown first. Seed backwards so the natural reading
        # order is visible while still letting the reader move any chapter.
        for language, chapters in CHAPTERS.items():
            for title, paragraphs in reversed(chapters):
                result = bridge.call(op="combinable_chapter", language=language,
                    title=title, text="\n\n".join(paragraphs))
                if not result.get("result", {}).get("draft_id"):
                    raise RuntimeError("Could not prepare the fictional chapter fixtures.")

        app = create_app(PreviewSettings(
            _env_file=None, m2_book_enabled=True, real_ai_enabled=False,
            supabase_url="https://m2-fixture.supabase.co",
            supabase_publishable_key="synthetic-public", supabase_secret_key=SECRET,
            api_requests_per_minute=400, cors_origins=[],
        ), transport=httpx.MockTransport(MediaTransport(bridge)))
        scripted = ScriptedEditor()

        async def offline_polish(language, sources):
            return await compose_book(language, sources, client=scripted, verifier_client=scripted)

        app.state.offline_book_composer = offline_polish

        @app.get("/", include_in_schema=False)
        def index():
            return FileResponse(HERE / "book.html", headers={
                "Cache-Control": "no-store",
                "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
            })

        @app.get("/book.css", include_in_schema=False)
        def stylesheet():
            return FileResponse(HERE / "book.css", media_type="text/css")

        @app.get("/book.js", include_in_schema=False)
        def javascript():
            return FileResponse(HERE / "book.js", media_type="text/javascript")

        async def preview(scope, receive, send):
            if scope["type"] == "lifespan":
                return await app(scope, receive, send)
            path = scope["path"]
            if scope["type"] == "http" and path.startswith("/api/book/"):
                path = path.replace("/api/book/", "/api/v2/book/", 1)
                lang = parse_qs(scope["query_string"].decode("ascii", "replace")).get("lang", ["en"])[0]
                label = b"b" if lang == "sv" else b"a"
                headers = [(key, value) for key, value in scope["headers"] if key != b"authorization"]
                scope = {**scope, "path": path, "raw_path": path.encode("utf-8"),
                         "headers": [*headers, (b"authorization", b"Bearer synthetic-m2-" + label)]}
            elif scope["type"] != "http" or path not in {"/", "/book.css", "/book.js"}:
                return await PlainTextResponse("Not found", status_code=404)(scope, receive, send)
            await app(scope, receive, send)

        uvicorn.run(
            TrustedHostMiddleware(preview, allowed_hosts=["127.0.0.1", "localhost"]),
            host="127.0.0.1", port=port, access_log=False, proxy_headers=False, ws="none",
        )
    finally:
        bridge.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8787, help="Local port (default: 8787)")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("--port must be between 1 and 65535")
    run(args.port)
