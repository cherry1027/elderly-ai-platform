import { RealAiError, type RealScope } from '../real-ai/api';
import { freezeExportInput, matchesExport, type ExportDraft, type PhotoExportInput, type PhotoExport, type PhotoExportClient, type PhotoPdf } from './client';
export type ExportFeedback='idle'|'working'|'ready'|'uncertain'|'review'|'source'|'unavailable'|'wait'|'failed'|'checked'|'incomplete'|'completed'|'rejected';
interface Intent {draft:ExportDraft;input:PhotoExportInput}
interface State {busy:boolean;feedback:ExportFeedback;intent:Intent|null;pdf:PhotoPdf|null;history:PhotoExport[];cursor:string|null;retryAllowed:boolean;historyPending:boolean;scanned:number;historical:boolean}
interface Scan {items:PhotoExport[];cursor:string|null;seen:Set<string>;ids:Set<string>;complete:boolean}
const initial=():State=>({busy:false,feedback:'idle',intent:null,pdf:null,history:[],cursor:null,retryAllowed:false,historyPending:false,scanned:0,historical:false});
/** Separate from M1 export history. No automatic generation or write retry. */
export class PhotoExportController {
  private known:ExportFeedback|null=null;private state=initial();private epoch=0;private disposed=false;private blocked=false;private abort:AbortController|null=null;private listeners=new Set<()=>void>();
  private scan:Scan|null=null;private acknowledgedId:string|null=null;
  constructor(readonly client:PhotoExportClient,private scope:RealScope){}
  getSnapshot=()=>this.state;
  subscribe=(f:()=>void)=>{this.listeners.add(f);return()=>{this.listeners.delete(f);};};
  private emit(next:Partial<State>){if(!this.disposed){this.state={...this.state,...next};this.listeners.forEach(f=>f());}}
  private clearPdf(){this.state.pdf?.bytes.fill(0);this.emit({pdf:null,historical:false});}
  private admitted(){return this.client.enabled&&!this.disposed&&!this.blocked&&!this.state.busy;}
  setBlocked(value:boolean){this.blocked=value;if(value)this.interrupt();}
  interrupt(){this.epoch++;this.abort?.abort();this.clearPdf();this.emit({busy:false,retryAllowed:false,feedback:this.known??(this.state.intent?'uncertain':'idle')});}
  replaceScope(scope:RealScope){if(scope!==this.scope){this.interrupt();this.scope=scope;this.known=null;this.scan=null;this.acknowledgedId=null;this.emit(initial());}}
  activate(){this.disposed=false;}
  dispose(){this.interrupt();this.disposed=true;this.known=null;this.scan=null;this.acknowledgedId=null;this.state=initial();this.listeners.clear();}
  private async run(job:(scope:RealScope,current:()=>boolean)=>Promise<void>){
    if(!this.admitted())return;const epoch=++this.epoch;this.abort=new AbortController();const current=()=>!this.disposed&&epoch===this.epoch;
    this.emit({busy:true,feedback:'working'});
    try{await job({...this.scope,signal:this.abort.signal},current);}
    catch(error){if(current()){
      const e=error instanceof RealAiError?error:null;
      const feedback:ExportFeedback=e?.status===409&&e.code==='M2_EXPORT_REVIEW_CHANGED'?'review':e?.status===409&&e.code==='M2_EXPORT_SOURCE_CHANGED'?'source':
        e?.status===409&&e.code==='M2_EXPORT_PHOTO_UNAVAILABLE'?'unavailable':e?.status===503&&e.code==='PDF_BUSY'?'wait':
        e?.status===422&&['PDF_INVALID_REQUEST','PDF_UNSUPPORTED_CHARACTER'].includes(e.code??'')?'rejected':this.state.intent?'uncertain':'failed';
      if(!this.rejectedSource()&&['review','source','unavailable','rejected'].includes(feedback))this.known=feedback;
      this.emit({feedback:this.known??feedback,retryAllowed:false});
    }}finally{if(current())this.emit({busy:false});}
  }
  async create(draft:ExportDraft,input:PhotoExportInput){
    if(!this.admitted()||this.state.intent)return;
    const intent=Object.freeze({draft:Object.freeze({...draft}),input:freezeExportInput(input)});this.clearPdf();this.emit({intent,retryAllowed:false});await this.send(intent);
  }
  private async send(intent:Intent){
    this.known=null;this.scan=null;this.acknowledgedId=null;
    await this.run(async(scope,current)=>{
      const pdf=await this.client.create(scope,intent.draft,intent.input);
      try{
        if(!current())return;
        // Positive creation acknowledgement is distinct from a lost write response.
        // Locate its exact ID; unrelated later history need not be exhausted.
        this.acknowledgedId=pdf.exportId;this.known='completed';
        const all=await this.currentHistory(scope,current,m=>m.export_id===pdf.exportId);if(!all)return;
        const metadata=all.find(m=>m.export_id===pdf.exportId&&matchesExport(m,intent.draft,intent.input));
        if(!metadata)throw new RealAiError('invalid-response');await this.client.verify(pdf,metadata);
        if(current()){this.known='completed';this.emit({pdf,feedback:'ready',retryAllowed:false});}
      }finally{if(!current()||this.state.pdf!==pdf)pdf.bytes.fill(0);}
    });
  }
  private rejectedSource(){return this.known==='review'||this.known==='source';}
  private async currentHistory(scope:RealScope,current:()=>boolean,match:(m:PhotoExport)=>boolean):Promise<PhotoExport[]|null>{
    const scan=this.scan??(this.scan={items:[],cursor:null,seen:new Set(),ids:new Set(),complete:false});
    if(scan.items.some(match)||scan.complete)return scan.items;
    // Bound each explicit check, not the history's lifetime. Commit each validated
    // page only while current; interruption resumes at the last committed cursor.
    for(let pages=0;pages<20;pages++){
      const page=await this.client.list(scope,scan.cursor);if(!current())return null;
      if(page.next_cursor&&scan.seen.has(page.next_cursor)||page.items.some(m=>scan.ids.has(m.export_id))){
        this.scan=null;this.emit({feedback:this.rejectedSource()?this.known!:'incomplete',historyPending:true,retryAllowed:false});return null;
      }
      scan.items.push(...page.items);page.items.forEach(m=>scan.ids.add(m.export_id));scan.cursor=page.next_cursor;scan.complete=page.next_cursor===null;
      if(page.next_cursor)scan.seen.add(page.next_cursor);
      this.emit({history:[...scan.items],cursor:scan.cursor,scanned:scan.items.length,historyPending:!scan.complete});
      if(scan.items.some(match)||scan.complete){this.emit({historyPending:false});return scan.items;}
    }
    this.emit({feedback:this.rejectedSource()?this.known!:'incomplete',historyPending:true,retryAllowed:false});return null;
  }
  async check(){
    const intent=this.state.intent;if(!intent)return;
    await this.run(async(scope,current)=>{
      const match=(m:PhotoExport)=>(!this.acknowledgedId||m.export_id===this.acknowledgedId)&&matchesExport(m,intent.draft,intent.input);
      const all=await this.currentHistory(scope,current,match);if(!all||!current())return;
      // A historical snapshot cannot reverse a verified rejection of this POST.
      if(this.rejectedSource()){this.emit({feedback:this.known!,retryAllowed:false});return;}
      const saved=all.find(match);
      if(saved){const pdf=await this.client.download(scope,saved);if(current()){this.clearPdf();this.known='completed';this.emit({pdf,feedback:'ready',retryAllowed:false});}else pdf.bytes.fill(0);}
      else this.emit({feedback:this.known??'checked',retryAllowed:!this.known});
    });
  }
  async retry(){const intent=this.state.intent;if(!intent||!this.state.retryAllowed||!this.admitted())return;this.emit({retryAllowed:false});await this.send(intent);}
  async list(more=false){await this.run(async(scope,current)=>{
    const page=await this.client.list(scope,more?this.state.cursor:null);if(current())this.emit({history:more?[...new Map([...this.state.history,...page.items].map(m=>[m.export_id,m])).values()]:page.items,cursor:page.next_cursor,
      feedback:this.rejectedSource()?this.known!:this.state.pdf?'ready':this.known??(this.state.intent?'uncertain':'idle')});
  });}
  async download(metadata:PhotoExport){if(!this.admitted()||this.state.intent&&!this.rejectedSource())return;this.clearPdf();await this.run(async(scope,current)=>{
    const pdf=await this.client.download(scope,metadata);if(current())this.emit({pdf,historical:true,feedback:this.rejectedSource()?this.known!:'ready'});else pdf.bytes.fill(0);
  });}
  finish(){if(!this.admitted()||this.state.intent&&!this.state.pdf)return;const historical=this.state.historical;this.clearPdf();if(historical&&this.state.intent){this.emit({feedback:this.known!,retryAllowed:false});return;}this.known=null;this.scan=null;this.acknowledgedId=null;this.emit({intent:null,feedback:'idle',retryAllowed:false,historyPending:false,scanned:0});}
  reviewChanged(){
    if(!this.admitted()||!['review','source','unavailable','rejected'].includes(this.state.feedback))return false;
    this.clearPdf();this.known=null;this.scan=null;this.acknowledgedId=null;this.emit({intent:null,feedback:'idle',retryAllowed:false,historyPending:false,scanned:0});return true;
  }
}
