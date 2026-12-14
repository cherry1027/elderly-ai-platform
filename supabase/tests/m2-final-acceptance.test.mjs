import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {setup,A,B,PA,user,server,rpc,draftFromReviewed,draft,prepare,finish,source} from './m2-fixtures.mjs';

const code=c=>e=>e.code===c;
const load=(db,id,photos=[])=>user(db,A,()=>rpc(db,'m2_load_photo_pdf',[id,1,photos,true,true],['uuid','integer','jsonb','boolean','boolean']));
const record=(db,id,context,photos=[])=>user(db,A,()=>rpc(db,'m2_record_photo_pdf',
 [id,1,photos,true,true,context.snapshot_sha256,'memy-final-v1-r1.pdf',100,1,'a'.repeat(64)],
 ['uuid','integer','jsonb','boolean','boolean','text','text','integer','integer','text']));

test('Day 4: a memory correction blocks new stale photo exports and finalization, not old history',async()=>{
 const db=await setup();
 try{
  const d=await draft(db),photo=await prepare(db);await finish(db,photo);
  const photos=[{photo_id:photo.photo.photo_id,version:1}],before=await load(db,d.draft_id,photos);
  const saved=await record(db,d.draft_id,before,photos);
  const m=d.source_memories[0];
  await user(db,A,()=>rpc(db,'review_real_memory',[m.memory_id,m.memory_version,'confirmed','We lived in Bristol.'],['uuid','integer','text','text']));
  await assert.rejects(()=>load(db,d.draft_id,photos),code('M2010'));
  await assert.rejects(()=>record(db,d.draft_id,before,photos),code('M2010'));
  const old=await user(db,A,()=>rpc(db,'m2_get_photo_pdf',[saved.export_id],['uuid']));
  assert.equal(old.snapshot.content,d.content);
  const next=await draftFromReviewed(db);assert.equal(next.content,'We lived in Bristol.');
  assert.ok((await load(db,next.draft_id,photos)).snapshot_sha256);
 }finally{await db.close();}
});

test('Day 4: leaving out all source memories prevents new photo exports',async()=>{
 const db=await setup();
 try{
  const d=await draft(db),m=d.source_memories[0];
  await user(db,A,()=>rpc(db,'review_real_memory',[m.memory_id,m.memory_version,'rejected',null],['uuid','integer','text','text']));
  await assert.rejects(()=>load(db,d.draft_id),code('M2010'));
  await assert.rejects(()=>user(db,B,()=>rpc(db,'m2_load_photo_pdf',[d.draft_id,1,[],true,true],['uuid','integer','jsonb','boolean','boolean'])),code('P0002'));
 }finally{await db.close();}
});

test('Day 4 replacement keeps private helper ACL and empty search path',async()=>{
 const db=await setup();
 try{
  const row=(await db.query(`SELECT p.prosecdef,p.proconfig,
   has_function_privilege('anon',p.oid,'EXECUTE') AS anon,
   has_function_privilege('authenticated',p.oid,'EXECUTE') AS client,
   has_function_privilege('service_role',p.oid,'EXECUTE') AS server
   FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='memy_m2_private' AND p.proname='pdf_snapshot'`)).rows[0];
  assert.deepEqual(row,{prosecdef:true,proconfig:['search_path=""'],anon:false,client:false,server:false});
  for(const name of ['anon','authenticated','service_role']){
   await assert.rejects(()=>db.exec(`SET ROLE ${name}; SELECT * FROM memy_m2_private.draft_review_snapshots`),code('42501'));
   await db.exec('RESET ROLE');
  }
  const d=await draft(db);assert.ok((await load(db,d.draft_id)).snapshot_sha256);
  await assert.rejects(()=>db.exec("UPDATE memy_m2_private.draft_review_snapshots SET review_sha256=repeat('a',64)"),code('55000'));
 }finally{await db.close();}
});

test('Day 4: a new omission invalidates the photo PDF even when confirmed sources are unchanged',async()=>{
 const db=await setup();
 try{
  const d=await draft(db),before=await user(db,A,()=>rpc(db,'get_real_story_context',[PA],['uuid']));
  const original=await source(db,{text:'I taught a garden class.'});
  // Selecting and then rejecting changes the omission set; existing confirmed
  // draft sources return to exactly the same JSON as before the new selection.
  const {save}=await import('./m2-fixtures.mjs');
  const selected=await save(db,{source:original});
  await user(db,A,()=>rpc(db,'review_real_memory',[selected.passage.memory_id,1,'rejected',null],['uuid','integer','text','text']));
  const after=await user(db,A,()=>rpc(db,'get_real_story_context',[PA],['uuid']));
  assert.deepEqual(before.source_memories,after.source_memories);
  await assert.rejects(()=>load(db,d.draft_id),code('M2010'));
 }finally{await db.close();}
});

test('Day 4: old drafts without a known omission snapshot are not silently backfilled',async()=>{
 const db=await setup({through:'20261130183251_m2_photo_pdf_cleanup.sql'});
 try{
  const d=await draft(db);
  await db.exec(await readFile(new URL('../migrations/20261130210457_m2_pdf_review_freshness.sql',import.meta.url),'utf8'));
  assert.equal((await db.query('SELECT count(*)::int AS n FROM memy_m2_private.draft_review_snapshots')).rows[0].n,0);
  await assert.rejects(()=>load(db,d.draft_id),code('M2010'));
  const next=await draftFromReviewed(db);assert.ok((await load(db,next.draft_id)).snapshot_sha256);
 }finally{await db.close();}
});

const rollback=await readFile(new URL('../../docs/milestone2/day4/rollback-local.sql',import.meta.url),'utf8');
test('Day 4 empty rollback/reapply preserves M1 and the prior M2 tables',async()=>{
 const db=await setup();
 try{
  await db.exec(rollback);
  assert.equal((await db.query("SELECT to_regclass('memy_m2_private.draft_review_snapshots') AS value")).rows[0].value,null);
  assert.ok((await db.query("SELECT to_regclass('public.real_story_drafts') AS value")).rows[0].value);
  assert.ok((await db.query("SELECT to_regclass('public.m2_photo_exports') AS value")).rows[0].value);
  await db.exec(await readFile(new URL('../migrations/20261130210457_m2_pdf_review_freshness.sql',import.meta.url),'utf8'));
  const d=await draft(db);assert.ok((await load(db,d.draft_id)).snapshot_sha256);
 }finally{await db.close();}
});

test('Day 4 rollback refuses to erase existing draft-review evidence',async()=>{
 const db=await setup();
 try{
  const d=await draft(db);
  await assert.rejects(()=>db.exec(rollback),code('55000'));await db.exec('ROLLBACK');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM memy_m2_private.draft_review_snapshots')).rows[0].n,1);
  assert.equal((await load(db,d.draft_id)).snapshot.content,d.content);
 }finally{await db.close();}
});
