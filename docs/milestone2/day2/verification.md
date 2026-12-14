# Day 2 checks and critical self-review

29 November 2026. Base `4805d34d9be9d42e0ae244900d14d38df42521be`.
All changes are local/uncommitted in the existing M2 worktree. No push/deployment.

| Check | Final result | Meaning |
| --- | --- | --- |
| Full Python backend regression | **2,504 passed, 4 skipped, 0 failures/errors** | Includes Day 1 and 53 new M2 API/Storage cases |
| Existing SQL regression | **119 passed, 0 failed/skipped** | Existing M1 behavior with the additive migration present |
| Implemented M2 SQL / rollback | **17 passed, 0 failed/skipped** | Actual functions, owner isolation, grants, idempotency, versions, source review, cleanup and rollback |
| Historical Day 1 draft proof | **13 passed, 0 failed/skipped** | Intentionally frozen against the M1 migration set |
| Existing API compatibility | **39 M1 paths + 42 schemas unchanged** | 7 paths / 9 new operations; exported OpenAPI snapshot updated |
| Authentication coverage | **30 private v2 operations checked** | All existing 21 plus the 9 new operations require Bearer Auth |
| Dependencies | Direct runtime/dev pins match | Pillow 13.0.0 added; Python 3.13.3 / Node 24.11.1 used |
| Network/credentials | External checks blocked; inherited credentials stripped | Python and Node runner guards; no hosted project or paid provider involved |
| Patch/package | Exact-base apply, source-byte match, ZIP/hash/credential scan | Sanitized review-package verification |

The four skips are the original separately opted-in hosted project/session,
English/Swedish audio ownership and Supabase API checks. They were not enabled.
The two inherited warnings are Starlette's HTTPX TestClient deprecation and the
intentional duplicate-ZIP fixture. No new warning or failing test is waived.

## What the integration evidence actually proves

HTTP requests go through FastAPI, normal Auth verification logic, input models,
the M2 gateway, real SQL functions in in-memory PostgreSQL and the result validators.
Auth responses and Storage HTTP are controlled doubles. Both account identities
and all narratives/images are fictional local fixtures. PGlite is not a hosted
Supabase project; no tester's password, story or budget was used.

Coverage includes photo upload/list/bytes/edit/delete; immutable replay; caption
version conflicts; a public bucket rejection; foreign accounts; corrupt/mismatched
bytes and metadata; unknown writes; a lost SQL-completion response; explicit delete
reconciliation; pagination scope; malformed multipart/lengths; decoder cancellation;
metadata stripping/orientation/resize; animation/pixel/size bounds; total HTTP
deadlines; and private RPC allowlisting. English/Swedish selected passages are
checked through the existing writer context, including correction and rejection.

M1 SQL test fixtures now include the standard Supabase service_role primitive so
the full additive migration can be applied there. Test expectations were expanded,
not removed: OpenAPI counts add exactly nine operations, and authentication still
runs against every private v2 operation. All old API paths and schemas were
separately compared with Day 1 and remain identical.

## Critical review corrections

* M1's reviewed-memory conflict may be `PT409` as well as legacy `40001`. The new
  atomic selection transaction translates both into `PASSAGE_REVIEW_CONFLICT`.
* Uncertain upload/delete or completion does not become a successful save, fresh
  action or automatic upload retry. A retained key reads/reconciles the same resource.
* Completed key replay cannot overwrite a newer photo edit. Passage replay returns
  the current linked memory state and cannot reconfirm something rejected later.
* Bucket public/private configuration is checked. File decoding rebuilds fresh
  pixels; only server-generated object paths and sanitized JPEG bytes are stored.
* Content is checked against saved length/hash. A gateway/proxy 404 or missing
  bucket is not treated as verified object absence. Delete completion requires
  real object-missing evidence; mismatched collisions are never overwritten.
* Both JSON and binary upstream reads are byte-bounded and have total deadlines;
  slow byte trickling cannot keep an operation alive indefinitely.
* One photo slot and downsampling before image-copy buffers limit memory pressure;
  a repeatedly cancelled request still joins its decoder before releasing the slot.
* Foreign owner/path/project, unexpected photo state or changed hash in an internal
  claim fails closed before upload. Nonces/paths/owner IDs never become public types.
* Narrow public wrappers are invokers. Privileged work is in the private schema with
  explicit execution grants, owner checks and empty search paths. No broad table
  write permission is granted to users or service_role.
* Rollback refuses any M2 data, cleanup job or bucket object, uses no CASCADE, and
  was tested both for empty reversal and refusal to erase a pending upload.

No independent second-person review is claimed. The complete ZIP is for Tarun's
review before any shared activation.

## Boundaries / next acceptance

The actual hosted Storage service, issued-user JWTs/RLS on a hosted project,
parallel PostgreSQL connections and real-device file selection were not tested.
No Supabase CLI advisors ran against a real database; local catalogue audits
checked the relevant grants/RLS/definer settings instead. No existing user data,
hosted Auth setting, finance approval/history, model, prompt or voice was modified.

The migration file is **not applied to hosted Supabase**. New features default OFF.
Day 3 must implement photo-aware PDF snapshots and drain/review the private cleanup
queue before shared activation. Existing PDF and AI flows are unchanged. Optional
Day 1 cost attribution stays OFF pending its private backup/restore integration.

## Reproduce locally

From the review ZIP's source root, use a disposable Python environment and the
pinned runtime/dev requirements. Install the locked `supabase/tests` dependencies
locally first. Do not supply hosted credentials or copy any .env/.private files.

```sh
python backend/scripts/run_m2_day1_checks.py --phase final \
  --node-modules /absolute/local/source/supabase/tests/node_modules \
  --output /absolute/local/checks
python backend/scripts/run_m2_sql_checks.py \
  --node-modules /absolute/local/source/supabase/tests/node_modules \
  --output /absolute/local/checks
python backend/scripts/export_openapi.py --check
```

The inherited runner name is retained for continuity; it now accepts an explicit
local PGlite dependency path for the Day 2 integration tests. Shared environments
and the original backend worktrees were not edited. JUnit evidence in the ZIP
redacts credential-shaped synthetic diagnostic parameters without changing counts.
