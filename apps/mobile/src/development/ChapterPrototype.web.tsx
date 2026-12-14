import { useRef,useState } from 'react';
import type { Language } from '../i18n';
type Chapter={localId:string;title:string;text:string;photo:'none'|'cover'|'end'};
/** Deliberately local identities; these are not story-draft versions or API IDs. */
export default function ChapterPrototype({language}:{language:Language}) {
  const sv=language==='sv';const [chapters,setChapters]=useState<Chapter[]>([{localId:'example-childhood',title:'Barndom',text:'En påhittad sommardag vid sjön.',photo:'none'},{localId:'example-travel',title:'Resor',text:'En påhittad resa till havet.',photo:'none'}]);
  const [current,setCurrent]=useState(chapters[0].localId),[edit,setEdit]=useState<Chapter|null>(null);
  const heading=useRef<HTMLHeadingElement>(null);const chapter=chapters.find(c=>c.localId===current)!;
  const control={minHeight:56,padding:12,fontSize:'1.25rem',width:'100%',maxWidth:'100%',boxSizing:'border-box' as const,borderRadius:12,border:'1px solid #365e4c',background:'#fffaf3',color:'#123c2f'};
  const select=(id:string)=>{if(edit&&!window.confirm(sv?'Kasta osparade kapiteländringar?':'Discard unsaved chapter changes?'))return;setEdit(null);setCurrent(id);heading.current?.focus();};
  const move=(offset:number)=>{const index=chapters.findIndex(c=>c.localId===current),next=index+offset;if(edit||next<0||next>=chapters.length)return;setChapters(old=>{const copy=[...old];[copy[index],copy[next]]=[copy[next],copy[index]];return copy;});};
  const index=chapters.findIndex(c=>c.localId===current);
  return <details><summary style={control}>{sv?'Prototyp: kapitel och bildplacering':'Prototype: chapters and photo placement'}</summary>
    <p role="note">{sv?'Endast lokalt utkast. Inget sparas eller exporteras. Backendstöd för kapitel och stabil bildplacering saknas.':'Local prototype only. Nothing is persisted or exported. Chapter contracts and stable inline photo anchors are missing.'}</p>
    <nav aria-label={sv?'Exempelkapitel':'Sample chapters'}>{chapters.map(c=><button key={c.localId} style={control} aria-current={c.localId===current?'page':undefined} onClick={()=>select(c.localId)}>{c.title}</button>)}</nav>
    <h3 ref={heading} tabIndex={-1}>{chapter.title}</h3>
    {edit?<><label>{sv?'Kapitelnamn':'Chapter name'}<input style={control} value={edit.title} maxLength={120} onChange={e=>setEdit({...edit,title:e.target.value})}/></label>
      <label>{sv?'Kapiteltext':'Chapter text'}<textarea style={{...control,minHeight:160}} value={edit.text} maxLength={20000} onChange={e=>setEdit({...edit,text:e.target.value})}/></label>
      <label>{sv?'Bildplacering (endast platshållare)':'Photo position (placeholder only)'}<select style={control} value={edit.photo} onChange={e=>setEdit({...edit,photo:e.target.value as Chapter['photo']})}><option value="none">{sv?'Ingen bild':'No photo'}</option><option value="cover">{sv?'Före kapiteltexten':'Before chapter text'}</option><option value="end">{sv?'Efter kapiteltexten':'After chapter text'}</option></select></label>
      <button style={control} disabled={!edit.title.trim()||!edit.text.trim()} onClick={()=>{setChapters(old=>old.map(c=>c.localId===edit.localId?edit:c));setEdit(null);heading.current?.focus();}}>{sv?'Behåll lokalt utkast':'Keep local draft'}</button>
      <button style={control} onClick={()=>select(current)}>{sv?'Avbryt':'Cancel'}</button></>:<>
      {chapter.photo==='cover'&&<p>{sv?'[Platshållare för foto före texten]':'[Photo placeholder before text]'}</p>}<p style={{whiteSpace:'pre-wrap'}}>{chapter.text}</p>
      {chapter.photo==='end'&&<p>{sv?'[Platshållare för foto efter texten]':'[Photo placeholder after text]'}</p>}
      <button style={control} onClick={()=>setEdit({...chapter})}>{sv?'Ändra namn, text och placering':'Edit name, text and placement'}</button>
      <button style={control} disabled={index===0} onClick={()=>move(-1)}>{sv?'Flytta tidigare':'Move earlier'}</button>
      <button style={control} disabled={index===chapters.length-1} onClick={()=>move(1)}>{sv?'Flytta senare':'Move later'}</button></>}
  </details>;
}
