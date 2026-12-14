# Day 2 implemented API — Tarun's local integration guide

Status: implemented/tested locally, **not deployed or enabled in the pilot**.
Use `docs/openapi.json` for exact request/response types. All paths below begin
`/api/v2`. Every request uses the existing Supabase Bearer session.

## Operations

| Method and path | Request | Successful result |
| --- | --- | --- |
| `POST /story-projects/{id}/photos` | multipart file, optional caption and include_in_pdf; action key | 201 Photo; 200 for completed replay |
| `GET /story-projects/{id}/photos` | limit 1–50, optional opaque cursor | items + next_cursor |
| `GET /photos/{id}/content` | no body | private image/jpeg bytes |
| `PATCH /photos/{id}` | expected_version and caption and/or include_in_pdf; action key | 200 saved Photo |
| `DELETE /photos/{id}` | expected_version query; action key | 200 `{photo_id, deleted:true}` |
| `POST /story-sessions/{id}/passages` | exact source/hash/range/excerpt; action key | 201 Passage; 200 replay with current review state |
| `GET /story-projects/{id}/passages` | limit 1–50, optional opaque cursor | items + next_cursor |
| `GET /actions/by-key/{kind}/{key}` | no body | public saved action/status/result |
| `POST /actions/by-key/{kind}/{key}/reconcile` | deliberate action; no body | same action, safely checked/recovered |

Kinds: `photo_upload`, `photo_update`, `photo_delete`, `passage_save`.
Statuses: `in_progress`, `uncertain`, `completed`, `failed`.
Mutation header: `Idempotency-Key: <new UUID for this user intention>`.
Retain the same key while recovering that intention. Never silently generate a
fresh key or repeat an uncertain write. Same key with different details is 409.

## Photo request

```javascript
const form = new FormData();
form.append('file', file);              // JPEG/PNG; native UI may need HEIC conversion
form.append('caption', 'En sommardag'); // optional, up to 500 code points
form.append('include_in_pdf', 'true');  // stored for the Day 3 renderer
const response = await fetch(`${api}/api/v2/story-projects/${projectId}/photos`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${session.access_token}`, 'Idempotency-Key': actionKey },
  body: form,                          // let the runtime set the multipart boundary
});
```

Native React Native FormData can supply a prepared local JPEG/PNG file descriptor
using its platform upload mechanism; verify that on device. Do not put an OpenAI
key, privileged Supabase key or permanent storage URL in the mobile app.

Photo response fields: `photo_id`, `project_id`, `caption`, `content_type`,
`byte_size`, `width`, `height`, `status:"ready"`, `include_in_pdf`, `version`,
`created_at`. First ready version is 1. Editing/removing requires that exact
current version. Refresh metadata after an old completed update replay rather
than treating its original historical result as the latest photo version.

For the browser, fetch image bytes with Authorization and create a temporary
Blob URL. Revoke it on story disposal/sign-out. Native clients can use an
authenticated image request/local private cache. Never put a JWT in a URL.
Foreign/unavailable/deleting photos return 404; no other account's path is shown.

List cursors are opaque, scoped to this project and resource kind. Use the returned
cursor unchanged; do not build one from a displayed time or reuse a photo cursor
for passages. Listings return ready photos only. Pending/deleting rows still count
toward the ten-photo project limit until resolved.

## Passage request

```javascript
const points = Array.from(originalText);
const excerpt = points.slice(startCodepoint, endCodepoint).join('');
const utf8 = new TextEncoder().encode(originalText);
const digest = await crypto.subtle.digest('SHA-256', utf8);
const sourceSha256 = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
const response = await fetch(`${api}/api/v2/story-sessions/${sessionId}/passages`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json', 'Idempotency-Key': actionKey },
  body: JSON.stringify({ source_message_id: sourceMessageId, source_sha256: sourceSha256,
    start_codepoint: startCodepoint, end_codepoint: endCodepoint, excerpt }),
});
```

On native Expo use the approved local hashing utility over the same UTF-8 bytes;
the browser Web Crypto example is not a claim that its API exists in React Native.
If a text-selection library returns UTF-16 offsets, convert the prefix to code
points first. Do not normalize NFC/NFD, trim, use assistant text or hash only the
excerpt. Keep the complete original exactly as supplied by the existing M1 read.

Passage includes `passage_id`, project/session/source IDs, original hash/range and
excerpt, linked `memory_id`, current `status`, `corrected_value`, `version` and
`created_at`. Use the existing M1 memory review API for Change/Leave out; the
passage original never changes. The user still explicitly selects Update My Story
for a new draft. Saving a passage itself makes no paid call.

## Recovery and errors

Keep the existing `{error:{code,message}}` handling and `X-Memy-Recovery` behavior.

| Code | Handling |
| --- | --- |
| `M2_MEDIA_DISABLED`, `M2_NOT_CONFIGURED`, `PHOTO_STORAGE_NOT_CONFIGURED` | contact operator; no paid AI retry/sign-in loop |
| 401 existing Auth errors | sign in/refresh session using the existing flow |
| `M2_ACTION_UNCERTAIN`, `M2_ACTION_IN_PROGRESS`, `M2_ACTION_FAILED` | check saved action by key; do not submit another intention automatically |
| `PHOTO_BUSY` | wait; Retry-After is 1 second; preserve the user's file/key |
| `M2_ACTION_CONFLICT` | key was used for different details; inspect its saved result |
| `M2_VERSION_CONFLICT` | refresh photo version before another deliberate edit/remove |
| `PASSAGE_SOURCE_CHANGED`, `PASSAGE_RANGE_INVALID` | reload exact source/selection; do not fuzzy-match |
| `PASSAGE_REVIEW_CONFLICT` | open the existing reviewed memory; do not reconfirm silently |
| `PHOTO_FORMAT_UNSUPPORTED`, `PHOTO_TOO_LARGE`, `PHOTO_INVALID` | explain JPEG/PNG, 10 MiB/24 MP and still-image limits |
| `M2_CURSOR_INVALID` | restart the owned list from its first page |

Upload reconciliation only reads the same object and confirms its byte count/hash;
it never uploads a replacement. A genuinely missing object after an uncertain
upload stays unresolved because a delayed write may still arrive. Preserve its
key and involve the operator. Explicit delete reconciliation may repeat removal
of that same deterministic object; it never touches another file or makes AI calls.
An active in-progress action is not reclaimed. A backend-crash action becomes
eligible for explicit checking after two minutes; this is not a promised retry timer.

## Local configuration / activation boundary

`M2_MEDIA_ENABLED` defaults false. No configuration or credentials were installed
by this change. When separately testing a real local/self-hosted stack, apply the
new SQL there and provision the private bucket through its Storage API first.
The server uses the same approved Supabase project as Auth. Privileged credentials
stay server-side; selected-passage operations need only the user's scoped JWT.

Do not enable M2 on the shared pilot yet. Photo PDF snapshots and the object cleanup
worker are Day 3 work. Existing paid-AI approvals, ledger, per-user/global ceilings,
voices, callbacks and pilot accounts must remain unchanged.
