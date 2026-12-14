# Chapter and inline-photo contract request

Status: open dependency, 2026-12-07. For Charan's review; not sent automatically.

The supplied Day 2–4 package supports whole story drafts and ordered photo PDF
appendices. It does not define chapter CRUD/order or stable inline-photo anchors.
Do not interpret a whole-story draft version as a chapter.

Please supply one versioned contract covering:

1. **Identity and ownership:** stable chapter ID, parent project/draft/version,
   account authorization, language, create/read/update/delete, limits and paging.
2. **Ordering:** canonical sequence, atomic reorder semantics, insertion/removal,
   and expected-version/conflict responses for concurrent editors. Specify whether
   order belongs to the draft or a separate collection revision.
3. **Text and history:** rename/text edits, source-memory provenance, manual edit
   preservation during regeneration, version snapshots and comparison/reapply.
   Specify recovery/idempotency and how known failures differ from uncertain writes.
4. **Placement:** stable paragraph/block identities (not character offsets in a
   mutable manuscript), before/after/cover anchors, referenced photo ID/version,
   caption snapshots, ordering at the same anchor, and behavior after text edits,
   chapter moves/deletion, photo replacement/deletion and source review changes.
5. **Export:** exact ordered chapter/placement snapshot, title/page options,
   deduplication identity, private history/download, stale-input errors, deleted
   media policy and availability in browser versus native clients.

The local preview contains two explicitly fictional chapters, navigation,
rename/text editing, reorder and before/after placeholder placement. State is RAM
only, has no production IDs/endpoints and is neither persisted nor exported.
It is an interface discussion aid, not backend acceptance or inline-photo support.
