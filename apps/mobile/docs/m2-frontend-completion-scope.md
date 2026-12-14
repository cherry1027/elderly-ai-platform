# M2 frontend completion scope

User-confirmed consolidated scope, recorded 2026-12-07. This document is new;
it does not imply an earlier local scope file existed.

- Workspace: `memy-m2-provisional-20261203/memy-browser-completion`.
- Branch: `feat/m2-passages-photos`.
- Frontend base: `0b218f4f463b6069bae25ef8135785fff124467c`.
- Backend reference base: `4805d34d9be9d42e0ae244900d14d38df42521be`.
- Target: Expo browser frontend under `apps/mobile`; preserve native M1 compatibility.
- Preserve corrected Task 1, later M1 fixes, approved theme and original checkout.
- Keep M2 off in the normal pilot; fictional previews use explicit RAM transports.

## Authorized work and current status

| Area | Agreed work | Current status |
|---|---|---|
| Exact passages | Preserve immutable words, explicit save/review, corrected retry/blocking/pagination/background behavior | Corrected implementation preserved; full regression passed. Earlier browser save/correction/Leave out evidence retained; current EN/SV mouse journeys passed. Current keyboard-selection acceptance remains blocked by tool behavior |
| Photos | Fix four reviewed recovery/UI findings and obsolete preview; retain format limits/privacy/isolation | Four corrections and obsolete-preview fix implemented; initial 41 focused tests passed. JPEG/PNG supported, HEIC explicitly unsupported |
| Photo PDFs | Ordered explicit ready-photo versions, caption snapshots, options, separate history/private download, uncertain recovery | Client/controller and separate RAM browser PDF preview implemented and tested; ordered/empty PDFs downloaded and inspected, six-export pagination and deleted-photo refusal observed |
| Review-changed PDF recovery | Keep old draft/manual edits; review memories; explicit Update My Story creates separate current version; compare/reapply deliberately | Explicit local sample version/update/compare flow implemented; real generation remains unactivated; never automatic paid generation or overwrite |
| Sign-in/settings/help | Reuse verified easier-signin patch if available; bilingual guidance, deliberate Enter/Done, safe credential correction, opt-in remembered email/forget; preserve account rules | Verified supplied patch found and selected presentation sections reused; RAM sign-in/navigation/help preview added. No public signup or hosted Auth activation |
| Browser recording/playback | Preserve normal recording/Live Talk/autoplay/replay/recovery; fix only reproduced defects using safe fixtures | Existing audio implementation unchanged; relevant existing regressions passed in full suite. No physical microphone/autoplay or native Live Talk acceptance claimed |
| Chapters/inline photos | Only clearly labelled local interfaces/prototypes where agreed; no invented endpoints or persistence | RAM-only interface prototype and m2-chapters-contract-request.md prepared; production persistence/inline anchors blocked |
| Accessibility | EN/SV labels/errors/help, keyboard/focus, narrow layout, scaling/actual zoom where available; never translate original words | EN/SV local browser journeys and narrow layout observed; native SVG accessibility preserved while web DOM warning fixed. Actual 200% browser zoom, screen reader and physical-device checks remain pending |

## Contract and candidate evidence

Use the verified cumulative `Memy_M2_Day4_Final_Backend_Review.zip`, SHA-256
`7adcd53b847d0673eb79922a34cdd8e07765a96979a67381e0f4c7e652a121d8`,
associated with `Memy_M2_Days_1-4_Complete_Handoff.pdf`. Exact sources: Day 2
API guide, Day 3 API guide, Day 4 integration notes and `docs/openapi.json`.
Do not apply backend patches/migrations or start backend services.

Separate sign-in source: `Memy_M1_Source_and_Acceptance_Records.pdf`, embedded
`easier-signin-local.patch`, expected SHA-256
`a9288d1ae89c8b48663433e7a2ae2f00a3654ab114bdd1ada3493e6dfaa6ae98`.
Found under the Windows Downloads directory; embedded patch SHA-256 matches.
Reused login screen/copy, opt-in email preference, accessibility artwork and
relevant tests. Excluded its real-auth preview, launcher and configuration changes.
No remote branch search or real sign-in preview was used.

## Verification and review gate

Corrected final stable run on 2026-12-07: **145 suites / 4,935 tests passed**, zero failed,
pending, skipped or todo assertions. TypeScript, ESLint, configuration validation,
web production export, iOS and Android JavaScript exports, and `git diff --check`
returned exit 0. Installed dependency check returned exit 0 with Expo's offline
validation warning; it is not an online registry audit. No dependencies changed.
Source/test hashes remained unchanged throughout the final checks. Later edits
only update these documentation results and review artifacts.

The reviewed predecessor passed 145 suites / 4,913 tests. This correction adds
resumable bounded PDF-history recovery, freshness validation before deduplication,
immediate passage-to-PDF source synchronization, and a historical-download path
that preserves known source/review rejection, including after history refresh.
Old manual edits remain intact; updating the story still requires an explicit
action creating a separate version. Final focused diagnosis: **15 suites / 318 tests**,
including the existing memory backoff/recovery suite. An earlier full attempt
had two failures in that unchanged suite (a timeout and the following component
boundary assertion); both passed in the focused diagnosis and final full run.
All original reports are retained; the timeout's underlying cause is not proven.

The raw reports and genuine screenshots are delivered in the cumulative review
package. Local checks use fictional RAM transports and sample images, never
pilot accounts or paid AI. Browser visibility could not be changed reliably by
the available browser tooling, so background/resume browser acceptance remains
pending despite passing controller regressions. Network capture was unavailable;
fixture isolation is supported by source/tests, not a claimed network trace.

The final candidate still needs independent review. Chapters/inline placement
remain local prototypes with missing production contracts. Live M2 activation,
persisted-backend acceptance and physical/native acceptance remain separate.

After stabilization, run relevant regressions and one final complete frontend
suite with source/test roots and generated/dependency exclusions, then static,
config/dependency and web/native JavaScript export checks. Preserve unsuccessful
attempts, machine-readable reports and genuine EN/SV browser screenshots. Zero
tests, interrupted runs, empty logs and outer-shell success are not passes.

Deliver one cumulative patch/package with all intended files/hashes, raw evidence,
preview/start/stop instructions, feature status and manual/contract limitations.
Preserve a reproducible corrected Tasks 1–2 checkpoint while later work continues.

The old stop-at-Task-2 instruction is superseded. Complete supported remaining
frontend work, then stop adding unrelated features and stabilize. Conditional
commit/push permission applies only after independent review accepts the exact
candidate and required local acceptance passes. Match reviewed hashes, exclude
private/generated artifacts, inspect deployment triggers and stage only accepted
source/tests/docs. No force push, main/pilot push, merge, deployment, hosted
changes, backend activation or paid-AI activation is authorized.
