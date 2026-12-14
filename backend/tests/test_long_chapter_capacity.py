"""Exercise the text capacity with the real local database and PDF renderer."""

from io import BytesIO
import json

from pypdf import PdfReader
import pytest

from app.core.story_limits import MAX_SAVED_STORY_CHARACTERS
from tests.long_chapter_sample import FRAGMENTS, full_chapter, save_reviewed_passages
from tests.m2_harness import media, m2_db


@pytest.mark.parametrize(("language", "page_count"), [("en", 12), ("sv", 11)])
def test_saved_voice_and_chat_passages_form_one_chapter(media, language, page_count):
    client, _, db, app = media
    if language == "sv":
        client.headers["Authorization"] = "Bearer synthetic-m2-b"
    draft = save_reviewed_passages(client, db, language)
    path = f"/api/v2/story-drafts/{draft['draft_id']}"
    saved = client.get(path).json()
    assert saved["content"] == full_chapter(language)
    assert len(saved["source_memories"]) == len(FRAGMENTS[language])

    response = client.post(path + "/photo-export", json={
        "expected_revision": saved["revision"], "include_title_page": False})
    assert response.status_code == 201, response.text[:200]
    pdf = PdfReader(BytesIO(response.content))
    assert len(pdf.pages) == page_count
    actual = " ".join(" ".join(page.extract_text() for page in pdf.pages).split())
    assert FRAGMENTS[language][-1].split(".")[0] in actual
    # The last paragraph may wrap onto the previous page. Its final words
    # still have to appear at the end of the export.
    last = " ".join(pdf.pages[-1].extract_text().split())
    assert full_chapter(language).split(". ")[-1] in last
    assert app.state.settings.real_ai_enabled is False


def test_one_chapter_can_save_export_and_reopen_beyond_the_previous_limit(media):
    client, _, db, _ = media
    draft = db.call(op="draft", language="en", text="I spent summers by the lake.")["result"]
    path = f"/api/v2/story-drafts/{draft['draft_id']}"
    final_line = "I left the painted cup on the windowsill."
    longer = "\n\n".join([full_chapter("en")] * 3 + [final_line])
    assert len(longer) > 20_000

    result = client.patch(path, json={"content": longer, "expected_revision": 1})
    assert result.status_code == 200, result.text
    assert client.get(path).json()["content"] == longer
    assert result.json()["original_content"] == draft["content"]
    assert client.get(path + "/history").json()[0]["content"] == longer

    for endpoint, download_path in (
        ("export", "/api/v2/story-exports/{}/download"),
        ("photo-export", "/api/v2/photo-exports/{}/download"),
    ):
        response = client.post(f"{path}/{endpoint}", json={
            "expected_revision": 2, "include_title_page": False})
        assert response.status_code == 201, response.text[:200]
        pdf = PdfReader(BytesIO(response.content))
        assert len(pdf.pages) > 12
        assert final_line in " ".join(pdf.pages[-1].extract_text().split())
        recovered = client.get(download_path.format(response.headers["X-Memy-Export-Id"]))
        assert recovered.status_code == 200 and recovered.content == response.content

    # Escaped astral Unicode takes twelve bytes per character. The HTTP byte
    # guard must still let a valid 40,000-character edit reach validation.
    boundary = "🧵" * MAX_SAVED_STORY_CHARACTERS
    payload = {"content": boundary, "expected_revision": 2}
    saved = client.patch(path, content=json.dumps(payload), headers={"Content-Type": "application/json"})
    assert saved.status_code == 200 and saved.json()["content"] == boundary
    too_long = client.patch(path, json={"content": boundary + "x", "expected_revision": 3})
    assert too_long.status_code == 422
    assert client.get(path).json()["content"] == boundary
    client.headers["Authorization"] = "Bearer synthetic-m2-b"
    assert client.get(path).status_code == 404
