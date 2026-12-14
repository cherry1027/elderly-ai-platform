import { createHash } from 'node:crypto';
import { digest } from 'expo-crypto';
import { createPassageClient } from '../src/passages/client';
import { preparePassage } from '../src/passages/selection';
import { reviewRealMemory } from '../src/real-ai/api';
import { samplePhotoPdf } from '../src/photo-exports/sample-pdf.web';
import { createPassageFixture } from '../src/passages/fixture';
import { createPhotoExportClient, decodePhotoExport, type PhotoExportInput, type ExportDraft } from '../src/photo-exports/client';
import { PhotoExportController } from '../src/photo-exports/controller';
import { createPhotoExportFixture } from '../src/photo-exports/fixture.web';
import { apiBackoff } from '../src/api/backoff';
import type { Photo } from '../src/photos/client';
jest.mock('expo-crypto',()=>({CryptoDigestAlgorithm:{SHA256:'SHA-256'},digestStringAsync:jest.fn(async(_a:string,s:string)=>jest.requireActual<typeof import('node:crypto')>('node:crypto').createHash('sha256').update(s).digest('hex')),digest:jest.fn(async(_a:string,b:ArrayBuffer)=>{
  const result=jest.requireActual<typeof import('node:crypto')>('node:crypto').createHash('sha256').update(new Uint8Array(b)).digest() as Buffer;
  return Uint8Array.from(result).buffer;
})}));
jest.mock('../src/photo-exports/sample-pdf.web',()=>({samplePhotoPdf:jest.fn(async()=>({bytes:new TextEncoder().encode('%PDF-1.4\nfictional test bytes only\n%%EOF\n'),pageCount:2}))}));
const scope=createPassageFixture().scope,key='20000000-0000-4000-8000-000000000001';
const photo:Photo={photo_id:key,project_id:scope.projectId,caption:'Åsa',content_type:'image/jpeg',byte_size:4,width:1,height:1,status:'ready',include_in_pdf:true,version:1,created_at:'2026-12-07T00:00:00Z'};
const json=(v:unknown,status=200)=>new Response(JSON.stringify(v),{status});
const input=(changes:Partial<PhotoExportInput>={}):PhotoExportInput=>({expected_revision:1,photos:[{photo_id:key,version:1}],include_title_page:true,include_page_numbers:true,...changes});
function setup(){
  const source=new Map([[key,{photo,blob:new Blob(['fictional'],{type:'image/jpeg'})}]]);
  const fixture=createPhotoExportFixture(scope.projectId,{readPhoto:id=>source.get(id)});
  const request=jest.fn(fixture.request),client=createPhotoExportClient({mode:'offline-fixture',request});
  return {source,fixture,request,client,draft:fixture.drafts()[0],controller:new PhotoExportController(client,scope)};
}
beforeEach(()=>apiBackoff.clear());
it('rejects disabled operations before credential or transport access',async()=>{
  const {draft}=setup(),request=jest.fn(),getAccessToken=jest.fn(),client=createPhotoExportClient(),s={...scope,request,getAccessToken};
  await expect(client.create(s,draft,input())).rejects.toThrow();await expect(client.list(s)).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();expect(getAccessToken).not.toHaveBeenCalled();
});
it('captures ordered photo versions/options and deduplicates the exact snapshot without an action key',async()=>{
  const f=setup();await Promise.all([f.controller.create(f.draft,input()),f.controller.create(f.draft,input())]);
  expect(f.controller.getSnapshot().feedback).toBe('ready');expect(f.request.mock.calls.filter(([,i])=>i?.method==='POST')).toHaveLength(1);
  const init=f.request.mock.calls[0][1]!;expect(new Headers(init.headers).has('Idempotency-Key')).toBe(false);expect(JSON.parse(String(init.body))).toEqual(input());
  const first=f.controller.getSnapshot().pdf!;const repeated=await f.client.create(scope,f.draft,input());expect(repeated.exportId).toBe(first.exportId);
  expect((await f.client.list(scope)).items).toHaveLength(1);
});
it('empty selection means no photos and historical captions/versions are not replaced',async()=>{
  const f=setup();await f.controller.create(f.draft,input({photos:[]}));const m=(await f.client.list(scope)).items[0];expect(m.photos).toEqual([]);
  const bytes=await f.client.download(scope,m);expect(createHash('sha256').update(bytes.bytes).digest('hex')).toBe(m.pdf_sha256);
  expect(()=>decodePhotoExport({...m,photos:[{photo_id:key,version:0}]},scope)).toThrow();
  expect(()=>decodePhotoExport({...m,project_id:key},scope)).toThrow();
});
it('retains frozen input after an uncertain response and only resubmits explicitly after a complete check',async()=>{
  const f=setup();let posts=0;const original=f.fixture.request;
  f.request.mockImplementation(async(u,i)=>{if(i?.method==='POST'&&++posts===1)throw new Error('lost request');return original(u,i);});
  const proposed=input();await f.controller.create(f.draft,proposed);proposed.photos=[];proposed.include_title_page=false;
  const intent=f.controller.getSnapshot().intent;expect(f.controller.getSnapshot().feedback).toBe('uncertain');
  await f.controller.retry();expect(posts).toBe(1);await f.controller.check();expect(posts).toBe(1);expect(f.controller.getSnapshot().retryAllowed).toBe(true);
  await Promise.all([f.controller.retry(),f.controller.retry()]);expect(posts).toBe(2);expect(f.controller.getSnapshot().intent).toBe(intent);
  expect(JSON.parse(String(f.request.mock.calls.filter(([,i])=>i?.method==='POST')[1][1]?.body))).toEqual(input());
});
it('recovers a saved lost response with GET only',async()=>{
  const f=setup();let lost=true;f.request.mockImplementation(async(u,i)=>{const r=await f.fixture.request(u,i);if(i?.method==='POST'&&lost){lost=false;throw new Error();}return r;});
  await f.controller.create(f.draft,input());await f.controller.check();expect(f.controller.getSnapshot().feedback).toBe('ready');
  expect(f.request.mock.calls.filter(([,i])=>i?.method==='POST')).toHaveLength(1);
});
it('keeps review-stale old manual edits and requires an explicit separate current draft',async()=>{
  const f=setup();const edited=f.fixture.edit(f.draft.draft_id,'My manual words');f.fixture.setReviewKey('changed decisions');
  await f.controller.create(edited,input({expected_revision:edited.revision}));expect(f.controller.getSnapshot().feedback).toBe('review');
  expect(f.fixture.drafts()).toHaveLength(1);expect(f.fixture.drafts()[0].content).toBe('My manual words');await f.controller.retry();
  const editedAgain=f.fixture.edit(edited.draft_id,'Still manual');await expect(f.client.create(scope,editedAgain,input({expected_revision:editedAgain.revision}))).rejects.toMatchObject({code:'M2_EXPORT_REVIEW_CHANGED'});
  expect(f.controller.reviewChanged()).toBe(true);const current=f.fixture.updateStory('Explicit new reviewed sample');
  expect(current.draft_id).not.toBe(edited.draft_id);expect(f.fixture.drafts()[0].content).toBe('Still manual');
  await f.controller.create(current,input());expect(f.controller.getSnapshot().feedback).toBe('ready');
});
it('rejects unavailable/version-changed photos and deleted historical content',async()=>{
  const f=setup();await f.controller.create(f.draft,input());const m=(await f.client.list(scope)).items[0];
  f.source.delete(key);await expect(f.client.download(scope,m)).rejects.toMatchObject({code:'M2_EXPORT_PHOTO_UNAVAILABLE'});
  f.source.set(key,{photo:{...photo,version:2},blob:new Blob(['x'])});
  await expect(f.client.create(scope,f.draft,input({include_title_page:false}))).rejects.toMatchObject({code:'M2_EXPORT_PHOTO_UNAVAILABLE'});
});
it('paginates separate photo history and never rewrites an old revision',async()=>{
  const f=setup();for(let n=0;n<6;n++){const d=n?f.fixture.updateStory(`Sample ${n}`):f.draft;await f.client.create(scope,d,input({photos:[]}));}
  const firstPage=await f.client.list(scope),last=await f.client.list(scope,firstPage.next_cursor);
  expect(firstPage.items).toHaveLength(5);expect(last.items).toHaveLength(1);expect(last.next_cursor).toBeNull();
  expect(new Set([...firstPage.items,...last.items].map(m=>m.export_id)).size).toBe(6);
});
it('clears prepared bytes on background/scope disposal and fences late results',async()=>{
  const f=setup();await f.controller.create(f.draft,input());const bytes=f.controller.getSnapshot().pdf!.bytes;
  f.controller.interrupt();expect(bytes.every(b=>b===0)).toBe(true);expect(f.controller.getSnapshot().intent).not.toBeNull();
  expect(f.controller.getSnapshot().feedback).toBe('completed');await f.controller.check();
  expect(f.controller.getSnapshot().feedback).toBe('ready');expect(f.request.mock.calls.filter(([,i])=>i?.method==='POST')).toHaveLength(1);
  f.controller.replaceScope({...scope,projectId:key});expect(f.controller.getSnapshot().intent).toBeNull();expect(f.controller.getSnapshot().history).toEqual([]);
});
it('preserves a verified review rejection through background and failed history refresh',async()=>{
  const f=setup();f.fixture.setReviewKey('new review');await f.controller.create(f.draft,input());
  f.controller.interrupt();expect(f.controller.getSnapshot().feedback).toBe('review');
  f.request.mockRejectedValue(new Error('read unavailable'));await f.controller.list();
  expect(f.controller.getSnapshot().feedback).toBe('review');expect(f.controller.getSnapshot().retryAllowed).toBe(false);
  expect(f.controller.reviewChanged()).toBe(true);expect(f.fixture.drafts()[0]).toEqual(f.draft);
});
it('blocks admission and fences a response that arrives after backgrounding',async()=>{
  const f=setup();f.controller.setBlocked(true);await f.controller.create(f.draft,input());expect(f.request).not.toHaveBeenCalled();
  f.controller.setBlocked(false);let release!:(v:Response)=>void;
  f.request.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));const saving=f.controller.create(f.draft,input());
  for(let n=0;n<20&&!release;n++)await Promise.resolve();expect(release).toBeDefined();
  f.controller.interrupt();release(await f.fixture.request('http://192.168.254.254:8765/api/v2/story-drafts/'+f.draft.draft_id+'/photo-export',{method:'POST',body:JSON.stringify(input())}));await saving;
  expect(f.controller.getSnapshot().pdf).toBeNull();expect(f.controller.getSnapshot().feedback).toBe('uncertain');
  await f.controller.retry();expect(f.request.mock.calls.filter(([,i])=>i?.method==='POST')).toHaveLength(1);
});
it('rejects wrong PDF hash and does not unlock after incomplete or invalid history',async()=>{
  const f=setup();await f.controller.create(f.draft,input());const m=(await f.client.list(scope)).items[0];
  await expect(f.client.download(scope,{...m,pdf_sha256:'a'.repeat(64)})).rejects.toThrow();
  const request=jest.fn(async(u:RequestInfo|URL,i?:RequestInit)=>i?.method==='POST'?Promise.reject(new Error()):json({items:[],next_cursor:'repeating'}));
  const c=new PhotoExportController(createPhotoExportClient({mode:'offline-fixture',request}),scope);await c.create(f.draft as ExportDraft,input());await c.check();
  expect(c.getSnapshot().feedback).toBe('incomplete');expect(c.getSnapshot().retryAllowed).toBe(false);
});
it('keeps two selected photo versions in explicit appendix order',async()=>{
  const f=setup(),second=key.slice(0,-1)+'2';f.source.set(second,{photo:{...photo,photo_id:second,caption:'Other caption',version:3},blob:new Blob(['x'])});
  const chosen=input({photos:[{photo_id:second,version:3},{photo_id:key,version:1}]});await f.controller.create(f.draft,chosen);
  expect(f.controller.getSnapshot().feedback).toBe('ready');expect((await f.client.list(scope)).items[0].photos).toEqual(chosen.photos);
});
it('only unlocks editing for a documented terminal validation rejection',async()=>{
  const f=setup();f.request.mockImplementation(async()=>json({error:{code:'PDF_UNSUPPORTED_CHARACTER'}},422));
  await f.controller.create(f.draft,input());expect(f.controller.getSnapshot().feedback).toBe('rejected');expect(f.controller.reviewChanged()).toBe(true);
  f.request.mockImplementation(async()=>json({error:{code:'UNKNOWN_ERROR'}},422));await f.controller.create(f.draft,input());
  expect(f.controller.getSnapshot().feedback).toBe('uncertain');expect(f.controller.reviewChanged()).toBe(false);
});

async function fillHistory(f:ReturnType<typeof setup>,count:number){
  for(let n=0;n<count;n++)await f.client.create(scope,n?f.fixture.updateStory(`Earlier ${n}`):f.draft,input({photos:[]}));
}
it.each([99,100,101,106])('resumes a bounded negative history scan over %i records including an empty terminal page',async count=>{
  const f=setup();await fillHistory(f,count);const d=f.fixture.updateStory('Not dispatched');
  f.request.mockImplementation(async(u,i)=>{if(i?.method==='POST')throw new Error('unknown');return f.fixture.request(u,i);});
  await f.controller.create(d,input({photos:[]}));f.request.mockClear();await f.controller.check();
  expect(f.request.mock.calls).toHaveLength(Math.min(20,Math.floor(count/5)+1));
  if(count>=100){expect(f.controller.getSnapshot()).toMatchObject({feedback:'incomplete',retryAllowed:false,scanned:100});await f.controller.retry();
    const lastCursor=new URL(String(f.request.mock.calls.at(-1)![0])).searchParams.get('cursor');
    f.request.mockClear();await f.controller.check();expect(new URL(String(f.request.mock.calls[0][0])).searchParams.get('cursor')).not.toBe(lastCursor);
    if(count===100)expect(f.request.mock.calls).toHaveLength(1);
  }
  expect(f.controller.getSnapshot()).toMatchObject({feedback:'checked',retryAllowed:true,scanned:count,historyPending:false});
  expect(f.request.mock.calls.every(([,i])=>i?.method==='GET')).toBe(true);
});
it.each([99,100,101])('verifies a successful create by its exact ID after %i earlier exports',async count=>{
  const f=setup();await fillHistory(f,count);const d=f.fixture.updateStory('Current');f.request.mockClear();
  await f.controller.create(d,input({photos:[]}));
  if(count>=100){expect(f.controller.getSnapshot()).toMatchObject({feedback:'incomplete',retryAllowed:false});await f.controller.check();}
  expect(f.controller.getSnapshot().feedback).toBe('ready');
  expect(f.controller.getSnapshot().pdf?.version).toBe(d.version);
  expect(f.request.mock.calls.filter(([,i])=>i?.method==='POST')).toHaveLength(1);
  // Exactly 100 records: the ID match on page 20 needs no unrelated terminal GET.
  if(count===99)expect(f.request.mock.calls.filter(([u,i])=>i?.method==='GET'&&String(u).includes('?limit'))).toHaveLength(20);
});
it('resumes interrupted checking from the last committed cursor and fences a late page',async()=>{
  const f=setup();await fillHistory(f,106);const d=f.fixture.updateStory('Late saved result');
  f.request.mockImplementation(async(u,i)=>{const r=await f.fixture.request(u,i);if(i?.method==='POST')throw new Error('lost response');return r;});
  await f.controller.create(d,input({photos:[]}));let release!:(r:Response)=>void,heldUrl='';let pages=0;
  f.request.mockImplementation(async(u,i)=>{if(String(u).includes('?limit')&&++pages===4){heldUrl=String(u);return new Promise(resolve=>{release=resolve;});}return f.fixture.request(u,i);});
  const checking=f.controller.check();for(let n=0;n<300&&!release;n++)await Promise.resolve();expect(release).toBeDefined();
  expect(f.controller.getSnapshot().scanned).toBe(15);f.controller.interrupt();release(await f.fixture.request(heldUrl));await checking;
  f.request.mockImplementation(f.fixture.request);f.request.mockClear();await f.controller.check();
  expect(String(f.request.mock.calls[0][0])).toBe(heldUrl);expect(f.controller.getSnapshot().feedback).toBe('ready');
  expect(f.request.mock.calls.every(([,i])=>i?.method==='GET')).toBe(true);
});
it('keeps duplicate cross-page metadata locked even with distinct cursors',async()=>{
  const f=setup();await f.client.create(scope,f.draft,input());const m=(await f.client.list(scope)).items[0];
  let page=0;f.request.mockImplementation(async(_u,i)=>i?.method==='POST'?Promise.reject(new Error()):json({items:[m],next_cursor:`cursor-${++page}`}));
  await f.controller.create({...f.draft,draft_id:key},input());await f.controller.check();
  expect(f.controller.getSnapshot()).toMatchObject({feedback:'incomplete',retryAllowed:false});await f.controller.retry();
  expect(f.request.mock.calls.filter(([,i])=>i?.method==='POST')).toHaveLength(2); // includes initial fixture setup POST only
});
it.each(['review','revision','photo-version','photo-inclusion'] as const)('validates %s freshness before returning a deduplicated export while historical GET stays distinct',async change=>{
  const f=setup();await f.client.create(scope,f.draft,input());const m=(await f.client.list(scope)).items[0];
  if(change==='review')f.fixture.setReviewKey('changed');
  if(change==='revision')f.fixture.edit(f.draft.draft_id,'Changed manual content');
  if(change==='photo-version')f.source.set(key,{photo:{...photo,version:2},blob:new Blob(['new'])});
  if(change==='photo-inclusion')f.source.set(key,{photo:{...photo,include_in_pdf:false},blob:new Blob(['old'])});
  await expect(f.client.create(scope,f.draft,input())).rejects.toMatchObject({code:change==='review'?'M2_EXPORT_REVIEW_CHANGED':change==='revision'?'M2_EXPORT_SOURCE_CHANGED':'M2_EXPORT_PHOTO_UNAVAILABLE'});
  expect((await f.client.download(scope,m)).exportId).toBe(m.export_id);
  f.source.delete(key);await expect(f.client.download(scope,m)).rejects.toMatchObject({code:'M2_EXPORT_PHOTO_UNAVAILABLE'});
});
it.each(['review','source'] as const)('never replaces known %s rejection with an older matching PDF',async kind=>{
  const f=setup();await f.client.create(scope,f.draft,input());
  if(kind==='review')f.fixture.setReviewKey('new decisions');else f.fixture.edit(f.draft.draft_id,'new content');
  await f.controller.create(f.draft,input());const intent=f.controller.getSnapshot().intent;
  await f.controller.check();expect(f.controller.getSnapshot()).toMatchObject({feedback:kind,pdf:null,retryAllowed:false,intent});
  expect(f.request.mock.calls.filter(([u])=>String(u).endsWith('/download'))).toHaveLength(0);
  await f.controller.download(f.controller.getSnapshot().history[0]);
  expect(f.controller.getSnapshot()).toMatchObject({feedback:kind,historical:true,intent,retryAllowed:false});
  await f.controller.list();expect(f.controller.getSnapshot()).toMatchObject({feedback:kind,historical:true,intent,retryAllowed:false});
  f.controller.finish();expect(f.controller.getSnapshot()).toMatchObject({feedback:kind,pdf:null,intent});
  await f.controller.retry();expect(f.request.mock.calls.filter(([,i])=>i?.method==='POST')).toHaveLength(2);
});
it.each([false,true])('publishes a passage save immediately without opening Review (lost response: %s)',async lost=>{
  const passages=createPassageFixture(),listener=jest.fn();passages.subscribe(listener);
  const fixture=createPhotoExportFixture(scope.projectId,{readPhoto:()=>undefined},()=>passages.reviewState().key);
  const client=createPhotoExportClient({mode:'offline-fixture',request:fixture.request}),controller=new PhotoExportController(client,scope);
  const draft=fixture.edit(fixture.drafts()[0].draft_id,'My preserved manual words');
  const passageClient=createPassageClient({mode:'offline-fixture',request:async(u,i)=>{const r=await passages.request(u,i);if(lost&&i?.method==='POST')throw new Error('lost response');return r;}});
  const selected=await preparePassage(passages.messages[0],passages.scope,2,9);
  const save=passageClient.save(passages.scope,key,selected);if(lost)await expect(save).rejects.toThrow();else await save;
  expect(listener).toHaveBeenCalledTimes(1);expect(passages.getSnapshot()).toHaveLength(1);expect(passages.reviewState().text).toBe(selected.excerpt);
  if(lost)await passageClient.check(passages.scope,key,selected);
  await controller.create(draft,input({photos:[],expected_revision:draft.revision}));expect(controller.getSnapshot().feedback).toBe('review');
  expect(fixture.drafts()).toHaveLength(1);expect(fixture.drafts()[0].content).toBe('My preserved manual words');
  controller.reviewChanged();const updated=fixture.updateStory(passages.reviewState().text);expect(updated.draft_id).not.toBe(draft.draft_id);
  expect(fixture.drafts()[0].content).toBe('My preserved manual words');await controller.create(updated,input({photos:[]}));expect(controller.getSnapshot().feedback).toBe('ready');
  await reviewRealMemory(passages.scope,passages.memories()[0],'rejected');expect(listener).toHaveBeenCalledTimes(2);expect(passages.reviewState().text).toBe('');
});
it.each(['render','hash'] as const)('rechecks authoritative review state after async %s before committing an export',async stage=>{
  let review='[]';const fixture=createPhotoExportFixture(scope.projectId,{readPhoto:()=>undefined},()=>review),client=createPhotoExportClient({mode:'offline-fixture',request:fixture.request});
  if(stage==='render')jest.mocked(samplePhotoPdf).mockImplementationOnce(async()=>{review='changed';return {bytes:new TextEncoder().encode('%PDF-1.4\nfictional\n%%EOF\n'),pageCount:1};});
  else {const original=jest.mocked(digest).getMockImplementation()!;jest.mocked(digest).mockImplementationOnce(async(...args)=>{review='changed';return original(...args);});}
  await expect(client.create(scope,fixture.drafts()[0],input({photos:[]}))).rejects.toMatchObject({code:'M2_EXPORT_REVIEW_CHANGED'});
  expect((await client.list(scope)).items).toEqual([]);
});
