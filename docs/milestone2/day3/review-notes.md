# Critical self-review

This is the implementing author's review, not independent approval by Tarun.

## Checked and resolved

* SQL source locking: project first, then draft, consistent with photo edits and
  M1 draft edits. Finalization reconstructs the snapshot instead of trusting a
  caller's title, caption, URL or image hash. Fixed an ambiguous SQL identifier
  found by executing the actual migration/functions locally.
* Export identity: draft revision/content/title, rendering options, ordered photo
  IDs/versions/bytes/captions and renderer version are included. Historical bytes
  are checked by PDF hash. New versions do not mutate old export rows.
* Write uncertainty: a lost finalization response or invalid post-write metadata
  returns `check-saved`. Identical input deduplicates; no paid retry is triggered.
* Ownership: normal Auth precedes the feature gate; all source records are bound
  to the validated owner/project. Private helpers have empty search paths and
  revoked default execution. New public wrappers are invokers with explicit grants.
* Rendering: image bytes only, no arbitrary path/URL loading, escaped captions,
  UTF-8/embedded-font handling, source hash/size checks and private/no-store output.
  Image loading has a total deadline; one M2 load/render slot limits memory work.
* Layout: the ten-photo/500-character/noisy-image boundary test found an orphaned
  appendix heading. Reduced the image-height budget so the heading, first image
  and caption remain together within the actual A5 frame. All ten images remain
  below the unchanged PDF byte limit; English/Swedish samples were rendered.
* Cleanup: fixed namespace, exact object identity, absence verification, no direct
  Storage metadata deletion, no user-facing cleanup endpoint. One lease at a time
  avoids expiring later jobs before they start. Token/expiry fencing, bounded
  responses/timeouts, retry backoff and lost-ack handling preserve deletion intent.
* Late writes: success retains a private tombstone and schedules a daily sweep.
  The worker never treats a one-off 404 as permanent erasure, never deletes active
  metadata, and never sweeps uncertain pending uploads based on age alone.
* Rollback: no CASCADE or data reset; rejects both export history and cleanup intent.
  Empty rollback/reapply preserve M1 and Day 2 contracts.

## Remaining acceptance outside this local task

No hosted migration/bucket/worker was activated; no actual Auth, Storage, AI or
device acceptance occurred. Embedded PostgreSQL is not a two-connection lock/load
test. Before shared M2 activation: independent review, real private Storage and
issued-JWT checks, physical iPhone/Android photo/PDF sharing, bounded worker
scheduling/monitoring and a reviewed private-tombstone retention policy.

Optional Day 1 attribution is still OFF; extend its private backup/restore before
turning that separate feature on. Neither this feature nor M2 media changes the
current pilot's budget controls, ledgers, accounts, stories or voice settings.
