"""Real local SQL + synthetic Auth/Storage; never hosted or physical-device proof."""
import asyncio
import hashlib
from io import BytesIO
from uuid import uuid4

import httpx
from pypdf import PdfReader
import pytest

from app.core.errors import APIError
from app.services.photo_cleanup import PhotoCleanupWorker
from app.services.photo_pdf import PhotoPdfRenderer, PdfPhoto
from app.services.photo_upload import prepare_photo
from PIL import Image
from tests.m2_harness import media, m2_db, A, B, PA, PB, SECRET
from tests.test_m2_media import image, post_photo, error


def make_draft(db, language='en'):
    text = ('On Sunday we baked bread together. The garden was filled with birdsong. '
            if language == 'en' else 'På söndagen bakade vi bröd tillsammans. Trädgården fylldes av fågelsång. ')
    result = db.call(op='draft', language=language, text=('\n\n'.join([text * 4] * 8)))
    assert 'error' not in result, result
    return result['result']


def export(client, draft, photos=None, **changes):
    return client.post(f"/api/v2/story-drafts/{draft['draft_id']}/photo-export", json={
        'expected_revision': draft['revision'], 'photos': photos or [], **changes})


def choose(photo):
    return {'photo_id': photo['photo_id'], 'version': photo['version']}


def pdf_text(data):
    return '\n'.join(p.extract_text() for p in PdfReader(BytesIO(data)).pages)


@pytest.mark.parametrize('language', ['en', 'sv'])
def test_full_photo_pdf_journey_with_ai_off_and_private_download(media, language):
    client, transport, db, app = media
    project = PB if language == 'sv' else PA
    if language == 'sv':
        client.headers['Authorization'] = 'Bearer synthetic-m2-b'
    draft = make_draft(db, language)
    caption = 'Sommaren vid sjön - åäö ÅÄÖ' if language == 'sv' else 'Sunday in the garden <our photograph>'
    photo = post_photo(client, project=project, caption=caption, data=image(metadata=True)).json()
    assert 'photo_id' in photo, photo
    first = export(client, draft, [choose(photo)])
    assert first.status_code == 201, first.text[:200]
    assert first.headers['content-type'] == 'application/pdf'
    assert first.headers['cache-control'] == 'private, no-store'
    text = pdf_text(first.content)
    assert caption in text and ('Bilder från min berättelse' if language == 'sv' else 'Pictures from my story') in ' '.join(text.split())
    reader = PdfReader(BytesIO(first.content))
    assert len(reader.pages) >= 4 and sum(len(p.images) for p in reader.pages) == 1
    assert 'PRIVATE IMAGE COMMENT' not in str(reader.metadata)
    replay = export(client, draft, [choose(photo)])
    assert replay.status_code == 200 and replay.content == first.content
    saved = client.get(f'/api/v2/story-projects/{project}/photo-exports').json()
    assert len(saved['items']) == 1 and saved['next_cursor'] is None
    metadata = saved['items'][0]
    assert metadata['pdf_sha256'] == hashlib.sha256(first.content).hexdigest()
    assert metadata['photos'] == [choose(photo)]
    assert 'object_name' not in str(saved) and SECRET not in str(saved) and 'owner_id' not in str(saved)
    downloaded = client.get(f"/api/v2/photo-exports/{metadata['export_id']}/download")
    assert downloaded.status_code == 200 and downloaded.content == first.content
    assert app.state.settings.real_ai_enabled is False
    assert db.call(op='stats')['result']['exports'] == 1
    # The existing M1 metadata endpoint is not silently mixed with the new format.
    assert '/api/v2/story-drafts/{draft_id}/export' in app.openapi()['paths']


def test_caption_edits_create_new_pdf_but_old_download_stays_byte_identical(media):
    client, transport, db, _ = media
    draft = make_draft(db)
    photo = post_photo(client, caption='First caption').json()
    first = export(client, draft, [choose(photo)])
    changed = client.patch(f"/api/v2/photos/{photo['photo_id']}", headers={'Idempotency-Key': str(uuid4())},
        json={'expected_version': 1, 'caption': 'Updated caption'}).json()
    error(export(client, draft, [choose(photo)]), 409, 'M2_EXPORT_SOURCE_CHANGED')
    second = export(client, draft, [choose(changed)])
    assert second.status_code == 201 and first.content != second.content
    assert 'Updated caption' in pdf_text(second.content)
    old = client.get(f"/api/v2/photo-exports/{first.headers['x-memy-export-id']}/download")
    assert old.status_code == 200 and old.content == first.content
    assert db.call(op='stats')['result']['exports'] == 2


def test_deleted_photo_does_not_silently_change_old_pdf_and_new_export_can_omit_it(media):
    client, transport, db, _ = media
    draft = make_draft(db)
    photo = post_photo(client).json()
    first = export(client, draft, [choose(photo)])
    deleted = client.delete(f"/api/v2/photos/{photo['photo_id']}", headers={'Idempotency-Key': str(uuid4())},
        params={'expected_version': 1})
    assert deleted.status_code == 200, deleted.text
    error(client.get(f"/api/v2/photo-exports/{first.headers['x-memy-export-id']}/download"), 409, 'M2_EXPORT_PHOTO_UNAVAILABLE')
    newer = export(client, draft, [])
    assert newer.status_code == 201 and all(len(p.images) == 0 for p in PdfReader(BytesIO(newer.content)).pages)
    assert db.call(op='stats')['result']['cleanup'] == 1


def test_pdf_and_export_list_never_cross_user_boundary(media):
    client, transport, db, _ = media
    draft = make_draft(db)
    photo = post_photo(client).json()
    first = export(client, draft, [choose(photo)])
    client.headers['Authorization'] = 'Bearer synthetic-m2-b'
    error(export(client, draft, [choose(photo)]), 404, 'RESOURCE_NOT_FOUND')
    error(client.get(f'/api/v2/story-projects/{PA}/photo-exports'), 404, 'RESOURCE_NOT_FOUND')
    error(client.get(f"/api/v2/photo-exports/{first.headers['x-memy-export-id']}/download"), 404, 'RESOURCE_NOT_FOUND')
    other = make_draft(db, 'sv')
    error(export(client, other, [choose(photo)]), 409, 'M2_EXPORT_PHOTO_UNAVAILABLE')
    assert db.call(op='stats')['result']['exports'] == 1


@pytest.mark.parametrize('payload', [
    {'expected_revision': True}, {'expected_revision': 0}, {'expected_revision': 1, 'photos': [
        {'photo_id': str(uuid4()), 'version': 1, 'url': 'https://example.invalid/x.jpg'}]},
    {'expected_revision': 1, 'include_title_page': 'false'}, {'expected_revision': 1, 'photos': None},
])
def test_invalid_pdf_request_never_reaches_storage(media, payload):
    client, transport, db, _ = media
    response = client.post(f'/api/v2/story-drafts/{uuid4()}/photo-export', json=payload)
    error(response, 422, 'VALIDATION_ERROR')
    assert transport.uploads == transport.deletes == 0


def test_pdf_storage_corruption_is_not_rendered_or_recorded(media):
    client, transport, db, _ = media
    draft = make_draft(db)
    photo = post_photo(client).json()
    path = next(iter(transport.objects))
    transport.objects[path] = b'corrupt image'
    error(export(client, draft, [choose(photo)]), 503, 'M2_DATA_UNAVAILABLE')
    assert db.call(op='stats')['result']['exports'] == 0


def test_missing_image_never_generates_an_incomplete_pdf(media):
    client, transport, db, _ = media
    draft = make_draft(db)
    photo = post_photo(client).json()
    transport.objects.clear()
    error(export(client, draft, [choose(photo)]), 409, 'M2_EXPORT_PHOTO_UNAVAILABLE')
    assert db.call(op='stats')['result']['exports'] == 0


def test_draft_change_while_rendering_rejects_stale_export(media):
    client, _, db, app = media
    draft = make_draft(db)
    actual = app.state.photo_pdf_renderer.render
    def render_then_edit(**kwargs):
        document = actual(**kwargs)
        result = db.call(op='edit_draft', owner=A, id=draft['draft_id'], revision=1, text='A later edit.')
        assert 'error' not in result, result
        return document
    app.state.photo_pdf_renderer.render = render_then_edit
    error(export(client, draft), 409, 'M2_EXPORT_SOURCE_CHANGED')
    assert db.call(op='stats')['result']['exports'] == 0


def test_lost_export_record_response_preserves_one_export_and_advises_check_saved(media):
    client, transport, db, _ = media
    draft = make_draft(db)
    transport.rpc_failure = 'm2_record_photo_pdf'
    response = export(client, draft)
    error(response, 503, 'M2_EXPORT_UNCERTAIN')
    assert response.headers['x-memy-recovery'] == 'check-saved'
    saved = client.get(f'/api/v2/story-projects/{PA}/photo-exports').json()
    assert len(saved['items']) == 1
    assert export(client, draft).status_code == 200
    assert db.call(op='stats')['result']['exports'] == 1


@pytest.mark.parametrize('tamper', ['owner', 'content', 'path', 'metadata'])
def test_upstream_pdf_context_cannot_substitute_private_sources(media, tamper):
    client, transport, db, _ = media
    draft = make_draft(db)
    photo = post_photo(client).json()
    def change(name, row):
        if name == 'm2_load_photo_pdf':
            if tamper == 'owner': row['snapshot']['owner_id'] = B
            elif tamper == 'content': row['snapshot']['content'] = 'Unexpected text'
            elif tamper == 'path': row['snapshot']['photos'][0]['object_name'] = 'https://example.invalid/x.jpg'
            else: row['snapshot']['photos'][0]['project_id'] = PB
        return row
    transport.rpc_tamper = change
    error(export(client, draft, [choose(photo)]), 503, 'M2_DATA_UNAVAILABLE')
    assert db.call(op='stats')['result']['exports'] == 0


def test_export_list_cursor_is_scoped_and_paginates_without_duplicate_write(media):
    client, _, db, _ = media
    draft = make_draft(db)
    assert export(client, draft, include_title_page=True).status_code == 201
    assert export(client, draft, include_title_page=False).status_code == 201
    page = client.get(f'/api/v2/story-projects/{PA}/photo-exports?limit=1').json()
    assert page['next_cursor']
    next_page = client.get(f'/api/v2/story-projects/{PA}/photo-exports', params={'limit': 1, 'cursor': page['next_cursor']}).json()
    assert page['items'][0]['export_id'] != next_page['items'][0]['export_id']
    error(client.get(f'/api/v2/story-projects/{PB}/photo-exports', params={'cursor': page['next_cursor']}), 422, 'M2_CURSOR_INVALID')
    assert db.call(op='stats')['result']['exports'] == 2


def test_worker_inventory_is_read_only_and_service_private(media):
    client, transport, db, app = media
    post_photo(client)
    assert db.call(op='delete_project', owner=A, project=PA)['result']['deleted']
    db.call(op='cleanup_due')
    async def check():
        async with httpx.AsyncClient(transport=httpx.MockTransport(transport)) as http:
            worker = PhotoCleanupWorker(app.state.settings, http)
            status = await worker.inventory()
            assert status['total'] == status['due'] == 1
            with pytest.raises(APIError) as caught:
                await worker.run_batch()
            assert caught.value.code == 'M2_CLEANUP_DISABLED'
    asyncio.run(check())
    assert transport.deletes == 0 and len(transport.objects) == 1


def run_worker(app, transport, maximum=10):
    app.state.settings.m2_photo_cleanup_enabled = True
    async def execute():
        async with httpx.AsyncClient(transport=httpx.MockTransport(transport)) as http:
            worker = PhotoCleanupWorker(app.state.settings, http)
            return await worker.run_batch(maximum=maximum), await worker.inventory()
    return asyncio.run(execute())


def queue_photo(media):
    client, transport, db, app = media
    post_photo(client)
    assert db.call(op='delete_project', owner=A, project=PA)['result']['deleted']
    db.call(op='cleanup_due')
    return next(iter(transport.objects))


def test_worker_deletes_queued_object_rechecks_late_writes_and_keeps_private_tombstone(media):
    _, transport, db, app = media
    path = queue_photo(media)
    data = transport.objects[path]
    result, status = run_worker(app, transport)
    assert result == {'claimed': 1, 'confirmed_absent': 1, 'retry_scheduled': 0, 'uncertain': 0}
    assert transport.objects == {} and status['confirmed'] == status['total'] == 1 and status['due'] == 0
    # A delayed upload arrives after the first absence check; next sweep removes it.
    transport.objects[path] = data
    db.call(op='cleanup_due')
    second, status = run_worker(app, transport)
    assert second['confirmed_absent'] == 1 and transport.objects == {}
    assert path not in str(result) and 'claim_token' not in str(result)


def test_worker_delete_timeout_retains_job_and_recovers_without_erasing_history(media):
    _, transport, db, app = media
    queue_photo(media)
    transport.delete_failure = 'after'
    result, status = run_worker(app, transport)
    assert result['retry_scheduled'] == status['retrying'] == 1
    assert status['confirmed'] == 0 and status['due'] == 0
    transport.delete_failure = None
    db.call(op='cleanup_due')
    result, status = run_worker(app, transport)
    assert result['confirmed_absent'] == status['confirmed'] == 1 and status['retrying'] == 0


def test_lost_worker_ack_is_not_blindly_retried(media):
    _, transport, _, app = media
    queue_photo(media)
    transport.rpc_failure = 'm2_finish_photo_cleanup'
    result, status = run_worker(app, transport)
    assert result['uncertain'] == 1 and result['confirmed_absent'] == 0
    assert transport.deletes == 1 and status['confirmed'] == 1 and status['leased'] == 0


def test_worker_never_claims_or_deletes_active_photos(media):
    client, transport, db, app = media
    post_photo(client)
    result, status = run_worker(app, transport)
    assert result['claimed'] == 0 and status['total'] == 0 and transport.deletes == 0


@pytest.mark.parametrize('case', ['public-bucket', 'invalid-path', 'claim-lost'])
def test_worker_fails_closed_before_storage_delete(media, case):
    _, transport, _, app = media
    queue_photo(media)
    if case == 'public-bucket': transport.public = True
    elif case == 'claim-lost': transport.rpc_failure = 'm2_claim_photo_cleanup'
    else:
        def tamper(name, row):
            if name == 'm2_claim_photo_cleanup': row['jobs'][0]['object_name'] = '../another-bucket'
            return row
        transport.rpc_tamper = tamper
    with pytest.raises(APIError): run_worker(app, transport)
    assert transport.deletes == 0 and len(transport.objects) == 1


def test_photo_renderer_rejects_bad_bytes_sizes_and_unsafe_caption_markup():
    renderer = PhotoPdfRenderer()
    base = dict(title='Local sample', content='Our garden.', language='en', draft_version=1, draft_revision=1)
    for photo in (PdfPhoto(b'not JPEG', 'caption', 10, 10), PdfPhoto(b'x', 'caption', 6000, 6000)):
        with pytest.raises(APIError): renderer.render(**base, photos=(photo,))
    prepared = prepare_photo(image())
    result = renderer.render(**base, photos=(PdfPhoto(prepared.data, '<b>plain caption</b>', prepared.width, prepared.height),))
    assert '<b>plain caption</b>' in pdf_text(result.data)


def test_ten_large_noisy_photos_with_long_captions_fit_the_existing_pdf_limit():
    raw = Image.effect_noise((2048, 2048), 90).convert('RGB')
    output = BytesIO()
    raw.save(output, format='JPEG', quality=85)
    raw.close()
    photo = PdfPhoto(output.getvalue(), 'W' * 500, 2048, 2048)
    document = PhotoPdfRenderer().render(title='A fictional album', content='We remember our garden.', language='sv',
        draft_version=1, draft_revision=1, photos=(photo,) * 10)
    assert len(document.data) < 2000000
    reader = PdfReader(BytesIO(document.data))
    appendix_pages = [p for p in reader.pages if len(p.images)]
    assert len(appendix_pages) == 10
    assert 'Bilder från min' in appendix_pages[0].extract_text()
    assert all(p.extract_text().count('W') == 500 for p in appendix_pages)


def test_post_write_metadata_failure_is_reported_as_uncertain_not_a_clean_retry(media):
    client, transport, db, _ = media
    draft = make_draft(db)
    def tamper(name, row):
        if name == 'm2_record_photo_pdf': row['pdf_sha256'] = '0' * 64
        return row
    transport.rpc_tamper = tamper
    response = export(client, draft)
    error(response, 503, 'M2_EXPORT_UNCERTAIN')
    assert response.headers['x-memy-recovery'] == 'check-saved' and db.call(op='stats')['result']['exports'] == 1


def test_photo_removed_while_historical_pdf_renders_does_not_deliver_new_bytes(media):
    client, _, db, app = media
    draft = make_draft(db)
    photo = post_photo(client).json()
    first = export(client, draft, [choose(photo)])
    actual = app.state.photo_pdf_renderer.render
    def render_and_delete(**kwargs):
        document = actual(**kwargs)
        assert db.call(op='delete_project', owner=A, project=PA)['result']['deleted']
        return document
    app.state.photo_pdf_renderer.render = render_and_delete
    error(client.get(f"/api/v2/photo-exports/{first.headers['x-memy-export-id']}/download"), 404, 'RESOURCE_NOT_FOUND')
