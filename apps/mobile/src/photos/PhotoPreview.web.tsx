import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import type { Language } from '../i18n';
import { createPassageFixture, fixtureIds } from '../passages/fixture';
import { createPhotoClient, validCaption, type Photo } from './client';
import { PhotoController } from './controller';
import { createPhotoFixture } from './fixture.web';
import { preparePhoto } from './prepare.web';
import { PreviewUrls } from './previewUrls';
import PhotoPdfPreview from '../photo-exports/PhotoPdfPreview';

const copy = {
  en: {title:'Photos',demo:'Local demonstration — use sample images only. Nothing is saved to a real account.',choose:'Choose a JPEG or PNG',caption:'Caption (optional)',pdf:'Allow this photo in a photo PDF',upload:'Upload photo',cancel:'Discard selection',list:'Refresh photos',more:'Show more',edit:'Edit caption',remove:'Remove photo',confirm:'Remove this saved photo? This cannot be undone.',yes:'Remove permanently',no:'Keep photo',save:'Save changes',check:'Check saved result',reconcile:'Check again safely',done:'Continue',error:'Choose a valid still JPEG or PNG, up to 10 MiB and 24 megapixels. HEIC is not supported. Captions may contain up to 500 characters.',working:'Working…',idle:'',saved:'Saved. The current list is shown below.',uncertain:'The result is not yet known. Check the saved result before trying anything else.',failed:'Could not load photos. Try refreshing.',conflict:'This photo changed. Check the result and refresh; review the latest caption before making another change.',refresh:'Saved, but the current list could not be loaded. Refresh photos.',privacy:'Selections and recovery details stay only on this screen. Reloading loses them; it does not undo an action already sent.'},
  sv: {title:'Foton',demo:'Lokal demonstration — använd endast exempelbilder. Ingenting sparas på ett riktigt konto.',choose:'Välj en JPEG eller PNG',caption:'Bildtext (valfritt)',pdf:'Tillåt fotot i en foto-PDF',upload:'Ladda upp foto',cancel:'Kasta markeringen',list:'Uppdatera foton',more:'Visa fler',edit:'Ändra bildtext',remove:'Ta bort foto',confirm:'Ta bort det sparade fotot? Det går inte att ångra.',yes:'Ta bort permanent',no:'Behåll fotot',save:'Spara ändringar',check:'Kontrollera sparat resultat',reconcile:'Kontrollera igen säkert',done:'Fortsätt',error:'Välj en giltig stillbild i JPEG eller PNG, högst 10 MiB och 24 megapixlar. HEIC stöds inte. Bildtexten får ha högst 500 tecken.',working:'Arbetar…',idle:'',saved:'Sparat. Den aktuella listan visas nedan.',uncertain:'Resultatet är ännu okänt. Kontrollera det sparade resultatet innan du försöker något annat.',failed:'Det gick inte att läsa foton. Försök uppdatera.',conflict:'Fotot har ändrats. Kontrollera resultatet och uppdatera. Granska den senaste bildtexten före en ny ändring.',refresh:'Sparat, men den aktuella listan kunde inte läsas. Uppdatera foton.',privacy:'Val och återhämtningsinformation finns bara på den här sidan. Omladdning rensar dem men ångrar inte något som redan skickats.'},
};
const control = {minHeight:56,minWidth:0,boxSizing:'border-box' as const,width:'100%',fontSize:'1.25rem',padding:12,borderRadius:12,border:'1px solid #365e4c',background:'#fffaf3',color:'#123c2f',maxWidth:'100%',overflowWrap:'anywhere' as const};
export default function PhotoPreview({language = 'sv', blocked = false,reviewKey,reviewText,pendingReview,readReviewState,onReview}: {language?: Language; blocked?: boolean;reviewKey?:string;reviewText?:string;pendingReview?:boolean;readReviewState?:()=>{key:string;text:string;pending:boolean};onReview?:()=>void}) {
  const [scope] = useState(() => createPassageFixture().scope);
  const [fixture]=useState(()=>createPhotoFixture(fixtureIds.project));
  const [client] = useState(() => createPhotoClient({mode:'offline-fixture',request:fixture.request}));
  const [pdfLocked,setPdfLocked]=useState(false);
  const [controller] = useState(() => new PhotoController(client,scope));
  const state = useSyncExternalStore(controller.subscribe,controller.getSnapshot,controller.getSnapshot);
  const [file,setFile] = useState<Blob | null>(null), [url,setUrl] = useState(''), [caption,setCaption] = useState(''), [include,setInclude] = useState(false);
  const [editing,setEditing] = useState<Photo | null>(null), [removing,setRemoving] = useState<Photo | null>(null), [error,setError] = useState(false), [preparing,setPreparing] = useState(false);
  const generation = useRef({value:0}), picker = useRef<HTMLInputElement>(null), captionField = useRef<HTMLTextAreaElement>(null);
  const removeTrigger=useRef<HTMLButtonElement|null>(null);
  const mode=useRef<'idle'|'selection'|'edit'|'remove'>('idle');
  const selectionPending=useRef(false);
  const [comparison,setComparison]=useState<string|null>(null),[missing,setMissing]=useState(false);
  const [focusRequest,setFocusRequest]=useState(0);
  const disabled = blocked || preparing || state.busy || !!state.intention || pdfLocked, t = copy[language];
  useEffect(()=>{if(editing || file) captionField.current?.focus();},[editing,file]);
  useEffect(()=>{if(focusRequest) picker.current?.focus();},[focusRequest]);
  useEffect(()=>{if(!removing && !state.intention) removeTrigger.current?.focus();},[removing,state.intention]);
  useLayoutEffect(() => { controller.setBlocked(blocked); if (blocked) { generation.current.value++;if(selectionPending.current){selectionPending.current=false;mode.current='idle';} setPreparing(false); } },[controller,blocked]);
  useEffect(() => { const lifetime=generation.current; controller.activate(); const listener=AppState.addEventListener('change',s=>{if(s!=='active') { generation.current.value++;if(selectionPending.current){selectionPending.current=false;mode.current='idle';} setPreparing(false); controller.interrupt(); }});
    return ()=>{lifetime.value++;listener.remove();controller.dispose();}; },[controller]);
  useEffect(() => { if (!file) {setUrl('');return;} const urls=new PreviewUrls();setUrl(urls.replace(file));return()=>urls.dispose(); },[file]);
  useEffect(() => { const warn=(e:BeforeUnloadEvent)=>{if(file||editing||(state.intention&&!state.completed)){e.preventDefault();e.returnValue='';}};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn); },[file,editing,state.intention,state.completed]);
  const clear=()=>{generation.current.value++;mode.current='idle';setFile(null);setEditing(null);setRemoving(null);setComparison(null);setMissing(false);setCaption('');setInclude(false);setError(false);removeTrigger.current=null;if(picker.current)picker.current.value='';setFocusRequest(n=>n+1);};
  const review=async (failure=false)=>{
    const intent=state.intention,job=generation.current.value;
    const result=await (failure?controller.acknowledgeFailure():controller.reviewConflict());
    if(!result.ok || generation.current.value!==job || !intent)return;
    if(intent.kind==='photo_update') {
      setMissing(!result.photo); if(result.photo)setEditing(result.photo);
      setComparison(result.photo?.caption??(language==='sv'?'Fotot finns inte längre.':'This photo is no longer available.'));
      captionField.current?.focus();
    } else if(intent.kind==='photo_delete') {
      setRemoving(result.photo??null);if(!result.photo){mode.current='idle';setFocusRequest(n=>n+1);}
    }
    // Upload failure keeps the original file, caption and inclusion preference.
  };
  const button=(label:string,action:()=>void,off=disabled)=><button style={control} disabled={off} onClick={()=>{if(!blocked&&!off)action();}}>{label}</button>;
  return <section lang={language} style={{display:'grid',gridTemplateColumns:'minmax(0, 1fr)',gap:16,width:'100%',minWidth:0,fontSize:'1.25rem',color:'#123c2f',overflowWrap:'anywhere'}}>
    <h2>{t.title}</h2><p>{t.demo}</p>
    <label>{t.choose}<input ref={picker} style={control} type="file" accept="image/jpeg,image/png" disabled={disabled || !!file || !!editing || !!removing}
      onChange={async e=>{const selected=e.currentTarget.files?.[0];if(!selected||disabled||mode.current!=='idle')return;mode.current='selection';selectionPending.current=true;const job=++generation.current.value;setPreparing(true);setError(false);
        try{const ready=await preparePhoto(selected);if(job===generation.current.value)setFile(ready);}catch{if(job===generation.current.value){mode.current='idle';setError(true);}}finally{if(job===generation.current.value){selectionPending.current=false;setPreparing(false);}}}}/></label>
    {url&&<img src={url} alt={language==='sv'?'Valt foto före uppladdning':'Selected photo before upload'} style={{width:'100%',maxHeight:280,objectFit:'contain'}}/>}
    {(file||editing)&&<><label>{t.caption}<textarea ref={captionField} style={{...control,width:'100%',boxSizing:'border-box'}} value={caption} disabled={disabled} onChange={e=>setCaption(e.target.value)}/></label>
      <label style={control}><input type="checkbox" checked={include} disabled={disabled} onChange={e=>setInclude(e.target.checked)}/>{t.pdf}</label>
      {comparison!==null&&<p role="status">{language==='sv'?'Nu sparad bildtext: ':'Currently saved caption: '}{comparison}<br/>{language==='sv'?'Ditt förslag finns kvar ovan. Granska och spara eller kasta det.':'Your proposal remains above. Review and save it, or discard it.'}</p>}
      {button(editing?t.save:t.upload,()=>{if(!validCaption(caption)){setError(true);return;}void controller.write(editing?'photo_update':'photo_upload',caption,include,editing??undefined,file??undefined);},disabled||missing)}
      {button(t.cancel,()=>{if(window.confirm(language==='sv'?'Kasta osparade ändringar?':'Discard unsaved changes?'))clear();})}</>}
    {error&&<p role="alert">{t.error}</p>}<p role="status" aria-live="polite">{preparing?t.working:state.feedback==='limit'?
      (language==='sv'?'Berättelsen kan ha högst tio foton. Pågående uppladdningar och borttagningar räknas också.':'This story can have up to ten photos. Uploads and removals still in progress also count.'):
      state.feedback==='unsent'?(language==='sv'?'Försöket skickades inte eller avvisades innan det startade. Vänta en stund och välj Försök igen.':'The attempt was not sent or was rejected before it started. Wait briefly, then choose Try again.'):
      state.feedback==='terminal'?(language==='sv'?'Det sparade resultatet bekräftar att försöket misslyckades. Dina ändringar finns kvar. Granska innan ett nytt försök.':'The saved result confirms this attempt failed. Your changes are kept. Review before a new attempt.'):
      state.feedback==='rejected'?t.error:t[state.feedback]}</p>
    {(state.feedback==='rejected'||state.feedback==='limit')&&button(t.cancel,()=>{controller.discardRejected();clear();},blocked||state.busy)}
    {state.intention&&<>{button(t.check,()=>{void controller.check();},blocked||state.busy)}
      {state.outcome==='unsent'&&button(language==='sv'?'Försök igen':'Try again',()=>{void controller.retry();},blocked||state.busy)}
      {state.feedback==='conflict'&&button(t.list,()=>{void review();},blocked||state.busy)}
      {state.outcome==='terminal'&&button(language==='sv'?'Granska inför ett nytt försök':'Review before a new attempt',()=>{void review(true);},blocked||state.busy)}
      {!state.completed&&state.outcome!=='terminal'&&button(t.reconcile,()=>{void controller.check(true);},blocked||state.busy)}
      {state.completed&&state.feedback==='saved'&&button(t.done,()=>{controller.finish();clear();},blocked||state.busy)}</>}
    {button(t.list,()=>{void controller.list();},blocked||state.busy||pdfLocked)}
    {state.items.map(photo=><article key={`${photo.photo_id}:${photo.version}`} style={{display:'grid',gridTemplateColumns:'minmax(0, 1fr)',minWidth:0,gap:12,padding:16,border:'1px solid #d9d4c9',borderRadius:16}}>
      <PrivatePhoto photo={photo} client={client} scope={scope} language={language}/><p>{photo.caption}</p>
      {button(t.edit,()=>{if(mode.current!=='idle')return;mode.current='edit';setEditing({...photo});setCaption(photo.caption);setInclude(photo.include_in_pdf);},disabled||!!file||!!editing||!!removing)}
      {button(t.remove,()=>{if(mode.current!=='idle')return;mode.current='remove';removeTrigger.current=document.activeElement as HTMLButtonElement;setRemoving({...photo});},disabled||!!file||!!editing||!!removing)}
      {removing?.photo_id===photo.photo_id&&<div role="group" aria-label={t.confirm}><p>{t.confirm}</p>{button(t.yes,()=>{void controller.write('photo_delete','',false,removing);})}{button(t.no,()=>{mode.current='idle';setRemoving(null);})}</div>}
    </article>)}
    {state.cursor&&button(t.more,()=>{void controller.list(true);},blocked||state.busy||pdfLocked)}<p>{t.privacy}</p>
    <PhotoPdfPreview language={language} scope={scope} photos={state.items} photoSource={fixture}
      blocked={blocked||preparing||state.busy||!!state.intention||!!file||!!editing||!!removing}
      reviewKey={reviewKey} reviewText={reviewText} pendingReview={pendingReview} readReviewState={readReviewState} onReview={onReview} onLocked={setPdfLocked}/>
  </section>;
}
export function PrivatePhoto({photo,client,scope,language}:{photo:Photo;client:ReturnType<typeof createPhotoClient>;scope:ReturnType<typeof createPassageFixture>['scope'];language:Language}) {
  const [preview,setPreview]=useState<{photo:Photo;client:typeof client;scope:typeof scope;url:string}|null>(null);
  useEffect(()=>{let active=true;const urls=new PreviewUrls(),abort=new AbortController();
    void client.content({...scope,signal:abort.signal},photo).then(bytes=>{if(active)setPreview({photo,client,scope,url:urls.replace(new Blob([new Uint8Array(bytes)],{type:'image/jpeg'}))});bytes.fill(0);}).catch(()=>{});
    return()=>{active=false;abort.abort();urls.dispose();};},[client,scope,photo]);
  return preview?.photo===photo&&preview.client===client&&preview.scope===scope?<img src={preview.url} alt={photo.caption || (language==='sv'?'Sparat foto':'Saved photo')} style={{width:'100%',maxHeight:280,objectFit:'contain'}}/>:<span role="status">{language==='sv'?'Förhandsvisning inte tillgänglig':'Preview unavailable'}</span>;
}
