"""Combine owned, revision-pinned chapters into a separately saved story."""

import asyncio
from contextlib import nullcontext
import re
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import Field, StrictInt, field_validator, model_validator

from app.api.exports import PDFResponse, render_document
from app.api.m2_media import Key
from app.api.real_ai import get_real_gateway, require_provider
from app.core.errors import APIError, unavailable
from app.core.story_limits import MAX_SAVED_STORY_CHARACTERS
from app.schemas.story_projects import LanguageCode, StrictRequest, StrictResponse
from app.services.ai_controls import ai_budget_subject
from app.services.book_composer import ChapterSource, MAX_CHAPTERS, MIN_CHAPTERS
from app.services.book_pdf import BookPdfRenderer, MAX_BOOK_PAGES, MAX_BOOK_SECTION_CHARACTERS
from app.services.openai_client import DispatchTrace, ai_dispatch_trace
from app.services.pilot_cohort import require_pilot_member
from app.services.real_ai_resources import RealAIGateway


router = APIRouter(tags=["Combined stories"])
renderer = BookPdfRenderer()
Mode = Literal["preview", "ai"]
TITLE_CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f\u2028\u2029]")
PageLimit = Annotated[int, Query(ge=1, le=50)]
PageOffset = Annotated[int, Query(ge=0, le=100_000)]


class SourceRef(StrictRequest):
    id: UUID = Field(strict=False)  # JSON sends UUIDs as strings.
    revision: StrictInt = Field(ge=1, le=2_147_483_647)


class ComposeRequest(StrictRequest):
    language: LanguageCode
    title: str = Field(default="", max_length=120)
    chapters: list[SourceRef] = Field(min_length=MIN_CHAPTERS, max_length=MAX_CHAPTERS)

    @field_validator("title")
    @classmethod
    def clean_title(cls, value):
        if TITLE_CONTROL.search(value):
            raise ValueError("Title must fit on one line")
        return value.strip()

    @model_validator(mode="after")
    def unique_sources(self):
        if len({chapter.id for chapter in self.chapters}) != len(self.chapters):
            raise ValueError("Choose distinct chapters")
        return self


class ChapterOption(StrictResponse):
    id: UUID
    revision: StrictInt = Field(ge=1)
    title: str = Field(min_length=1, max_length=120)
    excerpt: str = Field(max_length=320)
    word_count: StrictInt = Field(ge=1, le=MAX_SAVED_STORY_CHARACTERS)


class ChapterPage(StrictResponse):
    items: list[ChapterOption] = Field(max_length=50)
    has_more: bool


class SourceSnapshot(StrictResponse):
    id: UUID
    revision: StrictInt = Field(ge=1)
    title: str = Field(min_length=1, max_length=120)
    content: str = Field(min_length=1, max_length=MAX_SAVED_STORY_CHARACTERS)


class BookChapter(StrictResponse):
    id: UUID
    title: str = Field(min_length=1, max_length=120)
    paragraphs: list[Annotated[str, Field(min_length=1, max_length=MAX_BOOK_SECTION_CHARACTERS)]] = Field(min_length=1, max_length=500)

    @model_validator(mode="after")
    def checked_content(self):
        if (any(not paragraph.strip() for paragraph in self.paragraphs)
            or sum(map(len, self.paragraphs)) + (len(self.paragraphs) - 1) * 2 > MAX_BOOK_SECTION_CHARACTERS):
            raise ValueError("Invalid combined chapter")
        return self


class BookSummary(StrictResponse):
    id: UUID
    title: str = Field(min_length=1, max_length=120)
    language: LanguageCode
    mode: Mode
    word_count: StrictInt = Field(ge=1, le=MAX_BOOK_SECTION_CHARACTERS * MAX_CHAPTERS)


class CombinedStory(BookSummary):
    chapters: list[BookChapter] = Field(min_length=MIN_CHAPTERS, max_length=MAX_CHAPTERS)

    @model_validator(mode="after")
    def unique_sources(self):
        if len({chapter.id for chapter in self.chapters}) != len(self.chapters):
            raise ValueError("Duplicate chapter")
        return self


class BookPage(StrictResponse):
    items: list[BookSummary] = Field(max_length=50)
    has_more: bool


class Claim(StrictResponse):
    id: UUID
    status: Literal["in_progress", "completed", "failed", "uncertain"]
    claimed: bool
    claim_token: UUID | None
    sources: list[SourceSnapshot] | None
    story: CombinedStory | None

    @model_validator(mode="after")
    def consistent(self):
        if self.claimed:
            if self.status != "in_progress" or self.claim_token is None or not self.sources or self.story is not None:
                raise ValueError("Missing composition claim")
        elif self.claim_token is not None or self.sources is not None:
            raise ValueError("Replay exposes claim state")
        if (self.status == "completed") != (self.story is not None):
            raise ValueError("Invalid saved composition")
        return self


Gateway = Annotated[RealAIGateway, Depends(get_real_gateway)]


def require_feature(request):
    if not request.app.state.settings.m2_book_enabled:
        raise APIError(503, "BOOK_COMPOSITION_DISABLED", "Combining chapters is currently paused.")


def checked(schema, payload):
    try:
        return schema.model_validate(payload)
    except (TypeError, ValueError):
        raise unavailable() from None


def scoped(story, *, story_id, language=None, title=None, mode=None, chapter_ids=None):
    if (story.id != story_id or (language is not None and story.language != language)
        or (title is not None and story.title != title)
        or (mode is not None and story.mode != mode)
        or (chapter_ids is not None and [chapter.id for chapter in story.chapters] != chapter_ids)):
        raise unavailable()
    return story


def story_response(row, story_id):
    return scoped(checked(CombinedStory, row), story_id=story_id)


@router.get("/chapters", response_model=ChapterPage)
async def available_chapters(request: Request, gateway: Gateway, lang: LanguageCode = "en",
                             limit: PageLimit = 20, offset: PageOffset = 0):
    require_feature(request)
    row = await gateway.rpc("m2_list_combinable_chapters", {
        "p_language": lang, "p_limit": limit, "p_offset": offset,
    })
    page = checked(ChapterPage, row)
    if len(page.items) > limit or len({item.id for item in page.items}) != len(page.items):
        raise unavailable()
    return page


@router.get("", response_model=BookPage)
async def saved_books(request: Request, gateway: Gateway, limit: PageLimit = 20, offset: PageOffset = 0):
    require_feature(request)
    page = checked(BookPage, await gateway.rpc("m2_list_combined_stories", {
        "p_limit": limit, "p_offset": offset,
    }))
    if len(page.items) > limit:
        raise unavailable()
    return page


def chapter_parts(content, transition):
    parts = [part for part in re.split(r"\r?\n(?:[^\S\r\n]*\r?\n)+", content) if part.strip()]
    if len(parts) > 499:
        # Keep exact long prose when a draft contains hundreds of tiny paragraphs.
        parts = [content]
    return ([transition] if transition else []) + parts


async def produce_and_save(gateway, claim, compose, request_body):
    trace = DispatchTrace()
    marker = ai_dispatch_trace.set(trace)
    save_started = False
    scope = {"p_owner_id": str(gateway.user.id), "p_story_id": str(claim.id),
             "p_claim_token": str(claim.claim_token)}
    try:
        expected = [(item.id, item.revision) for item in request_body.chapters]
        if [(item.id, item.revision) for item in claim.sources] != expected:
            raise unavailable()
        async with asyncio.timeout(120):
            chapters = await compose(request_body.language, [ChapterSource(source.title, source.content) for source in claim.sources])
            if len(chapters) != len(expected) or any(chapter.title != source.title
                for chapter, source in zip(chapters, claim.sources, strict=True)):
                raise unavailable()
            payload = [BookChapter(id=source.id, title=chapter.title,
                       paragraphs=chapter_parts(chapter.content, chapter.transition_before)).model_dump(mode="json")
                       for source, chapter in zip(claim.sources, chapters, strict=True)]
            save_started = True
            result = await gateway.rpc("m2_finish_combined_story", {
                **scope, "p_chapters": payload,
            }, service=True)
            return story_response(result, claim.id)
    except (Exception, asyncio.CancelledError) as cause:
        try:
            await asyncio.shield(gateway.rpc("m2_fail_combined_story", {
                **scope, "p_uncertain": save_started or trace.dispatched,
            }, service=True))
        except (Exception, asyncio.CancelledError):
            pass  # The existing operation must stay non-reclaimable.
        if isinstance(cause, asyncio.CancelledError):
            raise
        if isinstance(cause, APIError) and (not save_started or cause.status_code < 500):
            error = cause
        else:
            error = APIError(503, "BOOK_COMPOSITION_UNCERTAIN",
                             "Check the saved story before trying again.")
        error.operation_id = claim.id
        raise error from None
    finally:
        ai_dispatch_trace.reset(marker)


@router.post("/compose", response_model=CombinedStory, status_code=201)
async def compose_story(payload: ComposeRequest, request: Request, response: Response, gateway: Gateway, key: Key):
    require_feature(request)
    settings = request.app.state.settings
    preview = getattr(request.app.state, "offline_book_composer", None)
    mode = "preview" if preview is not None else "ai"
    title = payload.title or ("Min berättelse" if payload.language == "sv" else "My story")
    bind = dict(language=payload.language, title=title, mode=mode,
                chapter_ids=[item.id for item in payload.chapters])
    governor = None
    if preview is None:
        require_pilot_member(settings, gateway.user.id)
        provider = require_provider(request, kind="generation")
        compose = getattr(provider, "compose_book", None)
        governor = getattr(request.app.state.real_ai, "governor", None)
        if not callable(compose) or governor is None:
            raise APIError(503, "BOOK_COMPOSITION_DISABLED", "The story editor needs operator setup.")
    else:
        compose = preview
    slots = request.app.state.book_slots
    if slots.locked():
        raise APIError(429, "AI_BUSY", "A combined story is being created. Try again shortly.")
    async with slots:
        subject = ai_budget_subject.set(str(gateway.user.id))
        try:
            with governor.workflow() if governor is not None else nullcontext():
                row = await gateway.rpc("m2_reserve_combined_story", {
                    "p_owner_id": str(gateway.user.id), "p_action_key": str(key), "p_title": title,
                    "p_language": payload.language, "p_mode": mode,
                    "p_chapters": [item.model_dump(mode="json") for item in payload.chapters],
                }, service=True)
                claim = checked(Claim, row)
                if claim.story is not None:
                    response.status_code = 200
                    return scoped(claim.story, story_id=claim.id, **bind)
                if not claim.claimed:
                    error = APIError(409, "BOOK_COMPOSITION_" + claim.status.upper(),
                                     "This action has already been submitted. Check its saved result.")
                    error.operation_id = claim.id
                    raise error
                return scoped(await produce_and_save(gateway, claim, compose, payload), story_id=claim.id, **bind)
        finally:
            ai_budget_subject.reset(subject)


async def load_story(gateway, story_id):
    return story_response(await gateway.rpc("m2_get_combined_story", {"p_story_id": str(story_id)}), story_id)


@router.get("/{story_id}", response_model=CombinedStory)
async def get_story(story_id: UUID, request: Request, gateway: Gateway):
    require_feature(request)
    return await load_story(gateway, story_id)


@router.get("/{story_id}/pdf", response_class=PDFResponse, responses={
    404: {"content": {"application/json": {}}},
    503: {"content": {"application/json": {}}},
})
async def download_story(story_id: UUID, request: Request, gateway: Gateway):
    require_feature(request)
    story = await load_story(gateway, story_id)
    document = await render_document(request, renderer=renderer, maximum_pages=MAX_BOOK_PAGES,
        title=story.title, language=story.language,
        chapters=[(chapter.title, chapter.paragraphs) for chapter in story.chapters])
    if await load_story(gateway, story_id) != story:
        raise unavailable()
    return PDFResponse(document.data, headers={
        "Content-Disposition": f'attachment; filename="{document.filename}"',
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Memy-Page-Count": str(document.page_count),
    })
