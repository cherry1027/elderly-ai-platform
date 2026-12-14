"""Operator-only cost report from copied private snapshots; no network or writes."""

import argparse
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.errors import APIError
from app.services.ai_usage import UsageObserver
from app.services.story_cost_attribution import read_attribution_snapshot
from app.services.story_cost_report import build_story_cost_report, read_ledger_snapshot


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--ledger-snapshot', type=Path, required=True)
    parser.add_argument('--usage-snapshot', type=Path, required=True)
    parser.add_argument('--attribution-snapshot', type=Path, required=True)
    args = parser.parse_args()
    try:
        rows, settlements = read_ledger_snapshot(args.ledger_snapshot)
        report = build_story_cost_report(read_attribution_snapshot(args.attribution_snapshot),
            UsageObserver(args.usage_snapshot).observations(), rows, settlements)
    except APIError as error:
        print(json.dumps({'error': error.code, 'message': 'Use consistent private offline snapshots.'}))
        return 1
    print(json.dumps(report, indent=2, allow_nan=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
