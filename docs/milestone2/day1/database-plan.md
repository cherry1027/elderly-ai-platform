# Local database design and safe rollout

**Not applied to Supabase.** `schema-draft.sql` lives in documentation, outside
automatic migrations. The local proof runs it after the exact M1 migrations in
an in-memory PostgreSQL engine with fictional two-user data.

## Reuse before adding tables

M1 already has immutable `real_transcripts`, `real_text_inputs`, user messages,
reviewable `real_memories`, manual selected-memory saving, drafts and exports.
Keep them. New selections reference the existing memory rather than creating a
second competing inclusion/rejection state. Reuse existing corrected/rejected
memory handling and project context locks when Day 2 transactions are written.

The old `images` table and `book-images` bucket are historical. The repository's
`book-images` bucket is public. **Do not put private M2 photos there.** Design a
new private `memy-story-photos-m2` bucket, created through Storage's API later.
Current primary documentation: [Storage access control](https://supabase.com/docs/guides/storage/security/access-control).
Service keys bypass Storage RLS, so backend ownership validation is required
even when a private bucket and read policies are present.

## New local tables

| Table | Purpose | Access in the Day 1 draft |
| --- | --- | --- |
| `m2_actions` | Idempotent mutation claim/status/result; durable record before Storage effects | No client or service-role direct access; Day 2 narrow RPC required |
| `m2_story_photos` | Sanitized JPEG metadata, deterministic private object name, caption, version/PDF choice, pending/ready/deleting lifecycle | Owner-only SELECT; writes denied |
| `m2_selected_passages` | Immutable exact source hash/range/excerpt plus existing reviewed memory reference | Owner-only SELECT; writes denied |

RLS is enabled on all three exposed tables, explicit grants separate table
access from row ownership, and no new SECURITY DEFINER function is introduced.
Triggers check project/source/memory ownership even for a privileged insertion.
Photo/action identity cannot be reassigned. Passage coordinates/excerpt cannot
be rewritten. Indexes support project listing and deterministic cursor ordering.
Deleting/soft-deleting a project hides all its M2 reads; hard-delete cascades
metadata but cannot by itself delete a Storage object.

## Day 2 transactions still required

1. Use the validated JWT owner and lock that user's nondeleted project. Claim an
   action under owner/kind/key/body-hash. A supplied owner_id is never authority.
2. Under that lock enforce ten-photo limit, expected version and status transitions.
   Validate/re-encode file **before** private upload. No direct client upsert.
3. Store and reuse a deterministic object name. On uncertain upload, inspect that
   same object and hash before completing the same action; never create a second
   copy automatically. Use bounded background cleanup for failed pending objects.
4. For selection, run the existing manual-memory save and new range insert in one
   transaction. Validate code-point coordinates and the immutable source hash.
   A rejected/corrected source memory requires explicit review, not reconfirmation.
5. The recovery RPC omits claim_token and only returns a validated public result.
   Prefer invoker rights; any required definer routine belongs in the locked
   private schema with explicit revoke/grants, owner checks and safe search_path.
6. Deletion marks metadata deleting, hides new reads/PDF inclusion, deletes the
   object via Storage API, then completes metadata removal. A durable action is
   retried by reconciliation, not by repeated user uploads. Project/account
   cleanup must enqueue deterministic private object paths before cascade.

## Future rollout / rollback (not executed)

After local transactions and ownership tests pass, use the Supabase CLI's current
`--help` workflow to create a real migration and run advisors on a local instance.
Review the final migration and get the separately authorized hosted scope before
applying anything. Do not rename this design file into migration history blindly.

Before any rollout take a verified schema/data backup. Bucket must be private,
with the reviewed byte/type limits; verify actual Storage upload/read/delete
and two issued-user JWTs separately. Embedded PostgreSQL cannot certify that.

Code rollback: disable M2 routes/flags; keep data and originals intact. Empty
schema rollback: `rollback-draft.sql` refuses nonempty tables or remaining M2 objects and never uses
CASCADE. Once real M2 data exists, preserve/export it and review cleanup first.
Rollback does not delete bucket objects, original recordings, M1 memories, drafts
or user accounts. Cost instrumentation can be disabled independently; preserve
its HMAC namespace and sidecar with the ledger backup for later reports.
