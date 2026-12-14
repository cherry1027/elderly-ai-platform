import type { Photo } from '../photos/client';
import { freezeExportInput, photoPdfHash, type ExportDraft, type PhotoExport, type PhotoExportInput } from './client';
import { samplePhotoPdf } from './sample-pdf.web';
export interface SampleDraft extends ExportDraft {title:string;reviewKey:string}
export function createPhotoExportFixture(projectId:string,photoSource:{readPhoto(id:string):{photo:Photo;blob:Blob}|undefined},readReviewKey?:()=>string) {
  let serial=300,reviewKey='[]';const id=()=>`30000000-0000-4000-8000-${String(++serial).padStart(12,'0')}`;
  const currentReview=()=>readReviewKey?.()??reviewKey;
  const drafts:SampleDraft[]=[{draft_id:id(),project_id:projectId,language:'sv',version:1,revision:1,title:'Ett påhittat sommarminne',content:'Detta är en påhittad berättelse för lokal testning. Vi gick till sjön en sommardag.',reviewKey}];
  const exports=new Map<string,{metadata:PhotoExport;bytes:Uint8Array}>(),identities=new Map<string,string>(),pending=new Set<string>(),cursors=new Map<string,number>();
  const response=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
  const error=(code:string,status=409)=>response({error:{code}},status);
  const pdf=(entry:{metadata:PhotoExport;bytes:Uint8Array},status=200)=>new Response(new Uint8Array(entry.bytes),{status,headers:{'Content-Type':'application/pdf','Cache-Control':'private, no-store',Pragma:'no-cache',Expires:'0','X-Content-Type-Options':'nosniff',
    'X-Memy-Export-Id':entry.metadata.export_id,'X-Memy-Draft-Version':String(entry.metadata.draft_version),'X-Memy-Draft-Revision':String(entry.metadata.draft_revision),'X-Memy-Page-Count':String(entry.metadata.page_count),'Content-Disposition':`attachment; filename="${entry.metadata.filename}"`}});
  const request:typeof fetch=async(url,init)=>{
    const parsed=new URL(String(url)),path=parsed.pathname,method=init?.method??'GET';
    if(parsed.origin !== 'http://192.168.254.254:8765')throw new Error('Fictional origin only');
    if(method==='GET'&&path===`/api/v2/story-projects/${projectId}/photo-exports`){
      const cursor=parsed.searchParams.get('cursor'),limit=Number(parsed.searchParams.get('limit')??20);
      if(!Number.isInteger(limit)||limit<1||limit>50||cursor&&!cursors.has(cursor))return error('M2_CURSOR_INVALID',422);
      const all=[...exports.values()].map(e=>e.metadata),offset=cursor?cursors.get(cursor)!:0,items=all.slice(offset,offset+limit),next_cursor=items.length===limit?id():null;
      if(next_cursor)cursors.set(next_cursor,offset+items.length);return response({items,next_cursor});
    }
    const download=path.match(/^\/api\/v2\/photo-exports\/([a-f0-9-]+)\/download$/);
    if(method==='GET'&&download){const entry=exports.get(download[1]);if(!entry)return error('RESOURCE_NOT_FOUND',404);
      if(entry.metadata.photos.some(p=>!photoSource.readPhoto(p.photo_id))){entry.bytes.fill(0);return error('M2_EXPORT_PHOTO_UNAVAILABLE');}return pdf(entry);}
    const create=path.match(/^\/api\/v2\/story-drafts\/([a-f0-9-]+)\/photo-export$/);
    if(method!=='POST'||!create)throw new Error('Unknown fictional PDF endpoint');
    const draft=drafts.find(d=>d.draft_id===create[1]);if(!draft)return error('RESOURCE_NOT_FOUND',404);
    let input:PhotoExportInput;try{input=freezeExportInput(JSON.parse(String(init?.body)));}catch{return error('PDF_INVALID_REQUEST',422);}
    const validate=()=>draft.reviewKey!==currentReview()?'M2_EXPORT_REVIEW_CHANGED':input.expected_revision!==draft.revision?'M2_EXPORT_SOURCE_CHANGED':
      input.photos.some(p=>{const value=photoSource.readPhoto(p.photo_id);return !value||value.photo.status!=='ready'||!value.photo.include_in_pdf||value.photo.version!==p.version;})?'M2_EXPORT_PHOTO_UNAVAILABLE':null;
    const invalid=validate();if(invalid)return error(invalid);
    // Day 4: current sources are validated before snapshot deduplication. Historical
    // GET downloads deliberately use the separate owned-resource availability rule.
    const identity=JSON.stringify([draft.draft_id,input]);const prior=identities.get(identity);if(prior)return pdf(exports.get(prior)!);
    if(pending.has(identity))return error('M2_EXPORT_UNCERTAIN',503);
    const selected=input.photos.map(p=>photoSource.readPhoto(p.photo_id));
    pending.add(identity);
    let prepared:Uint8Array|undefined,retained=false;
    try{
      const original={...draft};
      const result=await samplePhotoPdf(draft.title,draft.content,selected.map(p=>({caption:p!.photo.caption,blob:p!.blob})),input);
      prepared=result.bytes;const changed=validate();if(changed)return error(changed);
      const metadata:PhotoExport={export_id:id(),project_id:projectId,draft_id:draft.draft_id,draft_version:draft.version,draft_revision:draft.revision,language:draft.language,title:draft.title,format:'pdf',
        include_title_page:input.include_title_page,include_page_numbers:input.include_page_numbers,renderer_version:'memy_real_photo_pdf_v1',filename:`memy-photo-story-v${draft.version}-r${draft.revision}.pdf`,
        content_sha256:await photoPdfHash(new TextEncoder().encode(original.content)),snapshot_sha256:await photoPdfHash(new TextEncoder().encode(identity)),pdf_sha256:await photoPdfHash(result.bytes),byte_size:result.bytes.length,page_count:result.pageCount,created_at:new Date().toISOString(),photos:input.photos.map(p=>({...p}))};
      // Hashing also yields: never commit a snapshot whose sources changed meanwhile.
      const changedAfterHash=validate();if(changedAfterHash)return error(changedAfterHash);
      const entry={metadata,bytes:result.bytes};exports.set(metadata.export_id,entry);identities.set(identity,metadata.export_id);retained=true;return pdf(entry,201);
    }catch(e){return error(e instanceof Error&&e.message==='PDF_UNSUPPORTED_CHARACTER'?'PDF_UNSUPPORTED_CHARACTER':'PDF_INVALID_REQUEST',422);}finally{pending.delete(identity);if(!retained)prepared?.fill(0);}
  };
  return {request,
    drafts:()=>drafts.map(d=>({...d})),setReviewKey:(key:string)=>{reviewKey=key;},
    edit:(draftId:string,content:string)=>{const d=drafts.find(d=>d.draft_id===draftId);if(!d||!content.trim()||content.length>20000)throw new Error('Invalid sample edit');d.content=content;d.revision++;return {...d};},
    updateStory:(content:string)=>{const previous=drafts.at(-1)!;const next={...previous,draft_id:id(),version:previous.version+1,revision:1,reviewKey:currentReview(),content};drafts.push(next);return {...next};},
  };
}
