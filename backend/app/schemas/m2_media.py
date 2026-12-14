"""Additive photo/passages types. Internal object paths never enter public types."""
from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, field_validator, model_validator

ActionKind = Literal['photo_upload','photo_update','photo_delete','passage_save']
ActionStatus = Literal['in_progress','completed','failed','uncertain']


class StrictModel(BaseModel):
    model_config = ConfigDict(extra='forbid', hide_input_in_errors=True)


class Photo(StrictModel):
    photo_id: UUID
    project_id: UUID
    caption: str = Field(max_length=500)
    content_type: Literal['image/jpeg']
    byte_size: int = Field(ge=1,le=5_242_880)
    width: int = Field(ge=1,le=2048)
    height: int = Field(ge=1,le=2048)
    status: Literal['ready']
    include_in_pdf: bool
    version: int = Field(ge=1)
    created_at: datetime

    @field_validator('created_at')
    @classmethod
    def aware(cls,value):
        if value.tzinfo is None: raise ValueError('Timezone required')
        return value


class PhotoRecord(Photo):
    status: Literal['pending','ready','deleting']
    owner_id: UUID
    object_name: str
    content_sha256: str = Field(pattern=r'^[a-f0-9]{64}$')

    def public(self):
        return Photo.model_validate(self.model_dump(exclude={'owner_id','object_name','content_sha256'}))


class PhotoPatch(StrictModel):
    expected_version: StrictInt = Field(ge=1)
    caption: str | None = Field(default=None,max_length=500)
    include_in_pdf: StrictBool | None = None

    @field_validator('caption')
    @classmethod
    def valid_caption(cls,value):
        if value is not None:
            if '\0' in value:raise ValueError('Invalid Unicode text')
            value.encode('utf-8')
        return value

    @model_validator(mode='after')
    def changes(self):
        fields=self.model_fields_set-{'expected_version'}
        if not fields or any(getattr(self,name) is None for name in fields):
            raise ValueError('At least one non-null change is required')
        return self


class PassageCreate(StrictModel):
    source_message_id: UUID
    source_sha256: str = Field(pattern=r'^[a-f0-9]{64}$')
    start_codepoint: StrictInt = Field(ge=0,le=32000)
    end_codepoint: StrictInt = Field(ge=1,le=32000)
    excerpt: str = Field(min_length=1,max_length=1000)

    @model_validator(mode='after')
    def exact_length(self):
        if '\0' in self.excerpt or not self.excerpt.strip() or self.end_codepoint-self.start_codepoint != len(self.excerpt):
            raise ValueError('Invalid exact source range')
        self.excerpt.encode('utf-8')
        return self


class Passage(StrictModel):
    passage_id: UUID
    project_id: UUID
    session_id: UUID
    source_message_id: UUID
    source_sha256: str = Field(pattern=r'^[a-f0-9]{64}$')
    start_codepoint: int = Field(ge=0)
    end_codepoint: int = Field(ge=1)
    excerpt: str = Field(min_length=1,max_length=1000)
    memory_id: UUID
    status: Literal['pending','confirmed','rejected']
    corrected_value: str | None
    version: int = Field(ge=1)
    created_at: datetime

    @model_validator(mode='after')
    def original_range(self):
        if self.created_at.tzinfo is None or self.end_codepoint-self.start_codepoint!=len(self.excerpt):
            raise ValueError('Invalid saved source')
        return self


class PhotoPage(StrictModel):
    items: list[Photo]
    next_cursor: str | None


class PassagePage(StrictModel):
    items: list[Passage]
    next_cursor: str | None


class Action(StrictModel):
    action_id: UUID
    project_id: UUID
    kind: ActionKind
    status: ActionStatus
    result: dict | None
    error_code: str | None


class DeletedPhoto(StrictModel):
    photo_id: UUID
    deleted: Literal[True]
