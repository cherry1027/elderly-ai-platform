# Story-cost tracking — implemented locally, default OFF

## What each number means

* **Usage-derived estimate**: existing M1 pinned-rate calculation from provider
  numeric usage (tokens or seconds). This is not an invoice. Failed calls may
  still have billable usage. Unknown models/tiers/usage stay unknown.
* **Recorded settlements**: the unchanged spending governor's recorded amount,
  including its conservative margin/rounding. This is budget accounting, not a
  provider receipt.
* **Unsettled holds**: full ceilings for missing, failed or uncertain evidence.
  They remain reserved. Reporting cannot spend, settle or release them.
* **Reserved ceiling**: the original total reserved before dispatch, even if a
  later settlement was smaller. Do not add it again to settlements + holds.
* **Provider invoice**: `null`. Account billing has not been queried by this work.

Reports cover local copied reservation rows. They exclude policy baseline
adjustments, outstanding remote/WSL exposure, hosting/storage, VAT/FX and payment
fees. They are **not** the pilot allowance, subscription price or prepaid balance.
The rate-card revision is `m1-4805d34`; no prices/models/prompts were changed or
externally revalidated. A new provider/model needs an independently reviewed rate.

## How attribution works

After ownership/session validation and a successful operation claim, the v2
dispatcher binds a project/workflow context around provider work. Live Talk binds
the same context around live speech and subsequent memory extraction. Each actual
provider attempt gets one existing immutable governor reservation. A separate
private sidecar links that reservation to HMAC story/workflow references before
dispatch. It contains no raw project ID, user ID, email, prompt, transcript, story
content, response, provider error or credential.

These are pseudonymous, linkable private records, **not anonymous analytics**.
An operator with the independent HMAC key and a known project ID can compute its
reference. Keep that key stable, server-only and separate from API credentials.
Protect all files/backups with the same private permissions as financial state.

The original usage JSONL v1 and SQLite schemas/policies are unchanged. Cached
replay never reserves another attempt. A Live Talk call is one actual conversation
attempt; do not invent extra transcription/speech charges for the same usage.
Later real extraction/synthesis/writing calls each have their own reservation.

Calls outside an owned context are explicitly unattributed. Older history is
never guessed from timestamps. Missing sidecar rows are not zero-cost stories.
If attribution persistence fails after financial reservation commits, no provider
dispatch follows; the financial hold stays reserved for review. No auto-refund.

## Optional setup for a later local integration test

Not configured or activated during Day 1. Existing pilot settings are untouched.
When later authorized, use three **different** private file paths and a new random
32-byte hex HMAC key provided through private backend configuration:

```text
REAL_AI_USAGE_LOG_PATH=/absolute/private/path/provider-usage.jsonl
REAL_AI_STORY_COST_LOG_PATH=/absolute/private/path/story-attribution.jsonl
REAL_AI_STORY_COST_KEY=<server-only stable 64-lowercase-hex secret>
```

Directories must be 0700; logs 0600, owned regular single-link files with no
symlinked parents. The ledger path is the **existing** one; do not create a fresh
financial history. All attribution settings are optional/off by default, but a
partial enabled configuration or overlapping ledger/log paths fails closed.
They cannot authorize AI: existing Auth, cohort, approvals, per-user/global caps,
idempotency, rate and provider gates still apply.

Once present, preserve the HMAC key and attribution sidecar in the **private**
financial backup procedure. Current M1 backup scripts do not yet package this
new optional sidecar/key: extend and restore-test that procedure locally on Day 2
before deploying or enabling attribution on any shared hosted instance.
Disabling attribution leaves existing files untouched. Do not silently rotate a
key in one file or reset/truncate old attribution to restart tracking. Live
processes reject replacement, disappearance and observed truncation. A new
process cannot prove absence of prior file truncation without a preserved backup;
this is private evidence, not a tamper-proof external billing ledger.

## Operator-only report

First quiesce calls and take a verified SQLite backup plus matching JSONL copies.
The report takes **offline snapshots**, never the active hosted files. It rejects
SQLite WAL/journal sidecars and opens SQLite immutable/read-only. Hash comparison
tests verify that reading does not change evidence or reservations. The files are
not one cross-file database transaction, so use a consistent backup cut.

```sh
python backend/scripts/report_story_costs.py \
  --ledger-snapshot /absolute/private/snapshot/ledger.sqlite3 \
  --usage-snapshot /absolute/private/snapshot/provider-usage.jsonl \
  --attribution-snapshot /absolute/private/snapshot/story-attribution.jsonl
```

No HMAC key or network is needed to report existing pseudonymous references.
Output includes per-story and per-component known estimates, unknown attempts,
original ceilings, settlements, full remaining holds and unlinked observations.
Conflicting duplicate evidence or mismatched operation/model/ceiling fails safely.
No public API route or frontend financial access is introduced.

Generate the supplied example without any account or provider call:

```sh
python backend/scripts/make_story_cost_example.py
```

Its two fictional stories and one unlinked legacy attempt demonstrate why a
known estimate subtotal can be far below reserved exposure. It is clearly labelled
synthetic and must never be presented as Marie's, Ann-Marie's or another tester's
actual cost. PDF rendering itself makes no AI call; story generation can.
