# M2 Task 1: exact passages — offline review candidate

Base: `0b218f4f463b6069bae25ef8135785fff124467c` on branch `feat/m2-passages-photos`.
Label: **Provisional M2 frontend baseline — pilot acceptance not yet confirmed.**

## Scope and activation

This extends Expo browser saved words with selection from one complete original
user message, a preview, explicit Save as a memory, and guarded change/cancel.
Saving confirms a memory; corrections and Leave out use the existing M1 review
API and controls. No source message is rewritten.

Normal pilot and native saved words retain M1 behavior. `createPassageClient()`
rejects all four M2 operations before reading credentials or invoking transport.
Only explicit `offline-fixture` injection enables this candidate. There is no
live activation setting. The local route additionally requires a development
web build, loopback hostname and exact `/m2-passages-preview` pathname. It bypasses
Auth providers. Its fictional account, text, memories and transport live in RAM.
Unknown fixture URLs throw; they never fall back to a real fetch.

Existing dependencies are reused; no package or lockfile change is needed.
The root Vite app is outside this task.

## Contracts and exact words

Contracts were read from the verified cumulative Day 2–4 package (ZIP SHA-256
`7adcd53b847d0673eb79922a34cdd8e07765a96979a67381e0f4c7e652a121d8`), OpenAPI
and the supplementary passage/versioning/recovery clarification. Nothing from
the backend package was applied or executed.

- POST `/api/v2/story-sessions/{session_id}/passages`
- GET `/api/v2/story-projects/{project_id}/passages`
- GET `/api/v2/actions/by-key/passage_save/{key}`
- POST `/api/v2/actions/by-key/passage_save/{key}/reconcile`

The source is immutable `RealMessage.text` for the owned project/session and
story language, with role `user`. `messageExcerpts` is not used. Expo Crypto hashes
the entire UTF-8 original. UTF-16 positions are converted to zero-based,
end-exclusive Unicode code-point positions. Whitespace and combining characters
are preserved. HTML textarea CRLF/CR normalization is mapped back to the original
positions, never recovered by searching for selected text. Invalid bounds,
surrogate splits, blank/over-1,000-code-point selections and over-32,000-code-point
sources are rejected.

One explicit save locks synchronously before hashing, creates one UUID and retains
the exact request/key. There are no automatic write retries or polling. Check and
reconcile address the original key; reconciliation is a check, not a resubmission.
Only an admission rejection observed before the adapter invokes transport permits
an explicit Try saving again / Försök spara igen. It reuses the same UUID and frozen
body. Expiry never retries automatically. A missing action does not establish that
a write was unsent; it also does not erase independent local pre-dispatch proof.
Unknown network outcomes, failed actions and generic errors do not authorize retry.
Completed responses use the returned current memory status, correction and version.
Action status is separate from memory status.

The parent saved-words `blocked` policy overrides fixture props and is enforced in
controller admission, not only buttons. A block cancels/fences pending hashes and
requests. Unblocking never restarts work. A dispatched write remains unresolved
until explicitly checked. Completed saves remain completed across backgrounding.
Interrupting a status refresh retains known completion, labels the displayed
review as last checked and requires another explicit check for its latest state.

Source/range errors require reselection. A review conflict opens the existing
owned session's memory review without fabricating a memory ID. Disabled or
unconfigured responses show an unavailable message, without automatic sign-in,
retry or AI. Existing transport supplies auth, backoff, abort and timeout behavior.
Owner/origin/project/session/source changes invalidate old asynchronous results.

## Open the fictional preview

The current completion pass authorizes one loopback-only Expo preview. Reuse an
identified existing listener rather than starting another. Otherwise use a fresh
PowerShell window. Compatible
dependencies must already be present; do not install to follow this procedure.

```powershell
Set-Location 'C:\Users\Grkta\.codex\worktrees\memy-m2-provisional-20261203\memy-browser-completion\apps\mobile'
# Remove inherited client activation values from this process only.
Get-ChildItem Env: | Where-Object {
  $_.Name -like 'EXPO_PUBLIC_*' -or $_.Name -in @(
    'MEMY_MOBILE_REAL_AI', 'MEMY_MOBILE_STORY_PREVIEW', 'RCT_METRO_PORT'
  )
} | ForEach-Object { Remove-Item -LiteralPath ('Env:' + $_.Name) }
$env:MEMY_MOBILE_AUTH_MODE = 'verification'
$env:EXPO_NO_DOTENV = '1'
$env:EXPO_NO_CLIENT_ENV_VARS = '1'
$env:EXPO_NO_TELEMETRY = '1'
$env:EXPO_OFFLINE = '1'
node node_modules/expo/bin/cli start --localhost --port 8094
```

Then open `http://localhost:8094/m2-passages-preview` directly in a desktop browser.
Keep `EXPO_OFFLINE=1`: this installed Expo CLI rejects combining the `--offline`
flag with `--localhost`. Before handing over the URL, verify both this route and
its referenced JavaScript bundle return HTTP 200. Startup text alone is not readiness.
Use another unused port if 8094 is occupied. Do not use `start:real`, a LAN address,
pilot credentials or production settings. Confirm the Local demonstration / Lokal
demonstration banner before interacting. Swedish is the initial UI; the language
button switches labels to English. The original fictional message stays Swedish
because changing UI language does not translate an original message.

Highlight a passage, save it, open Review memories, correct/leave it out, return
to Choose your words and explicitly Check saved result. The current review
decision must appear. The fixture's HTTP-like operations run entirely in memory.
Normal Metro bundle requests to localhost are expected; no API/Auth/AI requests
are expected. Ctrl+C stops the preview process. If its terminal is unavailable, identify the
8094 listener and confirm its Expo command/workspace before stopping that PID.

## Repeatable manual acceptance checklist (not implied by unit tests)

Record PASS / FAIL / BLOCKED for each row, browser/device and observed details.

| English check | Svensk kontroll | Result |
| --- | --- | --- |
| Local demonstration banner; no real account requested | Lokal demonstration visas; inget riktigt konto efterfrågas | Pending |
| Tab to original; Shift+arrows selects contiguous words; preview matches | Gå till originalet med Tab; Skift+piltangenter markerar ord; förhandsvisningen stämmer | Pending |
| Touch/mouse selection, including emoji, Å/Ä/Ö, combining marks and repeated phrases | Markera med finger/mus, även emoji, Å/Ä/Ö, kombinationstecken och upprepade fraser | Pending |
| Selection alone sends nothing; explicit save confirms one memory | En markering sparar inget; Spara som minne bekräftar ett minne | Pending |
| Double save produces one passage; original words remain unchanged | Dubbeltryck skapar ett utdrag; originalorden är oförändrade | Pending |
| Change/cancel shows existing warning; focus returns to original | Ändra/avbryt visar befintlig varning; fokus återgår till originalet | Pending |
| Correct/Leave out then Check saved result preserves latest decision | Ändra/Utelämna och Kontrollera sparat resultat behåller senaste beslutet | Pending |
| Review conflict opens this conversation's memories, no guessed ID | En konflikt öppnar samtalets minnen utan påhittat ID | Pending |
| Lost response/missing result keeps original intention; no automatic resend | Förlorat svar/saknat resultat behåller samma åtgärd; inget skickas igen automatiskt | Pending |
| Screen-reader labels/status, keyboard focus, 200% text and narrow layout usable | Skärmläsaretiketter/status, tangentbordsfokus, 200 % text och smal skärm fungerar | Pending |
| Reload clears fictional data and selection; no claim of backend persistence | Omladdning rensar påhittade data/markering; ingen beständig serversparning utlovas | Pending |
| Normal pilot/native retains M1 controls with zero new passage requests | Vanlig pilot/native behåller M1-kontroller utan nya utdragsanrop | Pending |
| With injected admission backoff, nothing is sent; expiry sends nothing; Try saving again reuses the same intention | Med injicerad väntan skickas inget; när väntan tar slut skickas inget automatiskt; Försök spara igen använder samma åtgärd | Pending (controlled harness) |
| Parent block during hashing prevents send, including after unblock | Blockering från överordnad vy under förberedelsen förhindrar att orden skickas, även efter avblockering | Pending (controlled harness) |
| After 21 distinct selections, Show saved passages shows 20; Show more reveals the remaining one with its latest review | Efter 21 olika markeringar visas 20 sparade utdrag; Visa fler visar det sista med senaste beslutet | Pending |
| Background after save preserves Saved; interrupted refresh shows last checked review and allows another check | Bakgrundsläge efter sparning behåller Sparat; avbruten kontroll visar senast kontrollerade beslut och tillåter en ny kontroll | Pending |

## Self-review and limitations

- No live adapter activation or persisted-backend acceptance is delivered.
  Do not enable M2 from M1 capability flags. Live wiring needs a separate approved
  activation decision and backend acceptance against the same contracts.
- The key and private selection remain only in screen memory. A hard refresh,
  unmount or ownership change loses them. Leaving does not undo a dispatched
  request. The UI says so; it never promises recovery across a refresh.
- The fixture is not a complete backend emulator: it does not independently
  validate hashes or model database transactions, real auth, durable actions,
  real cursor signing/expiry or every error. Its passage list now honors limits
  1–50 (default 20), opaque RAM-only cursors and current correction/rejection state
  on each page. Invalid cursors return the contract's 422 M2_CURSOR_INVALID.
  Focused injected responses cover client
  outcomes. Fixed hash vectors were independently checked with Python hashlib;
  test hashing uses Node crypto, production selection uses existing Expo Crypto.
- Saved passages are listed at project scope, but this screen displays only the
  current session so review stays in its owned context. Other sessions can occupy
  pages; Show more uses the opaque server cursor without assuming global order.
- Native selection is not implemented. Native M1 saved words are preserved.
  Native/device parity and iPhone/VoiceOver acceptance are not claimed.
- Component tests inspect actual textarea props/event mapping and shared UI;
  they cannot prove browser focus, rendering, selection handles or screen-reader
  announcements. Current browser observations and screenshots are in the cumulative review
  package. Unobserved/device checks remain explicitly pending.
- Task 1 itself adds no photo/PDF or account-service behavior. The cumulative
  completion scope now also contains photos, photo-PDF and sign-in presentation
  work, plus a labelled chapter prototype; see `m2-frontend-completion-scope.md`.
  No backend/migrations, hosted changes or paid AI are authorized.

The review ZIP contains the complete patch (including untracked additions), file
copies, hashes and actual verification evidence. It is not a commit, deployment,
backend-package approval, M1 acceptance or M2 acceptance.

## Independent-review corrections

Reviewed predecessor ZIP SHA-256:
`4871f36fe537cc3722a9c8f1e111160ec66106580886282b57c884457ae066e5`.
The cumulative base remains unchanged. No part of Task 1 was restarted.

1. **Proven-unsent retry:** the passage adapter records narrowly validated local
   admission errors in a private WeakSet only when transport was never invoked.
   Controller knowledge distinguishes proven-unsent, unresolved and completed.
   Tests verify zero initial token/transport access, no retry on expiry, same-key
   and same-frozen-body explicit retry, and no retry for network/HTTP uncertainty.
2. **Parent blocking:** SavedWordsContent forwards its established policy after
   injected props. The controller blocks selection and all operation admission,
   interrupts pending work and rejects stale asynchronous completion. UI and
   controller tests cover initial blocking, a block during hashing, unblock without
   automatic send, and preservation of a dispatched write's uncertain outcome.
3. **Fixture pagination:** pages honor the requested limit and return opaque
   continuation tokens. Tests create 21 distinct selections through the actual
   client/fixture, verify 20+1 without duplicates, latest correction/rejection on
   both pages, smaller limits, invalid cursors, and the real Show more UI action.
4. **Completed background state:** known completion is retained independently of
   an in-flight status refresh. Separate tests cover completed background/resume,
   hashing, unresolved dispatch and refresh interruption with late responses.
   Cached review wording is explicitly labelled; another check reads current state.

The replacement package includes the unmodified machine-readable Jest reports and
raw relevant command output, in addition to a concise verification summary. Earlier
reports are identified separately from the correction run; none imply device or
persisted-backend acceptance.
