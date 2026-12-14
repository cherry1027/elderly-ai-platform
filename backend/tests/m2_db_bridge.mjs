// Test-only stdio bridge to in-memory PostgreSQL. No sockets, real keys or users.
import readline from 'node:readline';
import {randomUUID} from 'node:crypto';
import {setup,A,B,PA,PB,SA,SB,role,source,rpc,draft,draftFromReviewed} from '../../supabase/tests/m2-fixtures.mjs';
if(process.env.MEMY_M2_OFFLINE!=='1'||globalThis.__MEMY_M2_SQL_NETWORK_BLOCKED!==true)throw Error('Offline guard required');
const db=await setup();
async function reset(titles={}){
 await db.exec('TRUNCATE public.books CASCADE;TRUNCATE memy_m2_private.photo_cleanup_jobs;');
 await db.query('INSERT INTO public.books(id,user_id,title,language) VALUES($1,$2,$3,$4),($5,$6,$7,$8)',
  [PA,A,titles.en??'Local English','en',PB,B,titles.sv??'Lokala svenska','sv']);
 await db.query('INSERT INTO public.conversation_sessions(id,project_id,language) VALUES($1,$2,$3),($4,$5,$6)',[SA,PA,'en',SB,PB,'sv']);
}
process.stdout.write(JSON.stringify({ready:true})+'\n');
for await(const line of readline.createInterface({input:process.stdin,crlfDelay:Infinity})){
 try{
  const q=JSON.parse(line);let result;
  if(q.op==='close'){await db.close();break;}
  if(q.op==='reset'){await reset(q.titles);result={reset:true};}
  else if(q.op==='source')result=await source(db,{owner:q.language==='sv'?B:A,project:q.language==='sv'?PB:PA,
    session:q.language==='sv'?SB:SA,text:q.text,typed:q.typed});
  else if(q.op==='draft')result=await draft(db,{owner:q.language==='sv'?B:A,project:q.language==='sv'?PB:PA,
    session:q.language==='sv'?SB:SA,text:q.text});
  else if(q.op==='combinable_chapter'){
    const owner=q.language==='sv'?B:A,project=randomUUID(),session=randomUUID();
    await db.query('INSERT INTO public.books(id,user_id,title,language) VALUES($1,$2,$3,$4)',[project,owner,q.title,q.language]);
    await db.query('INSERT INTO public.conversation_sessions(id,project_id,language) VALUES($1,$2,$3)',[session,project,q.language]);
    result=await draft(db,{owner,project,session,text:q.text});
  }
  else if(q.op==='draft_from_reviewed')result=await draftFromReviewed(db,{owner:q.language==='sv'?B:A,project:q.language==='sv'?PB:PA});
  else if(q.op==='original')result=await role(db,'authenticated',q.owner,()=>db.query(
    'SELECT id,text FROM public.real_conversation_messages WHERE id=$1 AND role=\'user\'',[q.id])).then(r=>r.rows);
  else if(q.op==='delete_project'){
    await role(db,'authenticated',q.owner,()=>db.query('DELETE FROM public.books WHERE id=$1',[q.project]));result={deleted:true};
  }else if(q.op==='cleanup_due'){
    await db.exec("UPDATE memy_m2_private.photo_cleanup_jobs SET available_at=now()-interval '1 second',lease_until=NULL,claim_token=NULL");result={due:true};
  }else if(q.op==='edit_draft')result=await role(db,'authenticated',q.owner,()=>rpc(db,'edit_real_story_draft',
    [q.id,q.revision,q.text],['uuid','integer','text']));
  else if(q.op==='stats')result=(await db.query(`SELECT
    (SELECT count(*)::int FROM public.m2_actions) AS actions,
    (SELECT count(*)::int FROM public.m2_story_photos) AS photos,
    (SELECT count(*)::int FROM public.m2_selected_passages) AS passages,
    (SELECT count(*)::int FROM public.real_memories) AS memories,
    (SELECT count(*)::int FROM memy_m2_private.photo_cleanup_jobs) AS cleanup,
    (SELECT count(*)::int FROM public.m2_photo_exports) AS exports`)).rows[0];
  else if(q.op==='review')result=await role(db,'authenticated',q.owner,()=>rpc(db,'review_real_memory',
    [q.id,q.version,q.status,q.correction??null],['uuid','integer','text','text']));
  else if(q.op==='rpc'){
   if(!/^m2_[a-z_]+$/.test(q.name)&&!['review_real_memory','edit_real_story_draft','get_real_story_context',
    'record_real_story_export','get_real_story_export'].includes(q.name))throw Error('Fixture RPC denied');
   const signatures=(await db.query(`SELECT p.proargnames,oidvectortypes(p.proargtypes) AS types
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname=$1`,[q.name])).rows;
   if(signatures.length!==1)throw Error('Fixture RPC missing');
   const s=signatures[0],types=(s.types?s.types.split(', '):[]).map(t=>t==='timestamp with time zone'?'timestamptz':t);
   s.proargnames??=[];
   if(Object.keys(q.payload).sort().join(',')!==s.proargnames.slice().sort().join(','))throw Error('Fixture arguments differ');
   result=await role(db,q.role,q.owner,()=>rpc(db,q.name,s.proargnames.map(n=>q.payload[n]),types));
  }else if(q.op==='read'){
   result=await role(db,'authenticated',q.owner,async()=>{
    if(q.table==='story_projects')return (await db.query(`SELECT id,user_id,title,description,language,status,created_at,updated_at
      FROM public.story_projects WHERE id=$1 AND user_id=$2`,[q.id,q.owner])).rows;
    if(q.table==='conversation_sessions')return (await db.query(`SELECT id,project_id,language,status,created_at,updated_at,ended_at
      FROM public.conversation_sessions WHERE id=$1`,[q.id])).rows;
    const tables={real_memories:['id','project_id','status','session_id'],real_story_drafts:['draft_id','project_id'],
      real_memory_clarifications:['id','fact_id','status'],real_story_edits:['id','draft_id','project_id']};
    const columns=tables[q.table];
    if(columns){
      let where='owner_id=$1',args=[q.owner];
      for(const field of columns){const predicate=q.filters?.[field];if(predicate?.startsWith('eq.')){
        args.push(predicate.slice(3));where+=` AND ${field}=$${args.length}`;}}
      args.push(Number(q.limit??100),Number(q.offset??0));
      const order=q.table==='real_story_drafts'?'created_at,draft_id':'created_at,id';
      return (await db.query(`SELECT * FROM public.${q.table} WHERE ${where} ORDER BY ${order} LIMIT $${args.length-1} OFFSET $${args.length}`,args)).rows;
    }
    throw Error('Fixture table denied');
   });
  }else throw Error('Fixture operation denied');
  process.stdout.write(JSON.stringify({result})+'\n');
 }catch(error){process.stdout.write(JSON.stringify({error:{code:error.code??'FIXTURE_ERROR'}})+'\n');}
}
