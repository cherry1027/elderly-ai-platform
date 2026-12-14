"""Private Storage adapter. Fixed bucket, validated object name, no signed URLs."""
import asyncio
import hashlib
import json
import re

import httpx

from app.core.errors import APIError
from app.services.openai_client import strict_object
from app.services.photo_upload import MAX_STORED_BYTES

BUCKET='memy-story-photos-m2'
_UUID=r'[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}'
_OBJECT=re.compile(rf'^{_UUID}/{_UUID}/{_UUID}/photo\.jpg$')


class StorageWriteError(APIError):
    def __init__(self,*,uncertain=True):
        super().__init__(503,'PHOTO_STORAGE_UNAVAILABLE','Photo storage is temporarily unavailable.')
        self.uncertain=uncertain


class PhotoStorage:
    def __init__(self,settings,client):
        self.settings=settings;self.client=client
        self.base=str(settings.supabase_url).rstrip('/')+'/storage/v1'
        key=settings.supabase_secret_key
        secret=key.get_secret_value().strip() if key else ''
        if not (secret.startswith('sb_secret_') or secret.startswith('eyJ')):
            raise APIError(503,'M2_NOT_CONFIGURED','Private photo storage needs operator setup.')
        self.headers={'apikey':secret}
        if secret.startswith('eyJ'):self.headers['Authorization']='Bearer '+secret
        self.timeout=settings.m2_storage_timeout_seconds

    def _path(self,name):
        if not isinstance(name,str) or not _OBJECT.fullmatch(name):
            raise APIError(503,'M2_DATA_UNAVAILABLE','Saved photo metadata is unavailable.')
        return name

    async def _read(self,method,path,*,maximum=65536,content=None,json_body=None,headers=None):
        try:
            async with asyncio.timeout(self.timeout):
                async with self.client.stream(method,self.base+path,headers={**self.headers,**(headers or {})},
                    content=content,json=json_body,timeout=self.timeout) as response:
                    data=bytearray()
                    async for chunk in response.aiter_bytes():
                        if len(data)+len(chunk)>maximum:raise StorageWriteError()
                        data.extend(chunk)
                    return response.status_code,response.headers,bytes(data)
        except (httpx.HTTPError,TimeoutError):
            raise StorageWriteError() from None

    async def check_private_bucket(self):
        code,_,data=await self._read('GET','/bucket/'+BUCKET)
        try: row=json.loads(data,object_pairs_hook=strict_object)
        except (ValueError,UnicodeError,RecursionError):row=None
        if code!=200 or not isinstance(row,dict) or row.get('id')!=BUCKET or row.get('public') is not False:
            raise APIError(503,'PHOTO_STORAGE_NOT_CONFIGURED','The private photo bucket needs operator setup.')

    async def read(self,name):
        code,headers,data=await self._read('GET','/object/authenticated/'+BUCKET+'/'+self._path(name),maximum=MAX_STORED_BYTES)
        if code in (400,404):
            try:
                row=json.loads(data,object_pairs_hook=strict_object)
                missing=(isinstance(row,dict) and
                    (row.get('code')=='NoSuchKey' or (row.get('code') is None
                    and row.get('statusCode') in (404,'404') and row.get('error')=='not_found')))
            except (ValueError,UnicodeError,RecursionError):missing=False
            if missing:return None
            # A proxy's HTML 404 or a missing bucket is not proof that this
            # particular object was removed. Keep deletion recovery uncertain.
            raise StorageWriteError()
        if code!=200 or headers.get('content-type','').split(';')[0].lower()!='image/jpeg':
            raise StorageWriteError()
        return data

    async def put(self,name,data):
        if not data or len(data)>MAX_STORED_BYTES:raise StorageWriteError(uncertain=False)
        code,_,_=await self._read('POST','/object/'+BUCKET+'/'+self._path(name),content=data,
            headers={'Content-Type':'image/jpeg','x-upsert':'false','Cache-Control':'private, max-age=0'})
        if 200<=code<300:return
        if code in (400,409):
            # A completed, equal upload is safe to reconcile; never overwrite a
            # collision or erase a mismatched object under an uncertain action.
            existing=await self.read(name)
            if existing is not None and hashlib.sha256(existing).digest()==hashlib.sha256(data).digest():return
            if existing is not None:raise StorageWriteError()
        raise StorageWriteError(uncertain=code>=500 or code in (408,429))

    async def remove(self,name):
        name=self._path(name)
        code,_,_=await self._read('DELETE','/object/'+BUCKET,json_body={'prefixes':[name]})
        if not (200<=code<300 or code==404):
            raise StorageWriteError(uncertain=code>=500 or code in (408,429))
        if await self.read(name) is not None:raise StorageWriteError()
