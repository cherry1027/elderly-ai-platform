# Memy M2 Day 3 - photo PDFs and cleanup, local candidate

Date: 1 December 2026. Exact M1 base: `4805d34d9be9d42e0ae244900d14d38df42521be`.
Existing branch/worktree: `codex/m2-day1-backend` / `memy-m2-day1-local`.
Days 1-3 are uncommitted. No GitHub push, deployment, hosted migration or paid call.

## Implemented

* Three additive authenticated operations: create a photo PDF, list its metadata,
  and download its historical snapshot. All existing M1 export contracts remain.
* Explicit ordered photo/version selection, draft-revision checks, captioned
  English/Swedish appendices, embedded fonts, preserved aspect ratios and page numbers.
* Private byte delivery checks ownership, bucket privacy, size and image hash.
  No image URLs, captions or images go to AI. Photo exports work with paid AI off.
* Finalization revalidates the draft, title, ordered photos, captions and versions.
  Identical snapshots deduplicate; lost writes advise `check-saved` rather than
  creating a fresh export. Historical bytes are verified against their saved hash.
* Private cleanup inventory and an explicitly invoked bounded worker. Leases,
  fencing tokens, backoff and durable deletion tombstones survive project/account
  cascades, worker interruption, Storage errors and delayed uploads.

`M2_MEDIA_ENABLED=false` and `M2_PHOTO_CLEANUP_ENABLED=false` are the defaults.
No worker starts in FastAPI, no cron job is installed, and no Storage bucket is
created. The existing hosted pilot, logins, stories, AI models/voice, budget
history and approvals are unchanged.

## Retention and limits

At most ten photos, each already sanitized by Day 2, are explicitly selected for
an export. Each image is recompressed for the PDF to at most 150 KB; the existing
2,000,000-byte / 100-page PDF bound remains. Image loading has a 30-second total
deadline; rendering retains the existing bounded worker/deadline. M2 export
loading has one independent slot and does not occupy Talk's AI/media slots.

Caption and story snapshots remain in private export history until project or
account deletion. A caption edit does not rewrite an old export. Removing an
image makes historical exports needing it unavailable, rather than silently
substituting or omitting it. Create a new export with the current selection.
An already downloaded PDF cannot be remotely erased. No PDF bytes are stored
permanently by this implementation.

Cleanup retains only the canonical private object identity plus lease/timing and
sanitized status fields. After confirmed absence it schedules a daily sweep;
this intentionally catches very late writes. It does not declare permanent
erasure or discard the tombstone after a single DELETE. Tombstones have no
automatic expiry in this candidate; retention/maintenance must be reviewed
before shared activation. Active/pending/deleting photo rows are never swept.
Uncertain pending uploads require owner reconciliation or approved project/account
deletion; a worker does not guess that the user abandoned them.

## Handoff

See `api-guide.md`, `operations.md`, `verification.md` and `review-notes.md`.
Tarun can integrate the new contract locally, preserving the existing theme and
M1 PDF route. Hosted Storage behavior, multi-connection Postgres concurrency,
worker scheduling/monitoring and physical-device PDF sharing still require a
separately approved acceptance pass. Automated checks are not device certification.

Optional Day 1 cost attribution remains off; its private backup/restore extension
is still a prerequisite if that separate feature is later activated.
