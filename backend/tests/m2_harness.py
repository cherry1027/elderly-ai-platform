"""HTTPX Storage/Auth doubles + real in-memory PostgreSQL RPC execution."""
import json
import os
from pathlib import Path
import select
import shutil
import subprocess
import tempfile
import threading

from fastapi.testclient import TestClient
import httpx
import pytest

from app.core.config import Settings
from app.factory import create_app
from app.services.photo_storage import BUCKET

ROOT=Path(__file__).resolve().parents[2]
A='aa220000-0000-4000-8000-000000000001';B='bb220000-0000-4000-8000-000000000001'
PA='cc220000-0000-4000-8000-000000000001';PB='dd220000-0000-4000-8000-000000000001'
SA='ee220000-0000-4000-8000-000000000001';SB='ff220000-0000-4000-8000-000000000001'
TOKENS={'synthetic-m2-a':A,'synthetic-m2-b':B}
SECRET='sb_secret_synthetic_m2_fixture'


class Bridge:
    def __init__(self):
        modules=Path(os.environ.get('MEMY_PGLITE_NODE_MODULES',ROOT/'supabase/tests/node_modules')).resolve()
        assert (modules/'@electric-sql/pglite/package.json').is_file(),'Install pinned supabase/tests dependencies or pass --node-modules to the offline runner.'
        env={k:v for k,v in os.environ.items() if k in {'PATH','LANG','LC_ALL','TMPDIR'}}
        env.update({'MEMY_M2_OFFLINE':'1','NODE_PATH':str(modules),
            'NODE_OPTIONS':'--require='+str(ROOT/'backend/scripts/m2_offline/node_guard.cjs')})
        self.stderr=tempfile.TemporaryFile(mode='w+t')
        self.lock=threading.Lock()
        self.process=subprocess.Popen([shutil.which('node'),str(ROOT/'backend/tests/m2_db_bridge.mjs')],
            stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=self.stderr,text=True,bufsize=1,env=env,cwd=ROOT)
        assert self.read()=={'ready':True}

    def read(self):
        if not select.select([self.process.stdout],[],[],40)[0]:
            raise AssertionError('Local PostgreSQL fixture timed out')
        line=self.process.stdout.readline()
        if not line:
            self.stderr.seek(0)
            raise AssertionError('Local PostgreSQL fixture stopped: '+self.stderr.read()[-2000:])
        return json.loads(line)

    def call(self,**value):
        with self.lock:
            self.process.stdin.write(json.dumps(value,ensure_ascii=True)+'\n');self.process.stdin.flush()
            return self.read()

    def close(self):
        if self.process.poll() is None:
            self.process.stdin.write('{"op":"close"}\n');self.process.stdin.flush()
            try:self.process.wait(timeout=10)
            except subprocess.TimeoutExpired:self.process.kill();self.process.wait()
        self.process.stdin.close();self.process.stdout.close();self.stderr.close()


class MediaTransport:
    def __init__(self,bridge):
        self.bridge=bridge;self.objects={};self.uploads=0;self.deletes=0
        self.public=False;self.upload_failure=None;self.delete_failure=None;self.rpc_failure=None
        self.rpc_tamper=None

    def __call__(self,request):
        assert request.url.host=='m2-fixture.supabase.co','Unexpected outbound destination in an offline test'
        token=request.headers.get('authorization','').removeprefix('Bearer ')
        owner=TOKENS.get(token)
        service=request.headers.get('apikey')==SECRET
        path=request.url.path
        if path=='/auth/v1/user':return httpx.Response(200,json={'id':owner}) if owner else httpx.Response(401,json={})
        if path.startswith('/rest/v1/rpc/'):
            name=path.rsplit('/',1)[-1]
            result=self.bridge.call(op='rpc',name=name,payload=json.loads(request.content),
                role='service_role' if service else 'authenticated',owner=None if service else owner)
            if self.rpc_failure==name:
                self.rpc_failure=None
                raise httpx.ReadTimeout('Synthetic uncertain RPC completion',request=request)
            if 'error' in result:return httpx.Response(400,json={**result['error'],'message':'PRIVATE UPSTREAM DETAILS'})
            if self.rpc_tamper is not None:result['result']=self.rpc_tamper(name,result['result'])
            return httpx.Response(200,json=result['result'])
        if path.startswith('/rest/v1/'):
            table=path.rsplit('/',1)[-1]
            identifier=request.url.params.get('id','eq.').removeprefix('eq.')
            result=self.bridge.call(op='read',table=table,id=identifier,owner=owner,
                filters=dict(request.url.params),limit=request.url.params.get('limit',100),offset=request.url.params.get('offset',0))
            return httpx.Response(200,json=result.get('result',[]))
        assert service,'Photo service credential must stay in the backend adapter'
        if path=='/storage/v1/bucket/'+BUCKET:
            return httpx.Response(200,json={'id':BUCKET,'public':self.public})
        prefix='/storage/v1/object/authenticated/'+BUCKET+'/'
        if request.method=='GET' and path.startswith(prefix):
            data=self.objects.get(path.removeprefix(prefix))
            return httpx.Response(200,content=data,headers={'Content-Type':'image/jpeg'}) if data is not None else httpx.Response(404,json={'statusCode':'404','code':'NoSuchKey','error':'not_found'})
        prefix='/storage/v1/object/'+BUCKET+'/'
        if request.method=='POST' and path.startswith(prefix):
            self.uploads+=1;name=path.removeprefix(prefix)
            assert request.headers['x-upsert']=='false'
            if self.upload_failure=='rejected':return httpx.Response(403,json={})
            if self.upload_failure=='before':raise httpx.ReadTimeout('Synthetic upload timeout',request=request)
            if name in self.objects:return httpx.Response(409,json={})
            self.objects[name]=request.content
            if self.upload_failure=='after':raise httpx.ReadTimeout('Synthetic upload response timeout',request=request)
            return httpx.Response(200,json={'Key':name})
        if request.method=='DELETE' and path=='/storage/v1/object/'+BUCKET:
            self.deletes+=1
            for name in json.loads(request.content)['prefixes']:self.objects.pop(name,None)
            if self.delete_failure=='after':raise httpx.ReadTimeout('Synthetic deletion timeout',request=request)
            return httpx.Response(200,json=[])
        raise AssertionError('Unexpected fixture request')


@pytest.fixture(scope='module')
def m2_db():
    bridge=Bridge()
    try:yield bridge
    finally:bridge.close()


@pytest.fixture
def media(m2_db):
    assert m2_db.call(op='reset')=={'result':{'reset':True}}
    transport=MediaTransport(m2_db)
    settings=Settings(_env_file=None,m2_media_enabled=True,supabase_url='https://m2-fixture.supabase.co',
        supabase_publishable_key='synthetic-public',supabase_secret_key=SECRET)
    app=create_app(settings,transport=httpx.MockTransport(transport))
    with TestClient(app) as client:
        client.headers['Authorization']='Bearer synthetic-m2-a'
        yield client,transport,m2_db,app
