import type { Photo, PhotoAction } from './client';
import { fixtureJpeg } from './prepare.web';
/** Explicit RAM-only transport. Unknown requests fail closed. */
export function createPhotoFixture(projectId: string) {
  const photos = new Map<string, {photo: Photo; blob: Blob}>(), actions = new Map<string, PhotoAction>();
  const details = new Map<string, {method:string;path:string;body:string;file:Blob|null}>();
  const cursors = new Map<string,string>(); let serial = 100;
  const id = () => `20000000-0000-4000-8000-${String(++serial).padStart(12,'0')}`;
  const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status, headers: {'Content-Type':'application/json'}});
  const error = (code: string, status = 409) => response({error:{code}}, status);
  const request: typeof fetch = async (url, init) => {
    const parsed = new URL(String(url)), path = parsed.pathname, method = init?.method ?? 'GET';
    if (parsed.origin !== 'http://192.168.254.254:8765') throw new Error('Fictional origin only');
    const match = path.match(/^\/api\/v2\/actions\/by-key\/(photo_upload|photo_update|photo_delete)\/([a-f0-9-]+)(\/reconcile)?$/);
    if (match && method === (match[3] ? 'POST' : 'GET')) return actions.get(match[2])?.kind === match[1] ? response(actions.get(match[2])) : error('RESOURCE_NOT_FOUND',404);
    if (method === 'GET' && path === `/api/v2/story-projects/${projectId}/photos`) {
      const limit = Number(parsed.searchParams.get('limit') ?? '20'), cursor = parsed.searchParams.get('cursor');
      if (!Number.isInteger(limit) || limit < 1 || limit > 50 || (cursor && !cursors.has(cursor))) return error('M2_CURSOR_INVALID',422);
      const all = [...photos.values()].map(v => v.photo), anchor = cursor ? cursors.get(cursor) : null;
      const offset = anchor ? all.findIndex(p => p.photo_id === anchor) + 1 : 0;
      if (anchor && !offset) return error('M2_CURSOR_INVALID',422);
      const items = all.slice(offset, offset + limit), next_cursor = offset + items.length < all.length ? id() : null;
      if (next_cursor) cursors.set(next_cursor, items[items.length - 1].photo_id);
      return response({items,next_cursor});
    }
    const photoId = path.match(/^\/api\/v2\/photos\/([a-f0-9-]+)(\/content)?$/)?.[1], saved = photoId ? photos.get(photoId) : undefined;
    if (method === 'GET' && path.endsWith('/content')) return saved ? new Response(saved.blob, {headers:{'Content-Type':'image/jpeg','Cache-Control':'private, no-store'}}) : error('RESOURCE_NOT_FOUND',404);
    const kind = method === 'POST' && path === `/api/v2/story-projects/${projectId}/photos` ? 'photo_upload' : photoId && method === 'PATCH' ? 'photo_update' : photoId && method === 'DELETE' ? 'photo_delete' : null;
    if (!kind) throw new Error('Unknown fictional photo endpoint');
    const key = new Headers(init?.headers).get('Idempotency-Key'); if (!key) return error('VALIDATION_ERROR',422);
    const form=init?.body instanceof FormData ? init.body : null;
    const incomingFile=form?.get('file');
    const detail={method,path:parsed.pathname+parsed.search,body:form?JSON.stringify([form.get('caption'),form.get('include_in_pdf')]):String(init?.body??''),file:incomingFile instanceof Blob?incomingFile:null};
    const prior=details.get(key);
    if(prior) {
      if(prior.method!==detail.method || prior.path!==detail.path || prior.body!==detail.body || !!prior.file!==!!detail.file) return error('M2_ACTION_CONFLICT');
      if(prior.file && detail.file) {
        const a=new Uint8Array(await prior.file.arrayBuffer()),b=new Uint8Array(await detail.file.arrayBuffer());
        if(prior.file.type!==detail.file.type || a.length!==b.length || a.some((v,i)=>v!==b[i])) return error('M2_ACTION_CONFLICT');
      }
    }
    const existing = actions.get(key); if (existing) return existing.status === 'completed' ? response(existing.result) : error(existing.status==='failed'?'M2_ACTION_FAILED':'M2_ACTION_IN_PROGRESS');
    if(kind!=='photo_upload' && !saved) return error('RESOURCE_NOT_FOUND',404);
    const action: PhotoAction = {action_id:id(), project_id:projectId, kind, status:'in_progress',result:null,error_code:null};
    actions.set(key,action);details.set(key,detail);
    if (kind === 'photo_upload') {
      const pending=[...actions.values()].filter(a=>a.kind==='photo_upload'&&a.status==='in_progress').length;
      if (photos.size + pending > 10) { action.status='failed'; action.error_code='PHOTO_LIMIT_REACHED'; return error('PHOTO_LIMIT_REACHED'); }
      const form = init?.body; if (!(form instanceof FormData)) throw new Error('Multipart required');
      const file = form.get('file'); if (!(file instanceof Blob)) throw new Error('File required');
      let prepared: Awaited<ReturnType<typeof fixtureJpeg>>;
      try { prepared = await fixtureJpeg(file); }
      catch { action.status='failed';action.error_code='PHOTO_INVALID';return error('PHOTO_INVALID',422); }
      const photo: Photo = {photo_id:id(),project_id:projectId,caption:String(form.get('caption') ?? ''),include_in_pdf:form.get('include_in_pdf') === 'true',
        content_type:'image/jpeg',byte_size:prepared.blob.size,width:prepared.width,height:prepared.height,status:'ready',version:1,created_at:new Date().toISOString()};
      photos.set(photo.photo_id,{photo,blob:prepared.blob}); action.result={...photo};
    } else {
      const input = method === 'PATCH' ? JSON.parse(String(init?.body)) : {expected_version:Number(parsed.searchParams.get('expected_version'))};
      if (input.expected_version !== saved!.photo.version) { action.status='failed'; action.error_code='M2_VERSION_CONFLICT'; return error('M2_VERSION_CONFLICT'); }
      if (kind === 'photo_delete') { photos.delete(photoId!); action.result={photo_id:photoId!,deleted:true}; }
      else { saved!.photo={...saved!.photo,caption:input.caption,include_in_pdf:input.include_in_pdf,version:saved!.photo.version+1}; action.result={...saved!.photo}; }
    }
    action.status='completed'; return response(action.result,kind === 'photo_upload' ? 201 : 200);
  };
  return {request,
    // RAM-only fixture seam for the separate photo-PDF demonstration.
    readPhoto:(id:string)=>{const value=photos.get(id);return value?{photo:{...value.photo},blob:value.blob}:undefined;},
  };
}
