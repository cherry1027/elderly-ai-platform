"""Offline tests of bounded memoir editing and source preservation."""

import asyncio

import pytest

from app.core.errors import APIError
from app.core.story_limits import MAX_SAVED_STORY_CHARACTERS
from app.services.book_composer import ChapterSource, compose_book
from app.services.openai_client import MAX_JSON_BYTES


class _Governor:
    def __init__(self, denied=False):
        self.requests = None
        self.denied = denied

    def check_request_group(self, requests):
        self.requests = requests
        if self.denied:
            raise APIError(429, "AI_USAGE_LIMIT", "Test allowance unavailable")


class _ScriptedProvider:
    text_model = "gpt-6-luna"

    def __init__(self):
        self.governor = _Governor()
        self.calls = []

    async def structured(self, operation, instructions, payload, schema, max_output_tokens):
        assert self.governor.requests
        self.calls.append((operation, payload))
        if operation == "story_writer":
            return {
                "language": payload["language"],
                "edits": [
                    {"number": span["number"],
                     "replacement": span["original"].replace("I was in Malmö in 1965.", "In 1965 I was in Malmö.")}
                    for span in payload["passages"]
                ],
                "transition_before": "I remember this part of my life, too." if payload["has_previous_chapter"] else "",
            }
        return {
            "language": payload["language"],
            "edits": [{"number": span["number"], "preserves_details": True} for span in payload["edits"]],
            "transition_supported": False,
        }


CHAPTERS = tuple(
    ChapterSource(f"Chapter {number}", f"I was in Malmö in 1965. My notebook was blue in chapter {number}.")
    for number in range(1, 6)
)


def test_local_assembly_preserves_four_full_chapters_and_order():
    maximum = ("Min åker. Jag minns det.\n\n" * 2_000)[:MAX_SAVED_STORY_CHARACTERS]
    chapters = [ChapterSource(source.title, maximum) for source in reversed(CHAPTERS[:4])]
    result = asyncio.run(compose_book("sv", chapters))
    assert [chapter.title for chapter in result] == [chapter.title for chapter in chapters]
    assert [chapter.content for chapter in result] == [maximum] * 4
    assert not result[0].transition_before
    assert "berättelse" in result[1].transition_before
    assert not any(chapter.polished_passages for chapter in result)


def test_real_polish_requires_an_independent_review_and_checks_full_budget_first():
    provider = _ScriptedProvider()
    result = asyncio.run(compose_book("en", CHAPTERS, client=provider))
    assert all(chapter.content.startswith("In 1965 I was in Malmö.") for chapter in result)
    assert [chapter.polished_passages for chapter in result] == [1] * 5
    assert [chapter.title for chapter in result] == [chapter.title for chapter in CHAPTERS]
    assert result[1].transition_before == "Here my story continues."
    assert len(provider.governor.requests) == len(provider.calls) == 10
    assert [name for name, _ in provider.calls] == ["story_writer", "story_verifier"] * 5
    assert all(size < MAX_JSON_BYTES and 16 <= tokens <= 4096
               for _, size, tokens in provider.governor.requests)


def test_rejected_edit_keeps_the_original_and_changed_year_never_reaches_the_reviewer():
    class RejectingProvider(_ScriptedProvider):
        async def structured(self, operation, instructions, payload, schema, max_output_tokens):
            response = await super().structured(operation, instructions, payload, schema, max_output_tokens)
            if operation == "story_writer":
                response["edits"][1] = {"number": 2, "replacement": "In 1966 I saw the same bench."}
            else:
                assert [row["number"] for row in payload["edits"]] == [1]
                response["edits"][0]["preserves_details"] = False
            return response

    chapters = [ChapterSource(item.title, item.content + "\n\nIn 1965 I saw the same bench.")
                for item in CHAPTERS[:4]]
    result = asyncio.run(compose_book("en", chapters, client=RejectingProvider()))
    assert all(saved.content == original.content and saved.polished_passages == 0
               for saved, original in zip(result, chapters))


def test_long_single_paragraphs_keep_unedited_originals_and_fit_the_envelope():
    content = ('I was in Malmö in 1965. The walls were blue. "We walked," I wrote. ' * 900)[:40_000]
    chapters = [ChapterSource(item.title, content) for item in CHAPTERS[:4]]
    provider = _ScriptedProvider()
    result = asyncio.run(compose_book("en", chapters, client=provider))
    assert len(result) == 4 and all(len(row.content) == 40_000 for row in result)
    assert all(row.content.count("1965") == content.count("1965") for row in result)
    prompts = [payload for operation, payload in provider.calls if operation == "story_writer"]
    assert all(1 <= len(payload["passages"]) <= 6 for payload in prompts)
    assert all(len(passage["original"]) <= 1_000 for payload in prompts for passage in payload["passages"])
    assert all(chapter.content.endswith(content[-24:]) for chapter in result)


def test_budget_rejection_dispatches_nothing():
    provider = _ScriptedProvider()
    provider.governor.denied = True
    with pytest.raises(APIError) as error:
        asyncio.run(compose_book("en", CHAPTERS, client=provider))
    assert error.value.code == "AI_USAGE_LIMIT"
    assert not provider.calls


@pytest.mark.parametrize("chapters", [CHAPTERS[:3], (*CHAPTERS, CHAPTERS[0]),
    (*CHAPTERS[:3], ChapterSource("Chapter", "A\0B")),
    (*CHAPTERS[:3], ChapterSource("Chapter", "X" * (MAX_SAVED_STORY_CHARACTERS + 1)))])
def test_invalid_selection_dispatches_nothing(chapters):
    provider = _ScriptedProvider()
    with pytest.raises(APIError) as error:
        asyncio.run(compose_book("en", chapters, client=provider))
    assert error.value.code == "INVALID_BOOK_CHAPTERS"
    assert not provider.calls and provider.governor.requests is None
