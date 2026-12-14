# Memy M2 Day 2 — local backend implementation

Date: 29 November 2026. Base: `4805d34d9be9d42e0ae244900d14d38df42521be`.
Worktree: `memy-m2-day1-local`, local branch `codex/m2-day1-backend`.
This continues the uncommitted Day 1 work. No commit, push or deployment.

## Implemented

* Private photo upload, metadata listing, authenticated image bytes, versioned
  caption/PDF-choice editing, deletion, saved-action reads and explicit recovery.
* Exact selected-text passage saving/listing linked to M1's existing immutable
  user messages and memory review. No duplicate confirmation state or transcript
  rewrite. Corrections/rejections remain authoritative, including on key replay.
* Additive SQL tables, owner checks, narrow RPC permissions, source guards,
  project locking, immutable action identities and durable cleanup identities.
* Updated OpenAPI snapshot/Swagger multipart form. All 39 existing M1 paths and
  42 existing schemas are unchanged; 7 paths / 9 operations are added.

The default `M2_MEDIA_ENABLED=false` is preserved. M2 routes require normal Auth
before the feature check. They do not need an AI approval and never call an AI
provider. The pilot, hosted database/Auth/Storage, credits, ledgers, models,
prompts, voice and existing testing window were not changed.

## Photos

Only still JPEG/PNG input, maximum 10 MiB / 24 megapixels. One bounded photo job
runs at a time independently of Talk slots. Images are oriented, downsized to
2048px and rebuilt as RGB JPEG without EXIF/GPS, embedded comments or profiles.
Stored bytes are limited to 5 MiB. Original filenames never choose object paths.

Use a **new private** `memy-story-photos-m2` bucket; the legacy public image bucket
is not used. Runtime checks the bucket is private and does not create or modify
it. No public/signed object URLs, owner IDs, internal paths or nonces enter public
photo/action responses. Content delivery rechecks ownership, byte count and hash,
and returns `private, no-store` with `nosniff`.

At most ten photo rows per project, including pending/deleting rows, under the
project lock. Uncertain uploads retain their slot and deterministic object name.
Recovery can confirm an existing matching object without uploading again. Missing
bytes after a timed-out upload remain uncertain; absence is not permission to
claim success or silently create another photo. Definite rejections close only
that failed action. Caption/PDF-choice updates use expected-version checks.

Deletes complete synchronously with 200 only after Storage confirms object
absence. A timeout leaves a recoverable action; explicit reconciliation deletes
only the same owned object. A proxy HTML 404 is not deletion evidence.

## Selected text

Offsets are zero-based, end-exclusive Unicode **code points**, not JS UTF-16
positions. Send the SHA-256 of the complete original UTF-8 message and its exact
1–1000 character slice. No trimming, normalization or fuzzy matching.

The user-scoped SQL transaction validates owner/project/session/user-message role,
hash and range, then calls the existing M1 selected-memory save. It records the
immutable source range and action in the same transaction. List/replay responses
join current memory status/correction/version. A new selection of a previously
corrected/rejected excerpt returns a review conflict; a replay does not reconfirm
it. Confirmed selections enter the existing writer context, and rejected ones
are excluded. This is text selection, not audio trimming.

## Local checks and review

See `verification.md`, `api-guide.md`, the cumulative patch, final source snapshot
and evidence in the review ZIP. Integration tests execute the actual SQL in a
disposable in-memory PostgreSQL engine. Auth and Storage HTTP behavior is simulated;
no real accounts, images, tokens, provider calls or hosted writes are involved.

Pinned additional dependency: Pillow 13.0.0. Official Supabase CLI 3.4.0 created
`supabase/migrations/20261129164732_m2_media_passages.sql` locally. It was not applied
to any hosted project. Catalogue checks inspect RLS, invoker wrappers, private
definer search paths and the service/authenticated permission split.

## Next: Day 3, before shared activation

1. Implement photo-aware versioned PDF export. `include_in_pdf` is stored today;
   existing M1 exports are unchanged and do not include photos yet.
2. Implement/drain the private object-cleanup queue for project/account cascades
   and failed pending objects. The queue survives cascades, but its worker is not
   active in this increment. Do not enable hosted M2 until this is reviewed.
3. Extend private financial backup/restore to cover optional Day 1 attribution
   if that separate feature will be enabled. It remains off here.
4. Tarun integrates the local UI against `api-guide.md`: JPEG/PNG preparation,
   caption/remove controls, explicit recovery, source selection and memory review.
   No hosted Auth changes, paid activation, public rollout or GitHub push.

Hosted Storage behavior, actual issued-user JWTs, parallel PostgreSQL connections,
physical iPhone/Android file selection and memory pressure need separate acceptance.
Embedded PostgreSQL and HTTP doubles do not certify those environments.

Primary references checked for this implementation:
[private Storage](https://supabase.com/docs/guides/storage/buckets/fundamentals),
[Storage access control](https://supabase.com/docs/guides/storage/security/access-control),
[official Storage client](https://github.com/supabase/supabase-js/blob/master/packages/core/storage-js/src/packages/StorageFileApi.ts),
[Storage download route](https://github.com/supabase/storage/blob/master/src/http/routes/object/getObject.ts),
[Pillow reference](https://pillow.readthedocs.io/en/stable/reference/Image.html),
[CLI release](https://github.com/supabase/cli/releases/tag/v3.4.0).
