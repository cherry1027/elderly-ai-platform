import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {setup,A,B,PA,PB,SB,user,server,role,rpc,draft,prepare,finish,fail,hash} from './m2-fixtures.mjs';

const code=expected=>error=>error.code===expected;
const day3Setup=()=>setup({through:'20261130183251_m2_photo_pdf_cleanup.sql'});
const selection=a=>({photo_id:a.photo.photo_id,version:1});
const load=(db,d,photos=[],revision=1,owner=A)=>user(db,owner,()=>rpc(db,'m2_load_photo_pdf',
 [d.draft_id,revision,photos,true,true],['uuid','integer','jsonb','boolean','boolean']));
const record=(db,d,c,photos=[],owner=A,change={})=>user(db,owner,()=>rpc(db,'m2_record_photo_pdf',
 [d.draft_id,c.snapshot.draft_revision,photos,true,true,c.snapshot_sha256,'memy-local-v1-r1.pdf',
 change.bytes??400,3,change.sha??'a'.repeat(64)],
 ['uuid','integer','jsonb','boolean','boolean','text','text','integer','integer','text']));
const get=(db,id,owner=A)=>user(db,owner,()=>rpc(db,'m2_get_photo_pdf',[id],['uuid']));
const claim=(db,n=1)=>server(db,()=>rpc(db,'m2_claim_photo_cleanup',[n],['integer']));
const ack=(db,j,success)=>server(db,()=>rpc(db,'m2_finish_photo_cleanup',
 [j.job_id,j.claim_token,success],['uuid','uuid','boolean']));
const due=db=>db.exec("UPDATE memy_m2_private.photo_cleanup_jobs SET available_at=now()-interval '1 second'");

test('M2 Day 3: photo PDF snapshots and private cleanup transactions',async t=>{
 const db=await day3Setup();let en,sv,first,second,snapshot,exported;
 try{
  await t.test('catalogue grants, RLS and definer search paths are restricted',async()=>{
   const wrappers=(await db.query(`SELECT p.proname,p.prosecdef,
     has_function_privilege('anon',p.oid,'EXECUTE') AS anon,
     has_function_privilege('authenticated',p.oid,'EXECUTE') AS client,
     has_function_privilege('service_role',p.oid,'EXECUTE') AS server
     FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND left(p.proname,3)='m2_'`)).rows;
   assert.equal(wrappers.length,16);
   const clients=new Set(['m2_list_photos','m2_list_passages','m2_save_passage','m2_get_action',
     'm2_load_photo_pdf','m2_record_photo_pdf','m2_get_photo_pdf','m2_list_photo_pdfs']);
   for(const f of wrappers){assert.equal(f.prosecdef,false);assert.equal(f.anon,false);
    assert.equal(f.client,clients.has(f.proname));assert.equal(f.server,!clients.has(f.proname));}
   const defs=(await db.query(`SELECT proconfig FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
     WHERE n.nspname='memy_m2_private' AND p.prosecdef`)).rows;
   assert.ok(defs.every(f=>f.proconfig.includes('search_path=""')));
   const tables=(await db.query(`SELECT c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
     WHERE c.relkind='r' AND ((n.nspname='public' AND left(c.relname,3)='m2_') OR n.nspname='memy_m2_private')`)).rows;
   assert.equal(tables.length,5);assert.ok(tables.every(t=>t.relrowsecurity));
   for(const r of ['anon','authenticated','service_role']){
    await assert.rejects(()=>role(db,r,r==='authenticated'?A:null,()=>db.exec('SELECT * FROM public.m2_photo_exports')),code('42501'));
    await assert.rejects(()=>role(db,r,r==='authenticated'?A:null,()=>db.exec('DELETE FROM memy_m2_private.photo_cleanup_jobs')),code('42501'));
   }
   await assert.rejects(()=>user(db,A,()=>rpc(db,'m2_claim_photo_cleanup',[1],['integer'])),code('42501'));
  });
  await t.test('English and Swedish snapshots pin owned draft and ordered ready photos',async()=>{
   en=await draft(db);sv=await draft(db,{owner:B,project:PB,session:SB,text:'Vi åt blåbär vid sjön.'});
   first=await prepare(db);await finish(db,first);second=await prepare(db);await finish(db,second);
   snapshot=await load(db,en,[selection(first),selection(second)]);
   assert.equal(snapshot.snapshot.language,'en');assert.equal(snapshot.export,null);
   assert.equal(snapshot.snapshot.content_sha256,hash(snapshot.snapshot.content));
   assert.equal((await load(db,sv,[],1,B)).snapshot.language,'sv');
   await assert.rejects(()=>load(db,en,[],1,B),code('P0002'));
   await assert.rejects(()=>user(db,B,()=>rpc(db,'m2_list_photo_pdfs',[PA,20,null,null],['uuid','integer','timestamptz','uuid'])),code('P0002'));
  });
  await t.test('invalid, repeated, foreign, pending and stale selections never produce an export',async()=>{
   await assert.rejects(()=>load(db,en,[selection(first),selection(first)]),code('22023'));
   await assert.rejects(()=>load(db,en,[{...selection(first),version:2}]),code('M2008'));
   await assert.rejects(()=>load(db,en,[],2),code('M2008'));
   await assert.rejects(()=>load(db,en,[{photo_id:randomUUID(),version:1}]),code('M2009'));
   await assert.rejects(()=>load(db,en,Array(11).fill(selection(first))),code('22023'));
   await assert.rejects(()=>load(db,en,[{...selection(first),url:'https://example.invalid'}]),code('22023'));
   await assert.rejects(()=>load(db,en,[{...selection(first),version:1.5}]),code('22023'));
   const p=await prepare(db);await assert.rejects(()=>load(db,en,[selection(p)]),code('M2009'));
   await fail(db,p,false);
  });
  await t.test('repeated export writes deduplicate and historical records cannot be rewritten',async()=>{
   const photos=[selection(first),selection(second)];exported=await record(db,en,snapshot,photos);
   assert.deepEqual(await record(db,en,snapshot,photos),exported);
   assert.equal((await load(db,en,photos)).export.export_id,exported.export_id);
   assert.equal(exported.photos[0].photo_id,first.photo.photo_id);
   assert.equal('owner_id' in exported,false);assert.equal('object_name' in exported,false);
   await assert.rejects(()=>record(db,en,snapshot,photos,A,{sha:'b'.repeat(64)}),code('M2008'));
   await assert.rejects(()=>db.exec("UPDATE public.m2_photo_exports SET filename='memy-forged.pdf'"),code('55000'));
   await assert.rejects(()=>get(db,exported.export_id,B),code('P0002'));
  });
  await t.test('ordering, captions and inclusion choices change the snapshot without rewriting old captions',async()=>{
   assert.notEqual((await load(db,en,[selection(second),selection(first)])).snapshot_sha256,snapshot.snapshot_sha256);
   await prepare(db,{kind:'photo_update',photo:first.photo.photo_id,version:1,body:{caption:'Ny bildtext'}});
   const updated=[{...selection(first),version:2},selection(second)];
   const next=await load(db,en,updated);assert.notEqual(next.snapshot_sha256,snapshot.snapshot_sha256);
   assert.equal((await get(db,exported.export_id)).snapshot.photos[0].caption,'A fictional summer');
   await assert.rejects(()=>record(db,en,snapshot,[selection(first),selection(second)]),code('M2008'));
   await prepare(db,{kind:'photo_update',photo:first.photo.photo_id,version:2,body:{include_in_pdf:false}});
   await assert.rejects(()=>load(db,en,[{...selection(first),version:3}]),code('M2009'));
  });
  await t.test('title/draft edits during rendering reject stale finalization',async()=>{
   const c=await load(db,en,[]);
   await db.query('UPDATE public.books SET title=$1 WHERE id=$2',['A new title',PA]);
   await assert.rejects(()=>record(db,en,c,[]),code('M2008'));
   const c2=await load(db,en,[]);
   await user(db,A,()=>rpc(db,'edit_real_story_draft',[en.draft_id,1,'We remember the garden too.'],['uuid','integer','text']));
   await assert.rejects(()=>record(db,en,c2,[]),code('M2008'));
   assert.equal((await get(db,exported.export_id)).snapshot.title,'Local English');
  });
  await t.test('photo deletion retires the object and makes its old PDF unavailable',async()=>{
   const a=await prepare(db,{kind:'photo_delete',photo:second.photo.photo_id,version:1,body:{}});
   await finish(db,a);await assert.rejects(()=>get(db,exported.export_id),code('M2009'));
   const tomb=(await db.query('SELECT * FROM memy_m2_private.photo_cleanup_jobs WHERE object_name=$1',[second.photo.object_name])).rows[0];
   assert.ok(tomb.last_confirmed_at);assert.ok(tomb.available_at>new Date());
   assert.equal((await db.query('SELECT count(*)::int AS n FROM public.m2_photo_exports')).rows[0].n,1);
  });
  await t.test('lease claims are bounded, private, exclusive and fenced against stale acknowledgements',async()=>{
   await assert.rejects(()=>claim(db,0),code('22023'));await assert.rejects(()=>claim(db,21),code('22023'));
   await due(db);const j=(await claim(db)).jobs[0];assert.ok(j);
   const other=(await claim(db,20)).jobs;assert.ok(other.every(o=>o.job_id!==j.job_id));
   await assert.rejects(()=>ack(db,{...j,claim_token:randomUUID()},true),code('M2007'));
   assert.deepEqual(await ack(db,j,false),{recorded:true});
   await assert.rejects(()=>ack(db,j,true),code('M2007'));
   const state=(await db.query('SELECT * FROM memy_m2_private.photo_cleanup_jobs WHERE job_id=$1',[j.job_id])).rows[0];
   assert.equal(state.last_error_code,'PHOTO_STORAGE_UNAVAILABLE');assert.ok(state.available_at>new Date());
   await due(db);const newer=(await claim(db,20)).jobs.find(o=>o.job_id===j.job_id);assert.ok(newer);
   assert.notEqual(newer.claim_token,j.claim_token);await assert.rejects(()=>ack(db,j,true),code('M2007'));
   await ack(db,newer,true);
   assert.equal((await db.query('SELECT count(*)::int AS n FROM memy_m2_private.photo_cleanup_jobs WHERE job_id=$1',[j.job_id])).rows[0].n,1);
  });
  await t.test('worker lease expiry permits recovery without deleting referenced photos',async()=>{
   await db.exec("UPDATE memy_m2_private.photo_cleanup_jobs SET lease_until=now()-interval '1 second',available_at=now()-interval '1 second' WHERE claim_token IS NOT NULL");
   const jobs=(await claim(db,20)).jobs;
   for(const j of jobs)await ack(db,j,true);
   await db.query("INSERT INTO memy_m2_private.photo_cleanup_jobs(object_name,available_at) VALUES($1,now()-interval '1 second')",[first.photo.object_name]);
   await due(db);const after=(await claim(db,20)).jobs;assert.ok(after.every(j=>j.object_name!==first.photo.object_name));
  });
  await t.test('account/project cascades preserve tombstones, while exports and image metadata disappear',async()=>{
   const p=await prepare(db,{owner:B,project:PB});await finish(db,p,B);
   await db.query('DELETE FROM auth.users WHERE id=$1',[B]);
   assert.equal((await db.query('SELECT count(*)::int AS n FROM public.m2_story_photos WHERE owner_id=$1',[B])).rows[0].n,0);
   assert.equal((await db.query('SELECT count(*)::int AS n FROM memy_m2_private.photo_cleanup_jobs WHERE object_name=$1',[p.photo.object_name])).rows[0].n,1);
   await user(db,A,()=>db.query('DELETE FROM public.books WHERE id=$1',[PA]));
   assert.equal((await db.query('SELECT count(*)::int AS n FROM public.m2_photo_exports')).rows[0].n,0);
   const status=await server(db,()=>rpc(db,'m2_photo_cleanup_status',[],[]));
   assert.ok(status.total>0);assert.equal(Object.keys(status).sort().join(','),'confirmed,due,leased,retrying,total');
  });
 }finally{await db.close();}
});

const down=await readFile(new URL('../../docs/milestone2/day3/rollback-local.sql',import.meta.url),'utf8');
test('Day 3 empty rollback preserves M1/Day 2 and can be reapplied locally',async()=>{
 const db=await day3Setup();
 try{
  await db.exec(down);
  assert.equal((await db.query("SELECT to_regclass('public.m2_photo_exports') AS value")).rows[0].value,null);
  assert.ok((await db.query("SELECT to_regclass('public.m2_story_photos') AS value")).rows[0].value);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM public.books")).rows[0].n,2);
  await db.exec(await readFile(new URL('../migrations/20261130183251_m2_photo_pdf_cleanup.sql',import.meta.url),'utf8'));
  assert.deepEqual(await server(db,()=>rpc(db,'m2_photo_cleanup_status',[],[])),{total:0,due:0,leased:0,retrying:0,confirmed:0});
 }finally{await db.close();}
});
test('Day 3 rollback refuses queued deletion intent and stored export history',async()=>{
 const db=await day3Setup();
 try{
  const p=await prepare(db);await fail(db,p,false);
  await assert.rejects(()=>db.exec(down),code('55000'));await db.exec('ROLLBACK');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM memy_m2_private.photo_cleanup_jobs')).rows[0].n,1);
  // This is a disposable local DB: clear only the synthetic queue to test the
  // second independent rollback guard. Never run this deletion on hosted data.
  await db.exec('TRUNCATE memy_m2_private.photo_cleanup_jobs');
  const d=await draft(db),c=await load(db,d,[]);await record(db,d,c,[]);
  await assert.rejects(()=>db.exec(down),code('55000'));await db.exec('ROLLBACK');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM public.m2_photo_exports')).rows[0].n,1);
 }finally{await db.close();}
});
