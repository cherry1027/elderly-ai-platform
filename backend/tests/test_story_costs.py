"""Synthetic local evidence only. No hosted data, real credentials or paid calls."""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from decimal import Decimal
import hashlib
import json
import subprocess
import sys
from pathlib import Path
from uuid import uuid4

from fastapi.testclient import TestClient
import pytest

from app.core.config import Settings
from app.core.errors import APIError
from app.services.ai_controls import AISpendingGovernor
from app.services.ai_usage import UsageObserver
from app.services.real_ai_runtime import RealAIRuntime
from app.services.story_cost_attribution import StoryCostAttribution, story_cost_scope, read_attribution_snapshot
from app.services.story_cost_report import build_story_cost_report, read_ledger_snapshot
from tests.test_real_ai_api import harness, PROJECT, SESSION, TRANSCRIPT
from tests.test_live_talk import mounted_live, PATH, PCM, PREVIEW
from tests.test_real_text_chat import text_harness
from tests.test_real_ai_stream_route import enable, streamed, frames

KEY = '12' * 32  # Public synthetic fixture, never a credential.
NOW = datetime(2026, 11, 29, tzinfo=timezone.utc).timestamp()


@pytest.fixture
def costs(tmp_path):
    folder = tmp_path.resolve() / 'private'
    folder.mkdir(mode=0o700)
    approval = folder / 'approval.json'
    approval.write_text(json.dumps({'approval_id': 'fictional-m2-day1', 'approved_by': 'Offline fixture',
        'expires_at': '2026-11-30T00:00:00Z', 'max_calls': 100, 'max_calls_per_minute': 100,
        'budget_microusd': 10_000_000, 'reserve_per_call_microusd': 100_000,
        'allowed_models': ['gpt-6.1-terra', 'gpt-live-1', 'gpt-transcribe']}))
    approval.chmod(0o600)
    attribution = StoryCostAttribution(folder / 'attribution.jsonl', KEY)
    usage = UsageObserver(folder / 'usage.jsonl', clock=lambda: NOW)
    governor = AISpendingGovernor(approval, folder / 'ledger.sqlite3', clock=lambda: NOW,
                                  story_cost_observer=attribution)
    return folder, attribution, usage, governor


def test_hmac_references_have_no_raw_project_workflow_or_content(costs):
    folder, attribution, _, governor = costs
    project, workflow = uuid4(), uuid4()
    with story_cost_scope(project, workflow):
        rid = governor.reserve('conversation', 'gpt-6.1-terra')
    row = attribution.observations()[0]
    assert row['reservation_id'] == rid
    assert row['story_ref'] == attribution.reference('story', project)
    assert row['workflow_ref'] == attribution.reference('workflow', workflow)
    assert row['story_ref'] != attribution.reference('workflow', project)
    raw = (folder / 'attribution.jsonl').read_text()
    assert str(project) not in raw and str(workflow) not in raw
    assert KEY not in raw and 'text' not in row and 'user_id' not in row
    assert (folder / 'attribution.jsonl').stat().st_mode & 0o777 == 0o600


def test_old_unscoped_calls_remain_explicitly_unattributed(costs):
    _, attribution, _, governor = costs
    governor.reserve('conversation', 'gpt-6.1-terra')
    assert attribution.observations()[0]['story_ref'] is None


def test_nested_scopes_and_exceptions_do_not_leak(costs):
    _, attribution, _, governor = costs
    a, b, workflow = uuid4(), uuid4(), uuid4()
    with story_cost_scope(a, workflow):
        with pytest.raises(RuntimeError):
            with story_cost_scope(b, uuid4()):
                governor.reserve('conversation', 'gpt-6.1-terra')
                raise RuntimeError('synthetic interruption')
        governor.reserve('conversation', 'gpt-6.1-terra')
    governor.reserve('conversation', 'gpt-6.1-terra')
    assert [r['story_ref'] for r in attribution.observations()] == [
        attribution.reference('story', b), attribution.reference('story', a), None]


def test_async_tasks_and_cancellation_keep_story_scopes_separate(costs):
    _, attribution, _, governor = costs
    projects = [uuid4(), uuid4()]
    async def worker(project):
        with story_cost_scope(project, uuid4()):
            await asyncio.sleep(0)
            governor.reserve('conversation', 'gpt-6.1-terra')
    async def cancelled():
        with story_cost_scope(uuid4(), uuid4()):
            raise asyncio.CancelledError
    async def scenario():
        await asyncio.gather(*(worker(p) for p in projects))
        with pytest.raises(asyncio.CancelledError):
            await cancelled()
        governor.reserve('conversation', 'gpt-6.1-terra')
    asyncio.run(scenario())
    rows = attribution.observations()
    assert {r['story_ref'] for r in rows[:2]} == {attribution.reference('story', p) for p in projects}
    assert rows[2]['story_ref'] is None


def test_duplicates_are_idempotent_and_cannot_be_reassigned(costs):
    _, attribution, _, governor = costs
    with story_cost_scope(uuid4(), uuid4()):
        rid = governor.reserve('conversation', 'gpt-6.1-terra')
        attribution.record_reservation(rid, 'conversation', 'gpt-6.1-terra', 100_000)
    assert len(attribution.observations()) == 1
    with story_cost_scope(uuid4(), uuid4()), pytest.raises(APIError):
        attribution.record_reservation(rid, 'conversation', 'gpt-6.1-terra', 100_000)


def test_concurrent_appends_are_complete(costs):
    _, attribution, _, _ = costs
    def append(_):
        with story_cost_scope(uuid4(), uuid4()):
            attribution.record_reservation(uuid4(), 'conversation', 'gpt-6.1-terra', 100_000)
    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(append, range(24)))
    assert len(attribution.observations()) == 24


@pytest.mark.parametrize('key', ['', 'SECRET', 'AA'*32, '12'*31, None])
def test_invalid_namespace_key_never_echoed(costs, key):
    folder, _, _, _ = costs
    with pytest.raises(APIError) as error:
        StoryCostAttribution(folder / 'other.jsonl', key)
    assert error.value.code == 'AI_USAGE_UNAVAILABLE' and 'SECRET' not in error.value.message


def test_namespace_rotation_does_not_silently_split_cost_history(costs):
    folder, _, _, governor = costs
    governor.reserve('conversation', 'gpt-6.1-terra')
    with pytest.raises(APIError):
        StoryCostAttribution(folder / 'attribution.jsonl', '34'*32)


def test_running_process_rejects_in_place_truncation(costs):
    folder, attribution, _, governor = costs
    governor.reserve('conversation','gpt-6.1-terra')
    (folder/'attribution.jsonl').write_text('')
    with pytest.raises(APIError):
        governor.reserve('conversation','gpt-6.1-terra')


@pytest.mark.parametrize('corrupt', ['{}\n', 'not json\n', '[]\n', '{}', ''])
def test_corrupt_or_disappeared_sidecar_blocks_dispatch_and_keeps_hold(costs, corrupt):
    folder, attribution, _, governor = costs
    governor.reserve('conversation', 'gpt-6.1-terra')
    path = folder / 'attribution.jsonl'
    if corrupt:
        path.write_text(corrupt)
    else:
        path.rename(folder / 'old.jsonl')
    dispatched = False
    with pytest.raises(APIError):
        governor.reserve('conversation', 'gpt-6.1-terra')
        dispatched = True
    assert not dispatched
    rows, _ = read_ledger_snapshot(governor.ledger_path)
    assert len(rows) == 2 and sum(r[3] for r in rows) == 200_000


@pytest.mark.parametrize('change', ['symlink', 'permissions', 'duplicate_keys', 'duplicate_id'])
def test_unsafe_sidecar_files_fail_closed(costs, change):
    folder, attribution, _, governor = costs
    governor.reserve('conversation', 'gpt-6.1-terra')
    path = folder / 'attribution.jsonl'
    if change == 'symlink':
        target = folder / 'original'; path.rename(target); path.symlink_to(target)
    elif change == 'permissions':
        path.chmod(0o644)
    elif change == 'duplicate_keys':
        path.write_text(path.read_text().replace('"version":1', '"version":1,"version":1'))
    else:
        path.write_text(path.read_text() * 2)
    with pytest.raises(APIError):
        read_attribution_snapshot(path)


def test_report_separates_estimate_settlement_unknown_and_hold(costs):
    _, attribution, usage, governor = costs
    project, workflow = uuid4(), uuid4()
    with story_cost_scope(project, workflow):
        a = governor.reserve('conversation', 'gpt-6.1-terra')
        b = governor.reserve('memory_extraction', 'gpt-6.1-terra')
        c = governor.reserve('speech_synthesis', 'gpt-live-1')
    legacy = governor.reserve('story_writer', 'gpt-6.1-terra')
    usage.record('conversation', 'gpt-6.1-terra', {'input_tokens':1000, 'output_tokens':100},
                 reservation_id=a, service_tier='default')
    usage.record('memory_extraction', 'gpt-6.1-terra', {}, reservation_id=b, status='failed')
    usage.record('speech_synthesis', 'gpt-live-1', {'seconds':6}, reservation_id=c)
    rows, _ = read_ledger_snapshot(governor.ledger_path)
    report = build_story_cost_report(attribution.observations(), usage.observations(), rows, [(a,1876)])
    assert Decimal(report['total']['usage_derived_estimate_usd']) == Decimal('0.0065')
    assert report['total']['unknown_estimate_attempts'] == 2
    assert report['total']['unsettled_holds_usd'] == '0.300000'
    assert report['total']['recorded_settlements_usd'] == '0.001876'
    assert report['total']['recorded_local_exposure_usd'] == '0.301876'
    assert report['total']['provider_invoice_usd'] is None
    assert report['total']['reported_usage_totals']['input_tokens'] == 1000
    assert report['total']['reported_usage_totals']['seconds'] == '6'
    assert not report['attribution_complete']
    assert report['stories'][0]['story_ref'] is None
    assert report['stories'][1]['workflows'] == 1
    assert len(rows) == 4 and legacy


def test_live_turn_counts_once_not_as_transcription_plus_conversation_plus_speech(costs):
    _, attribution, usage, governor = costs
    with story_cost_scope(uuid4(), uuid4()):
        rid = governor.reserve('conversation', 'gpt-live-1')
    usage.record('conversation', 'gpt-live-1', {'seconds':60}, reservation_id=rid)
    usage.record('conversation', 'gpt-live-1', {'seconds':60}, reservation_id=rid)
    rows, settled = read_ledger_snapshot(governor.ledger_path)
    report = build_story_cost_report(attribution.observations(), usage.observations(), rows, settled)
    assert report['total']['reservation_attempts'] == 1
    assert Decimal(report['total']['usage_derived_estimate_usd']) == Decimal('0.05')
    assert set(report['total']['components']) == {'conversation'}


def test_reporting_does_not_change_evidence_or_financial_files(costs):
    folder, attribution, usage, governor = costs
    rid = governor.reserve('conversation', 'gpt-6.1-terra')
    usage.record('conversation', 'gpt-6.1-terra', {}, reservation_id=rid, status='failed')
    before = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in folder.iterdir()}
    rows, settled = read_ledger_snapshot(governor.ledger_path)
    report = build_story_cost_report(read_attribution_snapshot(attribution.path), usage.observations(), rows, settled)
    assert not report['total']['estimate_complete']
    assert before == {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in folder.iterdir()}


def test_operator_cli_reports_private_snapshots_without_writing(costs):
    folder, attribution, usage, governor = costs
    with story_cost_scope(uuid4(),uuid4()):
        rid=governor.reserve('conversation','gpt-6.1-terra')
    usage.record('conversation','gpt-6.1-terra',{'input_tokens':1000,'output_tokens':100},
        reservation_id=rid,service_tier='default')
    before={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in folder.iterdir()}
    result=subprocess.run([sys.executable,str(Path(__file__).resolve().parents[1]/'scripts/report_story_costs.py'),
        '--ledger-snapshot',str(governor.ledger_path),'--usage-snapshot',str(usage.path),
        '--attribution-snapshot',str(attribution.path)],capture_output=True,text=True)
    assert result.returncode==0
    assert Decimal(json.loads(result.stdout)['total']['usage_derived_estimate_usd'])==Decimal('0.0015')
    assert rid not in result.stdout and KEY not in result.stdout
    assert before=={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in folder.iterdir()}


def test_operator_cli_does_not_create_a_missing_ledger(costs):
    folder, attribution, usage, _ = costs
    missing=folder/'PRIVATE-NOT-A-REAL-LEDGER'
    result=subprocess.run([sys.executable,str(Path(__file__).resolve().parents[1]/'scripts/report_story_costs.py'),
        '--ledger-snapshot',str(missing),'--usage-snapshot',str(usage.path),
        '--attribution-snapshot',str(attribution.path)],capture_output=True,text=True)
    assert result.returncode==1
    assert json.loads(result.stdout)['error']=='AI_USAGE_UNAVAILABLE'
    assert not missing.exists() and 'PRIVATE' not in result.stdout


@pytest.mark.parametrize('mismatch', ['model','duplicate','ceiling','orphan','usage_model','settlement'])
def test_inconsistent_snapshots_never_report_fabricated_zero(costs, mismatch):
    _, attribution, usage, governor = costs
    rid = governor.reserve('conversation', 'gpt-6.1-terra')
    usage.record('conversation','gpt-6.1-terra',{},reservation_id=rid)
    attrs = attribution.observations(); observations = usage.observations()
    rows, settled = read_ledger_snapshot(governor.ledger_path)
    if mismatch == 'model': attrs[0]['model'] = 'gpt-live-1'
    elif mismatch == 'duplicate': attrs *= 2
    elif mismatch == 'ceiling': attrs[0]['ceiling_microusd'] += 1
    elif mismatch == 'orphan': rows = []
    elif mismatch == 'usage_model': observations[0]['model'] = 'gpt-live-1'
    else: settled = [(str(uuid4()), 1)]
    with pytest.raises(APIError):
        build_story_cost_report(attrs, observations, rows, settled)


def test_incomplete_usage_and_unknown_tier_stay_unknown(costs):
    _, attribution, usage, governor = costs
    for tier in ('scale', None):
        rid = governor.reserve('conversation','gpt-6.1-terra')
        usage.record('conversation','gpt-6.1-terra',{'input_tokens':1,'output_tokens':1},
                     reservation_id=rid,service_tier=tier)
    rows, settled = read_ledger_snapshot(governor.ledger_path)
    report = build_story_cost_report(attribution.observations(),usage.observations(),rows,settled)
    assert report['total']['unknown_estimate_attempts'] == 2
    assert report['total']['unsettled_holds_usd'] == '0.200000'


def test_unlinked_legacy_usage_is_not_assigned_or_discarded(costs):
    _, attribution, usage, _ = costs
    usage.record('conversation','gpt-6.1-terra',{'input_tokens':1000,'output_tokens':100},service_tier='default')
    report=build_story_cost_report([],usage.observations(),[],[])
    assert not report['attribution_complete']
    assert report['unlinked_observations']['count']==1
    assert Decimal(report['unlinked_observations']['usage_derived_estimate_usd'])==Decimal('0.0015')


def test_unknown_failed_billable_usage_does_not_release_financial_hold(costs):
    _, attribution, usage, governor = costs
    rid=governor.reserve('conversation','gpt-6.1-terra')
    usage.record('conversation','gpt-6.1-terra',{'input_tokens':1000,'output_tokens':100},
        reservation_id=rid,service_tier='default',status='failed')
    rows,settled=read_ledger_snapshot(governor.ledger_path)
    report=build_story_cost_report(attribution.observations(),usage.observations(),rows,settled)
    assert Decimal(report['total']['usage_derived_estimate_usd'])==Decimal('0.0015')
    assert report['total']['unsettled_holds_usd']=='0.100000'


def test_ledger_report_rejects_live_journal_files(costs):
    _, _, _, governor = costs
    governor.reserve('conversation','gpt-6.1-terra')
    Path(str(governor.ledger_path)+'-wal').touch(mode=0o600)
    with pytest.raises(APIError):
        read_ledger_snapshot(governor.ledger_path)


@pytest.mark.parametrize('missing', ['key','attribution','usage'])
def test_partial_runtime_setup_is_rejected_without_provider_construction(costs,missing):
    folder, _, _, _ = costs
    fields = {'real_ai_enabled':True, 'real_ai_story_cost_log_path':folder/'new.jsonl',
              'real_ai_story_cost_key':KEY, 'real_ai_usage_log_path':folder/'usage.jsonl'}
    fields[{'key':'real_ai_story_cost_key','attribution':'real_ai_story_cost_log_path','usage':'real_ai_usage_log_path'}[missing]] = None
    with pytest.raises(APIError):
        RealAIRuntime(Settings(_env_file=None,**fields),provider=object())


def test_runtime_is_opt_in_and_does_not_grant_ai_approval(costs):
    folder, _, _, _ = costs
    disabled = RealAIRuntime(Settings(_env_file=None))
    assert disabled.governor.story_cost_observer is None and disabled.provider is None
    settings = Settings(_env_file=None,real_ai_enabled=True,real_ai_story_cost_log_path=folder/'new.jsonl',
        real_ai_story_cost_key=KEY,real_ai_usage_log_path=folder/'usage.jsonl')
    runtime = RealAIRuntime(settings,provider=object())
    assert isinstance(runtime.governor.story_cost_observer,StoryCostAttribution)
    assert KEY not in repr(settings)
    with pytest.raises(APIError):
        runtime.governor.reserve('conversation','gpt-6.1-terra')
    assert not (folder/'new.jsonl').exists()


def test_same_file_cannot_hold_usage_and_attribution(costs):
    folder, _, _, _ = costs
    with pytest.raises(APIError):
        RealAIRuntime(Settings(_env_file=None,real_ai_enabled=True,real_ai_usage_log_path=folder/'same.jsonl',
            real_ai_story_cost_log_path=folder/'same.jsonl',real_ai_story_cost_key=KEY),provider=object())


@pytest.mark.parametrize('language', ['en','sv'])
def test_owned_api_call_is_attributed_and_idempotent_replay_adds_nothing(harness,costs,language):
    _, attribution, _, governor = costs
    app, gateway, provider = harness(language)
    app.state.real_ai.governor = governor
    original = provider.respond
    async def respond(*args,**kwargs):
        governor.reserve('conversation','gpt-6.1-terra')
        return await original(*args,**kwargs)
    provider.respond = respond
    key = str(uuid4())
    with TestClient(app) as client:
        kwargs={'json':{'source_transcript_id':str(TRANSCRIPT),'language':language},'headers':{'Idempotency-Key':key}}
        first=client.post(f'/api/v2/story-sessions/{SESSION}/messages',**kwargs)
        replay=client.post(f'/api/v2/story-sessions/{SESSION}/messages',**kwargs)
    assert first.status_code == replay.status_code == 200
    rows = attribution.observations()
    assert len(rows) == 1 and rows[0]['story_ref'] == attribution.reference('story',PROJECT)


def test_stream_producer_inherits_scope_and_free_replay_adds_no_attempt(text_harness,costs):
    _, attribution, _, governor = costs
    app,gateway,provider=text_harness()
    enable(app)
    app.state.real_ai.governor=governor
    original=provider.respond
    async def tracked(*args,**kwargs):
        governor.reserve('conversation','gpt-6.1-terra')
        return await original(*args,**kwargs)
    provider.respond=tracked
    key=uuid4()
    with TestClient(app) as client:
        reply=streamed(client,key)
        assert reply.status_code==200
        assert frames(reply)[-1]['type']=='completed'
        assert streamed(client,key).status_code==200
    rows=attribution.observations()
    assert len(rows)==1 and rows[0]['story_ref']==attribution.reference('story',PROJECT)


@pytest.mark.parametrize('mounted_live',['en','sv'],indirect=True)
def test_live_talk_and_background_extraction_share_one_owned_workflow(mounted_live,costs):
    _, attribution, _, governor = costs
    app,gateway,_ = mounted_live
    talk=app.state.real_ai.live_talk_provider.talk
    extract=app.state.real_ai.require_preview_talk().extract_live_memories
    async def tracked_talk(*args,**kwargs):
        governor.reserve('conversation','gpt-live-1')
        return await talk(*args,**kwargs)
    async def tracked_extract(*args,**kwargs):
        governor.reserve('memory_extraction','gpt-6.1-terra')
        return await extract(*args,**kwargs)
    app.state.real_ai.live_talk_provider.talk=tracked_talk
    from types import SimpleNamespace
    app.state.real_ai.require_preview_talk=lambda:SimpleNamespace(extract_live_memories=tracked_extract)
    with TestClient(app) as client, client.websocket_connect(PATH,headers={'Origin':PREVIEW}) as socket:
        socket.send_json({'token':'synthetic-test-user-token','key':str(uuid4())})
        assert socket.receive_json()['type']=='operation'
        assert socket.receive_json()['type']=='ready'
        socket.send_bytes(PCM);socket.send_text('stop')
        while socket.receive()['type'] != 'websocket.close':
            pass
    rows=attribution.observations()
    assert len(rows)==2
    assert len({r['workflow_ref'] for r in rows})==1
    assert {r['story_ref'] for r in rows}=={attribution.reference('story',PROJECT)}
