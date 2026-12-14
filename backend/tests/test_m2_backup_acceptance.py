"""Synthetic local financial evidence only; never live private state or credit."""
import hashlib
import json
from pathlib import Path
import sqlite3
from uuid import uuid4

import pytest

from app.services.story_cost_attribution import StoryCostAttribution, read_attribution_snapshot, story_cost_scope
from app.core.config import Settings
from scripts import staging_state
from scripts.run_staging import backup_once, prune_backups
from scripts import import_staging_bundle as importer
from tests.test_story_costs import costs, KEY, NOW
from tests.test_import_staging_bundle import bundle, KEY as ENCRYPTION_KEY
from tests.test_ai_budget_accounting import budget


def seed(costs):
    folder, attribution, usage, governor = costs
    with story_cost_scope(uuid4(), uuid4()):
        rid = governor.reserve('conversation', 'gpt-6.1-terra')
    usage.record('conversation', 'gpt-6.1-terra', {'input_tokens': 100, 'output_tokens': 20}, reservation_id=rid)
    return folder, attribution, usage, governor


def backup(costs, label='snapshot', *, key=KEY, log=None):
    folder, attribution, usage, governor = costs
    output = folder / label
    result = staging_state.create_backup(governor.ledger_path, usage.path, output,
        attribution_log=log or attribution.path, attribution_key=key)
    return output, result


def test_extended_backup_restore_preserves_every_byte_permissions_history_and_stable_hmac(costs):
    folder, attribution, usage, governor = seed(costs)
    original = {p.name: p.read_bytes() for p in (governor.ledger_path, attribution.path, usage.path)}
    target, result = backup(costs)
    assert result['attribution_preserved'] and result['attributed_reservations'] == 1
    assert json.loads((target/'snapshot.json').read_text())['version'] == 2
    restored = folder/'restored'
    assert staging_state.restore_new(target, restored)['attribution_preserved']
    assert {p.name for p in restored.iterdir()} == set(staging_state.ATTRIBUTION_SNAPSHOT_FILES) | {'snapshot.json'}
    for path in restored.iterdir():
        assert path.stat().st_mode & 0o777 == 0o600 and path.read_bytes() == (target/path.name).read_bytes()
    reader = StoryCostAttribution(restored/'attribution.jsonl', (restored/'attribution-key.txt').read_text().strip())
    assert reader.observations() == attribution.observations()
    assert {p.name:p.read_bytes() for p in (governor.ledger_path, attribution.path, usage.path)} == original
    # A future attribution with the same recovered key keeps the existing namespace.
    with story_cost_scope(uuid4(), uuid4()):
        reader.record_reservation(str(uuid4()), 'conversation', 'gpt-6.1-terra', 100000)
    assert len(reader.observations()) == 2 and len(attribution.observations()) == 1


@pytest.mark.parametrize('missing', ['key', 'log'])
def test_partial_attribution_configuration_refuses_backup_before_destination(costs, missing):
    folder, attribution, usage, governor = seed(costs)
    with pytest.raises(staging_state.StateError, match='ATTRIBUTION_STATE_REQUIRED'):
        staging_state.create_backup(governor.ledger_path, usage.path, folder/'refused',
            attribution_log=attribution.path if missing == 'key' else None,
            attribution_key=KEY if missing == 'log' else None)
    assert not (folder/'refused').exists()


@pytest.mark.parametrize('change', ['key', 'reservation', 'operation', 'ceiling', 'duplicate', 'truncated'])
def test_incoherent_attribution_cannot_be_backed_up(costs, change):
    folder, attribution, _, _ = seed(costs)
    rows = attribution.observations()
    key = KEY
    if change == 'key': key = '34' * 32
    elif change == 'reservation': rows[0]['reservation_id'] = str(uuid4())
    elif change == 'operation': rows[0]['operation'] = 'story_writer'
    elif change == 'ceiling': rows[0]['ceiling_microusd'] += 1
    elif change == 'duplicate': rows *= 2
    raw = ''.join(json.dumps(r)+'\n' for r in rows).encode()
    attribution.path.write_bytes(raw[:-1] if change == 'truncated' else raw)
    with pytest.raises(staging_state.StateError, match='ATTRIBUTION_STATE_INVALID'):
        backup(costs, key=key)
    assert not (folder/'snapshot').exists()


@pytest.mark.parametrize('name', ['attribution.jsonl', 'attribution-key.txt'])
def test_tampered_backup_or_public_file_is_rejected(costs, name):
    seed(costs)
    target, _ = backup(costs)
    path = target/name
    original = path.read_bytes()
    path.write_bytes(original+b'changed')
    with pytest.raises(staging_state.StateError): staging_state.verify_backup(target)
    path.write_bytes(original)
    path.chmod(0o644)
    with pytest.raises(staging_state.StateError): staging_state.verify_backup(target)


def test_empty_attribution_is_valid_and_does_not_invent_legacy_story_references(costs):
    folder, attribution, usage, governor = costs
    governor.story_cost_observer = None
    governor.reserve('conversation', 'gpt-6.1-terra')
    usage.path.touch(mode=0o600)
    attribution.path.touch(mode=0o600)
    target, result = backup(costs)
    assert result['attributed_reservations'] == 0 and result['reservations'] == 1
    assert read_attribution_snapshot(target/'attribution.jsonl') == []


def test_backup_cli_accepts_only_private_key_file_and_never_prints_key_or_paths(costs, capsys):
    folder, attribution, usage, governor = seed(costs)
    key = folder/'synthetic-hmac.txt'
    staging_state.write_new(key, (KEY+'\n').encode())
    args = ['backup', '--ledger', str(governor.ledger_path), '--usage-log', str(usage.path),
            '--output', str(folder/'cli'), '--attribution-log', str(attribution.path), '--attribution-key-file', str(key)]
    assert staging_state.main(args) == 0
    output = capsys.readouterr()
    assert KEY not in output.out+output.err and str(folder) not in output.out+output.err
    assert json.loads(output.out)['attribution_preserved']


def test_mixed_backup_retention_removes_only_verified_copies(costs):
    folder, attribution, usage, governor = seed(costs)
    parent = folder/'backups'
    parent.mkdir(mode=0o700)
    for i in range(1, 5):
        target = parent/f'2026120{i}T000000000000Z'
        options = {'attribution_log': attribution.path, 'attribution_key': KEY} if i % 2 else {}
        staging_state.create_backup(governor.ledger_path, usage.path, target, **options)
    unrelated = parent/'unrelated'
    unrelated.mkdir(mode=0o700)
    staging_state.write_new(unrelated/'keep.txt', b'preserve unrelated private file')
    prune_backups(parent, 2)
    assert {p.name for p in parent.iterdir()} == {'20261203T000000000000Z', '20261204T000000000000Z', 'unrelated'}
    assert (unrelated/'keep.txt').exists()


def test_existing_backup_worker_preserves_configured_attribution_while_ai_is_off(costs, capsys):
    folder, attribution, usage, governor = seed(costs)
    baseline, _ = backup(costs)
    settings = Settings(_env_file=None, real_ai_enabled=False, ai_usage_ledger_path=governor.ledger_path,
        real_ai_usage_log_path=usage.path, real_ai_story_cost_log_path=attribution.path, real_ai_story_cost_key=KEY)
    backup_once(settings, {'state': folder, 'manifest': baseline/'history.json', 'backup_keep': 2})
    snapshots = list((folder/'backups').iterdir())
    assert len(snapshots) == 1 and staging_state.verify_backup(snapshots[0])['attribution_preserved']
    output = capsys.readouterr()
    assert json.loads(output.out) == {'event': 'staging_backup', 'ok': True}
    assert KEY not in output.out+output.err and str(folder) not in output.out+output.err


def extended_entries(entries):
    # In-memory synthetic SQLite copy; no disk or private runtime credentials.
    con = sqlite3.connect(':memory:')
    try:
        con.deserialize(entries['snapshot/ledger.sqlite3'])
        rid, operation, model, ceiling = con.execute('SELECT reservation_id,operation,model,ceiling_microusd FROM reservations LIMIT 1').fetchone()
    finally:
        con.close()
    row = {'version': 1, 'namespace': hashlib.sha256(bytes.fromhex(KEY)).hexdigest(),
        'reservation_id': rid, 'operation': operation, 'model': model, 'ceiling_microusd': ceiling,
        'story_ref': 'a'*64, 'workflow_ref': 'b'*64}
    values = dict(entries)
    values['snapshot/attribution.jsonl'] = (json.dumps(row)+'\n').encode()
    values['snapshot/attribution-key.txt'] = (KEY+'\n').encode()
    manifest = json.loads(values['snapshot/snapshot.json'])
    manifest['version'] = 2
    for name in ('attribution.jsonl', 'attribution-key.txt'):
        manifest['files'][name] = hashlib.sha256(values['snapshot/'+name]).hexdigest()
    values['snapshot/snapshot.json'] = (json.dumps(manifest)+'\n').encode()
    return values


def test_extended_encrypted_handoff_preserves_history_hold_and_both_attribution_files(bundle):
    entries, parent, cipher, seal = bundle
    values = extended_entries(entries)
    digest = seal(values)
    result = importer.import_bundle(cipher, digest, parent/'runtime', ENCRYPTION_KEY, clock=lambda: NOW)
    assert result['attribution_preserved'] and result['remote_hold_retained']
    assert not result['providers_enabled'] and not result['spending_approved'] and not result['history_rewritten']
    for name, value in values.items():
        path = parent/'runtime'/name.split('/')[1]
        assert path.read_bytes() == value and path.stat().st_mode & 0o777 == 0o600


def test_incomplete_extended_envelope_is_refused_without_output(bundle):
    entries, parent, cipher, seal = bundle
    values = extended_entries(entries)
    del values['snapshot/attribution-key.txt']
    with pytest.raises(importer.ImportRejected): seal(values)
    assert not list(parent.iterdir())
