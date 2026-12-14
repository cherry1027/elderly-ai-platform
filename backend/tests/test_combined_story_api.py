"""Saved chapter selection, composition, recovery and long PDF export in local PostgreSQL."""

from io import BytesIO
from uuid import uuid4

from fastapi.testclient import TestClient
import httpx
from pypdf import PdfReader
import pytest

from app.core.config import Settings
from app.factory import create_app
from app.services.book_composer import compose_book
from tests.long_chapter_sample import full_chapter
from tests.m2_harness import A, SECRET, MediaTransport, m2_db


@pytest.fixture
def book_api(m2_db):
    assert m2_db.call(op="reset") == {"result": {"reset": True}}
    app = create_app(Settings(_env_file=None, m2_book_enabled=True, real_ai_enabled=False,
        supabase_url="https://m2-fixture.supabase.co", supabase_publishable_key="synthetic-public",
        supabase_secret_key=SECRET), transport=httpx.MockTransport(MediaTransport(m2_db)))
    app.state.offline_book_composer = compose_book
    with TestClient(app) as client:
        yield client, m2_db, app


def seed(db, language, count, *, long=True):
    items = []
    for index in range(1, count + 1):
        title = f"{'Minne' if language == 'sv' else 'Memory'} {index}"
        marker = f"{'Här börjar min berättelse' if language == 'sv' else 'Here my memory begins'} {index}."
        text = marker + ("\n\n" + full_chapter(language) if long else "")
        result = db.call(op="combinable_chapter", language=language, title=title, text=text)
        assert "result" in result, result
        items.append(result["result"])
    return items


def auth(language, key=None):
    headers = {"Authorization": "Bearer synthetic-m2-" + ("b" if language == "sv" else "a")}
    if key is not None:
        headers["Idempotency-Key"] = str(key)
    return headers


def selection(drafts):
    return [{"id": story["draft_id"], "revision": story["revision"]} for story in drafts]


@pytest.mark.parametrize(("language", "count"), [("en", 4), ("sv", 5)])
def test_large_combined_story_saved_in_order_and_downloaded_once(book_api, language, count):
    client, db, app = book_api
    chapters = seed(db, language, count)
    ordered = chapters[1:] + [chapters[0]]
    title = "Min sommar" if language == "sv" else "My summer"
    key = uuid4()
    payload = {"language": language, "title": title, "chapters": selection(ordered)}
    listing = client.get(f"/api/v2/book/chapters?lang={language}", headers=auth(language))
    assert listing.status_code == 200 and len(listing.json()["items"]) == count
    first = client.post("/api/v2/book/compose", headers=auth(language, key), json=payload)
    assert first.status_code == 201, first.text[:300]
    result = first.json()
    assert result["mode"] == "preview"
    assert [section["id"] for section in result["chapters"]] == [item["draft_id"] for item in ordered]
    for index, (section, source) in enumerate(zip(result["chapters"], ordered, strict=True)):
        assert "\n\n".join(section["paragraphs"][1 if index else 0:]) == source["content"]
        original = client.get(f"/api/v2/story-drafts/{source['draft_id']}", headers=auth(language))
        assert original.json()["content"] == source["content"]
    assert not app.state.settings.real_ai_enabled
    path = f"/api/v2/book/{result['id']}"
    assert client.get(path, headers=auth(language)).json() == result
    replay = client.post("/api/v2/book/compose", headers=auth(language, key), json=payload)
    assert replay.status_code == 200 and replay.json() == result
    wrong_order = client.post("/api/v2/book/compose", headers=auth(language, key),
        json={**payload, "chapters": list(reversed(payload["chapters"]))})
    assert wrong_order.status_code == 409

    pdf = client.get(path + "/pdf", headers=auth(language))
    assert pdf.status_code == 200, pdf.text[:250]
    assert pdf.headers["cache-control"] == "private, no-store"
    pages = PdfReader(BytesIO(pdf.content)).pages
    assert int(pdf.headers["X-Memy-Page-Count"]) == len(pages) >= count * 10
    text = " ".join(" ".join(page.extract_text() for page in pages).split())
    assert [text.index(chapter["paragraphs"][1 if index else 0].split(".")[0])
            for index, chapter in enumerate(result["chapters"])] == sorted(
        text.index(chapter["paragraphs"][1 if index else 0].split(".")[0])
        for index, chapter in enumerate(result["chapters"]))
    assert client.get(path + "/pdf", headers=auth(language)).content == pdf.content
    other_lang = "en" if language == "sv" else "sv"
    for suffix in ("", "/pdf"):
        assert client.get(path + suffix, headers=auth(other_lang)).status_code == 404


def test_revision_changed_during_composition_never_publishes(book_api):
    client, db, app = book_api
    drafts = seed(db, "en", 4, long=False)
    source = drafts[0]
    calls = []

    async def edited_during_write(language, chapters):
        calls.append("compose")
        edit = db.call(op="edit_draft", owner=A, id=source["draft_id"],
            revision=source["revision"], text="The author made a later edit.")
        assert "result" in edit, edit
        return await compose_book(language, chapters)

    app.state.offline_book_composer = edited_during_write
    payload = {"language": "en", "chapters": selection(drafts)}
    key = uuid4()
    first = client.post("/api/v2/book/compose", headers=auth("en", key), json=payload)
    assert first.status_code == 409
    second = client.post("/api/v2/book/compose", headers=auth("en", key), json=payload)
    assert second.status_code == 409 and calls == ["compose"]
    assert client.get("/api/v2/book", headers=auth("en")).json() == {"items": [], "has_more": False}


def test_live_path_requires_existing_ai_approval(book_api):
    client, db, app = book_api
    drafts = seed(db, "en", 4, long=False)
    app.state.offline_book_composer = None
    response = client.post("/api/v2/book/compose", headers=auth("en", uuid4()), json={
        "language": "en", "chapters": selection(drafts)})
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "LIVE_AI_DISABLED"
