"""Storage transport contract, privacy and total-deadline checks; no networking."""
import asyncio
from uuid import UUID

import httpx
from pydantic import SecretStr
import pytest

from app.core.config import Settings
from app.core.errors import APIError
from app.services.auth import AuthenticatedUser
from app.services.photo_storage import PhotoStorage,StorageWriteError,BUCKET
from app.services.photo_upload import MAX_STORED_BYTES
from app.services.m2_resources import M2Gateway

OWNER=UUID('aa220000-0000-4000-8000-000000000001')
PATH=f'{OWNER}/cc220000-0000-4000-8000-000000000001/ee220000-0000-4000-8000-000000000001/photo.jpg'


def settings(**changes):
    return Settings(_env_file=None,supabase_url='https://m2-fixture.supabase.co',supabase_publishable_key='synthetic-public',
        supabase_secret_key='sb_secret_synthetic_fixture',**changes)


class SlowStream(httpx.AsyncByteStream):
    async def __aiter__(self):
        for _ in range(3):
            await asyncio.sleep(.03)
            yield b'x'


@pytest.mark.parametrize('operation',['storage','rpc'])
def test_total_deadline_bounds_a_trickling_response(operation):
    async def scenario():
        config=settings(m2_storage_timeout_seconds=.01,request_timeout_seconds=.01)
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _:httpx.Response(200,stream=SlowStream()))) as client:
            with pytest.raises(APIError) as caught:
                if operation=='storage':await PhotoStorage(config,client).read(PATH)
                else:await M2Gateway(config,client,AuthenticatedUser(OWNER,SecretStr('synthetic-user'))).m2_rpc('m2_get_action',{})
            assert caught.value.status_code==503
    asyncio.run(scenario())


@pytest.mark.parametrize('response,missing',[
    (httpx.Response(404,json={'code':'NoSuchKey','statusCode':'404'}),True),
    (httpx.Response(400,json={'error':'not_found','statusCode':'404'}),True),
    (httpx.Response(404,text='<html>Proxy error PRIVATE</html>'),False),
    (httpx.Response(404,json={'code':'NoSuchBucket','statusCode':'404'}),False),
    (httpx.Response(404,json={}),False),
])
def test_only_valid_object_missing_evidence_can_confirm_absence(response,missing):
    async def scenario():
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _:response)) as client:
            adapter=PhotoStorage(settings(),client)
            if missing:assert await adapter.read(PATH) is None
            else:
                with pytest.raises(StorageWriteError) as error:await adapter.read(PATH)
                assert error.value.uncertain and 'PRIVATE' not in error.value.message
    asyncio.run(scenario())


@pytest.mark.parametrize('same',[True,False])
def test_existing_object_is_compared_never_overwritten_or_deleted(same):
    calls=[]
    def transport(request):
        calls.append(request.method)
        assert request.headers.get('authorization') is None
        assert request.headers['apikey']=='sb_secret_synthetic_fixture'
        if request.method=='POST':
            assert request.headers['x-upsert']=='false'
            return httpx.Response(409,json={})
        assert request.method=='GET'
        return httpx.Response(200,content=b'jpeg-fixture' if same else b'other-object',headers={'Content-Type':'image/jpeg'})
    async def scenario():
        async with httpx.AsyncClient(transport=httpx.MockTransport(transport)) as client:
            adapter=PhotoStorage(settings(),client)
            if same:await adapter.put(PATH,b'jpeg-fixture')
            else:
                with pytest.raises(StorageWriteError):await adapter.put(PATH,b'jpeg-fixture')
    asyncio.run(scenario());assert calls==['POST','GET']


@pytest.mark.parametrize('body,content_type',[(b'x'*(MAX_STORED_BYTES+1),'image/jpeg'),(b'PRIVATE','text/html')])
def test_downloads_reject_oversize_or_wrong_media_type_without_echo(body,content_type):
    async def scenario():
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _:httpx.Response(200,content=body,headers={'Content-Type':content_type}))) as client:
            with pytest.raises(StorageWriteError) as caught:await PhotoStorage(settings(),client).read(PATH)
            assert 'PRIVATE' not in caught.value.message
    asyncio.run(scenario())


@pytest.mark.parametrize('path',['../photo.jpg',PATH.replace('photo.jpg','../../photo.jpg'),PATH.upper(),'https://foreign.invalid/file.jpg'])
def test_untrusted_object_names_are_rejected_before_http(path):
    async def scenario():
        def forbidden(_):pytest.fail('Unsafe path reached HTTP')
        async with httpx.AsyncClient(transport=httpx.MockTransport(forbidden)) as client:
            with pytest.raises(APIError):await PhotoStorage(settings(),client).read(path)
    asyncio.run(scenario())


def test_missing_schema_and_service_auth_failure_are_operator_setup_errors():
    async def scenario():
        for response in (httpx.Response(404,json={'code':'PGRST202'}),httpx.Response(401,json={})):
            async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _:response)) as client:
                gateway=M2Gateway(settings(),client,AuthenticatedUser(OWNER,SecretStr('synthetic-user')))
                with pytest.raises(APIError) as caught:await gateway.m2_rpc('m2_get_photo_record',{},service=True)
                assert caught.value.code=='M2_NOT_CONFIGURED'
    asyncio.run(scenario())


def test_rpc_transport_cannot_dispatch_outside_the_m2_contract():
    async def scenario():
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _:pytest.fail('Unexpected RPC'))) as client:
            gateway=M2Gateway(settings(),client,AuthenticatedUser(OWNER,SecretStr('synthetic-user')))
            for name in ('claim_real_ai_operation','m2_../../auth/v1','m2_unknown'):
                with pytest.raises(APIError):await gateway.m2_rpc(name,{})
    asyncio.run(scenario())
