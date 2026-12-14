"""Local M2 candidate: private photos and immutable selected source passages."""
import asyncio
from datetime import datetime
import hashlib
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter,Depends,Header,Query,Request,Response

from app.api.dependencies import get_current_user
from app.core.errors import APIError
from app.schemas.errors import ErrorResponse
from app.schemas.m2_media import Action,ActionKind,Photo,PhotoPatch,PhotoPage,Passage,PassageCreate,PassagePage,DeletedPhoto
from app.services.auth import AuthenticatedUser
from app.services.m2_resources import M2Gateway,decode_cursor,cursor_for,fingerprint,unavailable
from app.services.photo_storage import PhotoStorage,StorageWriteError
from app.services.photo_upload import read_photo,prepare_without_abandoning

router=APIRouter(prefix='/api/v2',tags=['M2 media and selected passages'],responses={
    status:{'model':ErrorResponse} for status in (401,403,404,408,409,413,415,422,429,503)})
UPLOAD_SCHEMA={'requestBody':{'required':True,'content':{'multipart/form-data':{'schema':{
    'type':'object','required':['file'],'additionalProperties':False,'properties':{
        'file':{'type':'string','format':'binary','description':'Still JPEG/PNG; at most 10 MiB and 24 megapixels.'},
        'caption':{'type':'string','maxLength':500,'default':''},
        'include_in_pdf':{'type':'string','enum':['true','false'],'default':'true',
                          'description':'Offer this ready photo for an explicit M2 photo PDF selection.'}
    }}}}}}


def get_m2_gateway(request:Request,user:Annotated[AuthenticatedUser,Depends(get_current_user)]):
    if not request.app.state.settings.m2_media_enabled:
        raise APIError(503,'M2_MEDIA_DISABLED','Photos and selected passages are not enabled.')
    return M2Gateway(request.app.state.settings,request.app.state.http_client,user)


Gateway=Annotated[M2Gateway,Depends(get_m2_gateway)]


def action_key(request:Request,value:Annotated[UUID,Header(alias='Idempotency-Key')]):
    if len(request.headers.getlist('idempotency-key'))!=1:
        raise APIError(422,'VALIDATION_ERROR','Use one action key.')
    return value


Key=Annotated[UUID,Depends(action_key)]


def storage_for(request):
    return PhotoStorage(request.app.state.settings,request.app.state.http_client)


def pending():
    return APIError(409,'M2_ACTION_IN_PROGRESS','Check the saved action before trying again.')


def uncertain():
    return APIError(503,'M2_ACTION_UNCERTAIN','The photo or passage may already be saved. Check the saved result first.')


def unpack_claim(gateway,row,kind,*,photo_id=None,project_id=None):
    try:
        action=gateway.public_action({key:row[key] for key in ('action_id','project_id','kind','status','result','error_code')},kind)
        if type(row['replayed']) is not bool:raise ValueError
        if project_id is not None and action.project_id!=project_id:raise ValueError
        if action.status=='completed':
            if photo_id is not None and UUID(action.result['photo_id'])!=photo_id:raise ValueError
            return action,None,None,row['replayed']
        if action.status not in {'in_progress','uncertain'}:
            raise APIError(409,'M2_ACTION_FAILED','This earlier attempt did not complete. Check its result before starting a new action.')
        token=UUID(row['claim_token'])
        photo=gateway.photo_record(row['photo'],photo_id=photo_id,project_id=action.project_id)
        if kind=='photo_upload' and (photo.status!='pending' or photo.photo_id!=action.action_id):raise ValueError
        if kind=='photo_delete' and photo.status!='deleting':raise ValueError
        return action,photo,token,row['replayed']
    except APIError as error:
        if error.status_code>=500:raise uncertain() from None
        raise
    except (KeyError,ValueError,TypeError):raise uncertain() from None


async def prepare_action(gateway,kind,key,values,*,project=None,photo=None,version=None,payload=None):
    try:
        return await gateway.m2_rpc('m2_prepare_photo_action',{'p_owner':str(gateway.user.id),
            'p_project':str(project) if project else None,'p_kind':kind,'p_key':str(key),
            'p_hash':fingerprint({'kind':kind,**values}),'p_photo':str(photo) if photo else None,
            'p_expected_version':version,'p_payload':payload or {}},service=True)
    except APIError as error:
        if error.status_code>=500 and error.code!='M2_NOT_CONFIGURED':raise uncertain() from None
        raise


async def finish(gateway,action,token,*,sha=None):
    row=await gateway.m2_rpc('m2_finish_photo_action',{'p_owner':str(gateway.user.id),
        'p_action':str(action.action_id),'p_token':str(token),'p_sha256':sha},service=True)
    return gateway.public_action(row,action.kind,action_id=action.action_id)


async def record_failure(gateway,action,token,is_uncertain):
    async def persist():
        try:
            await gateway.m2_rpc('m2_fail_photo_action',{'p_owner':str(gateway.user.id),
                'p_action':str(action.action_id),'p_token':str(token),'p_uncertain':is_uncertain},service=True)
        except Exception:pass # Existing claim remains non-reclaimable.
    task=asyncio.create_task(persist())
    while not task.done():
        try:await asyncio.shield(task)
        except asyncio.CancelledError:continue
    task.result()


@router.post('/story-projects/{project_id}/photos',response_model=Photo,status_code=201,openapi_extra=UPLOAD_SCHEMA,
             responses={200:{'model':Photo,'description':'Previously completed idempotent upload.'}})
async def upload_photo(project_id:UUID,request:Request,response:Response,gateway:Gateway,key:Key):
    await gateway.get_project(project_id) # Authorize before consuming file bytes.
    slots=request.app.state.m2_photo_slots
    if slots.locked():raise APIError(429,'PHOTO_BUSY','Photo processing is busy. Please wait.')
    async with slots:
        raw,caption,include=await read_photo(request)
        prepared=await prepare_without_abandoning(raw)
        del raw
        store=storage_for(request)
        await store.check_private_bucket()
        payload={'caption':caption,'include_in_pdf':include,'width':prepared.width,'height':prepared.height,
            'byte_size':len(prepared.data),'content_sha256':prepared.sha256}
        claim=await prepare_action(gateway,'photo_upload',key,{'project_id':str(project_id),
            'original_sha256':prepared.original_sha256,'caption':caption,'include_in_pdf':include},project=project_id,payload=payload)
        action,photo,token,replayed=unpack_claim(gateway,claim,'photo_upload',project_id=project_id)
        if action.status=='completed':
            response.status_code=200
            return action.result
        if replayed:raise pending() # A replay is a read/reconciliation, never another upload.
        if (photo.content_sha256!=prepared.sha256 or photo.byte_size!=len(prepared.data)
            or photo.width!=prepared.width or photo.height!=prepared.height
            or photo.caption!=caption or photo.include_in_pdf!=include):raise uncertain()
        dispatched=False
        try:
            dispatched=True
            await store.put(photo.object_name,prepared.data)
            result=await finish(gateway,action,token,sha=prepared.sha256)
            return result.result
        except BaseException as error:
            definite=isinstance(error,StorageWriteError) and not error.uncertain
            await record_failure(gateway,action,token,dispatched and not definite)
            if isinstance(error,asyncio.CancelledError):raise
            if definite:raise error
            raise uncertain() from None


async def list_page(gateway,project_id,kind,limit,cursor):
    stamp,after_id=decode_cursor(cursor,project_id,kind)
    row=await gateway.m2_rpc('m2_list_'+kind,{'p_project':str(project_id),'p_limit':limit,
        'p_after_time':stamp,'p_after_id':after_id})
    model=Photo if kind=='photos' else Passage
    id_field='photo_id' if kind=='photos' else 'passage_id'
    try:
        if set(row)!={'items'} or not isinstance(row['items'],list) or len(row['items'])>limit+1:raise ValueError
        items=[model.model_validate(item) for item in row['items']]
        if any(item.project_id!=project_id for item in items):raise ValueError
        order=[(item.created_at,str(getattr(item,id_field))) for item in items]
        if order!=sorted(set(order)):raise ValueError
        if stamp is not None and any(value<=(datetime.fromisoformat(stamp),after_id) for value in order):raise ValueError
        public=[item.model_dump(mode='json') for item in items[:limit]]
        return {'items':public,'next_cursor':cursor_for(project_id,kind,public[-1]) if len(items)>limit else None}
    except (ValueError,KeyError,TypeError):raise unavailable() from None


@router.get('/story-projects/{project_id}/photos',response_model=PhotoPage)
async def photos(project_id:UUID,gateway:Gateway,limit:Annotated[int,Query(ge=1,le=50)]=20,
                 cursor:Annotated[str|None,Query(max_length=1024)]=None):
    return await list_page(gateway,project_id,'photos',limit,cursor)


@router.get('/photos/{photo_id}/content',response_class=Response,
            responses={200:{'content':{'image/jpeg':{'schema':{'type':'string','format':'binary'}}}}})
async def photo_content(photo_id:UUID,request:Request,gateway:Gateway):
    row=await gateway.m2_rpc('m2_get_photo_record',{'p_owner':str(gateway.user.id),'p_photo':str(photo_id)},service=True)
    photo=gateway.photo_record(row,photo_id=photo_id)
    if photo.status!='ready':raise unavailable()
    store=storage_for(request)
    await store.check_private_bucket()
    data=await store.read(photo.object_name)
    if data is None or len(data)!=photo.byte_size or hashlib.sha256(data).hexdigest()!=photo.content_sha256:
        raise APIError(503,'PHOTO_CONTENT_UNAVAILABLE','This saved photo needs recovery before it can be opened.')
    return Response(data,media_type='image/jpeg',headers={'Cache-Control':'private, no-store',
        'Content-Disposition':'inline; filename="photo.jpg"'})


@router.patch('/photos/{photo_id}',response_model=Photo)
async def patch_photo(photo_id:UUID,body:PhotoPatch,gateway:Gateway,key:Key):
    payload=body.model_dump(exclude_unset=True,exclude={'expected_version'})
    claim=await prepare_action(gateway,'photo_update',key,{'photo_id':str(photo_id),**body.model_dump(exclude_unset=True)},
        photo=photo_id,version=body.expected_version,payload=payload)
    action,_,_,_=unpack_claim(gateway,claim,'photo_update',photo_id=photo_id)
    if action.status!='completed':raise pending()
    return action.result


@router.delete('/photos/{photo_id}',response_model=DeletedPhoto)
async def delete_photo(photo_id:UUID,request:Request,gateway:Gateway,key:Key,
                       expected_version:Annotated[int,Query(ge=1)]):
    claim=await prepare_action(gateway,'photo_delete',key,{'photo_id':str(photo_id),'expected_version':expected_version},
        photo=photo_id,version=expected_version)
    action,photo,token,replayed=unpack_claim(gateway,claim,'photo_delete',photo_id=photo_id)
    if action.status=='completed':return action.result
    if replayed:raise pending()
    dispatched=False
    try:
        store=storage_for(request)
        await store.check_private_bucket()
        dispatched=True
        await store.remove(photo.object_name)
        return (await finish(gateway,action,token)).result
    except BaseException as error:
        definite=not dispatched or (isinstance(error,StorageWriteError) and not error.uncertain)
        await record_failure(gateway,action,token,not definite)
        if isinstance(error,asyncio.CancelledError):raise
        if definite and isinstance(error,APIError):raise error
        raise uncertain() from None


@router.post('/story-sessions/{session_id}/passages',response_model=Passage,status_code=201,
             responses={200:{'model':Passage,'description':'Previously saved passage with its current memory review state.'}})
async def save_passage(session_id:UUID,body:PassageCreate,response:Response,gateway:Gateway,key:Key):
    session=await gateway.get_owned_session(session_id)
    try:
        row=await gateway.m2_rpc('m2_save_passage',{'p_session':str(session_id),'p_key':str(key),
            'p_source':str(body.source_message_id),'p_sha256':body.source_sha256,'p_start':body.start_codepoint,
            'p_end':body.end_codepoint,'p_excerpt':body.excerpt})
        result=Passage.model_validate(row['passage'])
        if (type(row['replayed']) is not bool or result.session_id!=session_id
            or str(result.project_id)!=session['project_id'] or result.source_message_id!=body.source_message_id
            or result.source_sha256!=body.source_sha256 or result.start_codepoint!=body.start_codepoint
            or result.end_codepoint!=body.end_codepoint or result.excerpt!=body.excerpt):raise ValueError
        if row['replayed']:response.status_code=200
        return result
    except APIError as error:
        if error.status_code>=500:raise uncertain() from None
        raise
    except (ValueError,KeyError,TypeError):raise uncertain() from None


@router.get('/story-projects/{project_id}/passages',response_model=PassagePage)
async def passages(project_id:UUID,gateway:Gateway,limit:Annotated[int,Query(ge=1,le=50)]=20,
                   cursor:Annotated[str|None,Query(max_length=1024)]=None):
    return await list_page(gateway,project_id,'passages',limit,cursor)


@router.get('/actions/by-key/{kind}/{key}',response_model=Action)
async def action_result(kind:ActionKind,key:UUID,gateway:Gateway):
    return gateway.public_action(await gateway.m2_rpc('m2_get_action',{'p_kind':kind,'p_key':str(key)}),kind)


@router.post('/actions/by-key/{kind}/{key}/reconcile',response_model=Action)
async def reconcile_action(kind:ActionKind,key:UUID,request:Request,gateway:Gateway):
    if kind in {'passage_save','photo_update'}:
        return gateway.public_action(await gateway.m2_rpc('m2_get_action',{'p_kind':kind,'p_key':str(key)}),kind)
    row=await gateway.m2_rpc('m2_get_photo_action',{'p_owner':str(gateway.user.id),'p_kind':kind,
        'p_key':str(key),'p_reconcile':True},service=True)
    action,photo,token,_=unpack_claim(gateway,row,kind)
    if action.status=='completed':return action
    if action.status!='uncertain':raise pending()
    try:
        store=storage_for(request)
        await store.check_private_bucket()
        if kind=='photo_upload':
            data=await store.read(photo.object_name)
            if data is None:raise uncertain() # Absence cannot prove that a timed-out write will never arrive.
            if len(data)!=photo.byte_size or hashlib.sha256(data).hexdigest()!=photo.content_sha256:raise uncertain()
            return await finish(gateway,action,token,sha=photo.content_sha256)
        # Explicit, idempotent delete reconciliation touches only the same owned
        # object. It never creates a new action, upload or paid-provider retry.
        await store.remove(photo.object_name)
        return await finish(gateway,action,token)
    except APIError as error:
        if error.status_code>=500 and error.code not in {'M2_NOT_CONFIGURED','PHOTO_STORAGE_NOT_CONFIGURED'}:
            raise uncertain() from None
        raise
