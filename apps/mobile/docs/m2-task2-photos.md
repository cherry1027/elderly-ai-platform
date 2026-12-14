# Passages and photos — cumulative M2 frontend candidate

Base: `0b218f4f463b6069bae25ef8135785fff124467c`.
Branch: `feat/m2-passages-photos`. Uncommitted; not approved for pilot activation.

## Boundary

The normal pilot has no enabled photo adapter. All photo methods reject before
credentials or transport unless supplied an explicit `offline-fixture` transport.
The existing exact localhost development route `/m2-passages-preview` is the
combined passage/photo demonstration. It bypasses account providers. The root
Vite application is unchanged. Native M1 compatibility is preserved; the separately
reviewed sign-in presentation is shared with native. No backend, AI, database,
spending, hosted configuration or dependency changes are required.

Use the verification-only environment and loopback launch command in
`m2-task1-passages.md`. Never use the regular LAN/pilot launch command for this
demonstration. Verify the route AND its script return HTTP 200 before handoff.

## Photo behavior

- Choose a sample JPEG/PNG, inspect its local preview and optionally enter a
  caption before explicitly uploading. Selecting a file does not upload it.
- The browser decodes accepted input locally. Input limit: 10 MiB and 24 million
  pixels. Animated PNGs, corrupt/unsupported input and HEIC are rejected. No HEIC
  conversion is claimed; changing a filename/MIME is not conversion.
- Captions allow 500 Unicode code points. The PDF checkbox stores an inclusion
  preference; it alone does not invoke any PDF or AI operation. Explicit photo
  selection/export is described in `m2-photo-pdfs.md`.
- Saved images are fetched through the existing authenticated transport as
  no-store JPEG bytes. Tokens never enter URLs. Blob URLs are temporary and
  revoked on replacement/disposal. There is no persistent image cache.
- Every write locks before asynchronous work, retains one UUID and captures the
  original version/details. Uncertain writes are never resubmitted automatically.
  Check/reconcile use that same key. A 404 is not evidence of an unsent upload.
- Historical action results are not treated as current captions/versions: a
  separate current-list read follows success/recovery. Version conflict requires
  explicit refresh and review before starting a new edit.
- Deletion requires confirmation, uses captured expected_version and has no undo.
  Discarding a local selection is separate from deleting a saved photo.
- Parent blocking interrupts admission; stale responses are fenced. The
  controller supports scope replacement; the fictional UI owns one immutable
  fictional scope and is disposed with that screen. Real account integration
  remains off and is not certified by this demonstration.
- Pagination uses opaque cursors with five photos per requested page. Do not
  infer the ten-photo backend capacity from the visible ready count.

## Fictional service limitations

All operations and example images live in RAM. The fixture locally normalizes
images to JPEG for previews; it is not the real backend's image implementation.
It is not proof of storage transactions, cleanup workers, durable idempotency,
authenticated deployment or physical-device behavior. Reloading clears data and
recovery intentions; it does not undo any operation in a future live adapter.

## Combined manual checklist — run in Swedish and English

Record PASS/FAIL/BLOCKED and browser version for each:

1. Both fictional banners appear, no account requested; no API/Auth/AI traffic.
2. Select original words with mouse and Shift+arrows: emoji, Å/Ä/Ö, combining
   accents and repeated phrases. Verify exact preview and no save on selection.
3. Save once/double-click: one passage. Correct and Leave out through memory
   review; return and Check saved result shows the current decision.
4. Completed save survives tab backgrounding. Change/cancel warnings and focus
   return behave correctly. Unknown writes are not resubmitted.
5. Choose a fictional JPEG and PNG; cancel the picker; discard a selection;
   check preview before upload. Invalid files/HEIC/over-limit input show errors.
6. Upload explicitly; duplicate taps do not create duplicate photos. Edit caption
   and PDF preference. Confirm/cancel removal. Refresh shows the current state.
7. With six sample photos, Show more retrieves the sixth without duplicates.
8. Interrupt upload/delete; check the same result before any new operation.
9. Narrow window, 200% browser zoom, keyboard focus, readable text and controls.
10. Reload resets fictional data. Native, physical-phone and persisted-backend
    checks require separate evidence and remain unaccepted here.

Do not commit/push until the combined independent review and required local
acceptance have passed. Then verify the reviewed hashes, stage only intended
frontend sources, exclude review outputs/private config, inspect deployment
triggers and push only the feature branch. No force-push, merge or deployment.
