"""Operator-only, leased photo cleanup. No scheduler or public HTTP route."""
import asyncio
from datetime import datetime, timezone
import json
from uuid import UUID

import httpx
from pydantic import AwareDatetime, Field

from app.core.errors import APIError
from app.schemas.m2_media import StrictModel
from app.services.openai_client import strict_object
from app.services.photo_storage import PhotoStorage


def unavailable():
    return APIError(503, 'M2_CLEANUP_UNAVAILABLE', 'Photo cleanup needs operator attention.')


class CleanupJob(StrictModel):
    job_id: UUID
    object_name: str = Field(max_length=160)
    claim_token: UUID
    lease_until: AwareDatetime


class PhotoCleanupWorker:
    def __init__(self, settings, client):
        self.settings = settings
        self.client = client
        self.storage = PhotoStorage(settings, client)
        self.base = str(settings.supabase_url).rstrip('/') + '/rest/v1/rpc/'

    async def rpc(self, name, payload):
        if name not in {'m2_claim_photo_cleanup', 'm2_finish_photo_cleanup', 'm2_photo_cleanup_status'}:
            raise unavailable()
        try:
            async with asyncio.timeout(self.settings.request_timeout_seconds):
                async with self.client.stream('POST', self.base + name, headers=self.storage.headers,
                                              json=payload) as response:
                    data = bytearray()
                    async for chunk in response.aiter_bytes():
                        if len(data) + len(chunk) > 16384:
                            raise unavailable()
                        data.extend(chunk)
                    if not 200 <= response.status_code < 300:
                        raise unavailable()
                    row = json.loads(data, object_pairs_hook=strict_object)
                    if not isinstance(row, dict):
                        raise unavailable()
                    return row
        except (httpx.HTTPError, TimeoutError, ValueError, UnicodeError, RecursionError):
            raise unavailable() from None

    async def inventory(self):
        row = await self.rpc('m2_photo_cleanup_status', {})
        if (set(row) != {'total', 'due', 'leased', 'retrying', 'confirmed'}
            or any(type(v) is not int or v < 0 for v in row.values())):
            raise unavailable()
        return row

    async def run_batch(self, *, maximum=10):
        if type(maximum) is not int or not 1 <= maximum <= 20:
            raise ValueError('Use a cleanup batch between 1 and 20')
        if not self.settings.m2_media_enabled or not self.settings.m2_photo_cleanup_enabled:
            raise APIError(503, 'M2_CLEANUP_DISABLED', 'Photo cleanup is not enabled.')
        await self.storage.check_private_bucket()
        counts = {'claimed': 0, 'confirmed_absent': 0, 'retry_scheduled': 0, 'uncertain': 0}
        seen = set()
        for _ in range(maximum):
            # One lease at a time: slow object removal cannot exhaust the leases
            # of an entire batch before those jobs even start.
            row = await self.rpc('m2_claim_photo_cleanup', {'p_limit': 1})
            try:
                if set(row) != {'jobs'} or type(row['jobs']) is not list or len(row['jobs']) > 1:
                    raise ValueError
                if not row['jobs']:
                    break
                job = CleanupJob.model_validate(row['jobs'][0])
                if job.lease_until <= datetime.now(timezone.utc):
                    raise ValueError
                self.storage._path(job.object_name)
                if job.job_id in seen:
                    raise ValueError
                seen.add(job.job_id)
            except (ValueError, TypeError, APIError):
                raise unavailable() from None
            counts['claimed'] += 1
            success = False
            try:
                await self.storage.remove(job.object_name)
                success = True
            except APIError:
                pass  # Only bounded failure codes/counters leave this worker.
            try:
                result = await self.rpc('m2_finish_photo_cleanup', {
                    'p_job': str(job.job_id), 'p_token': str(job.claim_token), 'p_success': success})
                if result != {'recorded': True}:
                    raise unavailable()
            except APIError:
                # Never resend an uncertain acknowledgement. The DB either
                # scheduled it or its lease will expire and another run retries.
                counts['uncertain'] += 1
                continue
            counts['confirmed_absent' if success else 'retry_scheduled'] += 1
        return counts
