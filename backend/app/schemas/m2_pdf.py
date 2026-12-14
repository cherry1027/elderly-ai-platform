"""Explicit M2 PDF contract. Existing M1 export schemas remain unchanged."""
import hashlib
from typing import Literal
from uuid import UUID

from pydantic import AwareDatetime, Field, StrictBool, StrictInt, model_validator

from app.core.story_limits import MAX_SAVED_STORY_CHARACTERS
from app.schemas.exports import StoryExportMetadata
from app.schemas.m2_media import StrictModel, PhotoRecord


class PhotoSelection(StrictModel):
    photo_id: UUID
    version: StrictInt = Field(ge=1, le=2147483647)


class PhotoExportRequest(StrictModel):
    expected_revision: StrictInt = Field(ge=1, le=2147483647)
    photos: list[PhotoSelection] = Field(default_factory=list, max_length=10)
    include_title_page: StrictBool = True
    include_page_numbers: StrictBool = True

    @model_validator(mode='after')
    def no_duplicate_images(self):
        if len({p.photo_id for p in self.photos}) != len(self.photos):
            raise ValueError('Choose each photo once')
        return self


class PhotoExportMetadata(StoryExportMetadata):
    renderer_version: Literal['memy_real_photo_pdf_v1']
    snapshot_sha256: str = Field(pattern=r'^[a-f0-9]{64}$')
    pdf_sha256: str = Field(pattern=r'^[a-f0-9]{64}$')
    photos: list[PhotoSelection] = Field(max_length=10)
    created_at: AwareDatetime


class PhotoExportPage(StrictModel):
    items: list[PhotoExportMetadata] = Field(max_length=50)
    next_cursor: str | None


class PhotoPdfSnapshot(StrictModel):
    owner_id: UUID
    project_id: UUID
    draft_id: UUID
    draft_version: StrictInt = Field(ge=1, le=2147483647)
    draft_revision: StrictInt = Field(ge=1, le=2147483647)
    language: Literal['en', 'sv']
    title: str = Field(min_length=1, max_length=120)
    content: str = Field(min_length=1, max_length=MAX_SAVED_STORY_CHARACTERS)
    content_sha256: str = Field(pattern=r'^[a-f0-9]{64}$')
    include_title_page: StrictBool
    include_page_numbers: StrictBool
    renderer_version: Literal['memy_real_photo_pdf_v1']
    photos: list[PhotoRecord] = Field(max_length=10)

    @model_validator(mode='after')
    def sources_match(self):
        if hashlib.sha256(self.content.encode('utf-8')).hexdigest() != self.content_sha256:
            raise ValueError('Content snapshot does not match')
        if len({p.photo_id for p in self.photos}) != len(self.photos):
            raise ValueError('Repeated photo')
        for p in self.photos:
            if (p.owner_id != self.owner_id or p.project_id != self.project_id or p.status != 'ready'
                or not p.include_in_pdf or p.object_name != f'{self.owner_id}/{self.project_id}/{p.photo_id}/photo.jpg'):
                raise ValueError('Photo snapshot does not match')
        return self


class PhotoPdfContext(StrictModel):
    snapshot: PhotoPdfSnapshot
    snapshot_sha256: str = Field(pattern=r'^[a-f0-9]{64}$')
    export: PhotoExportMetadata | None

    @model_validator(mode='after')
    def metadata_matches(self):
        e = self.export
        s = self.snapshot
        if e is not None:
            fields = ('project_id', 'draft_id', 'draft_version', 'draft_revision', 'language', 'title',
                      'content_sha256', 'include_title_page', 'include_page_numbers', 'renderer_version')
            if (any(getattr(e, k) != getattr(s, k) for k in fields)
                or e.snapshot_sha256 != self.snapshot_sha256
                or e.photos != [PhotoSelection(photo_id=p.photo_id, version=p.version) for p in s.photos]):
                raise ValueError('Export metadata does not match')
        return self
