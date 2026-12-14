# Day 4 verification

Use the isolated checkout without `.env` or `backend/.private` files. Install only
the pinned Python and `supabase/tests` dependencies into isolated targets. The
runners strip inherited credentials and block external networking.

```sh
python backend/scripts/run_m2_day1_checks.py --phase final \
  --node-modules /path/to/supabase/tests/node_modules --output /path/to/checks
python backend/scripts/run_m2_sql_checks.py \
  --node-modules /path/to/supabase/tests/node_modules --output /path/to/checks
```

Use repeated `--dependency-path` if pinned Python dependencies live in separate
isolated directories. The runner's Day 1 filename is retained but covers the full
current backend suite. The final package includes JUnit, SQL logs, dependency/API
checks, critical review and the exact cumulative patch/source hash manifest.

Focused Day 4 execution covers new backup/restore and combined journey cases,
plus existing cost, financial-state, staging-launcher and encrypted-import tests:

```sh
python backend/scripts/run_m2_day1_checks.py --phase focused \
  --tests tests/test_m2_backup_acceptance.py tests/test_m2_combined_acceptance.py \
    tests/test_story_costs.py tests/test_staging_state.py \
    tests/test_staging_launcher.py tests/test_import_staging_bundle.py \
  --node-modules /path/to/supabase/tests/node_modules --output /path/to/checks
```

The combined flow exercises the actual M2 API routes and M1 memory-review/edit
routes, real SQL transactions and RLS. A test-only scripted writer consumes the
reviewed context; it makes no provider request. Auth/Storage are simulated. No
real credential, private ledger, customer story, photo or issued user JWT is used.

SQL checks apply migrations in disposable PGlite 0.5.10. Earlier milestone SQL
proofs are frozen to their original schema boundary; Day 4 checks cover the current
review guard, private ACLs/RLS, new omission behavior, unknown old drafts and
empty rollback/reapply/refusal. These are not formal Supabase CLI advisors or
two-connection production load tests.

The original 39 M1 paths and 42 schemas are compared exactly to the pinned base.
All 33 private v2 operations require Bearer Auth; no finance/cleanup route is added.
All direct dependency pins, Python ASTs, patch applicability, ZIP/member hashes
and credential-pattern scanning are verified before delivery.

English/Swedish PDF examples and rendered contact sheet are included. Their
renderer source hashes are unchanged from the visually inspected Day 3 checkpoint;
current PDF and combined journey regressions also pass. Text is selectable and
Swedish characters/captions render, but tagged-PDF/screen-reader certification
and frontend large-text/keyboard/phone checks are not claimed.

Four existing opt-in live tests remain skipped. No paid AI, hosted migration,
Auth/Storage mutation, provider activation, commit, push or deployment took place.
Actual iPhone/Android and integrated frontend acceptance remain pending.
