import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {setup,A,B,PA,PB,SA,SB,hash,role,user,server,rpc,payload,prepare,finish,fail,listPhotos,listPassages,save,source} from './m2-fixtures.mjs';
const code=expected=>error=>error.code===expected;
const day2Setup=()=>setup({through:'20261129164732_m2_media_passages.sql'});

test('M2 implemented transactions: photos, exact passages, isolation and recovery',async t=>{
 const db=await day2Setup();let uploaded,other;
 try{
  await t.test('public wrappers are invokers and anonymous/direct-table writes stay denied',async()=>{
   const defs=(await db.query("SELECT p.proname,p.prosecdef FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND left(p.proname,3)='m2_'")).rows;
   assert.equal(defs.length,9);assert.ok(defs.every(p=>!p.prosecdef));
   for(const name of ['anon','authenticated','service_role'])for(const table of ['m2_actions','m2_story_photos','m2_selected_passages'])
    await assert.rejects(()=>role(db,name,name==='authenticated'?A:null,()=>db.exec(`INSERT INTO public.${table} DEFAULT VALUES`)),code('42501'));
   await assert.rejects(()=>user(db,A,()=>rpc(db,'m2_get_photo_record',[B,randomUUID()],['uuid','uuid'])),code('42501'));
   await assert.rejects(()=>role(db,'anon',null,()=>rpc(db,'m2_list_photos',[PA,20,null,null],['uuid','integer','timestamptz','uuid'])),code('42501'));
   await assert.rejects(()=>role(db,'authenticated',null,()=>rpc(db,'m2_list_photos',[PA,20,null,null],['uuid','integer','timestamptz','uuid'])),code('42501'));
  });
  await t.test('local catalogue audit checks RLS, least-privilege RPC grants and empty definer search paths',async()=>{
   const tables=(await db.query(`SELECT c.relname,c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relkind='r' AND ((n.nspname='public' AND left(c.relname,3)='m2_') OR n.nspname='memy_m2_private')`)).rows;
   assert.equal(tables.length,4);assert.ok(tables.every(t=>t.relrowsecurity));
   const functions=(await db.query(`SELECT p.proname,p.prosecdef,p.proconfig,
    has_function_privilege('anon',p.oid,'EXECUTE') AS anon,has_function_privilege('authenticated',p.oid,'EXECUTE') AS client,
    has_function_privilege('service_role',p.oid,'EXECUTE') AS server,n.nspname
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='memy_m2_private' OR (n.nspname='public' AND left(p.proname,3)='m2_')`)).rows;
   const clients=new Set(['m2_list_photos','m2_list_passages','m2_save_passage','m2_get_action']);
   for(const f of functions){
    assert.equal(f.anon,false);
    if(f.nspname==='public'){assert.equal(f.client,clients.has(f.proname));assert.equal(f.server,!clients.has(f.proname));}
    if(f.prosecdef)assert.ok(f.proconfig?.some(v=>v.startsWith('search_path=')&&['','""'].includes(v.slice('search_path='.length))));
   }
  });
  await t.test('upload claim is durable, hidden until ready and cannot be claimed twice',async()=>{
   const key=randomUUID();uploaded=await prepare(db,{key});
   assert.equal(uploaded.status,'in_progress');assert.ok(uploaded.claim_token);assert.equal(uploaded.photo.status,'pending');
   assert.equal((await listPhotos(db)).items.length,0);
   const replay=await prepare(db,{key});assert.equal(replay.replayed,true);assert.equal(replay.action_id,uploaded.action_id);
   await assert.rejects(()=>prepare(db,{key,digest:hash('changed')}),code('M2001'));
   await assert.rejects(()=>prepare(db,{owner:B,project:PA}),code('P0002'));
   await assert.rejects(()=>finish(db,uploaded,B),code('P0002'));
   await assert.rejects(()=>finish(db,{...uploaded,claim_token:randomUUID()}),code('42501'));
   await assert.rejects(()=>finish(db,uploaded,A,'b'.repeat(64)),code('M2001'));
   const done=await finish(db,uploaded);assert.equal(done.status,'completed');assert.equal(done.result.version,1);
   assert.equal('owner_id' in done.result,false);assert.equal('object_name' in done.result,false);
   assert.deepEqual(await finish(db,uploaded),done);
   assert.equal((await listPhotos(db)).items.length,1);
   other=await prepare(db,{owner:B,project:PB});await finish(db,other,B);
   assert.equal((await listPhotos(db,B,PB)).items.length,1);
   await assert.rejects(()=>listPhotos(db,B,PA),code('P0002'));
  });
  await t.test('metadata updates are version checked and replay cannot overwrite later caption',async()=>{
   const key=randomUUID(),id=uploaded.photo.photo_id;
   const options={project:null,kind:'photo_update',key,photo:id,version:1,body:{caption:'Summer in Malmö'}};
   const changed=await prepare(db,options);assert.equal(changed.result.version,2);
   await assert.rejects(()=>prepare(db,{...options,key:randomUUID()}),code('M2002'));
   await prepare(db,{project:null,kind:'photo_update',photo:id,version:2,body:{caption:'A later caption',include_in_pdf:false}});
   const replay=await prepare(db,options);assert.deepEqual(replay.result,changed.result);
   assert.equal((await listPhotos(db)).items[0].caption,'A later caption');
   assert.equal((await listPhotos(db)).items[0].version,3);
  });
  await t.test('unknown writes retain the same pending resource and can complete without another claim',async()=>{
   const a=await prepare(db);
   await fail(db,a,true);
   const key=(await db.query('SELECT action_key FROM public.m2_actions WHERE action_id=$1',[a.action_id])).rows[0].action_key;
   const recovery=await server(db,()=>rpc(db,'m2_get_photo_action',[A,'photo_upload',key,true],['uuid','text','uuid','boolean']));
   assert.equal(recovery.status,'uncertain');assert.equal(recovery.photo.photo_id,a.photo.photo_id);
   await finish(db,recovery);assert.equal((await listPhotos(db)).items.length,2);
  });
  await t.test('definite upload rejection closes action and releases only its pending metadata',async()=>{
   const a=await prepare(db);await fail(db,a,false);
   assert.equal((await db.query('SELECT count(*)::int AS n FROM public.m2_story_photos WHERE photo_id=$1',[a.photo.photo_id])).rows[0].n,0);
   await assert.rejects(()=>finish(db,a),code('M2007'));
   assert.equal((await db.query('SELECT status FROM public.m2_actions WHERE action_id=$1',[a.action_id])).rows[0].status,'failed');
   assert.equal((await db.query('SELECT count(*)::int AS n FROM memy_m2_private.photo_cleanup_jobs WHERE object_name=$1',[a.photo.object_name])).rows[0].n,1);
  });
  await t.test('delete uses expected revision, hides bytes/metadata, and completion is idempotent',async()=>{
   const a=await prepare(db,{project:null,kind:'photo_delete',photo:uploaded.photo.photo_id,version:3,body:{}});
   assert.equal(a.photo.status,'deleting');assert.equal((await listPhotos(db)).items.length,1);
   await assert.rejects(()=>server(db,()=>rpc(db,'m2_get_photo_record',[A,uploaded.photo.photo_id],['uuid','uuid'])),code('P0002'));
   await fail(db,a,true);const done=await finish(db,a);assert.deepEqual(done.result,{photo_id:uploaded.photo.photo_id,deleted:true});
   assert.deepEqual(await finish(db,a),done);
   assert.equal((await db.query('SELECT count(*)::int AS n FROM public.m2_story_photos WHERE photo_id=$1',[uploaded.photo.photo_id])).rows[0].n,0);
  });
  await t.test('photo slot limit includes pending and deleting rows',async()=>{
   while((await db.query('SELECT count(*)::int AS n FROM public.m2_story_photos WHERE project_id=$1',[PA])).rows[0].n<10)await prepare(db);
   await assert.rejects(()=>prepare(db),code('M2003'));
   assert.equal((await db.query('SELECT count(*)::int AS n FROM public.m2_story_photos WHERE project_id=$1',[PA])).rows[0].n,10);
  });
  await t.test('cursor paging is stable and never crosses projects',async()=>{
   const first=await listPhotos(db,B,PB,1);assert.equal(first.items.length,1);
   assert.equal((await listPhotos(db,B,PB,1,first.items[0].created_at,first.items[0].photo_id)).items.length,0);
   await assert.rejects(()=>listPhotos(db,B,PA,1),code('P0002'));
   await assert.rejects(()=>listPhotos(db,A,PA,51),code('22023'));
  });
  let en,sv,passage;
  await t.test('English/Swedish exact passages create one reviewed memory and preserve original text',async()=>{
   en=await source(db,{text:'We sailed 🛶 to Bristol. We baked bread on Sunday.'});
   sv=await source(db,{owner:B,project:PB,session:SB,text:'Vi reste 🛶 till Malmö. Vi åt blåbär vid sjön.'});
   const excerpt='Vi åt blåbär vid sjön.',start=Array.from(sv.text.slice(0,sv.text.indexOf(excerpt))).length;
   const a=await save(db,{source:en});assert.equal(a.passage.status,'confirmed');
   const key=randomUUID();passage=await save(db,{owner:B,session:SB,key,source:sv,start,end:start+Array.from(excerpt).length,excerpt});
   assert.deepEqual((await save(db,{owner:B,session:SB,key,source:sv,start,end:start+Array.from(excerpt).length,excerpt})).passage,passage.passage);
   assert.equal((await listPassages(db)).items.length,1);assert.equal((await listPassages(db,B,PB)).items.length,1);
   const original=(await db.query('SELECT text FROM public.real_conversation_messages WHERE id=$1',[sv.id])).rows[0].text;
   assert.equal(original,sv.text);assert.notEqual(start,sv.text.indexOf(excerpt));
   const context=await user(db,B,()=>rpc(db,'get_real_story_context',[PB],['uuid']));
   assert.ok(context.source_memories.some(m=>m.memory_id===passage.passage.memory_id));
  });
  await t.test('wrong source/hash/range/role and cross-owner passage writes are refused',async()=>{
   await assert.rejects(()=>save(db,{source:en,sha:'b'.repeat(64)}),code('M2004'));
   await assert.rejects(()=>save(db,{source:en,start:1,end:Array.from(en.text).length+1}),code('M2005'));
   await assert.rejects(()=>save(db,{owner:B,session:SB,source:en}),code('P0002'));
   const assistant=(await db.query("SELECT id,text FROM public.real_conversation_messages WHERE session_id=$1 AND role='assistant'",[SA])).rows[0];
   await assert.rejects(()=>save(db,{source:assistant}),code('P0002'));
   await assert.rejects(()=>listPassages(db,B,PA),code('P0002'));
  });
  await t.test('corrected/omitted memory remains authoritative and same-key replay cannot reconfirm',async()=>{
   const p=passage.passage;
   const changed=await user(db,B,()=>rpc(db,'review_real_memory',[p.memory_id,p.version,'confirmed','Vi åt hallon vid sjön.'],['uuid','integer','text','text']));
   await user(db,B,()=>rpc(db,'review_real_memory',[p.memory_id,changed.version,'rejected',null],['uuid','integer','text','text']));
   await assert.rejects(()=>save(db,{owner:B,session:SB,source:sv,start:p.start_codepoint,end:p.end_codepoint,excerpt:p.excerpt}),code('M2006'));
   const rows=await listPassages(db,B,PB);assert.equal(rows.items[0].status,'rejected');assert.equal(rows.items[0].excerpt,p.excerpt);
   const a=(await db.query("SELECT action_key FROM public.m2_actions WHERE resource_id=$1 AND kind='passage_save'",[p.passage_id])).rows[0];
   const replay=await save(db,{owner:B,session:SB,key:a.action_key,source:sv,start:p.start_codepoint,end:p.end_codepoint,excerpt:p.excerpt});
   assert.equal(replay.passage.status,'rejected');
   const context=await user(db,B,()=>rpc(db,'get_real_story_context',[PB],['uuid']));
   assert.ok(!context.source_memories.some(m=>m.memory_id===p.memory_id));
  });
  await t.test('action recovery excludes nonces, paths, owners and another account',async()=>{
   const a=(await db.query("SELECT action_key FROM public.m2_actions WHERE owner_id=$1 AND kind='photo_upload' LIMIT 1",[A])).rows[0];
   const row=await user(db,A,()=>rpc(db,'m2_get_action',['photo_upload',a.action_key],['text','uuid']));
   assert.equal('claim_token' in row,false);assert.equal('owner_id' in row,false);
   assert.equal(JSON.stringify(row).includes('object_name'),false);
   await assert.rejects(()=>user(db,B,()=>rpc(db,'m2_get_action',['photo_upload',a.action_key],['text','uuid'])),code('P0002'));
  });
  await t.test('project/account cleanup retains private object jobs without retaining captions',async()=>{
   await user(db,B,()=>db.query('DELETE FROM public.books WHERE id=$1',[PB]));
   const jobs=(await db.query('SELECT * FROM memy_m2_private.photo_cleanup_jobs')).rows;
   assert.ok(jobs.some(j=>j.object_name===other.photo.object_name));assert.ok(jobs.every(j=>!('caption' in j)));
   await assert.rejects(()=>user(db,B,()=>db.exec('SELECT * FROM memy_m2_private.photo_cleanup_jobs')),code('42501'));
  });
 }finally{await db.close();}
});

test('implemented empty rollback preserves M1 and removes only the new empty schema',async()=>{
 const db=await day2Setup();
 try{
  const before=(await db.query('SELECT id,user_id,title FROM public.books ORDER BY id')).rows;
  await db.exec(await readFile(new URL('../../docs/milestone2/day2/rollback-local.sql',import.meta.url),'utf8'));
  assert.equal((await db.query("SELECT to_regclass('public.m2_story_photos') AS value")).rows[0].value,null);
  assert.deepEqual((await db.query('SELECT id,user_id,title FROM public.books ORDER BY id')).rows,before);
  assert.ok((await user(db,A,()=>rpc(db,'get_real_story_context',[PA],['uuid']))).project_id===PA);
 }finally{await db.close();}
});

test('implemented rollback refuses pending user data and preserves its action',async()=>{
 const db=await day2Setup();
 try{
  const a=await prepare(db);
  await assert.rejects(()=>db.exec(awaitableRollback),code('55000'));
  await db.exec('ROLLBACK');
  assert.equal((await db.query('SELECT status FROM public.m2_actions WHERE action_id=$1',[a.action_id])).rows[0].status,'in_progress');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM public.m2_story_photos')).rows[0].n,1);
 }finally{await db.close();}
});
const awaitableRollback=await readFile(new URL('../../docs/milestone2/day2/rollback-local.sql',import.meta.url),'utf8');
