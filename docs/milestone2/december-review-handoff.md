# Memy M2 developer handoff for Tarun

14 December 2026

## Source and scope

The backend started from `4805d34d9be9d42e0ae244900d14d38df42521be`. Your reviewed photo and passage frontend started from `0b218f4f463b6069bae25ef8135785fff124467c`. The corrected frontend review ZIP used for the 10 December checks was SHA-256 `5119b1eba50c29c497a935978ad243c7e4ab6530ff55bb9326d74cc68608b73b`.

The paired Git branches are `codex/m2-photo-chapter-backend-20261214` and `codex/m2-photo-chapter-frontend-20261214`. The portable combined-story preview is under `backend/scripts/m2_offline/combined_story_preview/`.

All 89 changed paths in the cumulative Day 4 backend package are represented. The subsequent backend changes cover saved chapter capacity, combined-story composition, PDF support, and their contracts and tests. The separate preview runs against fictional local data.

## Photos and exact passages

- `GET|POST /api/v2/story-projects/{project_id}/photos` lists and uploads private JPEG/PNG photos. `GET /api/v2/photos/{photo_id}/content` reads protected bytes. Use `PATCH|DELETE /api/v2/photos/{photo_id}` with the expected version for caption, PDF inclusion, and removal changes.
- `POST /api/v2/story-drafts/{draft_id}/photo-export` takes the draft revision and up to ten explicitly ordered eligible photo IDs and versions. Photos appear in a PDF appendix. Use `GET /api/v2/story-projects/{project_id}/photo-exports` for history and `GET /api/v2/photo-exports/{export_id}/download` for a saved snapshot. An empty photo list exports without photos.
- `POST /api/v2/story-sessions/{session_id}/passages` saves an exact selection and links it to a reviewed memory. `GET /api/v2/story-projects/{project_id}/passages` lists saved selections. Anchor each selection by the immutable source message ID, the original text hash, and zero-based, end-exclusive Unicode code-point offsets. A later memory correction leaves the original selection intact.
- For an uncertain media write, use the original `Idempotency-Key` with `GET /api/v2/actions/by-key/{kind}/{key}` and the explicit `POST /api/v2/actions/by-key/{kind}/{key}/reconcile` path when appropriate. For uncertain photo export, check export history. On `409 M2_EXPORT_REVIEW_CHANGED`, keep the existing draft and manual edits available, guide the user to update My Story explicitly, then use the new saved draft when they choose to export again. A current draft has a captured review fingerprint that still matches the eligible memories, blocking questions, and omissions.

## Longer chapters and combined stories

- A saved story draft can hold **40,000 Unicode code points** through edit, history and PDF export. That accommodates the requested 10–12 page chapter with suitable content. Page count varies with text and layout. Single-call AI draft generation retains its own limit.
- `GET /api/v2/book/chapters` lists eligible saved drafts and revisions. `POST /api/v2/book/compose` accepts a language, optional title and four or five distinct saved draft IDs and revisions in reading order. The source drafts need to belong to the user, match the selected language and have a current review snapshot. The result is a separate combined story with preserved source revisions.
- The composer polishes selected passages and adds short transitions with a verifier. The local preview exercises the real route and local database with scripted AI. The paid provider adapter is implemented and uses the existing generation and spending controls when operators enable `M2_BOOK_ENABLED`. Provider quality and costs still need an approved live test.
- Read combined stories through `GET /api/v2/book` and `GET /api/v2/book/{story_id}`. Download through `GET /api/v2/book/{story_id}/pdf`. For `BOOK_COMPOSITION_IN_PROGRESS` or `BOOK_COMPOSITION_UNCERTAIN`, follow `X-Memy-Recovery: check-saved` and inspect the saved story using `X-Memy-Operation-Id` or the owned list before considering another submission.

## Integration and acceptance

The corrected photo/passage frontend passed English and Swedish Chrome checks at 200% zoom, with keyboard selection and upload, photo recovery and simulated resume. The separate contract check used the real Day 4 ASGI API and PGlite with Auth and Storage doubles. It covered both languages, photo PDF history and account isolation. The publishing checkout passed 93 targeted backend tests, 55 SQL tests, 651 focused frontend tests and TypeScript. The portable preview also composed, reopened and exported five English and four Swedish chapters in an offline API check. Physical phone and screen-reader checks remain open.

Wire the combined-story flow into the approved M2 frontend and verify same-account persistence, stale revision recovery, larger chapter PDFs and a four- or five-chapter PDF in Swedish and English. Standalone chapter CRUD with durable chapter IDs, paragraph-level photo placement, HEIC, and audio-clip selection remain separate scope decisions.
