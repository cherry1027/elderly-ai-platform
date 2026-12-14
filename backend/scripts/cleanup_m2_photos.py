"""Private operator inventory by default; --apply processes one bounded batch.

Configuration comes only from the operator's server environment. This command
does not load .env files, start a daemon, create buckets, or contact an AI model.
Do not run against a hosted project until deployment/cleanup is authorized.
"""
import argparse
import asyncio
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import httpx  # noqa: E402
from app.core.config import Settings  # noqa: E402
from app.core.errors import APIError  # noqa: E402
from app.services.photo_cleanup import PhotoCleanupWorker  # noqa: E402


async def execute(args):
    settings = Settings(_env_file=None)
    async with httpx.AsyncClient(trust_env=False, follow_redirects=False) as client:
        worker = PhotoCleanupWorker(settings, client)
        if args.apply:
            counts = await worker.run_batch(maximum=args.max_jobs)
            return {'status': 'ok', 'mode': 'apply', **counts, 'queue': await worker.inventory()}
        return {'status': 'ok', 'mode': 'inventory', 'queue': await worker.inventory()}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true', help='Apply deletion only to already queued, unreferenced photos.')
    parser.add_argument('--max-jobs', type=int, choices=range(1, 21), default=10)
    args = parser.parse_args(argv)
    try:
        result = asyncio.run(execute(args))
        print(json.dumps(result, sort_keys=True))
        return int(result.get('retry_scheduled', 0) > 0 or result.get('uncertain', 0) > 0)
    except (APIError, ValueError, OSError):
        print(json.dumps({'status': 'unavailable', 'mode': 'apply' if args.apply else 'inventory',
                          'details': 'Check private operator configuration and queue status.'}))
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
