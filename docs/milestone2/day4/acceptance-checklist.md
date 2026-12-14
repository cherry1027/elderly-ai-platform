# Final acceptance checklist

Use separate fictional projects/accounts and record the exact backend source
manifest, frontend version, device/browser and outcome. Never include story text,
passwords, tokens or private configuration in the report.

## Backend local evidence completed

- [x] English and Swedish exact selection after a non-BMP character.
- [x] Original words remain immutable while correction/omission changes review state.
- [x] Replayed selection retains today's correction/rejection without reconfirming.
- [x] Saved passages feed the reviewed context; a scripted local writer consumes it.
- [x] Private photo upload/read, ordered photo/caption PDF, manual draft edit/history.
- [x] Historical PDF bytes stay identical after newer drafts; ownership is checked.
- [x] Missing Auth and foreign-owner access fail; original source cannot cross users.
- [x] Lost selection/upload/export responses use saved-result recovery without duplicates.
- [x] Review changes before/during PDF generation require an updated story version.
- [x] New omissions invalidate exports even if eligible confirmed sources are unchanged.
- [x] Project/account cascade intent survives in the private photo-cleanup queue.
- [x] Cleanup lease/fencing, Storage failure, late object writes and retry behavior.
- [x] Financial backup/restore and encrypted handoff preserve all evidence/history/holds.
- [x] Both PDF languages render with selectable text, Swedish characters and captions.

These are API/embedded-Postgres tests with Auth/Storage doubles and scripted AI.
They are not physical-phone, actual hosted JWT/Storage or model-quality evidence.

## Tarun's local integrated build - pending

- [ ] Pin his actual M2 frontend source; keep current M1 pilot untouched.
- [ ] Run frontend tests, TypeScript, lint and target exports for that exact build.
- [ ] English and Swedish: Talk -> exact passage selection -> correct/leave out ->
  My Story -> explicit current draft -> select photos/captions -> PDF open/share.
- [ ] iPhone photo selection/conversion (including HEIC), portrait/landscape, upload
  limits, cancel, caption edit, remove, no EXIF/GPS exposure and stable list paging.
- [ ] Duplicate taps, lost connection, refresh/background/resume, sign out/in and
  expired Auth: preserve unsent words/files, check saved results, no automatic resend.
- [ ] Large text, screen-reader labels/focus order, keyboard navigation, touch
  targets, visible errors, contrast, long Swedish labels, photo descriptions.
- [ ] Physical iPhone Safari + Android/browser microphone, Live Talk, automatic
  voice and replay; backend tests cannot hear audio or validate Safari behavior.
- [ ] Original transcript and provenance remain available without confusing normal Talk.

## Before any shared M2 activation - pending separate authorization

- [ ] Independent code review and findings resolved.
- [ ] Real PostgreSQL multi-connection contention/leases, issued JWTs and two-user RLS.
- [ ] Real private Storage bucket, byte deletion after cascades, limits and memory pressure.
- [ ] Bounded worker scheduling, retries/monitoring and approved tombstone retention.
- [ ] Quiesced verified private backup/restore, unchanged financial controls and rollout plan.
- [ ] Fresh explicitly bounded AI evaluation only if real provider tests are requested.
- [ ] Founder acceptance and the agreed launch scope; no new testers or public rollout by default.
