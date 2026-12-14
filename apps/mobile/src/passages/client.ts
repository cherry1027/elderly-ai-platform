import { execute, RealAiError, type RealScope } from '../real-ai/api';
import { validDate, validateStoryProjectId } from '../api/story-projects';
import type { PassageInput } from './selection';

// Evidence local to this adapter, never inferred from an HTTP body or 404.
const unsentAdmissions = new WeakSet<RealAiError>();
export const isUnsentPassageAdmission = (error: unknown): error is RealAiError =>
  error instanceof RealAiError && unsentAdmissions.has(error);

export interface Passage extends PassageInput {
  passage_id: string; project_id: string; session_id: string; memory_id: string;
  status: 'pending' | 'confirmed' | 'rejected'; corrected_value: string | null; version: number; created_at: string;
}
export interface PassageAction {
  action_id: string; project_id: string; kind: 'passage_save';
  status: 'in_progress' | 'uncertain' | 'completed' | 'failed'; result: Passage | null; error_code: string | null;
}
const codes = new Set(['M2_MEDIA_DISABLED', 'M2_NOT_CONFIGURED', 'PHOTO_STORAGE_NOT_CONFIGURED',
  'M2_ACTION_UNCERTAIN', 'M2_ACTION_IN_PROGRESS', 'M2_ACTION_FAILED', 'M2_ACTION_CONFLICT',
  'PASSAGE_SOURCE_CHANGED', 'PASSAGE_RANGE_INVALID', 'PASSAGE_REVIEW_CONFLICT', 'M2_CURSOR_INVALID']);
const invalid = (): never => { throw new RealAiError('invalid-response'); };
function row(value: unknown, keys: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    Object.keys(value).sort().join(',') !== keys.sort().join(',')) return invalid();
  return value as Record<string, unknown>;
}
function id(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
}
function nonblank(value: unknown, limit: number): value is string {
  return typeof value === 'string' && !!value.trim() && Array.from(value).length <= limit && !/[\0\uD800-\uDFFF]/u.test(value);
}
export function decodePassage(value: unknown, scope: RealScope, expected?: PassageInput): Passage {
  const v = row(value, ['passage_id', 'project_id', 'session_id', 'source_message_id', 'source_sha256',
    'start_codepoint', 'end_codepoint', 'excerpt', 'memory_id', 'status', 'corrected_value', 'version', 'created_at']);
  if (!['passage_id', 'project_id', 'session_id', 'source_message_id', 'memory_id'].every(k => id(v[k])) ||
      v.project_id !== scope.projectId || !/^[a-f0-9]{64}$/.test(String(v.source_sha256)) ||
      !Number.isSafeInteger(v.start_codepoint) || !Number.isSafeInteger(v.end_codepoint) ||
      (v.start_codepoint as number) < 0 || (v.end_codepoint as number) > 32000 ||
      (v.end_codepoint as number) <= (v.start_codepoint as number) || !nonblank(v.excerpt, 1000) ||
      Array.from(v.excerpt).length !== (v.end_codepoint as number) - (v.start_codepoint as number) ||
      !['pending', 'confirmed', 'rejected'].includes(String(v.status)) ||
      !(v.corrected_value === null || nonblank(v.corrected_value, 1000)) ||
      !Number.isSafeInteger(v.version) || (v.version as number) < 1 || !validDate(v.created_at)) return invalid();
  if (expected && (v.session_id !== scope.sessionId || Object.entries(expected).some(([k, x]) => v[k] !== x))) return invalid();
  return v as unknown as Passage;
}
function decodeAction(value: unknown, scope: RealScope, expected: PassageInput): PassageAction {
  const v = row(value, ['action_id', 'project_id', 'kind', 'status', 'result', 'error_code']);
  if (!id(v.action_id) || v.project_id !== scope.projectId || v.kind !== 'passage_save' ||
    !['in_progress', 'uncertain', 'completed', 'failed'].includes(String(v.status)) ||
    !(v.error_code === null || (typeof v.error_code === 'string' && /^[A-Z0-9_]{1,100}$/.test(v.error_code)))) return invalid();
  if (v.status !== 'completed' && v.result !== null) return invalid();
  return { ...v, result: v.status === 'completed' ? decodePassage(v.result, scope, expected) : null } as PassageAction;
}
/** No live activation switch: every operation requires explicit fixture injection.
 * The override always replaces scope.request; it can never fall back to fetch. */
export function createPassageClient(injection?: { mode: 'offline-fixture'; request: typeof fetch }) {
  const enabled = injection?.mode === 'offline-fixture' && typeof injection.request === 'function';
  const scoped = (scope: RealScope): RealScope => {
    if (!enabled) throw new RealAiError('configuration', undefined, false, 'M2_MEDIA_DISABLED');
    validateStoryProjectId(scope.projectId); validateStoryProjectId(scope.sessionId);
    return { ...scope, request: injection!.request };
  };
  return {
    enabled,
    async save(scope: RealScope, key: string, input: PassageInput) {
      const options = scoped(scope);
      let dispatched = false;
      const request: typeof fetch = (...args) => { dispatched = true; return injection!.request(...args); };
      try {
        return await execute({ ...options, request }, `story-sessions/${scope.sessionId}/passages`, 'POST',
          v => decodePassage(v, scope, input), JSON.stringify(input), key, undefined, undefined, codes);
      } catch (error) {
        if (!dispatched && error instanceof RealAiError && !error.mayHaveWritten && error.kind === 'unavailable' &&
            error.retry?.code === error.code && ((error.status === 429 && error.code === 'RATE_LIMITED') ||
            (error.status === 503 && error.code === 'API_BUSY'))) unsentAdmissions.add(error);
        throw error;
      }
    },
    async list(scope: RealScope, cursor: string | null = null) {
      const options = scoped(scope);
      if (cursor !== null && (typeof cursor !== 'string' || !cursor || cursor.length > 1024)) throw new RealAiError('validation');
      return execute(options, `story-projects/${scope.projectId}/passages?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, 'GET', v => {
        const value = row(v, ['items', 'next_cursor']);
        if (!Array.isArray(value.items) || value.items.length > 20 || !(value.next_cursor === null ||
          (typeof value.next_cursor === 'string' && value.next_cursor.length > 0 && value.next_cursor.length <= 1024))) return invalid();
        const items = value.items.map(item => decodePassage(item, scope));
        if (new Set(items.map(item => item.passage_id)).size !== items.length) return invalid();
        return { items, next_cursor: value.next_cursor as string | null };
      }, undefined, undefined, undefined, undefined, codes);
    },
    async check(scope: RealScope, key: string, input: PassageInput, reconcile = false) {
      const options = scoped(scope); validateStoryProjectId(key);
      return execute(options, `actions/by-key/passage_save/${key}${reconcile ? '/reconcile' : ''}`,
        reconcile ? 'POST' : 'GET', v => decodeAction(v, scope, input), undefined, undefined, undefined, undefined, codes);
    },
  };
}
export type PassageClient = ReturnType<typeof createPassageClient>;
