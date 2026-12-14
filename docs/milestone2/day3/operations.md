# M2 cleanup operations - local implementation, not activated

Migration: `20261130183251_m2_photo_pdf_cleanup.sql`, scaffolded with the verified
official Supabase CLI 3.4.0. It follows Day 2's migration. Both were applied only
to disposable embedded PostgreSQL during this work.

## Worker

The private server environment supplies the approved Supabase URL and privileged
server key. Never send that key to the mobile app or a review ZIP. This script
does not load `.env` files; use the existing private environment launcher later.

Inventory, read-only (contacts the configured database when actually run):

```sh
python backend/scripts/cleanup_m2_photos.py
```

Explicitly authorized processing, only after M2 media and cleanup flags are both
enabled in that operator environment:

```sh
python backend/scripts/cleanup_m2_photos.py --apply --max-jobs 10
```

The maximum is 20 per invocation. One job is leased at a time for five minutes,
using `FOR UPDATE SKIP LOCKED` and a fresh fencing token. Each Storage operation
has a total timeout and bounded body. Delete targets exactly one canonical name
in the fixed private photo bucket and then verifies absence. A proxy HTML 404
or missing bucket is not proof of deletion. Never delete Storage SQL metadata
directly: object bytes must be removed through the Storage API.

Success records an absence check and schedules another in 24 hours. Failure
retains the job and backs off from 60 seconds to six hours. Lost acknowledgements
are not blindly resent. Lost claims/cancellation leave a lease that expires.
Only service-role RPCs can claim/ack/inventory; no public FastAPI worker endpoint
exists. Unprivileged roles cannot read/write the private queue.

Returned/logged output contains only counts and fixed status strings. No object
paths, owners, tokens, images, captions, keys or upstream response messages.
An operator should monitor due/leased/retrying counts, investigate sustained
errors and schedule bounded invocations when a future deployment is approved.
There is deliberately no scheduler installed or automatic startup in this work.

## Safety and retention

The queue is written by the database's photo-delete trigger, including cascade
deletion and failed pending uploads. It has no owner/project foreign key, so
erasure of their metadata cannot erase cleanup intent. Only unreferenced paths
are claimed. Retired object names cannot be reused for a new photo.

Daily private tombstone rechecks catch delayed uploads. Permanent tombstone
retention is intentional for the local candidate; agree a documented privacy/
maintenance policy before shared activation. Do not purge pending jobs, leases
or tombstones simply to make the queue empty. Do not infer cloud object absence
from database metadata alone. Actual hosted byte erasure is not certified here.

`rollback-local.sql` is an empty-state, fail-closed Day 3 rollback for local
verification, not an instruction to erase user data. It refuses exports or jobs,
drops exact objects without CASCADE, restores Day 2's finish function, and leaves
M1 and Day 2 media/passages intact. Roll back backend code first and review any
data-retaining forward repair separately if Day 3 has already been used.

Primary references checked:
[Supabase changelog](https://supabase.com/changelog.md),
[Storage deletion API](https://supabase.com/docs/guides/storage/management/delete-objects),
[PostgreSQL locking](https://www.postgresql.org/docs/current/sql-select.html).
