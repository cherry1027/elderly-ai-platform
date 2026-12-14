"""Combined local API/SQL journey. Scripted writer + Auth/Storage HTTP doubles.

No real audio, AI provider, hosted account, frontend or device is certified.
"""
import hashlib
from uuid import uuid4

import pytest

from tests.m2_harness import media, m2_db, A, B, PA, PB, SA, SB
from tests.test_m2_media import post_photo, error
from tests.test_m2_pdf_cleanup import export, choose, pdf_text, run_worker
from tests.test_m2_pdf_cleanup import make_draft


def select(client, session, source, excerpt, key=None):
    start = source['text'].index(excerpt)
    return client.post(f'/api/v2/story-sessions/{session}/passages', headers={'Idempotency-Key': str(key or uuid4())},
        json={'source_message_id': source['id'], 'source_sha256': hashlib.sha256(source['text'].encode()).hexdigest(),
              'start_codepoint': start, 'end_codepoint': start+len(excerpt), 'excerpt': excerpt})


@pytest.mark.parametrize('language', ['en', 'sv'])
def test_original_selection_review_photo_draft_edit_pdf_restart_and_cleanup_journey(media, language):
    client, transport, db, app = media
    owner, other, project, session = (B, A, PB, SB) if language == 'sv' else (A, B, PA, SA)
    token = 'synthetic-m2-b' if language == 'sv' else 'synthetic-m2-a'
    client.headers['Authorization'] = 'Bearer '+token
    if language == 'sv':
        passages = ['Vi målade bänken röd.', 'Vi bakade bröd tillsammans.', 'Jag reste till Uppsala.']
        correction, forbidden = 'Vi målade bänken blå.', 'Uppsala'
        caption, edit_line = 'Bänken vid sjön.', 'Jag minns också doften av kaffe.'
    else:
        passages = ['We painted the bench red.', 'We baked bread together.', 'I travelled to Plymouth.']
        correction, forbidden = 'We painted the bench blue.', 'Plymouth'
        caption, edit_line = 'The bench beside the lake.', 'I also remember the smell of coffee.'
    # Non-BMP character before selections forces code-point rather than UTF-16 offsets.
    source = db.call(op='source', language=language, text='🛶 '+' '.join(passages))['result']
    selected = []
    keys = [uuid4() for _ in passages]
    for passage, key in zip(passages, keys):
        response = select(client, session, source, passage, key)
        assert response.status_code == 201, response.text
        selected.append(response.json())
    changed = client.patch(f"/api/v2/memories/{selected[0]['memory_id']}", json={
        'expected_version': 1, 'status': 'confirmed', 'corrected_value': correction})
    assert changed.status_code == 200 and changed.json()['corrected_value'] == correction, changed.text
    omitted = client.patch(f"/api/v2/memories/{selected[2]['memory_id']}", json={'expected_version': 1, 'status': 'rejected'})
    assert omitted.status_code == 200, omitted.text
    # Replay preserves today's correction/omission; it cannot re-confirm the old words.
    replay = select(client, session, source, passages[2], keys[2])
    assert replay.status_code == 200 and replay.json()['status'] == 'rejected'
    rows = client.get(f'/api/v2/story-projects/{project}/passages').json()['items']
    assert len(rows) == 3 and next(p for p in rows if p['memory_id'] == selected[0]['memory_id'])['corrected_value'] == correction
    original = db.call(op='original', owner=owner, id=source['id'])['result'][0]
    assert original['text'] == source['text'] and forbidden in original['text']
    photo = post_photo(client, project=project, caption=caption).json()
    assert client.get(f"/api/v2/photos/{photo['photo_id']}/content").status_code == 200
    generated = db.call(op='draft_from_reviewed', language=language)
    assert 'error' not in generated, generated
    draft = generated['result']
    assert correction in draft['content'] and passages[1] in draft['content'] and forbidden not in draft['content']
    first = export(client, draft, [choose(photo)])
    assert first.status_code == 201, first.text
    assert correction in pdf_text(first.content) and forbidden not in pdf_text(first.content) and caption in pdf_text(first.content)
    updated = client.patch(f"/api/v2/story-drafts/{draft['draft_id']}", json={
        'expected_revision': 1, 'content': draft['content']+'\n\n'+edit_line})
    assert updated.status_code == 200 and updated.json()['revision'] == 2, updated.text
    second = export(client, updated.json(), [choose(photo)])
    assert second.status_code == 201 and edit_line in pdf_text(second.content)
    history = client.get(f"/api/v2/story-drafts/{draft['draft_id']}/history")
    assert history.status_code == 200 and len(history.json()) == 1, history.text
    assert edit_line not in history.json()[0]['previous_content']
    export_id = second.headers['x-memy-export-id']
    # Simulated sign-out/in at the HTTP token boundary; no browser/device claim.
    del client.headers['Authorization']
    error(client.get(f'/api/v2/photo-exports/{export_id}/download'), 401, 'AUTHORIZATION_REQUIRED')
    client.headers['Authorization'] = 'Bearer '+('synthetic-m2-a' if owner == B else 'synthetic-m2-b')
    error(client.get(f'/api/v2/photo-exports/{export_id}/download'), 404, 'RESOURCE_NOT_FOUND')
    error(client.get(f'/api/v2/story-projects/{project}/passages'), 404, 'RESOURCE_NOT_FOUND')
    client.headers['Authorization'] = 'Bearer '+token
    downloaded = client.get(f'/api/v2/photo-exports/{export_id}/download')
    assert downloaded.status_code == 200 and downloaded.content == second.content
    assert client.get(f"/api/v2/photo-exports/{first.headers['x-memy-export-id']}/download").content == first.content
    assert db.call(op='stats')['result']['exports'] == 2
    assert app.state.settings.real_ai_enabled is False
    # Test-only explicit erasure of the fictional project, then actual queued cleanup SQL.
    assert db.call(op='delete_project', owner=owner, project=project)['result']['deleted']
    error(client.get(f'/api/v2/photo-exports/{export_id}/download'), 404, 'RESOURCE_NOT_FOUND')
    db.call(op='cleanup_due')
    counts, status = run_worker(app, transport)
    assert counts['confirmed_absent'] == 1 and not transport.objects and status['total'] == 1
    assert db.call(op='original', owner=other, id=source['id'])['result'] == []


@pytest.mark.parametrize('language', ['en', 'sv'])
def test_lost_selection_response_then_photo_upload_recovery_never_duplicates_work(media, language):
    client, transport, db, _ = media
    project, session = (PB, SB) if language == 'sv' else (PA, SA)
    client.headers['Authorization'] = 'Bearer '+('synthetic-m2-b' if language == 'sv' else 'synthetic-m2-a')
    text = 'Vi plockade blåbär vid sjön.' if language == 'sv' else 'We picked berries beside the lake.'
    source = db.call(op='source', language=language, text=text)['result']
    key = uuid4()
    transport.rpc_failure = 'm2_save_passage'
    failed = select(client, session, source, text, key)
    error(failed, 503, 'M2_ACTION_UNCERTAIN')
    assert failed.headers['x-memy-recovery'] == 'check-saved'
    saved = client.get(f'/api/v2/actions/by-key/passage_save/{key}')
    assert saved.status_code == 200 and saved.json()['status'] == 'completed'
    assert select(client, session, source, text, key).status_code == 200
    photo_key = uuid4()
    transport.upload_failure = 'after'
    error(post_photo(client, project=project, key=photo_key), 503, 'M2_ACTION_UNCERTAIN')
    assert transport.uploads == 1
    transport.upload_failure = None
    recovered = client.post(f'/api/v2/actions/by-key/photo_upload/{photo_key}/reconcile')
    assert recovered.status_code == 200 and recovered.json()['status'] == 'completed', recovered.text
    photo = recovered.json()['result']
    draft = db.call(op='draft_from_reviewed', language=language)['result']
    document = export(client, draft, [choose(photo)])
    assert document.status_code == 201 and text in pdf_text(document.content)
    stats = db.call(op='stats')['result']
    assert stats['passages'] == stats['memories'] == stats['photos'] == stats['exports'] == 1 and transport.uploads == 1


@pytest.mark.parametrize('language', ['en', 'sv'])
def test_new_photo_pdf_requires_current_memory_review_but_old_download_stays_immutable(media, language):
    client, _, db, _ = media
    owner, project = (B, PB) if language == 'sv' else (A, PA)
    client.headers['Authorization'] = 'Bearer '+('synthetic-m2-b' if language == 'sv' else 'synthetic-m2-a')
    draft = make_draft(db, language)
    photo = post_photo(client, project=project).json()
    initial = export(client, draft, [choose(photo)])
    assert initial.status_code == 201, initial.text
    memory = draft['source_memories'][0]
    correction = 'Vi bodde i Malmö.' if language == 'sv' else 'We lived in Bristol.'
    response = client.patch(f"/api/v2/memories/{memory['memory_id']}", json={
        'expected_version': memory['memory_version'], 'status': 'confirmed', 'corrected_value': correction})
    assert response.status_code == 200, response.text
    error(export(client, draft, [choose(photo)]), 409, 'M2_EXPORT_REVIEW_CHANGED')
    old = client.get(f"/api/v2/photo-exports/{initial.headers['x-memy-export-id']}/download")
    assert old.status_code == 200 and old.content == initial.content
    regenerated = db.call(op='draft_from_reviewed', language=language)
    assert 'error' not in regenerated, regenerated
    document = export(client, regenerated['result'], [choose(photo)])
    assert document.status_code == 201 and correction in pdf_text(document.content)
    assert db.call(op='stats')['result']['exports'] == 2


def test_review_changes_during_render_are_checked_again_before_export_record(media):
    client, _, db, app = media
    draft = make_draft(db)
    memory = draft['source_memories'][0]
    original_renderer = app.state.photo_pdf_renderer.render
    def render_and_change_review(**kwargs):
        document = original_renderer(**kwargs)
        change = db.call(op='review', owner=A, id=memory['memory_id'], version=memory['memory_version'],
                         status='rejected', correction=None)
        assert 'error' not in change, change
        return document
    app.state.photo_pdf_renderer.render = render_and_change_review
    error(export(client, draft), 409, 'M2_EXPORT_REVIEW_CHANGED')
    assert db.call(op='stats')['result']['exports'] == 0
