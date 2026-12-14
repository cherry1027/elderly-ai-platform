import { apiBackoff, parseRetryAdvice } from '../src/api/backoff';
import { createPassageFixture } from '../src/passages/fixture';
import { createPhotoClient, type Photo } from '../src/photos/client';
import { PhotoController } from '../src/photos/controller';
const scope=createPassageFixture().scope;
const key='20000000-0000-4000-8000-000000000001';
const photo:Photo={photo_id:key,project_id:scope.projectId,caption:'Saved',content_type:'image/jpeg',byte_size:4,width:1,height:1,status:'ready',include_in_pdf:true,version:2,created_at:'2026-12-07T00:00:00Z'};
const json=(v:unknown,status=200,headers?:HeadersInit)=>new Response(JSON.stringify(v),{status,headers});
const page=(items=[photo])=>json({items,next_cursor:null});
const action=(status:string,extra={})=>({action_id:key,project_id:scope.projectId,kind:'photo_delete',status,result:null,error_code:status==='failed'?'PHOTO_STORAGE_ERROR':null,...extra});
beforeEach(()=>apiBackoff.clear());
afterEach(()=>jest.restoreAllMocks());

it('retries a proven unsent upload explicitly once with its frozen identity after admission clears',async()=>{
  let now=Date.now();jest.spyOn(Date,'now').mockImplementation(()=>now);
  apiBackoff.activate('fictional-owner');apiBackoff.capture().record(scope.baseUrl,parseRetryAdvice(503,'API_BUSY','1',now)!);
  const token=jest.fn(scope.getAccessToken),request=jest.fn(async(_u:RequestInfo|URL,init?:RequestInit)=>init?.method==='POST'?json(photo):page());
  const uuid=jest.fn(()=>key),c=new PhotoController(createPhotoClient({mode:'offline-fixture',request}),{...scope,getAccessToken:token},uuid);
  const blob=new Blob(['original'],{type:'image/png'});
  await c.write('photo_upload','Original 🚣',true,undefined,blob);
  const intent=c.getSnapshot().intention;
  expect(c.getSnapshot().outcome).toBe('unsent');expect(token).not.toHaveBeenCalled();expect(request).not.toHaveBeenCalled();
  await c.retry();expect(request).not.toHaveBeenCalled();now+=1001;
  expect(request).not.toHaveBeenCalled(); // Passage of time never dispatches.
  await Promise.all([c.retry(),c.retry()]);
  expect(request.mock.calls.filter(([,i])=>i?.method==='POST')).toHaveLength(1);
  const init=request.mock.calls[0][1]!,form=init.body as FormData;
  expect(new Headers(init.headers).get('Idempotency-Key')).toBe(key);
  expect(form.get('caption')).toBe('Original 🚣');expect(form.get('include_in_pdf')).toBe('true');
  expect(await (form.get('file') as Blob).text()).toBe('original');
  expect(c.getSnapshot().intention).toBe(intent);expect(intent?.file).toBe(blob);expect(uuid).toHaveBeenCalledTimes(1);
});
it.each([['1',1000],['999999999999',86400000],['bad',1000],[null,1000]] as const)('honors exact upload PHOTO_BUSY with bounded advice %s',async(header,delay)=>{
  let now=Date.now();jest.spyOn(Date,'now').mockImplementation(()=>now);let writes=0;
  const request=jest.fn(async(_u:RequestInfo|URL,i?:RequestInit)=>{
    if(i?.method==='POST'&&++writes===1)return json({error:{code:'PHOTO_BUSY'}},429,header===null?{}:{'Retry-After':header});
    return i?.method==='POST'?json(photo):page();
  });
  const c=new PhotoController(createPhotoClient({mode:'offline-fixture',request}),scope,()=>key);
  await c.write('photo_upload','keep',true,undefined,new Blob(['x'],{type:'image/jpeg'}));
  expect(c.getSnapshot().outcome).toBe('unsent');expect(c.getSnapshot().retryAt).toBe(now+delay);
  await c.retry();expect(writes).toBe(1);now+=delay;await Promise.all([c.retry(),c.retry()]);expect(writes).toBe(2);
});
it.each([[503,'PHOTO_BUSY'],[429,'UNKNOWN'],[429,'RATE_LIMITED']])('does not infer upload retry from arbitrary response %s %s',async(status,code)=>{
  const request=jest.fn(async()=>json({error:{code}},Number(status),{'Retry-After':'1'}));
  const c=new PhotoController(createPhotoClient({mode:'offline-fixture',request}),scope,()=>key);
  await c.write('photo_upload','keep',true,undefined,new Blob(['x'],{type:'image/png'}));await c.retry();
  expect(c.getSnapshot().outcome).toBe('unresolved');expect(request).toHaveBeenCalledTimes(1);
});
it('keeps a timeout followed by action 404 locked with the original upload',async()=>{
  const request=jest.fn(async(u:RequestInfo|URL)=>String(u).includes('actions/')?json({error:{code:'RESOURCE_NOT_FOUND'}},404):new Promise<Response>(()=>{}));
  const c=new PhotoController(createPhotoClient({mode:'offline-fixture',request}),{...scope,timeoutMs:5},()=>key);
  await c.write('photo_upload','keep',false,undefined,new Blob(['x'],{type:'image/png'}));const intent=c.getSnapshot().intention;
  await c.check();await c.retry();expect(c.getSnapshot().intention).toBe(intent);expect(c.getSnapshot().outcome).toBe('unresolved');expect(request).toHaveBeenCalledTimes(2);
});
it('requires explicit acknowledgement and fresh restored version after verified failed deletion',async()=>{
  let deletes=0;const restored={...photo,version:4};
  const request=jest.fn(async(u:RequestInfo|URL,i?:RequestInit)=>{
    if(i?.method==='DELETE'){deletes++;throw new Error('lost response');}
    return String(u).includes('actions/')?json(action('failed')):page([restored]);
  });
  let serial=1;const c=new PhotoController(createPhotoClient({mode:'offline-fixture',request}),scope,()=>key.slice(0,-1)+serial++);
  await c.write('photo_delete','',false,photo);await c.check();expect(c.getSnapshot().feedback).toBe('terminal');
  await c.write('photo_delete','',false,photo);expect(deletes).toBe(1);
  const refreshed=await c.acknowledgeFailure();expect(refreshed).toEqual({ok:true,photo:restored});expect(deletes).toBe(1);
  await c.write('photo_delete','',false,restored);expect(deletes).toBe(2);
  expect(String(request.mock.calls.at(-1)![0])).toContain('expected_version=4');
  expect(new Headers(request.mock.calls.at(-1)![1]?.headers).get('Idempotency-Key')).not.toBe(key);
});
it.each([action('uncertain'),action('in_progress'),action('failed',{kind:'photo_update'}),action('failed',{project_id:key}),action('failed',{error_code:null}),action('failed',{result:{}})])('does not unlock an unverified terminal result %p',async(result)=>{
  const request=jest.fn(async(u:RequestInfo|URL)=>String(u).includes('actions/')?json(result):Promise.reject(new Error()));
  const c=new PhotoController(createPhotoClient({mode:'offline-fixture',request}),scope,()=>key);
  await c.write('photo_delete','',false,photo);await c.check();expect(await c.acknowledgeFailure()).toEqual({ok:false});
  expect(c.getSnapshot().intention).not.toBeNull();await c.retry();expect(request).toHaveBeenCalledTimes(2);
});
it('returns a failed conflict refresh outcome and keeps proposal/version through interruption',async()=>{
  let resolve!:(r:Response)=>void;
  const request=jest.fn(async(_u:RequestInfo|URL,i?:RequestInit)=>i?.method==='PATCH'?json({error:{code:'M2_VERSION_CONFLICT'}},409):new Promise<Response>(r=>{resolve=r;}));
  const c=new PhotoController(createPhotoClient({mode:'offline-fixture',request}),scope,()=>key);
  await c.write('photo_update','My proposed caption',false,photo);const intent=c.getSnapshot().intention;
  const refreshing=c.reviewConflict();await Promise.resolve();await Promise.resolve();c.interrupt();resolve(page([{...photo,version:5}]));
  expect(await refreshing).toEqual({ok:false});expect(c.getSnapshot().intention).toBe(intent);expect(intent?.caption).toBe('My proposed caption');
});
