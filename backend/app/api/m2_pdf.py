"""Owned photo PDF snapshots, with no AI call or permanent PDF byte store."""
import asyncio
import hashlib
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, Request

from app.api.exports import PDFResponse, pdf_response, render_document
from app.api.m2_media import Gateway, storage_for
from app.core.errors import APIError
from app.schemas.m2_pdf import PhotoExportMetadata, PhotoExportPage, PhotoExportRequest, PhotoPdfContext
from app.services.m2_resources import cursor_for, decode_cursor, unavailable
from app.services.photo_pdf import PdfPhoto

router = APIRouter(prefix='/api/v2', tags=['M2 photo PDF exports'], responses={
    code: {'content': {'application/json': {'schema': {'$ref': '#/components/schemas/ErrorResponse'}}}}
    for code in (401, 403, 404, 409, 422, 429, 503, 504)
})


def context_for(row, gateway, *, draft=None, export=None):
    try:
        context = PhotoPdfContext.model_validate(row)
        if context.snapshot.owner_id != gateway.user.id:
            raise ValueError
        if draft is not None and context.snapshot.draft_id != draft:
            raise ValueError
        if export is not None and (context.export is None or context.export.export_id != export):
            raise ValueError
        return context
    except (ValueError, TypeError):
        raise unavailable() from None


async def document_for(request, context):
    s = context.snapshot
    photos = []
    if s.photos:
        storage = storage_for(request)
        try:
            # A slow batch cannot multiply ten individual Storage timeouts.
            async with asyncio.timeout(30):
                await storage.check_private_bucket()
                for p in s.photos:
                    data = await storage.read(p.object_name)
                    if data is None:
                        raise APIError(409, 'M2_EXPORT_PHOTO_UNAVAILABLE', 'Choose the current photos for a new export.')
                    if len(data) != p.byte_size or hashlib.sha256(data).hexdigest() != p.content_sha256:
                        raise unavailable()
                    photos.append(PdfPhoto(data, p.caption, p.width, p.height))
        except TimeoutError:
            raise APIError(504, 'M2_EXPORT_PHOTO_TIMEOUT', 'Loading the selected photos timed out. Try again later.') from None
    renderer = request.app.state.photo_pdf_renderer
    if renderer.renderer_version != s.renderer_version:
        raise unavailable()
    document = await render_document(request, renderer=renderer, title=s.title, content=s.content,
        language=s.language, draft_version=s.draft_version, draft_revision=s.draft_revision,
        include_title_page=s.include_title_page, include_page_numbers=s.include_page_numbers, photos=tuple(photos))
    if context.export is not None:
        verify_document(document, context.export)
    return document


def verify_document(document, metadata):
    if (document.filename != metadata.filename or len(document.data) != metadata.byte_size
        or document.page_count != metadata.page_count
        or hashlib.sha256(document.data).hexdigest() != metadata.pdf_sha256):
        raise unavailable()


def args_for(draft_id, payload):
    return {'p_draft': str(draft_id), 'p_revision': payload.expected_revision,
        'p_photos': [p.model_dump(mode='json') for p in payload.photos],
        'p_title_page': payload.include_title_page, 'p_page_numbers': payload.include_page_numbers}


@router.post('/story-drafts/{draft_id}/photo-export', response_class=PDFResponse, status_code=201,
             responses={200: {'description': 'Existing identical export, privately re-rendered'}})
async def export_photo_pdf(draft_id: UUID, payload: PhotoExportRequest, request: Request, gateway: Gateway):
    # Includes download + rendering in one bounded slot; Talk keeps its own slots.
    slots = request.app.state.m2_pdf_slots
    if slots.locked():
        raise APIError(503, 'PDF_BUSY', 'Document generation is busy; retry shortly.')
    async with slots:
        args = args_for(draft_id, payload)
        context = context_for(await gateway.m2_rpc('m2_load_photo_pdf', args), gateway, draft=draft_id)
        s = context.snapshot
        if (s.draft_revision != payload.expected_revision or s.include_title_page != payload.include_title_page
            or s.include_page_numbers != payload.include_page_numbers
            or [(p.photo_id, p.version) for p in s.photos] != [(p.photo_id, p.version) for p in payload.photos]):
            raise unavailable()
        document = await document_for(request, context)
        try:
            row = await gateway.m2_rpc('m2_record_photo_pdf', {**args, 'p_snapshot_sha256': context.snapshot_sha256,
                'p_filename': document.filename, 'p_bytes': len(document.data), 'p_pages': document.page_count,
                'p_pdf_sha256': hashlib.sha256(document.data).hexdigest()})
            # Bind all output metadata to the exact validated source and bytes.
            result = context_for({'snapshot': s.model_dump(mode='json'), 'snapshot_sha256': context.snapshot_sha256,
                                  'export': row}, gateway, draft=draft_id)
            if result.export is None:
                raise unavailable()
            verify_document(document, result.export)
        except APIError as error:
            if error.status_code >= 500:
                raise APIError(503, 'M2_EXPORT_UNCERTAIN', 'The export may already be saved. Check saved photo exports first.') from None
            raise
        return pdf_response(document, result.export, status_code=200 if context.export is not None else 201)


@router.get('/story-projects/{project_id}/photo-exports', response_model=PhotoExportPage)
async def list_photo_pdfs(project_id: UUID, gateway: Gateway,
                         limit: Annotated[int, Query(ge=1, le=50)] = 20,
                         cursor: Annotated[str | None, Query(max_length=1024)] = None):
    time, identifier = decode_cursor(cursor, project_id, 'photo-exports')
    row = await gateway.m2_rpc('m2_list_photo_pdfs', {'p_project': str(project_id), 'p_limit': limit,
        'p_after_time': time, 'p_after_id': identifier})
    try:
        if set(row) != {'items'} or type(row['items']) is not list or len(row['items']) > limit:
            raise ValueError
        items = [PhotoExportMetadata.model_validate(v) for v in row['items']]
        if any(p.project_id != project_id for p in items):
            raise ValueError
    except (ValueError, TypeError):
        raise unavailable() from None
    return PhotoExportPage(items=items, next_cursor=cursor_for(project_id, 'photo-exports', items[-1].model_dump(mode='json'))
                           if len(items) == limit else None)


@router.get('/photo-exports/{export_id}/download', response_class=PDFResponse)
async def download_photo_pdf(export_id: UUID, request: Request, gateway: Gateway):
    slots = request.app.state.m2_pdf_slots
    if slots.locked():
        raise APIError(503, 'PDF_BUSY', 'Document generation is busy; retry shortly.')
    async with slots:
        args = {'p_export': str(export_id)}
        context = context_for(await gateway.m2_rpc('m2_get_photo_pdf', args), gateway, export=export_id)
        document = await document_for(request, context)
        # A photo/project deleted while rendering must not yield new bytes.
        check = context_for(await gateway.m2_rpc('m2_get_photo_pdf', args), gateway, export=export_id)
        if check != context:
            raise unavailable()
        return pdf_response(document, context.export)
