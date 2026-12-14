# Memy M2 Day 4 - final local backend acceptance

Date: 1 December 2026. Pinned M1 base: `4805d34d9be9d42e0ae244900d14d38df42521be`.
Worktree/branch: `memy-m2-day1-local` / `codex/m2-day1-backend`.
All four days remain uncommitted, unpushed and undeployed.

Day 4 is the last day of the agreed **four-day backend engineering increment**.
It does not mean that Tarun's M2 frontend, real-device acceptance, founder approval
or the full market-launch milestone has been completed. The user confirmed that
Tarun's integrated M2 frontend is not yet available; finish backend checks first.

## Completed locally

* Combined English/Swedish passage selection, original-word preservation,
  correction/omission, photo upload, draft context, editing/history, photo PDF,
  private historical replay, owner isolation, interruption recovery and cleanup.
* Extended private backup/restore for the optional story-cost sidecar and its
  stable HMAC key. Legacy backups remain compatible. Encrypted handoff accepts
  the two explicit complete formats; counters, controls and holds are preserved.
* A review-freshness guard for new M2 photo PDFs. A draft created before a memory
  correction or omission must be updated before a new photo export. Existing
  historical downloads remain immutable. No original text or source is rewritten.
* Final regression, SQL/ownership checks, OpenAPI compatibility, dependency
  verification, critical self-review and a cumulative Days 1-4 review package.

The combined tests use actual local PostgreSQL functions/RLS and API routes, with
synthetic Auth/Storage HTTP doubles and a **scripted context writer**. They are
not real-AI quality, browser, microphone or physical-device evidence.

## Current integration contract

Read `../day2/api-guide.md` for photos, selected passages and explicit recovery;
`../day3/api-guide.md` for photo PDFs; and this day's `integration-notes.md` for the
review-freshness error. All existing 39 M1 paths and 42 schemas remain unchanged.
M2 adds twelve authenticated operations in total. The current v2 surface has
33 private operations plus capabilities. No public finance or cleanup route.

Local migrations, in order (none applied to hosted Supabase):

1. `20261129164732_m2_media_passages.sql`
2. `20261130183251_m2_photo_pdf_cleanup.sql`
3. `20261130210457_m2_pdf_review_freshness.sql`

`M2_MEDIA_ENABLED=false`, `M2_PHOTO_CLEANUP_ENABLED=false`, and story-cost
attribution remain off by default. No provider, scheduler, bucket, account,
subscription, approval or hosting service was activated. The existing pilot,
voice, logins, stories and financial history were not touched.

## Handoff boundary

Use the final Day 4 cumulative package for review; older Day 1-3 ZIPs are historical
checkpoints. See `acceptance-checklist.md`, `backup-restore.md`, `verification.md`
and `review-notes.md`. Tarun can integrate locally now. Independent review,
physical-device/accessibility work and separately authorized hosted acceptance
remain required before activating shared M2 features or declaring launch readiness.
