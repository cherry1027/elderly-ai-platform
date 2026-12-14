# Pilot feedback triage at the frozen M1 baseline

No new founder feedback file was supplied for this increment. The following is
the existing feedback history checked against repository regressions, not a new
claim that every browser/device issue has been reproduced or resolved live.

| Concern | Day 1 disposition | Evidence / remaining check |
| --- | --- | --- |
| Complete recording missing from memory review | Preserve the deployed fix and its ordering/coverage tests | `test_recording_memories.py`; no hosted recording changed |
| Successful reply lost when optional extraction fails | Included in exact base `4805d34`; retain valid saved turn | `test_recording_memories.py`, `test_live_talk.py` |
| Uncertain save/retry can double-send | Preserve operation claim, reconciliation and no automatic paid retry | `test_real_ai_reconciliation.py`, stream-route and API tests |
| Mic/Live Talk/replay silence on Safari | Preserve existing media/provider paths | Backend regressions are not physical Safari proof; device acceptance remains Day 4 |
| Confirm/correct/leave out not reflected in drafts | Preserve reviewed contexts, versions and exclusion contract | Existing memory/provider/SQL regressions |
| Draft/edit/PDF and previous saved work | Preserve current routes and renderer | API/export tests; new photo PDF snapshot is Day 3 work |
| What does each story cost? | **Confirmed local observability gap:** old numeric log has no story attribution | Implement opt-in reservation sidecar plus read-only report; older costs remain unattributed |
| Photo upload | Additive M2 feature, not a broken M1 button | Contract and local schema draft only; implementation Day 2 |
| Save selected part of spoken story | Reuse saved user-message text and M1 manual-memory RPC | Code-point range design; no source rewrite or audio trimming |

The clean baseline passes. No additional reproducible M1 product blocker was
found by these offline checks. This does not erase outstanding tester feedback
or replace Tarun's next combined-device acceptance pass.
