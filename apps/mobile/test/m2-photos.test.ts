import { apiBackoff } from '../src/api/backoff';
import { createPassageFixture } from '../src/passages/fixture';
import { createPhotoClient, decodePhoto, validCaption, type Photo } from '../src/photos/client';
import { PhotoController } from '../src/photos/controller';
const key='20000000-0000-4000-8000-000000000001';
const scope=createPassageFixture().scope;
const photo: Photo={photo_id:key,project_id:scope.projectId,caption:'Åsa 🚣',content_type:'image/jpeg',byte_size:4,width:1,height:1,status:'ready',include_in_pdf:false,version:2,created_at:'2026-12-04T00:00:00Z'};
const json=(v:unknown,status=200)=>new Response(JSON.stringify(v),{status});
beforeEach(()=>apiBackoff.clear());
it('rejects every default-off operation before credentials/transport',async()=>{
  const token=jest.fn(),request=jest.fn(),s={...scope,getAccessToken:token,request},c=createPhotoClient();
  for(const action of [()=>c.list(s),()=>c.content(s,photo),()=>c.upload(s,key,new Blob(['x'],{type:'image/jpeg'}),'',false),()=>c.update(s,key,photo,'',false),()=>c.remove(s,key,photo),()=>c.check(s,'photo_upload',key)]) await expect(action()).rejects.toThrow();
  expect(token).not.toHaveBeenCalled();expect(request).not.toHaveBeenCalled();
});
it('counts captions by Unicode code points and rejects malformed text',()=>{
  expect(validCaption('🚣'.repeat(500))).toBe(true);expect(validCaption('🚣'.repeat(501))).toBe(false);
  expect(validCaption('\ud800')).toBe(false);expect(validCaption('\0')).toBe(false);
});
it.each([{width:2049},{byte_size:5242881},{project_id:key},{version:0},{content_type:'image/png'}])('rejects invalid metadata %p',change=>{
  expect(()=>decodePhoto({...photo,...change},scope)).toThrow();
});
it('sends captured expected_version and DELETE with authorization, never in URL',async()=>{
  const request=jest.fn(async()=>json({photo_id:key,deleted:true}));const c=createPhotoClient({mode:'offline-fixture',request});
  await c.remove(scope,key,photo);
  expect(request.mock.calls[0]).toEqual([expect.stringContaining('expected_version=2'),expect.objectContaining({method:'DELETE',headers:expect.objectContaining({'Idempotency-Key':key,Authorization:expect.any(String)})})]);
});
it('requires private JPEG bytes and preserves the image accept type',async()=>{
  const request=jest.fn(async()=>new Response(new Uint8Array([255,216,255,217]),{headers:{'Content-Type':'image/jpeg','Cache-Control':'private, no-store'}}));
  const c=createPhotoClient({mode:'offline-fixture',request});expect(await c.content(scope,photo)).toHaveLength(4);
  expect(request.mock.calls[0]).toEqual([expect.any(String),expect.objectContaining({headers:expect.objectContaining({Accept:'image/jpeg'})})]);
});
it('rejects oversized listing pages',async()=>{
  const c=createPhotoClient({mode:'offline-fixture',request:async()=>json({items:Array(6).fill(photo),next_cursor:null})});
  await expect(c.list(scope)).rejects.toThrow();
});
it('locks duplicate taps and keeps interrupted delete protected from resubmission',async()=>{
  let resolve!:(r:Response)=>void;const request=jest.fn(()=>new Promise<Response>(r=>{resolve=r;}));
  const c=new PhotoController(createPhotoClient({mode:'offline-fixture',request}),scope,()=>key);
  const pending=c.write('photo_delete','',false,photo);await Promise.resolve();await Promise.resolve();
  await c.write('photo_delete','',false,photo);expect(request).toHaveBeenCalledTimes(1);
  c.interrupt();expect(c.getSnapshot().feedback).toBe('uncertain');expect(c.getSnapshot().intention?.key).toBe(key);
  resolve(json({photo_id:key,deleted:true}));await pending;
  await c.write('photo_delete','',false,photo);expect(request).toHaveBeenCalledTimes(1);expect(c.getSnapshot().completed).toBe(false);
});
it('preserves completed status across backgrounding and reads fresh metadata after replay',async()=>{
  const current={...photo,caption:'Current',version:5};const request=jest.fn(async(url:RequestInfo|URL)=>String(url).includes('actions/by-key')?
    json({action_id:key,project_id:scope.projectId,kind:'photo_update',status:'completed',result:photo,error_code:null}):String(url).includes('?limit=')?json({items:[current],next_cursor:null}):json(photo));
  const c=new PhotoController(createPhotoClient({mode:'offline-fixture',request}),scope,()=>key);
  await c.write('photo_update','old',false,photo);c.interrupt();expect(c.getSnapshot().completed).toBe(true);expect(c.getSnapshot().feedback).toBe('saved');
  await c.check();expect(c.getSnapshot().items[0].caption).toBe('Current');
});
it('enforces parent blocking and invalidates late work on scope changes',async()=>{
  const request=jest.fn(async()=>json(photo));const c=new PhotoController(createPhotoClient({mode:'offline-fixture',request}),scope,()=>key);
  c.setBlocked(true);await c.write('photo_delete','',false,photo);expect(request).not.toHaveBeenCalled();
  c.updateScope({...scope,projectId:key});expect(c.getSnapshot().intention).toBeNull();expect(c.getSnapshot().items).toEqual([]);
});
it('keeps interrupted upload identity and never retries on a missing action',async()=>{
  const request=jest.fn(async(url:RequestInfo|URL)=>{
    if(String(url).includes('actions/')) return json({error:{code:'RESOURCE_NOT_FOUND'}},404);
    throw new Error('Unknown network outcome');
  });
  const c=new PhotoController(createPhotoClient({mode:'offline-fixture',request}),scope,()=>key);
  const file=new Blob(['x'],{type:'image/jpeg'});
  await c.write('photo_upload','original',true,undefined,file);
  const intention=c.getSnapshot().intention;await c.check();await c.write('photo_upload','changed',false,undefined,file);
  expect(c.getSnapshot().intention).toBe(intention);expect(c.getSnapshot().intention?.file).toBe(file);
  expect(request.mock.calls.filter(([url])=>!String(url).includes('actions/'))).toHaveLength(1);
});
it('removes cached image after confirmed delete even if listing fails',async()=>{
  let listed=false;
  const request=jest.fn(async(url:RequestInfo|URL)=>{
    if(String(url).includes('?limit=')){if(listed)throw new Error();listed=true;return json({items:[photo],next_cursor:null});}
    return json({photo_id:key,deleted:true});
  });
  const c=new PhotoController(createPhotoClient({mode:'offline-fixture',request}),scope,()=>key);
  await c.list();expect(c.getSnapshot().items).toHaveLength(1);await c.write('photo_delete','',false,photo);
  expect(c.getSnapshot().items).toEqual([]);expect(c.getSnapshot().completed).toBe(true);expect(c.getSnapshot().feedback).toBe('refresh');
});
it('requires explicit fresh-list review after version conflict',async()=>{
  const latest={...photo,version:4,caption:'Latest'};
  const request=jest.fn(async(url:RequestInfo|URL)=>String(url).includes('?limit=')?json({items:[latest],next_cursor:null}):json({error:{code:'M2_VERSION_CONFLICT'}},409));
  const c=new PhotoController(createPhotoClient({mode:'offline-fixture',request}),scope,()=>key);
  await c.write('photo_update','old',false,photo);expect(c.getSnapshot().feedback).toBe('conflict');
  await c.list();expect(c.getSnapshot().intention).not.toBeNull();
  await c.reviewConflict();expect(c.getSnapshot().intention).toBeNull();expect(c.getSnapshot().items[0]).toEqual(latest);
});
