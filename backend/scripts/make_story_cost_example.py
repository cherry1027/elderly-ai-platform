"""Print a labelled synthetic story-cost report; no account access or paid calls."""

from decimal import ROUND_CEILING
import json
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory
from uuid import UUID, uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.services.ai_usage import UsageObserver
from app.services.story_cost_attribution import StoryCostAttribution, story_cost_scope, read_attribution_snapshot
from app.services.story_cost_report import build_story_cost_report, read_ledger_snapshot


def example():
    with TemporaryDirectory(prefix='memy-m2-synthetic-') as directory:
        root = Path(directory).resolve()
        root.chmod(0o700)
        attribution = StoryCostAttribution(root/'attribution.jsonl', '12'*32)  # Synthetic public test key.
        usage = UsageObserver(root/'usage.jsonl', clock=lambda:1_800_000_000)
        ledger = root/'ledger.sqlite3'
        with sqlite3.connect(ledger) as db:
            db.executescript('PRAGMA application_id=1296387417; PRAGMA user_version=1;'
                'CREATE TABLE reservations(reservation_id TEXT PRIMARY KEY,operation TEXT,model TEXT,ceiling_microusd INTEGER);'
                'CREATE TABLE usage_settlements(reservation_id TEXT PRIMARY KEY,accounted_microusd INTEGER);')
            ledger.chmod(0o600)
            def record(operation,model,values,*,tier=None,status='completed'):
                rid=str(uuid4())
                db.execute('INSERT INTO reservations VALUES(?,?,?,?)',(rid,operation,model,100_000))
                attribution.record_reservation(rid,operation,model,100_000)
                if values is not None:
                    usage.record(operation,model,values,reservation_id=rid,status=status,service_tier=tier)
                    estimate=UsageObserver._estimate({'model':model,'usage':values,'service_tier':tier})
                    if estimate is not None and status=='completed':
                        amount=int((estimate*1_250_000).to_integral_value(rounding=ROUND_CEILING))+1
                        db.execute('INSERT INTO usage_settlements VALUES(?,?)',(rid,amount))
            project=UUID('80000000-0000-4000-8000-000000000001')
            with story_cost_scope(project,uuid4()):
                record('transcription','gpt-transcribe',{'seconds':60})
            with story_cost_scope(project,uuid4()):
                record('conversation','gpt-6.1-terra',{'input_tokens':1000,'output_tokens':100},tier='default')
                record('memory_extraction','gpt-6.1-terra',{},status='failed')
            with story_cost_scope(project,uuid4()):
                record('speech_synthesis','gpt-live-1',{'seconds':6})
            with story_cost_scope(project,uuid4()):
                record('story_writer','gpt-6.1-terra',{'input_tokens':2000,'output_tokens':1000},tier='default')
                record('story_verifier','gpt-6.1-terra',{'input_tokens':4000,'output_tokens':200},tier='default')
            with story_cost_scope(UUID('80000000-0000-4000-8000-000000000002'),uuid4()):
                record('conversation','gpt-live-1',{'seconds':30})
                record('memory_extraction','gpt-6.1-terra',{'input_tokens':1000,'output_tokens':100},tier='default')
            record('conversation','gpt-6.1-terra',None)  # Explicitly unattributed/unobserved legacy attempt.
        rows,settled=read_ledger_snapshot(ledger)
        report=build_story_cost_report(read_attribution_snapshot(attribution.path),usage.observations(),rows,settled)
        return {'example_is_synthetic':True,'example_label':'Fictional local usage only; not any tester or OpenAI account balance.',**report}


if __name__=='__main__':
    print(json.dumps(example(),indent=2,allow_nan=False))
