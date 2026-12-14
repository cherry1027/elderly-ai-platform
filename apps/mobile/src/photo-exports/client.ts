import { CryptoDigestAlgorithm, digest } from 'expo-crypto';
import { execute, RealAiError, type RealScope } from '../real-ai/api';
import { validDate, validateStoryProjectId } from '../api/story-projects';
import type { StoryExport } from '../api/story-exports';
export interface PhotoSelection {photo_id:string;version:number}
export interface PhotoExportInput {expected_revision:number;photos:PhotoSelection[];include_title_page:boolean;include_page_numbers:boolean}
export interface ExportDraft {draft_id:string;project_id:string;language:'en'|'sv';version:number;revision:number;content:string}
export interface PhotoExport extends Omit<StoryExport,'renderer_version'> {
  renderer_version:'memy_real_photo_pdf_v1'; snapshot_sha256:string; pdf_sha256:string;photos:PhotoSelection[];
}
export interface PhotoPdf {bytes:Uint8Array;exportId:string;version:number;revision:number;filename:string;pageCount:number}
const invalid=():never=>{throw new RealAiError('invalid-response');};
const record=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:invalid();
const positive=(v:unknown,max=2147483647)=>Number.isSafeInteger(v)&&Number(v)>=1&&Number(v)<=max;
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const hash=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const keys=(v:Record<string,unknown>,fields:string)=>Object.keys(v).sort().join(',')===fields.split(',').sort().join(',');
function selections(v:unknown):PhotoSelection[] {
  if(!Array.isArray(v)||v.length>10)invalid();
  const result=(v as unknown[]).map(value=>{const p=record(value);if(!keys(p,'photo_id,version')||!id(p.photo_id)||!positive(p.version))invalid();return {...p} as unknown as PhotoSelection;});
  if(new Set(result.map(p=>p.photo_id)).size!==result.length)invalid();return result;
}
export function freezeExportInput(input:PhotoExportInput):PhotoExportInput {
  if(!keys(record(input),'expected_revision,photos,include_title_page,include_page_numbers')||!positive(input.expected_revision)||
    typeof input.include_title_page!=='boolean'||typeof input.include_page_numbers!=='boolean')throw new RealAiError('validation');
  return Object.freeze({...input,photos:Object.freeze(selections(input.photos).map(p=>Object.freeze(p))) as unknown as PhotoSelection[]});
}
export function decodePhotoExport(value:unknown,scope:RealScope):PhotoExport {
  const v=record(value);
  if(!keys(v,'export_id,project_id,draft_id,draft_version,draft_revision,language,title,format,include_title_page,include_page_numbers,renderer_version,filename,content_sha256,byte_size,page_count,created_at,snapshot_sha256,pdf_sha256,photos')||
    !id(v.export_id)||v.project_id!==scope.projectId||!id(v.draft_id)||v.language!==scope.language||!positive(v.draft_version)||!positive(v.draft_revision)||
    typeof v.title!=='string'||!v.title.trim()||Array.from(v.title).length>120||/[\0\uD800-\uDFFF]/u.test(v.title)||v.format!=='pdf'||
    typeof v.include_title_page!=='boolean'||typeof v.include_page_numbers!=='boolean'||v.renderer_version!=='memy_real_photo_pdf_v1'||
    typeof v.filename!=='string'||v.filename.length>100||!/^memy-[a-z0-9-]+\.pdf$/.test(v.filename)||
    !v.filename.endsWith(`-v${v.draft_version}-r${v.draft_revision}.pdf`)||!hash(v.content_sha256)||!hash(v.snapshot_sha256)||!hash(v.pdf_sha256)||
    !positive(v.byte_size,2000000)||!positive(v.page_count,100)||!validDate(v.created_at))invalid();
  return {...v,photos:selections(v.photos)} as unknown as PhotoExport;
}
export const matchesExport=(m:PhotoExport,d:ExportDraft,i:PhotoExportInput)=>m.draft_id===d.draft_id&&m.draft_version===d.version&&m.draft_revision===i.expected_revision&&
  m.include_title_page===i.include_title_page&&m.include_page_numbers===i.include_page_numbers&&JSON.stringify(m.photos)===JSON.stringify(i.photos);
export async function photoPdfHash(bytes:Uint8Array) {
  const copy=new Uint8Array(bytes);
  try{return Array.from(new Uint8Array(await digest(CryptoDigestAlgorithm.SHA256,copy.buffer)),n=>n.toString(16).padStart(2,'0')).join('');}finally{copy.fill(0);}
}
const codes=new Set(['M2_MEDIA_DISABLED','M2_NOT_CONFIGURED','PHOTO_STORAGE_NOT_CONFIGURED','M2_EXPORT_REVIEW_CHANGED','M2_EXPORT_SOURCE_CHANGED',
  'M2_EXPORT_PHOTO_UNAVAILABLE','M2_EXPORT_PHOTO_TIMEOUT','M2_EXPORT_UNCERTAIN','PDF_BUSY','PDF_INVALID_REQUEST','PDF_UNSUPPORTED_CHARACTER','PDF_GENERATION_FAILED','PDF_GENERATION_TIMEOUT','M2_CURSOR_INVALID']);
export function createPhotoExportClient(injection?:{mode:'offline-fixture';request:typeof fetch}) {
  const enabled=injection?.mode==='offline-fixture'&&typeof injection.request==='function';
  const scoped=(s:RealScope)=>{if(!enabled)throw new RealAiError('configuration');validateStoryProjectId(s.projectId);return {...s,request:injection!.request};};
  const binary=(v:unknown):PhotoPdf=>{
    const {bytes,headers}=record(v);
    if(!(bytes instanceof Uint8Array)||!(headers instanceof Headers)||bytes.length<20||bytes.length>2000000||
      String.fromCharCode(...bytes.subarray(0,5))!=='%PDF-'||!String.fromCharCode(...bytes.subarray(-64)).trimEnd().endsWith('%%EOF'))return invalid();
    const exportId=headers.get('x-memy-export-id'),version=Number(headers.get('x-memy-draft-version')),revision=Number(headers.get('x-memy-draft-revision')),pageCount=Number(headers.get('x-memy-page-count'));
    const filename=/^attachment; filename="(memy-[a-z0-9-]+\.pdf)"$/.exec(headers.get('content-disposition')??'')?.[1];
    if(!id(exportId)||!positive(version)||!positive(revision)||!positive(pageCount,100)||!filename||filename.length>100||!filename.endsWith(`-v${version}-r${revision}.pdf`)||
      headers.get('cache-control')?.toLowerCase().split(',').map(s=>s.trim()).sort().join(',')!=='no-store,private'||headers.get('pragma')!=='no-cache'||headers.get('expires')!=='0'||headers.get('x-content-type-options')!=='nosniff')invalid();
    return {bytes,exportId:exportId!,version,revision,pageCount,filename:filename!};
  };
  const verify=async(pdf:PhotoPdf,m:PhotoExport)=>{
    try{if(pdf.exportId!==m.export_id||pdf.version!==m.draft_version||pdf.revision!==m.draft_revision||pdf.filename!==m.filename||pdf.pageCount!==m.page_count||
      pdf.bytes.length!==m.byte_size||await photoPdfHash(pdf.bytes)!==m.pdf_sha256){pdf.bytes.fill(0);invalid();}return pdf;
    }catch(error){pdf.bytes.fill(0);throw error;}
  };
  return {enabled,verify,
    async create(s:RealScope,draft:ExportDraft,input:PhotoExportInput) {
      const scope=scoped(s),body=freezeExportInput(input);validateStoryProjectId(draft.draft_id);
      if(draft.project_id!==s.projectId||draft.language!==s.language||draft.revision!==body.expected_revision)throw new RealAiError('validation');
      return execute(scope,`story-drafts/${draft.draft_id}/photo-export`,'POST',v=>{
        const pdf=binary(v);if(pdf.version!==draft.version||pdf.revision!==draft.revision)invalid();return pdf;
      },JSON.stringify(body),undefined,'pdf',undefined,codes);
    },
    async list(s:RealScope,cursor:string|null=null) {
      const scope=scoped(s);if(cursor!==null&&(!cursor||cursor.length>1024))throw new RealAiError('validation');
      return execute(scope,`story-projects/${s.projectId}/photo-exports?limit=5${cursor?`&cursor=${encodeURIComponent(cursor)}`:''}`,'GET',v=>{
        const r=record(v);if(!keys(r,'items,next_cursor')||!Array.isArray(r.items)||r.items.length>5||!(r.next_cursor===null||typeof r.next_cursor==='string'&&!!r.next_cursor&&r.next_cursor.length<=1024))invalid();
        const items=(r.items as unknown[]).map(m=>decodePhotoExport(m,s));if(new Set(items.map(m=>m.export_id)).size!==items.length)invalid();
        return {items,next_cursor:r.next_cursor as string|null};
      },undefined,undefined,undefined,undefined,codes);
    },
    async download(s:RealScope,m:PhotoExport) {
      const scope=scoped(s);decodePhotoExport(m,s);
      const pdf=await execute(scope,`photo-exports/${m.export_id}/download`,'GET',binary,undefined,undefined,'pdf',undefined,codes);
      return verify(pdf,m);
    },
  };
}
export type PhotoExportClient=ReturnType<typeof createPhotoExportClient>;
