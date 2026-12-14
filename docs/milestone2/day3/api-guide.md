# M2 Day 3 API contract

Normal Supabase Bearer authentication and `M2_MEDIA_ENABLED` apply. No paid-AI
approval is needed. The service credential stays in the backend. M1 routes and
schemas are unchanged; these routes are an explicit opt-in photo export format.

## Create

`POST /api/v2/story-drafts/{draft_id}/photo-export`

```json
{
  "expected_revision": 1,
  "photos": [{"photo_id": "11111111-2222-4333-8444-555555555555", "version": 1}],
  "include_title_page": true,
  "include_page_numbers": true
}
```

Use the existing saved real-v2 draft's current revision. Choose zero to ten
distinct, owned, ready photos marked `include_in_pdf=true`. List order is appendix
order. Versions come from Day 2's photo list/upload/patch responses. Empty `photos`
means no photos; it does not mean all photos. No file paths or URLs are accepted.

Returns private `application/pdf`: 201 for a new snapshot, 200 for an identical
existing snapshot. Existing `X-Memy-Export-Id`, draft version/revision and page-count
headers remain. PDF creation performs no transcription, writing or vision call.
No Idempotency-Key is required: snapshot identity is the deduplication key.

## List and recover

`GET /api/v2/story-projects/{project_id}/photo-exports?limit=20&cursor=...`

Returns `{items: [...], next_cursor: null | string}`. Limit 1-50, stable ascending
created-time/ID cursor scoped to this project and list. Read until `next_cursor`
is null. Each item contains normal draft/title/renderer/file/page metadata plus
`snapshot_sha256`, `pdf_sha256` and ordered `photos: [{photo_id, version}]`.
Owner IDs, internal paths, nonces, captions and story contents are not returned.

After `M2_EXPORT_UNCERTAIN` (`X-Memy-Recovery: check-saved`), read this list and
open the matching export. A deliberate resubmission of the same unchanged input
is deduplicated. Do not retry with a new revision/selection without reviewing it.

## Download

`GET /api/v2/photo-exports/{export_id}/download`

Privately re-renders the pinned text/captions and exact image bytes. Checks the
saved PDF hash, size, filename and page count. It does not create another export
record or call AI. A newer draft/caption is not substituted into old history.

If an image has been deleted, download returns 409 instead of an incomplete PDF.
The user must select current photos and explicitly create a new export. Project
and account deletion remove their export rows by cascade. A private image hash
or invalid image response cannot be treated as a successful download.

## Errors and frontend behavior

* 401: normal authentication/recovery; sign in again.
* 404 `RESOURCE_NOT_FOUND`: missing/foreign/deleted owned resource; no data leak.
* 409 `M2_EXPORT_SOURCE_CHANGED`: reload draft/photos, ask user to export again.
* 409 `M2_EXPORT_PHOTO_UNAVAILABLE`: choose current photos or export without it.
* 422: request, unsupported character or image validation; correct input.
* 503 `PDF_BUSY`: wait for the bounded renderer, without resending paid work.
* 504 `M2_EXPORT_PHOTO_TIMEOUT`: bounded source loading, safe to retry later.
* 503 `M2_EXPORT_UNCERTAIN`: check saved metadata; never claim it was not saved.

Photo selection is separate from story generation; uploading/toggling a photo
must not generate a story. Keep Day 2's explicit update/delete recovery and
expected-version checks. Selected text continues through existing memory review.
