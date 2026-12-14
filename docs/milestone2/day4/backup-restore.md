# Private cost-evidence backup/restore

The optional Day 1 story-cost feature now has backup/restore integration. It stays
OFF until separately reviewed/configured. This work used only synthetic financial
fixtures; it did not inspect, copy or alter any actual tester ledger or key.

## Two explicit formats

* Legacy version 1: ledger, numeric usage log, history manifest, snapshot manifest.
  Existing callers and backups retain this format when attribution is unconfigured.
* Extended version 2: those files plus `attribution.jsonl` and `attribution-key.txt`.
  Both are mandatory together. The key must match the sidecar's namespace, and
  each attributed reservation must match an existing ledger operation/model/ceiling.

The source ledger is opened read-only and backed up with SQLite's backup API.
Every table is retained. No reservation, settlement, cumulative counter, approval,
per-user balance, external hold or model/control file is reset, renewed or released.
Legacy unattributed rows remain unknown; a backup does not invent a story reference.

The stable HMAC key is sensitive server configuration. It is not an OpenAI key.
It stays in an owned 0700 directory/0600 file, outside Git, app responses, review
ZIPs and logs. Backups must be kept privately or encrypted for transfer. The CLI
accepts a private key-file path, never a plaintext key command-line argument.

## Commands for a future authorized operator

Do not run these against hosted/private pilot state as part of this local task.
Use existing approved paths and stop new AI calls for a final cutover snapshot.

```sh
python backend/scripts/staging_state.py backup \
  --ledger /private/state/ledger.sqlite3 \
  --usage-log /private/state/usage.jsonl \
  --attribution-log /private/state/attribution.jsonl \
  --attribution-key-file /private/state/attribution-key.txt \
  --output /private/backups/new-snapshot

python backend/scripts/staging_state.py verify --backup /private/backups/new-snapshot

python backend/scripts/staging_state.py restore-new \
  --backup /private/backups/new-snapshot --output /private/new-restored-state
```

Output/restore targets must be new private directories. No overwrite or activation
is supported. A restore preserves the HMAC namespace and raw evidence bytes;
configure the matching restored path/key privately before later enabling attribution.
Never create an empty sidecar to conceal a previously existing missing log/key.

The staging backup worker includes the configured sidecar/key even while paid AI
is off. Missing, mismatched, linked, public or inconsistent evidence fails closed.
Managed retention recognizes both complete formats and deletes only verified
backup copies; it does not prune live state or unrelated files.

The encrypted staging handoff now accepts exactly seven legacy entries or nine
complete extended entries. AES-GCM authentication and the service binding remain.
Partial extensions, arbitrary files and corrupt key/log/ledger combinations are
rejected before final import. Decrypted files are private and activation remains off.

Periodic snapshots are not one atomic transaction across the ledger and JSONL
files. They preserve conservative financial history, but evidence may lag an
active call. Quiesce, verify and reconcile before a real cutover; do not treat
local usage estimates as an OpenAI invoice or release an uncertain hold.
