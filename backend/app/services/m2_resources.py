"""Narrow M2 RPC transport, owner binding and public result validation."""
import asyncio
import base64
from datetime import datetime,timezone
import hashlib
import json
from uuid import UUID

import httpx

from app.core.errors import APIError,invalid_token
from app.schemas.m2_media import Photo,PhotoRecord,Passage,Action,DeletedPhoto
from app.services.openai_client import strict_object
from app.services.real_ai_resources import RealAIGateway

ERRORS={
 'M2001':(409,'M2_ACTION_CONFLICT','This action key was already used with different details.'),
 'M2002':(409,'M2_VERSION_CONFLICT','The saved photo changed. Reload before editing.'),
 'M2003':(409,'PHOTO_LIMIT_REACHED','This story can contain up to ten photos. Finish removing one first.'),
 'M2004':(409,'PASSAGE_SOURCE_CHANGED','The saved words do not match this selection. Reload them first.'),
 'M2005':(422,'PASSAGE_RANGE_INVALID','Select between 1 and 1000 characters from your saved words.'),
 'M2006':(409,'PASSAGE_REVIEW_CONFLICT','This passage was already changed or left out. Review it before selecting it again.'),
 'M2007':(409,'M2_ACTION_IN_PROGRESS','Check the saved action before trying again.'),
 'M2008':(409,'M2_EXPORT_SOURCE_CHANGED','The draft or selected photos changed. Reload before exporting.'),
 'M2009':(409,'M2_EXPORT_PHOTO_UNAVAILABLE','A selected photo is no longer available. Choose the current photos for a new export.'),
 'M2010':(409,'M2_EXPORT_REVIEW_CHANGED','Your reviewed memories changed. Update My Story before creating a new photo PDF.'),
 'P0002':(404,'RESOURCE_NOT_FOUND','The owned story, photo or saved passage was not found.'),
 '42501':(403,'ACCESS_DENIED','Access is denied.'),
 '22023':(422,'VALIDATION_ERROR','Request validation failed.'),
 '23505':(409,'M2_ACTION_CONFLICT','This action conflicts with an existing saved result.'),
}
RPCS=frozenset({'m2_prepare_photo_action','m2_finish_photo_action','m2_fail_photo_action',
    'm2_get_photo_record','m2_get_photo_action','m2_list_photos','m2_list_passages','m2_save_passage','m2_get_action',
    'm2_load_photo_pdf','m2_record_photo_pdf','m2_get_photo_pdf','m2_list_photo_pdfs'})


def unavailable():
    return APIError(503,'M2_DATA_UNAVAILABLE','The saved photo or passage is temporarily unavailable.')


def fingerprint(values):
    return hashlib.sha256(json.dumps(values,sort_keys=True,separators=(',',':'),ensure_ascii=False,allow_nan=False).encode()).hexdigest()


def cursor_for(project,kind,row):
    data={'project':str(project),'kind':kind,'created_at':row['created_at'],
          'id':row[{'photos':'photo_id','passages':'passage_id','photo-exports':'export_id'}[kind]]}
    return base64.urlsafe_b64encode(json.dumps(data,separators=(',',':')).encode()).rstrip(b'=').decode()


def decode_cursor(value,project,kind):
    if value is None:return None,None
    try:
        if len(value)>1024:raise ValueError
        raw=base64.b64decode(value+'='*(-len(value)%4),altchars=b'-_',validate=True)
        row=json.loads(raw,object_pairs_hook=strict_object)
        if set(row)!={'project','kind','created_at','id'} or row['project']!=str(project) or row['kind']!=kind:raise ValueError
        stamp=datetime.fromisoformat(row['created_at'])
        if stamp.tzinfo is None:raise ValueError
        return stamp.astimezone(timezone.utc).isoformat(),str(UUID(row['id']))
    except (ValueError,TypeError,KeyError,UnicodeError,RecursionError):
        raise APIError(422,'M2_CURSOR_INVALID','Reload this story before continuing the list.') from None


class M2Gateway(RealAIGateway):
    async def m2_rpc(self,name,payload,*,service=False):
        if name not in RPCS:raise unavailable()
        headers=self.headers
        if service:
            key=self.settings.supabase_secret_key
            secret=key.get_secret_value().strip() if key else ''
            if not (secret.startswith('sb_secret_') or secret.startswith('eyJ')):
                raise APIError(503,'M2_NOT_CONFIGURED','Private photo storage needs operator setup.')
            headers={'apikey':secret}
            if secret.startswith('eyJ'):headers['Authorization']='Bearer '+secret
        try:
            async with asyncio.timeout(self.settings.request_timeout_seconds):
                async with self.client.stream('POST',self.base_url+'/rest/v1/rpc/'+name,headers=headers,json=payload) as response:
                    data=bytearray()
                    async for chunk in response.aiter_bytes():
                        if len(data)+len(chunk)>262144:raise unavailable()
                        data.extend(chunk)
                    try:row=json.loads(data,object_pairs_hook=strict_object)
                    except (ValueError,UnicodeError,RecursionError):raise unavailable() from None
                    if not 200<=response.status_code<300:
                        if response.status_code==401 and not service:raise invalid_token()
                        code=row.get('code') if isinstance(row,dict) else None
                        if response.status_code==401 or code in ('PGRST202','42P01','42883'):
                            raise APIError(503,'M2_NOT_CONFIGURED','These new features need operator setup.')
                        if isinstance(code,str) and code in ERRORS:raise APIError(*ERRORS[code])
                        raise unavailable()
        except (httpx.HTTPError,TimeoutError):raise unavailable() from None
        if not isinstance(row,dict):raise unavailable()
        return row

    def photo_record(self,row,*,photo_id=None,project_id=None):
        try:
            photo=PhotoRecord.model_validate(row)
            expected=f'{self.user.id}/{photo.project_id}/{photo.photo_id}/photo.jpg'
            if photo.owner_id!=self.user.id or photo.object_name!=expected:raise ValueError
            if photo_id is not None and photo.photo_id!=photo_id:raise ValueError
            if project_id is not None and photo.project_id!=project_id:raise ValueError
            return photo
        except (ValueError,TypeError):raise unavailable() from None

    def public_action(self,row,kind,*,action_id=None):
        try:
            action=Action.model_validate(row)
            if action.kind!=kind or (action_id is not None and action.action_id!=action_id):raise ValueError
            if action.status=='completed':
                model=Passage if kind=='passage_save' else DeletedPhoto if kind=='photo_delete' else Photo
                result=model.model_validate(action.result)
                if kind!='photo_delete' and result.project_id!=action.project_id:raise ValueError
                action.result=result.model_dump(mode='json')
            elif action.result is not None:raise ValueError
            return action
        except (ValueError,TypeError):raise unavailable() from None
