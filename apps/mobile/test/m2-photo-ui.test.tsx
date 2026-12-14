import { act, type ReactNode } from 'react';
import PhotoPreview, { PrivatePhoto } from '../src/photos/PhotoPreview.web';
import { createPassageFixture } from '../src/passages/fixture';
import { createPhotoClient, type Photo } from '../src/photos/client';
import { preparePhoto } from '../src/photos/prepare.web';
import { randomUUID } from 'expo-crypto';
import { apiBackoff } from '../src/api/backoff';
import PhotoPdfPreview from '../src/photo-exports/PhotoPdfPreview.web';
import { createPhotoFixture } from '../src/photos/fixture.web';
import { photoExportCopy } from '../src/photo-exports/copy';
jest.mock('expo-crypto',()=>({CryptoDigestAlgorithm:{SHA256:'SHA-256'},randomUUID:jest.fn(),digest:jest.fn(async(_a:string,b:ArrayBuffer)=>{
  const result=jest.requireActual<typeof import('node:crypto')>('node:crypto').createHash('sha256').update(new Uint8Array(b)).digest();
  return Uint8Array.from(result).buffer;
})}));
const mockRequest=jest.fn<ReturnType<typeof fetch>,Parameters<typeof fetch>>();
jest.mock('../src/photos/fixture.web',()=>({createPhotoFixture:()=>({request:(...a:Parameters<typeof fetch>)=>mockRequest(...a)})}));
jest.mock('../src/photos/prepare.web',()=>({preparePhoto:jest.fn(async(b:Blob)=>b)}));
const scope=createPassageFixture().scope,key='20000000-0000-4000-8000-000000000001';
const first:Photo={photo_id:key,project_id:scope.projectId,caption:'Original caption',content_type:'image/jpeg',byte_size:4,width:1,height:1,status:'ready',include_in_pdf:true,version:1,created_at:'2026-12-07T00:00:00Z'};
const second={...first,photo_id:key.slice(0,-1)+'2',caption:'Another photo'};
const json=(v:unknown,status=200)=>new Response(JSON.stringify(v),{status});
const originalDocument=Object.getOwnPropertyDescriptor(globalThis,'document'),originalWindow=Object.getOwnPropertyDescriptor(globalThis,'window');
let root:{render(node:ReactNode):void;unmount():void},dom:{window:Window & typeof globalThis},container:HTMLDivElement;
const buttons=(label:string)=>Array.from(container.querySelectorAll('button')).filter(n=>n.textContent===label);
const button=(label:string)=>{const b=buttons(label)[0];if(!b)throw new Error(`Missing button ${label}`);return b;};
const click=async(label:string)=>act(async()=>{button(label).focus();button(label).click();});
const render=async(node:ReactNode)=>act(async()=>{root.render(node);});
const picker=()=>container.querySelector<HTMLInputElement>('input[type=file]')!;
const caption=()=>container.querySelector('textarea')!;
beforeEach(()=>{
  apiBackoff.clear();jest.mocked(randomUUID).mockReturnValue(key);mockRequest.mockReset();
  // Installed DOM tooling: component/event tests, not browser acceptance.
  const {JSDOM}=jest.requireActual<{JSDOM:new(html:string)=>typeof dom}>('jsdom');dom=new JSDOM('<!doctype html><html><body></body></html>');
  Object.defineProperty(globalThis,'window',{configurable:true,value:dom.window});
  Object.defineProperty(globalThis,'document',{configurable:true,value:dom.window.document});
  Object.defineProperty(globalThis,'IS_REACT_ACT_ENVIRONMENT',{configurable:true,value:true});
  container=document.createElement('div');document.body.appendChild(container);
  const {createRoot}=jest.requireActual<{createRoot(el:Element):typeof root}>('react-dom/client');root=createRoot(container);
  Object.defineProperty(URL,'createObjectURL',{configurable:true,value:jest.fn(()=> 'blob:fictional')});
  Object.defineProperty(URL,'revokeObjectURL',{configurable:true,value:jest.fn()});
  window.confirm=jest.fn(()=>true);
  mockRequest.mockImplementation(async(u,i)=>String(u).endsWith('/content')?new Response(new Uint8Array([255,216,255,217]),{headers:{'Content-Type':'image/jpeg','Cache-Control':'no-store'}}):
    i?.method==='PATCH'?json({...first,version:2}):json({items:[first,second],next_cursor:null}));
});
afterEach(async()=>{
  await act(()=>root?.unmount());dom?.window.close();
  if(originalDocument)Object.defineProperty(globalThis,'document',originalDocument);else Reflect.deleteProperty(globalThis,'document');
  if(originalWindow)Object.defineProperty(globalThis,'window',originalWindow);else Reflect.deleteProperty(globalThis,'window');
});
it.each(['en','sv'] as const)('makes selection/edit/removal exclusive (%s)',async language=>{
  const t=language==='en'?{list:'Refresh photos',remove:'Remove photo',edit:'Edit caption',keep:'Keep photo'}:{list:'Uppdatera foton',remove:'Ta bort foto',edit:'Ändra bildtext',keep:'Behåll fotot'};
  await render(<PhotoPreview language={language}/>);await click(t.list);
  const otherEdit=buttons(t.edit)[1],choose=picker();await click(t.remove);
  expect(picker().disabled).toBe(true);expect(buttons(t.edit).every(b=>b.disabled)).toBe(true);
  Object.defineProperty(choose,'files',{configurable:true,value:[new Blob(['x'],{type:'image/png'})]});
  await act(()=>{otherEdit.click();choose.dispatchEvent(new window.Event('change',{bubbles:true}));});
  expect(jest.mocked(preparePhoto)).not.toHaveBeenCalled();expect(caption()).toBeNull();
  await click(t.keep);expect(document.activeElement).toBe(button(t.remove));
  await act(()=>buttons(t.edit)[1].click());expect(caption().value).toBe('Another photo');expect(picker().disabled).toBe(true);
  expect(buttons(t.remove).every(b=>b.disabled)).toBe(true);
});
it('keeps proposed caption through failed refresh, then compares and reapplies to current version',async()=>{
  await render(<PhotoPreview language="en"/>);await click('Refresh photos');await click('Edit caption');
  await act(()=>{Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value')!.set!.call(caption(),'My proposed correction');caption().dispatchEvent(new window.Event('input',{bubbles:true}));});
  mockRequest.mockImplementation(async()=>json({error:{code:'M2_VERSION_CONFLICT'}},409));await click('Save changes');
  mockRequest.mockImplementation(async()=>{throw new Error('refresh failed');});await click('Refresh photos');
  expect(caption().value).toBe('My proposed correction');expect(button('Save changes').disabled).toBe(true);
  mockRequest.mockImplementation(async(u)=>String(u).endsWith('/content')?Promise.reject(new Error()):json({items:[{...first,version:7,caption:'Latest saved caption'}],next_cursor:null}));
  await click('Refresh photos');expect(caption().value).toBe('My proposed correction');expect(button('Save changes').disabled).toBe(false);
  expect(container.textContent).toContain('Currently saved caption: Latest saved caption');
  mockRequest.mockClear();await click('Save changes');
  const write=mockRequest.mock.calls.find(([,i])=>i?.method==='PATCH');
  expect(JSON.parse(String(write?.[1]?.body))).toMatchObject({expected_version:7,caption:'My proposed correction'});
});
it('removes obsolete Blob image on replacement and shows unavailable on failure',async()=>{
  const content=jest.fn().mockResolvedValueOnce(new Uint8Array([255,216,255,217])),client={...createPhotoClient(),content};
  await render(<PrivatePhoto photo={first} scope={scope} client={client} language="en"/>);
  expect(container.querySelector('img')?.getAttribute('src')).toBe('blob:fictional');
  let reject!:(e:Error)=>void;content.mockImplementationOnce(()=>new Promise((_r,j)=>{reject=j;}));
  await render(<PrivatePhoto photo={{...first,version:2}} scope={scope} client={client} language="sv"/>);
  expect(container.querySelector('img')).toBeNull();expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:fictional');
  await act(async()=>{reject(new Error());});expect(container.textContent).toBe('Förhandsvisning inte tillgänglig');
});
it('preserves an active manual edit when previous-version wording is available',async()=>{
  await render(<PhotoPdfPreview language="en" scope={scope} photos={[]} photoSource={createPhotoFixture(scope.projectId)} reviewKey="changed" reviewText="New reviewed words"/>);
  await click('Edit sample story');
  const setText=async(value:string)=>act(()=>{Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value')!.set!.call(caption(),value);caption().dispatchEvent(new window.Event('input',{bubbles:true}));});
  await setText('Old manual words');await click('Save sample edits');await click('Update My Story — local sample');
  await act(()=>container.querySelector('summary')!.click());await click('Reapply my previous wording');
  expect(caption().value).toBe('Old manual words');await setText('New unsaved manual words');
  expect(button('Reapply my previous wording').disabled).toBe(true);await click('Reapply my previous wording');
  expect(caption().value).toBe('New unsaved manual words');
});
it.each(['en','sv'] as const)('labels a historical PDF while retaining current review recovery (%s)',async language=>{
  const t=photoExportCopy[language],props={language,scope,photos:[],photoSource:createPhotoFixture(scope.projectId)};
  await render(<PhotoPdfPreview {...props}/>);await click(t.create);expect(container.textContent).toContain(t.ready);await click(t.done);
  await render(<PhotoPdfPreview {...props} reviewKey="changed"/>);await click(t.create);await click(t.check);
  expect(container.textContent).toContain(t.reviewChanged);expect(buttons(t.download)).toHaveLength(0);
  expect(button(t.open).disabled).toBe(false);await click(t.open);
  expect(container.textContent).toContain(t.historical);expect(container.textContent).toContain(t.reviewChanged);
  await click(t.history);expect(container.textContent).not.toContain(t.ready);expect(container.textContent).toContain(t.reviewChanged);
  expect(button(t.historicalDownload).disabled).toBe(false);expect(button(t.update).disabled).toBe(true);
  await click(t.done);expect(container.textContent).toContain(t.reviewChanged);expect(button(t.update).disabled).toBe(true);
  await click(t.refresh);expect(button(t.update).disabled).toBe(false);
});
