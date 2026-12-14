# Day 1 verification and critical self-review

29 November 2026. Exact base: `4805d34d9be9d42e0ae244900d14d38df42521be`.
All new work is uncommitted in isolated branch `codex/m2-day1-backend`.

## Results

| Check | Result | Evidence / scope |
| --- | --- | --- |
| Clean exact-base Python regression | 2,404 passed; 4 skipped; 0 failed/errors | `baseline-junit.xml`, `baseline-pytest.log` |
| Final Python regression | **2,451 passed; 4 skipped; 0 failed/errors** | `final-junit.xml`, `final-pytest.log`; includes 47 new story-cost cases |
| Earlier focused finance/usage/control run | 186 passed; 0 failed | `focused-junit.xml`; the final run includes the subsequently added cases |
| Existing SQL regression | **119 passed; 0 failed/skipped** | `sql-m1.log`; all exact M1 migrations in local PGlite |
| M2 schema draft proof | **13 passed; 0 failed/skipped** | `sql-m2-draft.log`; local Auth/Storage primitives and two fictional users |
| Existing public OpenAPI | Unchanged, byte-identical canonical schema; 39 paths | `openapi-verification.json` and both schema snapshots |
| Python direct dependency pins | All match backend requirements | `dependencies.json`; pinned missing audio/encryption packages installed in isolated check directory |
| Whitespace / patch | `git diff --check` and comprehensive patch apply check | Final package verification |
| Synthetic report | Generated successfully | `examples/story-cost-example.json`; no real-account cost claim |
| External network during checks | Blocked by injected Python/Node guards | Runner preflights verify guards; credentials removed from subprocess environments |

The four skips require separately opted-in hosted users/tokens: two-user project/
session workflow, bilingual hosted audio ownership (two cases), and Supabase API
probe. They were intentionally not enabled. Two inherited warnings remain:
Starlette's TestClient HTTPX deprecation and the deliberately duplicated ZIP
fixture in an existing test. Neither is a failure.
The shared JUnit evidence redacts credential-shaped synthetic test parameters
from the existing diagnostic test names; counts/outcomes remain unchanged.

The initial collection attempts exposed missing NumPy, Parselmouth and encryption
packages in the reusable interpreter. Exact direct pins were installed into a
separate output dependency directory; the original environments were not changed.
The successful baseline was taken before product-source edits.

## Critical review findings addressed locally

1. **Historic attribution:** never assign old unlinked calls to a story or present
   reservations as invoices. Report unknowns/unlinked observations and retained
   holds separately. Use the exact existing rate card, not invented new prices.
2. **Trust boundary:** bind context only inside owned/claimed provider dispatch.
   Test ordinary English/Swedish calls, streaming, Live Talk and later extraction,
   duplicate replay, cancellation and concurrent scope separation.
3. **Persistence failure:** a sidecar failure after reserve cannot refund uncertain
   money or permit provider dispatch. Tests check the committed reservation stays.
4. **Private data:** HMAC pseudonyms replace raw project/workflow IDs. Validate
   private file ownership, modes, namespace, duplicates and replacement/truncation.
   Reports open copied evidence read-only and preserve file hashes.
5. **Legacy public image bucket:** use a separate private bucket. An anonymous
   restriction must not reference a table anon cannot read and thereby break old
   public reads. The local proof checks both owner isolation and legacy reads.
6. **Unicode provenance:** offsets are code points, not UTF-16 units. Exact ranges,
   source hashes, ownership, source role, session and reviewed memory links are
   checked in the draft, including emoji before English/Swedish selections.
7. **Cleanup and scale:** rollback refuses any M2 rows or orphaned objects; all new
   FK columns have leading indexes. No original M1 source is rewritten.

No independent second-person review is claimed. The ZIP is ready for Tarun's
review of the full source snapshot, changes and limitations.

## Deliberate remaining work

* Photo/passages APIs, narrow write/recovery RPCs, image validation and object
  reconciliation are Day 2 implementation, not functioning Day 1 endpoints.
* Photo-aware versioned PDF integration and cleanup are Day 3 work.
* Extend the private backup/restore bundle to cover the optional attribution
  sidecar/HMAC key before enabling it on a shared host. It defaults OFF here.
* File snapshots are not one atomic cross-file transaction. Quiesce and verify
  copies before operator reports. Evidence is not tamper-proof provider billing.
* No Supabase CLI advisors, hosted Storage calls, issued-user JWT checks, paid AI,
  physical iPhone/Android or founder acceptance occurred during this task.
* Actual M2 acceptance and full contractual launch scope need their own review.

## Reproduce without touching the pilot

Use a private disposable checkout/snapshot with no `.env` or `.private` folder.
Install the pinned backend requirements into its own virtual environment. Run:

```sh
python backend/scripts/run_m2_day1_checks.py --phase final --output /absolute/local/checks
```

For SQL, install the pinned `supabase/tests` dependencies in a disposable location
using its lockfile, then supply the resulting existing node_modules directory:

```sh
python backend/scripts/run_m2_sql_checks.py \
  --node-modules /absolute/local/supabase-tests/node_modules \
  --output /absolute/local/checks
```

The SQL runner copies only source/migrations/tests to temporary local workspaces
and blocks network access. It does not invoke the Supabase CLI or a hosted URL.
No commit, push, deployment, subscription or hosted mutation is part of these
commands. Existing pilot data and the testing window stay untouched.
