# Verification and reproduction

Run only in an isolated checkout with no `.env` / `backend/.private` files.
Use the pinned backend requirements and `supabase/tests` lockfile. Existing pinned
dependencies can be passed explicitly; the original checkout is not modified.

```sh
python backend/scripts/run_m2_day1_checks.py --phase final \
  --node-modules /path/to/supabase/tests/node_modules --output /path/to/checks
python backend/scripts/run_m2_sql_checks.py \
  --node-modules /path/to/supabase/tests/node_modules --output /path/to/checks
```

The Python runner's retained Day 1 name now covers all current backend tests.
Its repeatable `--dependency-path` supports an isolated pinned dependency target.
Both runners strip inherited credentials and block external networking. SQL tests
execute migrations and real function transactions in PGlite 0.5.10, with synthetic
Auth/Storage primitives. HTTP Auth verification and private Storage use doubles.
No real accounts, images, passwords, usage ledgers, AI calls or hosted writes.

Evidence in the ZIP contains the final JUnit/log, focused Day 3 tests, all SQL
logs, dependency and OpenAPI compatibility reports, result totals and package
manifest/checksum. All original 39 M1 paths and 42 schemas are compared exactly
against the pinned M1 base. All 33 current private v2 operations require Bearer
authentication. Cleanup adds no public FastAPI route.

Tests cover both languages, actual SQL snapshots, ordered selection, caption
versions, historical byte replay, stale draft/title/photo rejection, source
corruption/missing bytes, ownership isolation, lost write recovery, cursor paging,
ten large photos/long captions, worker retry/leases/fencing/late writes, cascade
cleanup and fail-closed rollback/reapply. Existing paid-AI controls are exercised
by the full offline regression; four opt-in live checks stay intentionally skipped.

Synthetic PDF examples can be regenerated with:

```sh
python backend/scripts/build_m2_pdf_samples.py --output /path/to/samples
pdftoppm -scale-to 1100 -png /path/to/samples/memy-m2-photo-sample-sv.pdf /path/to/sv
```

English and Swedish outputs were rendered and visually inspected for typography,
page numbering, image aspect ratio, captions and clipping. The stress regression
also verifies all ten large noisy images with maximum-length captions fit the
existing PDF bound and keep the first appendix heading with its photo.

No mobile automated suite was run because this increment changes backend/SQL
only. Mobile integration and real-device/hosted ownership, deletion, concurrency
and memory-pressure checks remain separately required before shared activation.
