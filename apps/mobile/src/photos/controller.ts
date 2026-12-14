import { randomUUID } from 'expo-crypto';
import { RealAiError, type RealScope } from '../real-ai/api';
import { photoRetryAt, validCaption, type Photo, type PhotoClient, type PhotoKind } from './client';

export interface PhotoIntent { key: string; kind: PhotoKind; photo?: Photo; file?: Blob; caption: string; include: boolean }
export interface PhotoState {
  busy: boolean; feedback: 'idle' | 'working' | 'saved' | 'uncertain' | 'failed' | 'conflict' | 'refresh' | 'rejected' | 'limit' | 'unsent' | 'terminal';
  intention: PhotoIntent | null; completed: boolean; items: Photo[]; cursor: string | null;
  outcome: 'none'|'unresolved'|'unsent'|'completed'|'terminal'; retryAt: number;
}
const initial = (): PhotoState => ({busy: false, feedback: 'idle', intention: null, completed: false, items: [], cursor: null,outcome:'none',retryAt:0});
export type PhotoRefresh = {ok:false} | {ok:true; photo?:Photo};
/** Screen-owned intentions. An uncertain write can only be checked, never resubmitted. */
export class PhotoController {
  private state = initial(); private epoch = 0; private disposed = false; private blocked = false;
  private abort: AbortController | null = null; private listeners = new Set<() => void>();
  private versionRejected = false;
  private inputRejected: false | 'rejected' | 'limit' = false;
  constructor(readonly client: PhotoClient, private scope: RealScope, private uuid = randomUUID) {}
  getSnapshot = () => this.state;
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  private emit(next: Partial<PhotoState>) { if (!this.disposed) { this.state = {...this.state, ...next}; this.listeners.forEach(fn => fn()); } }
  activate() { this.disposed = false; }
  updateScope(scope: RealScope) {
    if (scope !== this.scope) { this.interrupt(); this.scope = scope; this.versionRejected = false; this.inputRejected=false; this.emit(initial()); }
  }
  setBlocked(value: boolean) { this.blocked = value; if (value) this.interrupt(); }
  interrupt() {
    this.epoch++; this.abort?.abort();
    this.emit({busy: false, feedback: this.recoveryFeedback(this.state.completed ? this.state.busy ? 'refresh' : this.state.feedback : 'idle')});
  }
  dispose() { this.interrupt(); this.disposed = true; this.state = initial(); this.listeners.clear(); }
  private admitted() { return this.client.enabled && !this.blocked && !this.disposed && !this.state.busy; }
  private recoveryFeedback(fallback: PhotoState['feedback']): PhotoState['feedback'] {
    return this.inputRejected || (this.versionRejected?'conflict':this.state.outcome==='unsent'?'unsent':this.state.outcome==='terminal'?'terminal':this.state.intention&&!this.state.completed?'uncertain':fallback);
  }
  private async run(job: (scope: RealScope, current: () => boolean) => Promise<void>) {
    if (!this.admitted()) return;
    const epoch = ++this.epoch; this.abort = new AbortController();
    const current = () => !this.disposed && epoch === this.epoch;
    this.emit({busy: true, feedback: 'working'});
    try { await job({...this.scope, signal: this.abort.signal}, current); }
    catch (e) { if (current()) {
      if (e instanceof RealAiError && e.status === 409 && e.code === 'M2_VERSION_CONFLICT') this.versionRejected = true;
      if(e instanceof RealAiError && ((e.status===422&&e.code==='PHOTO_INVALID') || (e.status===413&&e.code==='PHOTO_TOO_LARGE') || (e.status===415&&e.code==='PHOTO_FORMAT_UNSUPPORTED'))) this.inputRejected='rejected';
      if(e instanceof RealAiError && e.status===409 && e.code==='PHOTO_LIMIT_REACHED') this.inputRejected='limit';
      this.emit({feedback: this.recoveryFeedback(this.state.completed ? 'refresh' : 'failed')});
    } }
    finally { if (current()) this.emit({busy: false}); }
  }
  async write(kind: PhotoKind, caption: string, include: boolean, photo?: Photo, file?: Blob) {
    if (!this.admitted() || this.state.intention || !validCaption(caption) || (kind === 'photo_upload' ? !file : !photo)) return;
    const intention = Object.freeze({key: this.uuid(), kind, caption, include, photo: photo ? Object.freeze({...photo}) : undefined, file});
    // Synchronous lock, before the first promise/credential read.
    this.emit({intention, completed: false,outcome:'unresolved',retryAt:0});
    await this.dispatch(intention);
  }
  async retry() {
    const intent=this.state.intention;
    if(!intent || this.state.outcome!=='unsent' || !this.admitted() || Date.now()<this.state.retryAt) return;
    this.emit({outcome:'unresolved'});
    await this.dispatch(intent);
  }
  private async dispatch(intention:PhotoIntent) {
    const {kind,file,caption,include,photo}=intention;
    await this.run(async (scope, current) => {
      try {
        if (kind === 'photo_upload') await this.client.upload(scope, intention.key, file!, caption, include);
        else if (kind === 'photo_update') await this.client.update(scope, intention.key, photo!, caption, include);
        else await this.client.remove(scope, intention.key, photo!);
      } catch(error) {
        const retryAt=photoRetryAt(error);
        if(current() && retryAt!==undefined) this.emit({outcome:'unsent',retryAt});
        throw error;
      }
      if (!current()) return;
      if (kind === 'photo_delete') this.emit({items:this.state.items.filter(p=>p.photo_id!==photo!.photo_id)});
      this.emit({completed: true, outcome:'completed', feedback: 'saved'});
      const page = await this.client.list(scope);
      if (current()) this.emit({items: page.items, cursor: page.next_cursor, feedback: 'saved'});
    });
  }
  async check(reconcile = false) {
    const intent = this.state.intention;
    if (!intent) return;
    await this.run(async (scope, current) => {
      const action = await this.client.check(scope, intent.kind, intent.key, reconcile);
      if (!current()) return;
      if (action.status !== 'completed') {
        if(this.state.completed) {this.emit({feedback:'refresh'});return;}
        if(action.status==='failed'){this.versionRejected=false;this.inputRejected=false;}
        this.emit({outcome:action.status==='failed'?'terminal':'unresolved',feedback:action.status==='failed'?'terminal':'uncertain'}); return;
      }
      if (intent.photo && action.result?.photo_id !== intent.photo.photo_id) throw new RealAiError('invalid-response');
      if (intent.kind === 'photo_delete') this.emit({items:this.state.items.filter(p=>p.photo_id!==intent.photo!.photo_id)});
      this.emit({completed: true, outcome:'completed', feedback: 'refresh'});
      // Do not promote historical action.result to current metadata.
      const page = await this.client.list(scope);
      if (current()) this.emit({items: page.items, cursor: page.next_cursor, feedback: 'saved'});
    });
  }
  async list(more = false) {
    await this.run(async (scope, current) => {
      const page = await this.client.list(scope, more ? this.state.cursor : null);
      if (current()) this.emit({items: more ? [...new Map([...this.state.items, ...page.items].map(p => [p.photo_id,p])).values()] : page.items,
        cursor: page.next_cursor, feedback: this.recoveryFeedback(this.state.completed ? 'saved' : 'idle')});
    });
  }
  private async reviewResolved():Promise<PhotoRefresh> {
    const intent=this.state.intention;
    let result:PhotoRefresh={ok:false};
    if(!intent || !this.admitted()) return result;
    await this.run(async (scope,current) => {
      const items:Photo[]=[];let cursor:string|null=null;const seen=new Set<string>();
      // A failed deletion can restore a photo on a later page at a new version.
      if(intent.photo) do {
        const page=await this.client.list(scope,cursor); if(!current())return;
        items.push(...page.items);cursor=page.next_cursor;
        if(cursor && (seen.has(cursor)||seen.size>=10))throw new RealAiError('invalid-response');
        if(cursor)seen.add(cursor);
      } while(cursor);
      if(current()) {
        this.versionRejected=false;this.inputRejected=false;
        result={ok:true,photo:items.find(p=>p.photo_id===intent.photo?.photo_id)};
        this.emit({...(intent.photo?{items,cursor:null}:{}),intention:null,completed:false,outcome:'none',retryAt:0,feedback:'idle'});
      }
    });
    return result;
  }
  async reviewConflict():Promise<PhotoRefresh> {
    return this.versionRejected ? this.reviewResolved() : {ok:false};
  }
  async acknowledgeFailure():Promise<PhotoRefresh> {
    return this.state.outcome==='terminal' ? this.reviewResolved() : {ok:false};
  }
  finish() { if (this.admitted() && this.state.completed && this.state.feedback === 'saved') this.emit({intention: null, completed: false,outcome:'none', feedback: 'idle'}); }
  discardRejected() { if(this.admitted()&&this.inputRejected) {this.inputRejected=false;this.emit({intention:null,outcome:'none',feedback:'idle'});} }
}
