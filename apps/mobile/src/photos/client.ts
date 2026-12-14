import { execute, RealAiError, type RealScope } from '../real-ai/api';
import { validDate, validateStoryProjectId } from '../api/story-projects';
import { parseRetryAdvice } from '../api/backoff';

// Adapter-owned positive evidence, never inferred from an ordinary action 404.
const unsent = new WeakMap<RealAiError, number>();
export const photoRetryAt = (error: unknown) => error instanceof RealAiError ? unsent.get(error) : undefined;

export interface Photo {
  photo_id: string; project_id: string; caption: string; content_type: 'image/jpeg'; byte_size: number;
  width: number; height: number; status: 'ready'; include_in_pdf: boolean; version: number; created_at: string;
}
export type PhotoKind = 'photo_upload' | 'photo_update' | 'photo_delete';
export interface PhotoAction { action_id: string; project_id: string; kind: PhotoKind;
  status: 'in_progress' | 'completed' | 'uncertain' | 'failed'; result: Photo | { photo_id: string; deleted: true } | null; error_code: string | null }
export function validCaption(value: unknown): value is string {
  return typeof value === 'string' && Array.from(value).length <= 500 && !/[\0\uD800-\uDFFF]/u.test(value);
}
const invalid = (): never => { throw new RealAiError('invalid-response'); };
const record = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : invalid();
const integer = (v: unknown, max: number) => Number.isSafeInteger(v) && Number(v) >= 1 && Number(v) <= max;
function identifier(v: unknown): v is string { return typeof v === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v); }
export function decodePhoto(value: unknown, scope: RealScope): Photo {
  const p = record(value);
  if (Object.keys(p).sort().join(',') !== 'byte_size,caption,content_type,created_at,height,include_in_pdf,photo_id,project_id,status,version,width' ||
    !identifier(p.photo_id) || p.project_id !== scope.projectId || !validCaption(p.caption) || p.content_type !== 'image/jpeg' ||
    !integer(p.byte_size, 5242880) || !integer(p.width, 2048) || !integer(p.height, 2048) || p.status !== 'ready' ||
    typeof p.include_in_pdf !== 'boolean' || !integer(p.version, Number.MAX_SAFE_INTEGER) || !validDate(p.created_at)) return invalid();
  return p as unknown as Photo;
}
const codes = new Set(['M2_MEDIA_DISABLED','M2_NOT_CONFIGURED','PHOTO_STORAGE_NOT_CONFIGURED','M2_ACTION_UNCERTAIN',
  'M2_ACTION_IN_PROGRESS','M2_ACTION_FAILED','M2_ACTION_CONFLICT','M2_VERSION_CONFLICT','PHOTO_BUSY','PHOTO_LIMIT_REACHED',
  'PHOTO_FORMAT_UNSUPPORTED','PHOTO_TOO_LARGE','PHOTO_INVALID','M2_CURSOR_INVALID']);
export function createPhotoClient(injection?: { mode: 'offline-fixture'; request: typeof fetch }) {
  const enabled = injection?.mode === 'offline-fixture' && typeof injection.request === 'function';
  const scoped = (s: RealScope) => {
    if (!enabled) throw new RealAiError('configuration', undefined, false, 'M2_MEDIA_DISABLED');
    validateStoryProjectId(s.projectId); return { ...s, request: injection!.request };
  };
  const deleted = (v: unknown, expected?: string) => {
    const r = record(v);
    if (Object.keys(r).sort().join(',') !== 'deleted,photo_id' || !identifier(r.photo_id) || r.deleted !== true || (expected && r.photo_id !== expected)) return invalid();
    return { photo_id: r.photo_id, deleted: true as const };
  };
  async function write<T>(scope: RealScope, path: string, method: 'POST'|'PATCH'|'DELETE', decode: (v:unknown)=>T,
    body: string|FormData|undefined, key:string, upload=false) {
    let dispatched=false, retryHeader:string|null=null, receivedStatus:number|undefined;
    const request:typeof fetch=async (...args)=>{
      dispatched=true;
      const response=await injection!.request(...args);
      receivedStatus=response.status; retryHeader=response.headers.get('retry-after');
      return response;
    };
    try { return await execute({...scope,request},path,method,decode,body,key,undefined,undefined,codes); }
    catch(error) {
      if(error instanceof RealAiError) {
        if(!dispatched && !error.mayHaveWritten && error.kind==='unavailable' && error.retry && error.retry.code===error.code &&
          ((error.status===429&&error.code==='RATE_LIMITED')||(error.status===503&&error.code==='API_BUSY'))) unsent.set(error,error.retry.retryAt);
        // The documented upload admission rejects this exact pair before
        // claiming an action. Neither a header nor an arbitrary 429 proves it.
        if(upload && receivedStatus===429 && error.status===429 && error.code==='PHOTO_BUSY' && !error.operationId) {
          const advice=parseRetryAdvice(503,'API_BUSY',retryHeader)!;
          unsent.set(error,advice.retryAt);
        }
      }
      throw error;
    }
  }
  return {
    enabled,
    async upload(s: RealScope, key: string, file: Blob, caption: string, include: boolean) {
      const o = scoped(s);
      if (!validCaption(caption) || typeof include !== 'boolean' || !['image/jpeg','image/png'].includes(file.type) || !file.size || file.size > 10485760) throw new RealAiError('validation');
      const body = new FormData(); body.append('file', file, file.type === 'image/png' ? 'photo.png' : 'photo.jpg');
      body.append('caption', caption); body.append('include_in_pdf', String(include));
      return write(o, `story-projects/${s.projectId}/photos`, 'POST', v => decodePhoto(v, s), body, key, true);
    },
    async update(s: RealScope, key: string, photo: Photo, caption: string, include: boolean) {
      const o = scoped(s); decodePhoto(photo, s);
      if (!validCaption(caption) || typeof include !== 'boolean') throw new RealAiError('validation');
      return write(o, `photos/${photo.photo_id}`, 'PATCH', v => {
        const p = decodePhoto(v, s); return p.photo_id === photo.photo_id ? p : invalid();
      }, JSON.stringify({expected_version: photo.version, caption, include_in_pdf: include}), key);
    },
    async remove(s: RealScope, key: string, photo: Photo) {
      const o = scoped(s); decodePhoto(photo, s);
      return write(o, `photos/${photo.photo_id}?expected_version=${photo.version}`, 'DELETE', v => deleted(v, photo.photo_id), undefined, key);
    },
    async list(s: RealScope, cursor: string | null = null) {
      const o = scoped(s);
      if (cursor !== null && (!cursor || cursor.length > 1024)) throw new RealAiError('validation');
      return execute(o, `story-projects/${s.projectId}/photos?limit=5${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, 'GET', v => {
        const r = record(v);
        if (Object.keys(r).sort().join(',') !== 'items,next_cursor' || !Array.isArray(r.items) || r.items.length > 5 ||
          !(r.next_cursor === null || (typeof r.next_cursor === 'string' && !!r.next_cursor && r.next_cursor.length <= 1024))) return invalid();
        const items = r.items.map(x => decodePhoto(x, s));
        if (new Set(items.map(p => p.photo_id)).size !== items.length) return invalid();
        return {items, next_cursor: r.next_cursor as string | null};
      }, undefined, undefined, undefined, undefined, codes);
    },
    async content(s: RealScope, photo: Photo) {
      const o = scoped(s); decodePhoto(photo, s);
      return execute(o, `photos/${photo.photo_id}/content`, 'GET', v => {
        const bytes = record(v).bytes;
        if (!(bytes instanceof Uint8Array) || bytes.length !== photo.byte_size || bytes[0] !== 255 || bytes[1] !== 216 || bytes[bytes.length - 2] !== 255 || bytes[bytes.length - 1] !== 217) return invalid();
        return bytes;
      }, undefined, undefined, 'jpeg', undefined, codes);
    },
    async check(s: RealScope, kind: PhotoKind, key: string, reconcile = false): Promise<PhotoAction> {
      const o = scoped(s); validateStoryProjectId(key);
      return execute(o, `actions/by-key/${kind}/${key}${reconcile ? '/reconcile' : ''}`, reconcile ? 'POST' : 'GET', v => {
        const a = record(v);
        if (Object.keys(a).sort().join(',') !== 'action_id,error_code,kind,project_id,result,status' || !identifier(a.action_id) || a.project_id !== s.projectId || a.kind !== kind ||
          !['in_progress','uncertain','completed','failed'].includes(String(a.status)) ||
          !(a.error_code === null || (typeof a.error_code === 'string' && /^[A-Z0-9_]{1,100}$/.test(a.error_code))) ||
          (a.status==='failed' && a.error_code===null)) return invalid();
        const result = a.status === 'completed' ? kind === 'photo_delete' ? deleted(a.result) : decodePhoto(a.result, s) : null;
        if (a.status !== 'completed' && a.result !== null) return invalid();
        return {...a, result} as unknown as PhotoAction;
      }, undefined, undefined, undefined, undefined, codes);
    },
  };
}
export type PhotoClient = ReturnType<typeof createPhotoClient>;
