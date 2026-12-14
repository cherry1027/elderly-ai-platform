# Proposed M2 API contract — for Tarun's local implementation

Status: **DESIGN ONLY, NOT ROUTED IN FASTAPI YET**. Reuse existing v1/v2 routes
unchanged. New endpoints below will be under `/api/v2`. Every request requires
the existing Supabase Bearer session. The server derives the owner from validated
Auth and verifies the project is owned/not deleted before file reads or writes.

No OpenAI key, privileged Supabase credential, storage path or cost HMAC key goes
to the frontend. Public types below contain no owner IDs or signed object URLs.

## Common writes and recovery

Every new mutation uses `Idempotency-Key: <UUID>`, scoped to owner + action kind.
The same key/body returns its original saved outcome; a different body is 409
`M2_ACTION_CONFLICT`. A key is claimed durably before external Storage writes.
The Day 2 action record/RPC must be implemented before uploads are enabled.

Do not make Storage and PostgreSQL look like one atomic transaction. A timed-out
upload is `uncertain`, not failed. Keep its ID/key, check the saved result, and
reconcile the same object name. Do not silently upload a second photo.

Proposed recovery read: `GET /actions/by-key/{kind}/{action_key}`, returning
`{action_id, project_id, kind, status, result, error_code}` for that owner only.
Kinds: `photo_upload`, `photo_update`, `photo_delete`, `passage_save`.
Status: `in_progress`, `completed`, `failed`, `uncertain`.

Keep the existing JSON envelope `{ "error": { "code": "...", "message": "..." } }`
and `X-Memy-Recovery`: 401 `sign-in`; 409 uncertain `check-saved`; a true 429
rate limit `wait` with bounded `Retry-After`; validation errors permit a deliberate
correction; budget/operator pause `contact-operator`. Do not turn budget exhaustion
into a network error or automatic 60-second retry. Photo/passage/PDF-only work
does **not** need a paid-AI allowance.

## Photos

| Method and route | Input | Success |
| --- | --- | --- |
| `POST /story-projects/{id}/photos` | multipart `file`; `caption` 0–500 characters; `include_in_pdf` boolean | 201 `Photo`; replay 200 same `Photo` |
| `GET /story-projects/{id}/photos?limit=20&cursor=...` | opaque scoped cursor; limit 1–50 | 200 `{items, next_cursor}` ordered created_at + photo_id |
| `GET /photos/{photo_id}/content` | no body; owner verified on each access | 200 `image/jpeg`; `Cache-Control: private, no-store` |
| `PATCH /photos/{photo_id}` | `{expected_version, caption?, include_in_pdf?}` | 200 `Photo`; stale version 409 `M2_VERSION_CONFLICT` |
| `DELETE /photos/{photo_id}` | `expected_version` query | 202 `{action_id,status:"in_progress"}`; 200 completed deletion on reconciliation |

Proposed input limit: 10 MiB and 24 megapixels, JPEG/PNG only, at most 10 ready
photos/project. Check decoded type/dimensions, cap decompression, orient pixels,
strip metadata/EXIF and re-encode to JPEG at max 2048px before Storage. Reject
SVG, GIF/animation, executable disguises and HEIC with a useful conversion hint.
These are proposed validation limits; no image-decoding dependency was installed.

`Photo` example (all IDs fictional):

```json
{
  "photo_id": "70000000-0000-4000-8000-000000000001",
  "project_id": "80000000-0000-4000-8000-000000000001",
  "caption": "A summer afternoon",
  "content_type": "image/jpeg", "byte_size": 185240,
  "width": 1536, "height": 2048,
  "status": "ready", "include_in_pdf": true, "version": 1,
  "created_at": "2026-11-29T12:00:00Z"
}
```

Return 404 for foreign/not found/deleted projects/photos, 413 `PHOTO_TOO_LARGE`,
415 `PHOTO_FORMAT_UNSUPPORTED`, 422 `PHOTO_INVALID`, 409 `PHOTO_LIMIT_REACHED`,
and 503 `PHOTO_STORAGE_UNAVAILABLE`. Do not disclose other owners' object paths
or image parser/provider errors. Serve bytes through the ownership-checked API;
do not return public permanent URLs. Use the existing JWT refresh mechanism when
a content read returns 401; do not put the bearer token in a URL.

## Select a passage from saved words

Reuse the existing **user** `real_conversation_messages` source and the existing
manual selected-memory save/correct/reject semantics. Do not select an assistant
reply as the person's original words. Keep the transcript/input immutable.

`POST /story-sessions/{session_id}/passages`:

```json
{
  "source_message_id": "90000000-0000-4000-8000-000000000001",
  "source_sha256": "9948110faabce5712a7af69b1c9c1debc2099961f8ac0a12e1cb0e7d4c52d3a4",
  "start_codepoint": 0, "end_codepoint": 22,
  "excerpt": "Vi badade vid bryggan."
}
```

Here the complete original is exactly `Vi badade vid bryggan.`. Offsets are
**zero-based, end-exclusive Unicode code points** over the full
original message (`Array.from(text)` in JS; Python string indexing). The server
verifies the hash and exact slice. Limits: 1–1000 code points, nonblank excerpt.
No normalization, trimming or silent fuzzy matching. A stale/mismatched source
is 409 `PASSAGE_SOURCE_CHANGED`; invalid range is 422 `PASSAGE_RANGE_INVALID`.
Emoji and composed Swedish text are covered by the local DB proof.

Success 201 (200 idempotent replay):

```json
{
  "passage_id": "a0000000-0000-4000-8000-000000000001",
  "project_id": "80000000-0000-4000-8000-000000000001",
  "source_message_id": "90000000-0000-4000-8000-000000000001",
  "start_codepoint": 0, "end_codepoint": 22,
  "excerpt": "Vi badade vid bryggan.",
  "memory_id": "b0000000-0000-4000-8000-000000000001",
  "status": "confirmed", "version": 1
}
```

`GET /story-projects/{id}/passages?limit=20&cursor=...` lists owned selections,
their original ranges and the **current** joined memory status/correction/version.
Use existing memory review endpoints for Change/Leave out. Original excerpt and
range never change. A previously rejected/corrected identical excerpt must return
a review conflict rather than silently confirm it again. Different occurrences
of the same excerpt may reference the same memory; story context includes that
memory once. A selection outside its source session/project is 404.

## PDF and paid story writing

Day 3 will add a new explicit photo-aware export option while preserving the old
export request/response. Pin draft ID + revision, ordered selected photo IDs +
photo versions and renderer version in the export fingerprint. Never reuse an
old cached PDF after an included caption/photo or draft changes. Image bytes
are fetched only from validated stored object names and are never remote URLs
supplied by the client. Render selected photos with captions in an appendix.
Existing PDFs remain immutable history; deleting a photo cannot erase a PDF the
user already downloaded. New exports omit it. Private hosted export retention
must follow the existing cleanup path.

Saving/correcting a selected passage is free of provider calls. The user still
chooses Update My Story to create a reviewed new story version; that existing
writer/verifier action uses the unchanged spending guard. No automatic paid
generation on every memory confirmation or photo upload.
