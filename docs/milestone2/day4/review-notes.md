# Day 4 critical self-review

This is the implementing author's review; independent approval is still pending.

## Reviewed and resolved

1. **Backup omission:** optional story-cost evidence/key previously had no backup
   path. Added explicit version 2 snapshots, strict log/key/ledger consistency,
   private restore, periodic backup inclusion and complete encrypted handoff.
   Legacy version 1 and seven-entry handoff stay compatible by default.
2. **No financial reset:** snapshots retain every SQLite table and verify all
   pinned rows/counters. Restore/import never overwrites live state, releases a
   hold, renews an approval or enables providers. Existing budget logic is unchanged.
3. **Secret/output boundary:** optional HMAC keys enter only private 0600 backup
   files or authenticated ciphertext. CLI logs contain fixed classifications and
   counts. The review ZIP excludes private state, credentials and test temp folders.
4. **Review-freshness gap:** a new photo export could previously use a draft from
   before a correction/omission. Added an opaque review fingerprint captured at
   draft insertion, then checked at PDF load/finalization under the project lock.
   This also catches new omissions when the eligible source array is unchanged.
5. **No guessed backfill:** an existing draft has no reliable old omission token.
   It requires a newly saved story version for the M2 photo route. Its M1 exports
   and historical M2 downloads are not rewritten or blocked by this new check.
6. **Private schema:** fingerprint table has RLS, no client/service direct access,
   immutable rows and a draft FK cascade. Helper/trigger functions use empty
   search paths and revoked default execution. No new public RPC/HTTP route.
7. **Recovery and privacy:** combined API/SQL tests preserve immutable originals,
   current corrections/omissions, same-key recovery, exact historical bytes and
   cross-user denials. Explicit fictional-project deletion verifies cleanup intent.
8. **Versioned verification:** earlier Day 1/2/3 SQL checkpoints are deliberately
   frozen at their migration boundary; Day 4 SQL and all API tests use the current
   schema. M1 routes/schemas and legacy regressions are checked independently.
9. **Rollback:** empty local rollback restores the prior function and removes
   only new empty objects. It refuses to erase captured review evidence. No CASCADE
   or production rollback is executed.

## Practical limits

The new trigger captures one opaque review hash per future real-v2 draft. This is
an additive write in that draft's existing transaction; API schemas and provider
prompts/models do not change. Actual hosted performance/concurrent-connection
behavior still needs separately authorized acceptance before activation.

The combined writer is explicitly scripted from reviewed SQL context. It tests
data flow, not factual quality or an AI model's ability to obey instructions.
Auth and Storage are HTTP doubles; embedded PostgreSQL does not certify hosted
JWTs, byte erasure, concurrency, phone file selection or Safari playback.

Tarun's integrated M2 frontend is not available. UI/phone/accessibility, independent
review, hosted setup, worker scheduling and founder acceptance remain pending.
No additional testers, deployment, paid test or hosted data/configuration change
is included. This closes the local backend increment, not the complete launch.
