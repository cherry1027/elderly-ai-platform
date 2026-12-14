# Photo PDF frontend candidate

This candidate is default-off in the normal pilot. The separate browser-only
demonstration is reached through the existing exact loopback route
`http://localhost:8094/m2-passages-preview`, with verification configuration.
Use the launch/stop procedure in `m2-task1-passages.md`; never use pilot credentials.

## Implemented boundary

The client/controller follows Day 3–4 contracts for explicit ordered ready photo
IDs/versions and title/page-number options, snapshot-based export deduplication,
cursor-paged photo PDF history and verified private binary downloads. It does not
add an idempotency header to this endpoint. Empty selection means no photos.
The M1 ordinary PDF path/history remains separate and unchanged.

No write is automatic. Unknown results retain the frozen draft revision/options/
photo selection. Check saved reads at most 20 pages per explicit action and retains
validated cursor/progress for Continue history check. It resumes after interruption
and accepts the backend's empty terminal page after a full page. Repeated cursors,
duplicate IDs and invalid pages never unlock retry. A successful create is checked
against its exact returned export ID; unrelated history need not be exhausted.
An incomplete negative search never unlocks retry. A complete negative check permits an explicit repeat
of the same snapshot under the documented deduplication contract. Successful
exports retain their known result when private bytes are cleared on background.

Review/source/photo errors do not overwrite a draft. Review memories first, then
explicitly create a separate current sample version. The old version/manual text
remains available for comparison and deliberate reapplication. A manual save
does not update source review evidence. Real paid story generation is not wired
into this demonstration and has not been activated or accepted.

Known review/source rejection survives Check saved PDF even if an older matching
snapshot exists. Historical preparation/download is explicitly labelled and does
not clear the current-story recovery requirement. Finishing that private download
also retains the rejection. Historical GET availability is separate from POST:
current review, revision and photo inclusion/versions are validated before any
deduplicated POST result. Deleted photos still prevent dependent historical GETs.

The passage fixture publishes authoritative changes immediately to the parent
preview, including a save whose response is lost. PDF review state no longer waits
for Review to open. Current sources are rechecked after rendering and hashing;
no stale in-flight sample export is committed. Original words and manual drafts
remain unchanged until an explicit review/update/edit action.

## Local renderer limitations

The fictional service stores only RAM data and produces a real downloadable
sample PDF locally, with JPEG appendix images and captured captions. This is not
the backend renderer. It supports WinAnsi/Latin-1 text, including Swedish Å/Ä/Ö;
unsupported characters are rejected rather than silently substituted. Production
font/shaping/renderer acceptance is a separate backend test. JPEG/PNG photo input
is locally normalized; HEIC stays unsupported. No images or exports persist after
reload. No production storage or credentials are used.

## Combined review checklist

Run in English and Swedish and record PASS/FAIL/BLOCKED, not assumed success:

1. Upload two fictional photos, allow inclusion, assign different captions.
2. Explicitly select both, move the second earlier, prepare and download. Inspect
   actual PDF page order, captions, title page and numbering. Test no selection.
3. Edit a caption/version after selecting it: stale selection must be rejected.
   Remove a selected image and verify old private download is unavailable.
4. Create six distinct snapshots and page separate history without duplicates.
   Double activation must dispatch one export; re-check uses reads only.
5. Save manual story edits, change a memory review decision, attempt export.
   Old edits remain; review and explicit Update My Story creates a separate version.
   Compare/reapply deliberately. No automatic generation or paid request occurs.
6. Background while ready: private bytes clear, known saved status remains.
   Unresolved request retains recovery; no timer or foreground event resubmits.
7. Test narrow layouts, keyboard controls, focus, status text, 200% browser zoom
   where available. Browser fixture results do not establish physical/native or
   authenticated persisted-backend acceptance.
8. After exporting, save another exact passage without opening Review. The old
   story must immediately be identified as stale, with its manual edits intact.
   Repeat export and Check saved: neither may turn the rejection into success.
9. Explicitly prepare a historical PDF, then refresh its history while it is
   available. Keep the current review/source warning and historical download label.
   Continue after download must still require current-story recovery.
10. Automated large-history fixtures cover 99/100/101+ records, bounded continuation,
    final empty pages, interruption and malformed pagination. They are not claimed
    as a manual browser test; no page/check action may automatically repeat POST.

The same route has collapsed fictional sign-in/navigation/help and chapter
prototype panels. The sample credentials displayed there are not real accounts;
remembered email is isolated in RAM. The real setup-code route is not mounted.
