# Milestone 2 — Day 1 local backend handoff

Date: 29 November 2026. Engineering increment: four working days.

Base: `4805d34d9be9d42e0ae244900d14d38df42521be` (the recorded approved M1 backend).
Local branch: `codex/m2-day1-backend`.

This four-day increment is preparation for M2. It is **not a claim that the
complete market-launch milestone or contractual Appendix C has been accepted**.

## Four-day delivery boundary

| Day | Backend result | Dependency |
| --- | --- | --- |
| 1 | Verified M1 baseline; feedback triage; photo/passage contracts; local schema design and rollback; implemented story-cost instrumentation/reporting | This package |
| 2 | Implement bounded private photo lifecycle and passage selection against the reviewed contracts; local ownership tests | Tarun reviews contracts |
| 3 | Connect confirmed selections/photos to a versioned PDF snapshot; verify privacy cleanup and failures | Day 2 APIs and frontend integration |
| 4 | Combined English/Swedish journey, interruption/replay/ownership/accessibility checks; review fixes and local acceptance package | Tarun's local build and device checks |

Photos, selecting text from saved words, PDF inclusion and understanding costs
are the scope. Reuse M1 Auth, projects, Talk, voice, memory review, exclusion,
draft versions and PDF rendering. Audio trimming, subscriptions/payments,
photo understanding, voice cloning, public release and additional testers are
outside this increment. A selected passage is **text**, not an audio edit.

## What is implemented on Day 1

* Opt-in content-free attribution of provider reservations to pseudonymous story
  and workflow references. Bound after ownership checks and operation claim.
* Coverage for ordinary v2 provider dispatch, streamed turns, writing,
  transcription, speech, and Live Talk including its later memory extraction.
* An operator-only, read-only report joining copied attribution, numeric usage
  and financial snapshots. No public finance endpoint is added.
* Old usage and ledger formats remain intact. Legacy evidence without a story
  reference stays explicitly unattributed. Nothing is reconstructed by guessing.
* Replay does not create another attribution or provider call. Unknown/failed
  work retains its financial hold. The reporter cannot release a reservation.

The new instrumentation defaults OFF. No private configuration was copied into
this worktree. No key was created, provider activated, paid call made, hosting
changed or hosted migration run. The existing pilot/window is unaffected.

## Designs, not operational APIs yet

Read [API contract](api-contract.md), [database and rollout](database-plan.md),
and [cost accounting](cost-tracking.md). `schema-draft.sql` is a local design,
deliberately outside `supabase/migrations`. It does not expose writable client
tables or create an upload service. Day 2 must implement the narrow transactions
and object lifecycle before the APIs are considered available.

## Tarun's next local work

1. Keep the current M1 pilot branch/data unchanged. Review these contracts first.
2. Prototype photo selection, accessible captions/remove controls and text-range
   selection locally behind feature flags. Label draft API fixtures as mocked.
3. For passage offsets use Unicode code points (`Array.from(text)`), not JavaScript
   UTF-16 indexes. Keep original words separate from corrected text.
4. Preserve the existing `X-Memy-Recovery`, action-key and saved-result behavior.
   Do not auto-repeat an uncertain upload or paid operation.
5. Day 3 integration waits for the real Day 2 API implementation. No pushes,
   hosted Auth changes or deployment are authorized by this handoff.

## Checks and limits

`verification.md` records actual checks, exact counts and the critical review.
Offline tests and embedded PostgreSQL are separate from hosted Auth/Storage,
real provider billing and physical-device acceptance. None is claimed here.
