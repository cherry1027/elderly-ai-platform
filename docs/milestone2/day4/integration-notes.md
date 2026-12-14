# Final backend integration notes for Tarun

Keep the existing theme, M1 Talk/voice flow, Auth and recovery controls. Work locally;
do not push/deploy or change hosted Auth/data under this package.

## Photos and text

Use Day 2's versioned/idempotent endpoints. The server accepts still JPEG/PNG,
10 MiB / 24 MP input and normalizes to private RGB JPEG without EXIF/GPS. iPhone
HEIC must be safely converted in the frontend before upload; it is not accepted
silently. A caption is optional, at most 500 code points. Preserve the user's
selection/caption on an interrupted request and reconcile its existing action key.

Selected passages are exact Unicode code-point ranges, not UTF-16 indices or audio
trimming. Use `Array.from(original)` for offsets, SHA-256 of the entire original
UTF-8 message and the exact excerpt. A correction does not change original words.
Action replay must preserve the current correction/rejection, never reconfirm it.

## Photo PDFs and new freshness guard

Choose explicit ordered ready photo IDs and versions for the new photo-export
route. Empty selection means no photos. Preserve the ordinary M1 PDF route and
the distinction between its history and M2 photo-export history.

**409 `M2_EXPORT_REVIEW_CHANGED`** means the saved draft does not match today's
reviewed sources/omissions. Keep the existing draft visible, ask the user to
explicitly update My Story, then export that newly saved version. Do not retry
blindly, rewrite the old draft, or discard manual edits. Earlier saved drafts
without a known review snapshot also require a new version for this M2 route;
the backend does not guess their original review state. M1 PDFs remain unchanged.

The backend captures a private opaque source/omission fingerprint when a future
real-v2 draft is saved. It rechecks both before rendering and when recording the
photo PDF. Even a new omission with unchanged eligible confirmed sources is caught.
Historical M2 download still returns its original snapshot, provided its images
and owned project remain available. Deleting an image makes dependent historical
downloads unavailable rather than substituting another image.

Keep `X-Memy-Recovery: check-saved` for uncertain writes. List/recover the saved
action/export and reuse its identity. Never automatically repeat a paid call,
upload with a new key, story generation or export write just because a response
was lost. Source-change/selection errors need review; budget errors remain separate.

## What this package does not provide

No integrated M2 mobile/web build is present here. The real iPhone/Android file
picker, photo memory pressure, refresh/background interruption, browser microphone,
voice/replay, screen-reader/large-text navigation and native PDF sharing have not
been certified by these backend checks. Use `acceptance-checklist.md` when the
frontend is ready, with fictional content and no live secrets in logs/review files.
