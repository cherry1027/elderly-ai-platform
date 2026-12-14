import { useEffect,useRef,useState,useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import type { Language } from '../i18n';
import type { RealScope } from '../real-ai/api';
import type { Photo } from '../photos/client';
import type { createPhotoFixture } from '../photos/fixture.web';
import { createPrivatePdfStore } from '../exports/native-pdf.web';
import { createPhotoExportClient } from './client';
import { PhotoExportController } from './controller';
import { createPhotoExportFixture,type SampleDraft } from './fixture.web';
import { photoExportCopy } from './copy';
const control={minHeight:56,width:'100%',minWidth:0,maxWidth:'100%',boxSizing:'border-box' as const,fontSize:'1.25rem',padding:12,borderRadius:12,border:'1px solid #365e4c',background:'#fffaf3',color:'#123c2f'};
export default function PhotoPdfPreview({language,scope,photos,photoSource,blocked=false,reviewKey='[]',reviewText='',pendingReview=false,readReviewState,onReview,onLocked}:
  {language:Language;scope:RealScope;photos:Photo[];photoSource:ReturnType<typeof createPhotoFixture>;blocked?:boolean;reviewKey?:string;reviewText?:string;pendingReview?:boolean;readReviewState?:()=>{key:string;text:string;pending:boolean};onReview?:()=>void;onLocked?:(v:boolean)=>void}) {
  const [fixture]=useState(()=>createPhotoExportFixture(scope.projectId,photoSource,readReviewState?()=>readReviewState().key:undefined));
  const [controller]=useState(()=>new PhotoExportController(createPhotoExportClient({mode:'offline-fixture',request:fixture.request}),scope));
  const state=useSyncExternalStore(controller.subscribe,controller.getSnapshot,controller.getSnapshot),t=photoExportCopy[language];
  const [draft,setDraft]=useState(()=>fixture.drafts()[0]),[previous,setPrevious]=useState<SampleDraft|null>(null),[editing,setEditing]=useState(false),[text,setText]=useState('');
  const [selected,setSelected]=useState<Photo[]>([]),[titlePage,setTitlePage]=useState(true),[numbers,setNumbers]=useState(true),[sharing,setSharing]=useState(false),[shareError,setShareError]=useState(false);
  const store=useRef<ReturnType<typeof createPrivatePdfStore>|null>(null),lifetime=useRef(0),editor=useRef<HTMLTextAreaElement>(null),heading=useRef<HTMLHeadingElement>(null),sharingLock=useRef(false);
  const locked=blocked||state.busy||!!state.intent||sharing,changed=draft.reviewKey!==reviewKey;
  useEffect(()=>{fixture.setReviewKey(reviewKey);},[fixture,reviewKey]);
  useEffect(()=>{controller.setBlocked(blocked);},[controller,blocked]);
  useEffect(()=>{onLocked?.(state.busy||!!state.intent||sharing||editing);},[state.busy,state.intent,sharing,editing,onLocked]);
  useEffect(()=>{if(editing)editor.current?.focus();},[editing]);
  useEffect(()=>{
    controller.activate();const generation=lifetime.current;
    const subscription=AppState.addEventListener('change',value=>{if(value!=='active'){lifetime.current++;controller.interrupt();void store.current?.revoke();store.current=null;sharingLock.current=false;setSharing(false);}});
    return()=>{lifetime.current=Math.max(lifetime.current,generation)+1;subscription.remove();controller.dispose();void store.current?.revoke();};
  },[controller]);
  useEffect(()=>{const warn=(e:BeforeUnloadEvent)=>{if(editing||state.intent){e.preventDefault();e.returnValue='';}};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[editing,state.intent]);
  const button=(label:string,run:()=>void,disabled=locked)=><button style={control} disabled={disabled} onClick={()=>{if(!disabled)run();}}>{label}</button>;
  const move=(index:number,delta:number)=>{if(locked)return;setSelected(old=>{const next=[...old];[next[index],next[index+delta]]=[next[index+delta],next[index]];return next;});};
  const download=async()=>{
    if(blocked||state.busy||sharingLock.current||!state.pdf)return;sharingLock.current=true;setSharing(true);setShareError(false);const generation=lifetime.current;
    const current=createPrivatePdfStore();store.current=current;
    try{const handle=await current.save(state.pdf.bytes);if(generation!==lifetime.current)return;await current.share(handle);await current.discard(handle);}
    catch{if(generation===lifetime.current)setShareError(true);}finally{await current.revoke();if(store.current===current)store.current=null;if(generation===lifetime.current){sharingLock.current=false;setSharing(false);}}
  };
  const update=()=>{
    const latest=readReviewState?.();if(locked||(latest?.pending??pendingReview)||editing)return;setPrevious({...draft});
    setDraft(fixture.updateStory((latest?.text??reviewText).trim()||'En ny påhittad berättelse utan bekräftade minnen.'));setSelected([]);heading.current?.focus();
  };
  return <section lang={language} style={{display:'grid',gridTemplateColumns:'minmax(0,1fr)',gap:16,minWidth:0,overflowWrap:'anywhere',fontSize:'1.25rem'}}>
    <h2 ref={heading} tabIndex={-1}>{t.title}</h2><p>{t.demo}</p>
    <h3>{t.current} — {t.version} {draft.version}</h3><p style={{whiteSpace:'pre-wrap',fontFamily:'Georgia,serif'}}>{draft.content}</p>
    {editing?<><label>{t.edit}<textarea ref={editor} style={{...control,minHeight:180}} value={text} onChange={e=>setText(e.target.value)} disabled={locked}/></label>
      {button(t.save,()=>{setDraft(fixture.edit(draft.draft_id,text));setEditing(false);heading.current?.focus();},locked||!text.trim()||text.length>20000)}
      {button(t.cancel,()=>{if(window.confirm(language==='sv'?'Kasta osparade ändringar?':'Discard unsaved changes?')){setEditing(false);heading.current?.focus();}},locked)}</>:
      button(t.edit,()=>{setText(draft.content);setEditing(true);})}
    {previous&&<details><summary style={control}>{t.previous}</summary><p style={{whiteSpace:'pre-wrap'}}>{previous.content}</p><p>{t.compare}</p>
      {button(t.reapply,()=>{if(editing)return;setText(previous.content);setEditing(true);},locked||editing)}</details>}
    {(changed||state.feedback==='review')&&<div role="status"><p>{t.reviewChanged}</p>
      {onReview&&button(t.review,onReview,state.busy||sharing)}
      {state.feedback==='review'&&button(t.refresh,()=>{controller.reviewChanged();},blocked||state.busy)}
      {button(t.update,update,locked||pendingReview||editing)}{pendingReview&&<p>{t.noUpdate}</p>}</div>}
    <details><summary style={control}>{t.drafts}</summary>{fixture.drafts().map(d=><div key={d.draft_id}>
      {button(`${t.version} ${d.version}`,()=>setDraft(d),locked||editing)}</div>)}</details>
    <p>{t.select}</p>{photos.filter(p=>p.include_in_pdf).map(p=><label key={p.photo_id} style={control}>
      <input type="checkbox" disabled={locked||editing} checked={selected.some(v=>v.photo_id===p.photo_id)} onChange={e=>{if(locked||editing)return;setSelected(old=>e.target.checked?[...old,{...p}]:old.filter(v=>v.photo_id!==p.photo_id));}}/>{p.caption||`${language==='sv'?'Foto':'Photo'} ${photos.indexOf(p)+1}`}</label>)}
    {!selected.length&&<p>{t.empty}</p>}
    <ol>{selected.map((p,index)=><li key={p.photo_id} style={{marginBottom:12,minWidth:0}}><p>{p.caption||`${language==='sv'?'Foto':'Photo'} ${index+1}`}</p>
      {button(t.up,()=>move(index,-1),locked||editing||index===0)}{button(t.down,()=>move(index,1),locked||editing||index===selected.length-1)}
      {button(t.remove,()=>setSelected(old=>old.filter(v=>v.photo_id!==p.photo_id)),locked||editing)}</li>)}</ol>
    <label style={control}><input type="checkbox" checked={titlePage} disabled={locked||editing} onChange={e=>setTitlePage(e.target.checked)}/>{t.titlePage}</label>
    <label style={control}><input type="checkbox" checked={numbers} disabled={locked||editing} onChange={e=>setNumbers(e.target.checked)}/>{t.numbers}</label>
    {button(t.create,()=>{void controller.create(draft,{expected_revision:draft.revision,photos:selected.map(p=>({photo_id:p.photo_id,version:p.version})),include_title_page:titlePage,include_page_numbers:numbers});},locked||editing)}
    <p role="status" aria-live="polite">{t[state.feedback==='review'?'reviewChanged':state.feedback]}</p>{shareError&&<p role="alert">{t.failed}</p>}
    {state.historyPending&&<p role="status">{t.incomplete} ({state.scanned})</p>}
    {state.intent&&button(state.historyPending?t.continueCheck:t.check,()=>{void controller.check();},blocked||state.busy||sharing)}
    {state.retryAllowed&&button(t.retry,()=>{void controller.retry();},blocked||state.busy||sharing)}
    {['source','unavailable','rejected'].includes(state.feedback)&&button(t.refresh,()=>{if(controller.reviewChanged())setSelected([]);},blocked||state.busy)}
    {state.pdf&&<>{state.historical&&<p role="status">{t.historical}</p>}{button(state.historical?t.historicalDownload:t.download,()=>{void download();},blocked||state.busy||sharing)}{button(t.done,()=>controller.finish(),blocked||state.busy||sharing)}</>}
    <h3>{t.history}</h3>{button(t.history,()=>{void controller.list();},blocked||state.busy||sharing)}
    {state.history.map(m=><div key={m.export_id}><p>{m.title} — {t.version} {m.draft_version} ({m.photos.length} {language==='sv'?'foton':'photos'})</p>{button(t.open,()=>{void controller.download(m);},blocked||state.busy||sharing||editing||!!state.intent&&!['review','source'].includes(state.feedback))}</div>)}
    {state.cursor&&button(t.more,()=>{void controller.list(true);},blocked||state.busy||sharing)}
  </section>;
}
