import { randomUUID } from 'expo-crypto';
import { RealAiError, type RealMessage, type RealScope } from '../real-ai/api';
import { assertSource, hashOriginal, preparePassage, selectOriginal, type PassageInput } from './selection';
import { isUnsentPassageAdmission, type Passage, type PassageAction, type PassageClient } from './client';

export type Feedback = 'idle' | 'selected' | 'invalid' | 'hashing' | 'saving' | 'completed' | 'uncertain' |
  'failed' | 'review' | 'reselect' | 'unavailable' | 'auth' | 'wait' | 'unsent' | 'refreshing' | 'refreshNeeded';
export interface Selection { message: RealMessage; start: number; end: number; excerpt: string }
export interface PassageState {
  feedback: Feedback; busy: boolean; selection: Selection | null;
  intention: { key: string; input: PassageInput } | null; actionStatus: PassageAction['status'] | null;
  result: Passage | null; items: Passage[]; cursor: string | null; listed: boolean;
  saveOutcome: 'none' | 'proven-unsent' | 'unresolved' | 'completed';
}
export interface PassageContext { ownerId: string; scope: RealScope; messages: RealMessage[] }
export function contextIdentity(context: PassageContext) {
  return JSON.stringify([context.ownerId, context.scope.baseUrl, context.scope.projectId, context.scope.sessionId,
    context.scope.language, context.messages.map(m => [m.id, m.project_id, m.session_id, m.role, m.language, m.text])]);
}
const initial = (): PassageState => ({ feedback: 'idle', busy: false, selection: null, intention: null,
  actionStatus: null, result: null, items: [], cursor: null, listed: false, saveOutcome: 'none' });
/** One screen's RAM-only intention. No timers, persistence, automatic write retries or AI. */
export class PassageController {
  private state = initial(); private listeners = new Set<() => void>();
  private epoch = 0; private disposed = false; private abort: AbortController | null = null;
  private activity: 'hash' | 'save' | 'check' | 'list' | null = null;
  private context: PassageContext;
  constructor(readonly client: PassageClient, context: PassageContext,
    private hash = hashOriginal, private uuid = randomUUID, private blocked = false) {
    this.context = this.copy(context);
  }
  private copy(c: PassageContext): PassageContext { return { ...c, scope: { ...c.scope }, messages: c.messages.map(m => ({ ...m })) }; }
  getSnapshot = () => this.state;
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  private publish(next: Partial<PassageState>) {
    if (this.disposed) return;
    this.state = { ...this.state, ...next }; this.listeners.forEach(fn => fn());
  }
  updateContext(context: PassageContext) {
    if (contextIdentity(context) !== contextIdentity(this.context)) {
      this.epoch++; this.abort?.abort(); this.activity = null; this.context = this.copy(context); this.publish(initial());
    }
  }
  activate() { this.disposed = false; }
  setBlocked(blocked: boolean) {
    if (this.blocked === blocked) return;
    this.blocked = blocked;
    if (blocked) this.interrupt();
  }
  dispose() { this.disposed = true; this.epoch++; this.abort?.abort(); this.activity = null; this.state = initial(); this.listeners.clear(); }
  interrupt() {
    const refreshing = this.activity === 'check' && this.state.saveOutcome === 'completed';
    this.epoch++; this.abort?.abort();
    this.activity = null;
    this.publish({ busy: false, feedback: refreshing ? 'refreshNeeded' :
      this.state.saveOutcome === 'completed' ? this.state.feedback :
      this.state.saveOutcome === 'proven-unsent' ? 'unsent' :
      this.state.intention ? 'uncertain' : this.state.selection ? 'selected' : 'idle' });
  }
  select(message: RealMessage, start: number, end: number) {
    if (!this.client.enabled || this.disposed || this.blocked || this.state.busy || this.state.intention) return;
    try {
      const original = this.context.messages.find(m => m.id === message.id);
      if (!original || original.text !== message.text) throw new Error();
      assertSource(original, this.context.scope);
      const range = selectOriginal(original.text, start, end);
      this.publish({ selection: { message: original, start, end, excerpt: range.excerpt }, feedback: 'selected', result: null });
    } catch { this.publish({ selection: null, feedback: 'invalid', result: null }); }
  }
  cancel() {
    // Must be called through the existing guarded-leave UI for an unresolved write.
    this.epoch++; this.abort?.abort();
    this.activity = null;
    this.publish({ ...initial(), items: this.state.items, cursor: this.state.cursor, listed: this.state.listed });
  }
  private begin(activity: NonNullable<PassageController['activity']>) {
    if (!this.client.enabled || this.disposed || this.blocked || this.state.busy || !this.context.ownerId) return null;
    const version = ++this.epoch;
    this.activity = activity;
    this.abort = new AbortController(); this.publish({ busy: true });
    return { scope: { ...this.context.scope, signal: this.abort.signal }, current: () => !this.disposed && version === this.epoch };
  }
  private completed(result: Passage) {
    this.publish({ result, feedback: 'completed', actionStatus: 'completed', saveOutcome: 'completed',
      items: [...this.state.items.filter(p => p.passage_id !== result.passage_id), result] });
  }
  private error(error: unknown, reading = false) {
    const e = error instanceof RealAiError ? error : null;
    if (!reading && isUnsentPassageAdmission(error)) {
      this.publish({ saveOutcome: 'proven-unsent', feedback: 'unsent' }); return;
    }
    // Documented feature-off codes take precedence over generic recovery advice.
    if (e?.status === 503 && ['M2_MEDIA_DISABLED', 'M2_NOT_CONFIGURED', 'PHOTO_STORAGE_NOT_CONFIGURED'].includes(e.code ?? '')) {
      this.publish({ feedback: 'unavailable' }); return;
    }
    if (e?.kind === 'authentication') { this.publish({ feedback: 'auth' }); return; }
    if (reading && e?.code === 'M2_CURSOR_INVALID') { this.publish({ cursor: null, feedback: 'failed' }); return; }
    if (e?.retry) { this.publish({ feedback: 'wait' }); return; }
    if (!reading && e?.status === 409 && e.code === 'PASSAGE_REVIEW_CONFLICT') {
      this.publish({ feedback: 'review', intention: null, saveOutcome: 'none' }); return;
    }
    if (!reading && [409, 422].includes(e?.status ?? 0) && ['PASSAGE_SOURCE_CHANGED', 'PASSAGE_RANGE_INVALID'].includes(e?.code ?? '')) {
      this.publish({ feedback: 'reselect', intention: null, saveOutcome: 'none' }); return;
    }
    // Includes missing action after timeout, mismatched payload, key conflict and unknown failures.
    // An explicit check/reconcile can never authorize resubmission.
    this.publish({ feedback: this.state.saveOutcome === 'completed' ? 'refreshNeeded' :
      this.state.saveOutcome === 'proven-unsent' ? 'unsent' : this.state.intention ? 'uncertain' : 'failed' });
  }
  async save() {
    const selected = this.state.selection;
    const retry = this.state.intention && this.state.saveOutcome === 'proven-unsent';
    if (!selected || (this.state.intention ? !retry : this.state.feedback !== 'selected')) return;
    const job = this.begin(retry ? 'save' : 'hash'); if (!job) return;
    if (!retry) this.publish({ feedback: 'hashing' });
    try {
      if (!retry) {
        const key = this.uuid();
        const input = await preparePassage(selected.message, job.scope, selected.start, selected.end, this.hash);
        if (!job.current()) return;
        this.publish({ intention: { key, input: Object.freeze(input) } });
      }
      if (!job.current() || this.blocked) return;
      const intention = this.state.intention!;
      this.activity = 'save';
      this.publish({ feedback: 'saving', actionStatus: null, saveOutcome: 'unresolved' });
      if (!job.current() || this.blocked) return;
      const result = await this.client.save(job.scope, intention.key, intention.input);
      if (job.current()) this.completed(result);
    } catch (error) { if (job.current()) this.error(error); }
    finally { if (job.current()) { this.activity = null; this.publish({ busy: false }); } }
  }
  async check(reconcile = false) {
    const intention = this.state.intention;
    if (!intention) return;
    const job = this.begin('check'); if (!job) return;
    const completed = this.state.saveOutcome === 'completed';
    this.publish(completed ? { feedback: 'refreshing' } : { result: null, actionStatus: null });
    try {
      const action = await this.client.check(job.scope, intention.key, intention.input, reconcile);
      if (!job.current()) return;
      if (action.status === 'completed' && action.result) this.completed(action.result);
      else if (completed) this.publish({ feedback: 'refreshNeeded' });
      else this.publish({ actionStatus: action.status, saveOutcome: 'unresolved', feedback: action.status === 'failed' ? 'failed' : 'uncertain' });
    } catch (error) { if (job.current()) this.error(error, true); }
    finally { if (job.current()) { this.activity = null; this.publish({ busy: false }); } }
  }
  async list(more = false) {
    const cursor = more ? this.state.cursor : null;
    if (more && !cursor) return;
    const job = this.begin('list'); if (!job) return;
    try {
      const page = await this.client.list(job.scope, cursor);
      if (!job.current()) return;
      const items = more ? [...this.state.items] : [];
      for (const item of page.items) {
        const index = items.findIndex(p => p.passage_id === item.passage_id);
        if (index < 0) items.push(item); else items[index] = item;
      }
      this.publish({ items, cursor: page.next_cursor, listed: true });
    } catch (error) { if (job.current()) this.error(error, true); }
    finally { if (job.current()) { this.activity = null; this.publish({ busy: false }); } }
  }
}
