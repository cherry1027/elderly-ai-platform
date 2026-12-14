"""Offline API acceptance with actual local PostgreSQL; Auth/Storage are doubles."""
import asyncio
import hashlib
from io import BytesIO
import json
import struct
import threading
from uuid import uuid4
import zlib

from PIL import Image,PngImagePlugin
from pydantic import ValidationError
import pytest

from app.core.errors import APIError
from app.schemas.m2_media import PassageCreate,PhotoPatch
from app.services.photo_upload import prepare_photo,MAX_PHOTO_BYTES,MAX_PIXELS
from app.services.m2_resources import decode_cursor
from tests.m2_harness import media,m2_db,A,B,PA,PB,SA,SB,SECRET


def image(*,format='PNG',size=(80,60),metadata=False):
    pic=Image.new('RGB',size,(80,120,50));buf=BytesIO();options={}
    if metadata and format=='PNG':
        extra=PngImagePlugin.PngInfo();extra.add_text('Comment','PRIVATE IMAGE COMMENT');options['pnginfo']=extra
    if metadata and format=='JPEG':
        exif=Image.Exif();exif[270]='PRIVATE DESCRIPTION';exif[274]=6;options['exif']=exif
    pic.save(buf,format=format,**options);pic.close()
    return buf.getvalue()


def post_photo(client,*,project=PA,key=None,data=None,caption='Summer in Malmö',include='true',name='photo.png'):
    return client.post(f'/api/v2/story-projects/{project}/photos',headers={'Idempotency-Key':str(key or uuid4())},
        files={'file':(name,data if data is not None else image(),'image/png')},
        data={'caption':caption,'include_in_pdf':include})


def error(response,status,code):
    assert response.status_code==status,response.text
    assert response.json()['error']['code']==code,response.text
    assert SECRET not in response.text and 'PRIVATE UPSTREAM' not in response.text


@pytest.mark.parametrize('format',['PNG','JPEG'])
def test_photo_rebuild_strips_metadata_orients_and_bounds_pixels(format):
    raw=image(format=format,size=(3000,1000),metadata=True)
    prepared=prepare_photo(raw)
    assert max(prepared.width,prepared.height)==2048
    assert prepared.original_sha256==hashlib.sha256(raw).hexdigest()
    assert prepared.sha256==hashlib.sha256(prepared.data).hexdigest()
    with Image.open(BytesIO(prepared.data)) as pic:
        assert pic.format=='JPEG' and pic.mode=='RGB'
        assert not pic.getexif() and 'icc_profile' not in pic.info and 'comment' not in pic.info
        assert 'PRIVATE' not in str(pic.info)
        assert (pic.height>pic.width)==(format=='JPEG')


@pytest.mark.parametrize('raw,expected',[(b'','PHOTO_INVALID'),(b'<svg/>','PHOTO_FORMAT_UNSUPPORTED'),
    (b'not a photo','PHOTO_FORMAT_UNSUPPORTED'),(b'x'*(MAX_PHOTO_BYTES+1),'PHOTO_TOO_LARGE')])
def test_invalid_or_oversized_images_are_rejected(raw,expected):
    with pytest.raises(APIError) as caught:prepare_photo(raw)
    assert caught.value.code==expected


def test_huge_declared_dimensions_reject_before_decompression():
    def chunk(kind,data):return struct.pack('!I',len(data))+kind+data+struct.pack('!I',zlib.crc32(kind+data)&0xffffffff)
    raw=b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('!IIBBBBB',6000,5000,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(b''))+chunk(b'IEND',b'')
    with pytest.raises(APIError) as caught:prepare_photo(raw)
    assert caught.value.code=='PHOTO_TOO_LARGE'


def test_animation_is_not_a_photo():
    out=BytesIO();a=Image.new('RGB',(2,2),'red');b=Image.new('RGB',(2,2),'blue')
    a.save(out,format='PNG',save_all=True,append_images=[b],duration=10)
    with pytest.raises(APIError) as caught:prepare_photo(out.getvalue())
    assert caught.value.code=='PHOTO_FORMAT_UNSUPPORTED'


def test_upload_list_content_edit_delete_and_recovery_with_ai_off(media):
    client,store,db,app=media;key=uuid4()
    assert client.get('/api/v2/capabilities').json()['enabled'] is False
    result=post_photo(client,key=key);assert result.status_code==201,result.text
    photo=result.json();assert photo['caption']=='Summer in Malmö' and photo['version']==1
    assert 'object_name' not in photo and 'owner_id' not in photo
    replay=post_photo(client,key=key);assert replay.status_code==200 and replay.json()==photo and store.uploads==1
    listed=client.get(f'/api/v2/story-projects/{PA}/photos').json();assert listed['items']==[photo] and listed['next_cursor'] is None
    content=client.get(f"/api/v2/photos/{photo['photo_id']}/content")
    assert content.status_code==200 and content.headers['content-type']=='image/jpeg'
    assert content.headers['cache-control']=='private, no-store'
    edit=client.patch(f"/api/v2/photos/{photo['photo_id']}",headers={'Idempotency-Key':str(uuid4())},
        json={'expected_version':1,'caption':'A summer afternoon','include_in_pdf':False})
    assert edit.status_code==200,edit.text
    assert edit.json()['version']==2 and not edit.json()['include_in_pdf']
    stale=client.patch(f"/api/v2/photos/{photo['photo_id']}",headers={'Idempotency-Key':str(uuid4())},json={'expected_version':1,'caption':'Wrong'})
    error(stale,409,'M2_VERSION_CONFLICT')
    deletekey=uuid4();kwargs={'params':{'expected_version':2},'headers':{'Idempotency-Key':str(deletekey)}}
    deleted=client.delete(f"/api/v2/photos/{photo['photo_id']}",**kwargs)
    assert deleted.status_code==200 and deleted.json()=={'photo_id':photo['photo_id'],'deleted':True},deleted.text
    assert client.delete(f"/api/v2/photos/{photo['photo_id']}",**kwargs).json()==deleted.json()
    assert store.deletes==1 and not store.objects
    assert client.get(f'/api/v2/story-projects/{PA}/photos').json()['items']==[]
    error(client.get(f"/api/v2/photos/{photo['photo_id']}/content"),404,'RESOURCE_NOT_FOUND')
    saved=client.get(f'/api/v2/actions/by-key/photo_delete/{deletekey}')
    assert saved.json()['status']=='completed' and 'claim_token' not in saved.text and SECRET not in saved.text
    assert db.call(op='stats')['result']['actions']==3


def test_foreign_owner_is_refused_before_multipart_is_read(media,monkeypatch):
    client,store,db,_=media
    def forbidden(*args):pytest.fail('Foreign owner reached file parsing')
    monkeypatch.setattr('app.api.m2_media.read_photo',forbidden)
    error(post_photo(client,project=PB),404,'PROJECT_NOT_FOUND')
    assert store.uploads==0 and db.call(op='stats')['result']['actions']==0


def test_foreign_account_cannot_read_edit_delete_or_recover_photos(media):
    client,store,_,_=media;key=uuid4();p=post_photo(client,key=key).json();id=p['photo_id']
    client.headers['Authorization']='Bearer synthetic-m2-b'
    for response in [client.get(f'/api/v2/photos/{id}/content'),
        client.patch(f'/api/v2/photos/{id}',headers={'Idempotency-Key':str(uuid4())},json={'expected_version':1,'caption':'Stolen'}),
        client.delete(f'/api/v2/photos/{id}',params={'expected_version':1},headers={'Idempotency-Key':str(uuid4())}),
        client.get(f'/api/v2/actions/by-key/photo_upload/{key}'),
        client.post(f'/api/v2/actions/by-key/photo_upload/{key}/reconcile')]:
        error(response,404,'RESOURCE_NOT_FOUND')
    assert store.uploads==1 and store.deletes==0


def test_private_bucket_is_required_before_claim_or_upload(media):
    client,store,db,_=media;store.public=True
    response=post_photo(client)
    error(response,503,'PHOTO_STORAGE_NOT_CONFIGURED')
    assert response.headers['x-memy-recovery']=='contact-operator'
    assert db.call(op='stats')['result']['actions']==0 and store.uploads==0


def test_uncertain_upload_recovers_same_bytes_without_reupload(media):
    client,store,db,_=media;store.upload_failure='after';key=uuid4()
    response=post_photo(client,key=key);error(response,503,'M2_ACTION_UNCERTAIN')
    assert response.headers['x-memy-recovery']=='check-saved'
    error(post_photo(client,key=key),409,'M2_ACTION_IN_PROGRESS')
    assert store.uploads==1
    action=client.get(f'/api/v2/actions/by-key/photo_upload/{key}').json();assert action['status']=='uncertain'
    result=client.post(f'/api/v2/actions/by-key/photo_upload/{key}/reconcile')
    assert result.status_code==200,result.text
    assert result.json()['status']=='completed' and store.uploads==1
    p=result.json()['result'];assert client.get(f"/api/v2/photos/{p['photo_id']}/content").status_code==200
    assert db.call(op='stats')['result']['photos']==1


def test_unknown_absent_upload_is_not_declared_free_or_retried(media):
    client,store,db,_=media;store.upload_failure='before';key=uuid4()
    error(post_photo(client,key=key),503,'M2_ACTION_UNCERTAIN')
    error(client.post(f'/api/v2/actions/by-key/photo_upload/{key}/reconcile'),503,'M2_ACTION_UNCERTAIN')
    assert store.uploads==1 and db.call(op='stats')['result']['photos']==1


def test_saved_completion_survives_lost_rpc_response(media):
    client,store,db,_=media;store.rpc_failure='m2_finish_photo_action';key=uuid4()
    error(post_photo(client,key=key),503,'M2_ACTION_UNCERTAIN')
    assert client.get(f'/api/v2/actions/by-key/photo_upload/{key}').json()['status']=='completed'
    assert post_photo(client,key=key).status_code==200 and store.uploads==1
    assert db.call(op='stats')['result']['photos']==1


def test_definite_storage_rejection_closes_only_the_pending_upload(media):
    client,store,db,_=media;store.upload_failure='rejected';key=uuid4()
    error(post_photo(client,key=key),503,'PHOTO_STORAGE_UNAVAILABLE')
    stats=db.call(op='stats')['result'];assert stats['photos']==0 and stats['actions']==1 and stats['cleanup']==1
    assert client.get(f'/api/v2/actions/by-key/photo_upload/{key}').json()['status']=='failed'


def test_delete_timeout_can_be_explicitly_reconciled(media):
    client,store,_,_=media;p=post_photo(client).json();key=uuid4();store.delete_failure='after'
    response=client.delete(f"/api/v2/photos/{p['photo_id']}",params={'expected_version':1},headers={'Idempotency-Key':str(key)})
    error(response,503,'M2_ACTION_UNCERTAIN');store.delete_failure=None
    recovered=client.post(f'/api/v2/actions/by-key/photo_delete/{key}/reconcile')
    assert recovered.status_code==200 and recovered.json()['status']=='completed',recovered.text
    assert store.deletes==2 and not store.objects


def test_same_action_key_rejects_a_changed_caption(media):
    client,store,_,_=media;key=uuid4();assert post_photo(client,key=key).status_code==201
    error(post_photo(client,key=key,caption='Different'),409,'M2_ACTION_CONFLICT');assert store.uploads==1


def test_photo_pagination_is_project_scoped_and_stable(media):
    client,_,_,_=media
    ids=[post_photo(client).json()['photo_id'] for _ in range(3)]
    first=client.get(f'/api/v2/story-projects/{PA}/photos',params={'limit':2}).json()
    assert len(first['items'])==2 and first['next_cursor']
    second=client.get(f'/api/v2/story-projects/{PA}/photos',params={'limit':2,'cursor':first['next_cursor']}).json()
    assert {p['photo_id'] for p in first['items']+second['items']}==set(ids)
    assert second['next_cursor'] is None
    error(client.get(f'/api/v2/story-projects/{PA}/passages',params={'cursor':first['next_cursor']}),422,'M2_CURSOR_INVALID')
    error(client.get(f'/api/v2/story-projects/{PA}/photos',params={'cursor':'wrong'}),422,'M2_CURSOR_INVALID')


@pytest.mark.parametrize('language,owner,project,session,text,excerpt',[
    ('en',A,PA,SA,'We sailed 🛶 to Bristol. We baked bread on Sunday.','We baked bread on Sunday.'),
    ('sv',B,PB,SB,'Vi reste 🛶 till Malmö. Vi åt blåbär vid sjön.','Vi åt blåbär vid sjön.')])
def test_selected_passage_uses_real_sql_and_reuses_review_state(media,language,owner,project,session,text,excerpt):
    client,_,db,_=media;client.headers['Authorization']='Bearer synthetic-m2-'+('a' if owner==A else 'b')
    original=db.call(op='source',language=language,text=text)['result']
    start=text.index(excerpt);key=uuid4();body={'source_message_id':original['id'],
        'source_sha256':hashlib.sha256(text.encode()).hexdigest(),'start_codepoint':start,
        'end_codepoint':start+len(excerpt),'excerpt':excerpt}
    path=f'/api/v2/story-sessions/{session}/passages';headers={'Idempotency-Key':str(key)}
    first=client.post(path,json=body,headers=headers);assert first.status_code==201,first.text
    p=first.json();assert p['excerpt']==excerpt and p['status']=='confirmed'
    assert client.post(path,json=body,headers=headers).status_code==200
    assert db.call(op='stats')['result']['memories']==1
    changed=db.call(op='review',owner=owner,id=p['memory_id'],version=p['version'],status='confirmed',correction='An explicit correction')['result']
    db.call(op='review',owner=owner,id=p['memory_id'],version=changed['version'],status='rejected')
    replay=client.post(path,json=body,headers=headers);assert replay.json()['status']=='rejected'
    error(client.post(path,json=body,headers={'Idempotency-Key':str(uuid4())}),409,'PASSAGE_REVIEW_CONFLICT')
    listed=client.get(f'/api/v2/story-projects/{project}/passages').json();assert listed['items'][0]['status']=='rejected'
    assert listed['items'][0]['excerpt']==excerpt
    client.headers['Authorization']='Bearer synthetic-m2-'+('b' if owner==A else 'a')
    error(client.post(path,json=body,headers={'Idempotency-Key':str(uuid4())}),404,'SESSION_NOT_FOUND')


def test_bad_passage_source_hash_range_extra_owner_and_duplicate_key_are_safe(media):
    client,_,db,_=media;text='I remember Malmö.';source=db.call(op='source',language='en',text=text)['result']
    body={'source_message_id':source['id'],'source_sha256':'b'*64,'start_codepoint':0,'end_codepoint':len(text),'excerpt':text}
    path=f'/api/v2/story-sessions/{SA}/passages'
    error(client.post(path,json=body,headers={'Idempotency-Key':str(uuid4())}),409,'PASSAGE_SOURCE_CHANGED')
    for bad in [{**body,'owner_id':B},{**body,'start_codepoint':True},{**body,'end_codepoint':1},{**body,'excerpt':'\x00'}]:
        error(client.post(path,json=bad,headers={'Idempotency-Key':str(uuid4())}),422,'VALIDATION_ERROR')
    assert db.call(op='stats')['result']['actions']==0


def test_photo_corruption_is_not_served_as_valid_saved_content(media):
    client,store,_,_=media;p=post_photo(client).json()
    name=next(iter(store.objects));store.objects[name]=b'PRIVATE CORRUPT BYTES'
    response=client.get(f"/api/v2/photos/{p['photo_id']}/content")
    error(response,503,'PHOTO_CONTENT_UNAVAILABLE');assert 'PRIVATE CORRUPT' not in response.text


def test_disabled_flag_and_auth_apply_to_every_new_route(media):
    client,_,db,app=media
    client.headers.pop('authorization')
    for method,path in [('get',f'/api/v2/story-projects/{PA}/photos'),('post',f'/api/v2/story-projects/{PA}/photos'),
        ('get',f'/api/v2/story-projects/{PA}/passages'),('post',f'/api/v2/story-sessions/{SA}/passages'),
        ('get',f'/api/v2/actions/by-key/photo_upload/{uuid4()}'),
        ('post',f'/api/v2/actions/by-key/photo_upload/{uuid4()}/reconcile'),
        ('get',f'/api/v2/photos/{uuid4()}/content'),('patch',f'/api/v2/photos/{uuid4()}'),
        ('delete',f'/api/v2/photos/{uuid4()}')]:
        result=getattr(client,method)(path);assert result.status_code==401,result.text
    client.headers['Authorization']='Bearer synthetic-m2-a';app.state.settings.m2_media_enabled=False
    error(post_photo(client),503,'M2_MEDIA_DISABLED')
    assert db.call(op='stats')['result']['actions']==0


def test_upload_over_256k_uses_photo_bounds_and_invalid_form_never_claims(media):
    client,store,db,_=media
    raw=image();raw+=b'padding'*50000 # Original is large; stored output is a clean JPEG.
    response=post_photo(client,data=raw);assert response.status_code==201,response.text
    for fields in [ [('file',('a.png',image(),'image/png')),('file',('b.png',image(),'image/png'))],
        [('wrong',('a.png',image(),'image/png'))] ]:
        error(client.post(f'/api/v2/story-projects/{PA}/photos',files=fields,headers={'Idempotency-Key':str(uuid4())}),422,'PHOTO_INVALID')
    assert store.uploads==1 and db.call(op='stats')['result']['actions']==1


def test_explicit_photo_concurrency_bound_does_not_pause_talk(media):
    client,_,_,app=media
    app.state.m2_photo_slots=asyncio.Semaphore(0)
    response=post_photo(client);error(response,429,'PHOTO_BUSY')
    assert response.headers['retry-after']=='1' and response.headers['x-memy-recovery']=='wait'
    assert not app.state.real_ai_slots.locked()


@pytest.mark.parametrize('header',['bad','-1','\u00b2'])
def test_bad_photo_content_length_does_not_create_an_action(media,header):
    client,_,db,_=media
    response=client.post(f'/api/v2/story-projects/{PA}/photos',headers=[
        (b'Idempotency-Key',str(uuid4()).encode()),(b'Content-Length',header.encode('latin-1')),
        (b'Content-Type',b'multipart/form-data; boundary=x')],content=b'')
    error(response,422,'PHOTO_INVALID')
    assert db.call(op='stats')['result']['actions']==0


def test_decoder_joins_its_worker_even_after_repeated_cancellation(monkeypatch):
    from app.services.photo_upload import prepare_without_abandoning
    started=threading.Event();finish=threading.Event();ended=threading.Event()
    def blocked(_):started.set();finish.wait(5);ended.set();return object()
    monkeypatch.setattr('app.services.photo_upload.prepare_photo',blocked)
    async def scenario():
        worker=asyncio.create_task(prepare_without_abandoning(b'fixture'))
        await asyncio.to_thread(started.wait,5)
        worker.cancel();await asyncio.sleep(0);worker.cancel();await asyncio.sleep(0)
        assert not worker.done()
        finish.set()
        with pytest.raises(asyncio.CancelledError):await worker
        assert ended.is_set()
    asyncio.run(scenario())


@pytest.mark.parametrize('change',['owner','path','project','status','hash'])
def test_unsafe_claim_metadata_never_reaches_storage_upload(media,change):
    client,store,_,_=media
    def tamper(name,row):
        if name=='m2_prepare_photo_action':
            row['photo'][{'owner':'owner_id','path':'object_name','project':'project_id','status':'status','hash':'content_sha256'}[change]]={
                'owner':B,'path':'../../private/photo.jpg','project':PB,'status':'ready','hash':'b'*64}[change]
        return row
    store.rpc_tamper=tamper
    response=post_photo(client);error(response,503,'M2_ACTION_UNCERTAIN')
    assert response.headers['x-memy-recovery']=='check-saved' and store.uploads==0


def test_passage_save_requires_no_privileged_server_key(media):
    client,_,db,app=media;app.state.settings.supabase_secret_key=None
    text='Jag minns äppelträdet.';original=db.call(op='source',language='en',text=text)['result']
    response=client.post(f'/api/v2/story-sessions/{SA}/passages',headers={'Idempotency-Key':str(uuid4())},
        json={'source_message_id':original['id'],'source_sha256':hashlib.sha256(text.encode()).hexdigest(),
              'start_codepoint':0,'end_codepoint':len(text),'excerpt':text})
    assert response.status_code==201,response.text
    error(post_photo(client),503,'M2_NOT_CONFIGURED')
