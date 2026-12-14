// In-memory PostgreSQL proof only. Supabase Auth/Storage are local primitives.
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {createHash,randomUUID} from 'node:crypto';
import {test} from 'node:test';
if(process.env.MEMY_M2_SQL_OFFLINE!=='1') throw new Error('Use the offline runner');
const {PGlite}=createRequire(import.meta.url)('@electric-sql/pglite');
const A='aa000000-0000-4000-8000-000000000001', B='bb000000-0000-4000-8000-000000000001';
const PA='cc000000-0000-4000-8000-000000000001', PB='dd000000-0000-4000-8000-000000000001';
const SA='ee000000-0000-4000-8000-000000000001', SB='ff000000-0000-4000-8000-000000000001';
const hash=text=>createHash('sha256').update(text,'utf8').digest('hex');
const errorCode=code=>error=>error.code===code;
const prov={mode:'real',provider:'openai',model:'offline-sql-fixture',version:1};
async function asRole(db,role,owner,fn){
  await db.exec(`SET ROLE ${role}`);
  await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)",[owner??'']);
  try{return await fn();}finally{await db.exec('RESET ROLE; RESET request.jwt.claim.sub');}
}
const user=(db,owner,fn)=>asRole(db,'authenticated',owner,fn);
async function setup(){
  const db=new PGlite();
  await db.exec(`CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
    CREATE SCHEMA auth; CREATE SCHEMA storage; CREATE SCHEMA extensions;
    CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,raw_user_meta_data jsonb DEFAULT '{}');
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean);
    CREATE TABLE storage.objects(id uuid DEFAULT gen_random_uuid(),bucket_id text,name text);
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ SELECT string_to_array(name,'/') $$;
    GRANT USAGE ON SCHEMA public,auth,storage TO anon,authenticated;
    GRANT EXECUTE ON FUNCTION auth.uid() TO anon,authenticated;
    GRANT SELECT,INSERT,UPDATE,DELETE ON storage.objects TO anon,authenticated;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon,authenticated;`);
  const dir=new URL('../../../supabase/migrations/',import.meta.url);
  // Preserve the Day 1 draft proof against its M1 baseline, before Day 2 exists.
  for(const file of (await readdir(dir)).filter(n=>n.endsWith('.sql') && n<'20261129164732').sort()){
    const sql=(await readFile(new URL(file,dir),'utf8')).replace(/^CREATE EXTENSION IF NOT EXISTS pg_(?:cron|net) .*;\s*$/gm,'');
    try{await db.exec(sql);}catch(error){throw new Error(`Baseline migration failed: ${file}`,{cause:error});}
  }
  await db.query('INSERT INTO auth.users(id,email) VALUES($1,$2),($3,$4)',[A,'m2-a@example.invalid',B,'m2-b@example.invalid']);
  await db.query('INSERT INTO public.books(id,user_id,title,language) VALUES($1,$2,$3,$4),($5,$6,$7,$8)',
    [PA,A,'Local English','en',PB,B,'Lokala svenska','sv']);
  await db.query('INSERT INTO public.conversation_sessions(id,project_id,language) VALUES($1,$2,$3),($4,$5,$6)',[SA,PA,'en',SB,PB,'sv']);
  await db.exec(await readFile(new URL('./schema-draft.sql',import.meta.url),'utf8'));
  return db;
}
async function source(db,owner,project,session,language,text){
  const claim=async kind=>(await db.query('SELECT public.claim_real_ai_operation($1,$2,$3,$4,$5,$6) AS row',
    [owner,project,session,kind,randomUUID(),hash(randomUUID())])).rows[0].row;
  const complete=async(op,payload)=>(await db.query('SELECT public.complete_real_ai_operation($1,$2,$3,$4,$5) AS row',
    [owner,op.operation_id,op.claim_token,payload,prov])).rows[0].row;
  const transcript=await complete(await claim('transcription'),{text});
  const turn=await complete(await claim('conversation'),{source_transcript_id:transcript.transcript_id,
    assistant_text:language==='sv'?'Vad minns du mer?':'What else do you remember?',memories:[]});
  return turn.user_message;
}
async function selection(db,message,owner,excerpt){
  const memory=(await user(db,owner,()=>db.query('SELECT public.save_real_memory_from_message($1,$2,$3) AS row',
    [message.session_id,message.id,excerpt]))).rows[0].row;
  const start=Array.from(message.text.slice(0,message.text.indexOf(excerpt))).length;
  return {passage_id:randomUUID(),owner_id:owner,project_id:message.project_id,session_id:message.session_id,
    source_message_id:message.id,memory_id:memory.id,source_sha256:hash(message.text),
    start_codepoint:start,end_codepoint:start+Array.from(excerpt).length,excerpt};
}
async function insert(db,table,row){
  const keys=Object.keys(row);
  return db.query(`INSERT INTO public.${table}(${keys.join(',')}) VALUES(${keys.map((_,i)=>`$${i+1}`).join(',')}) RETURNING *`,Object.values(row));
}
function photo(owner,project){
  const id=randomUUID();
  return {photo_id:id,owner_id:owner,project_id:project,object_name:`${owner}/${project}/${id}/photo.jpg`,
    byte_size:200,width:640,height:480,content_sha256:'a'.repeat(64),status:'ready'};
}

test('Day 1 draft: ownership, immutable selection, private photos and safe rollback',async t=>{
  const db=await setup();
  try{
    let pa,pb,english,swedish,selEn,selSv;
    await t.test('draft applies after every exact M1 migration with RLS and no client writes',async()=>{
      const rows=(await db.query("SELECT relname,relrowsecurity FROM pg_class WHERE relname IN ('m2_actions','m2_story_photos','m2_selected_passages') ORDER BY relname")).rows;
      assert.equal(rows.length,3);assert.ok(rows.every(r=>r.relrowsecurity));
      for(const role of ['anon','authenticated','service_role']){
        for(const table of ['m2_actions','m2_story_photos','m2_selected_passages']){
          for(const write of [`INSERT INTO public.${table} DEFAULT VALUES`,`UPDATE public.${table} SET owner_id=owner_id`,`DELETE FROM public.${table}`])
            await assert.rejects(()=>asRole(db,role,role==='authenticated'?A:null,()=>db.exec(write)),errorCode('42501'));
        }
      }
      await assert.rejects(()=>user(db,A,()=>db.exec('SELECT claim_token FROM public.m2_actions')),errorCode('42501'));
    });
    await t.test('each user sees only their own photos and foreign-owner metadata is refused',async()=>{
      pa=photo(A,PA);pb=photo(B,PB);
      await insert(db,'m2_story_photos',pa);await insert(db,'m2_story_photos',pb);
      assert.deepEqual((await user(db,A,()=>db.exec('SELECT photo_id FROM public.m2_story_photos')))[0].rows,[{photo_id:pa.photo_id}]);
      assert.deepEqual((await user(db,B,()=>db.exec('SELECT photo_id FROM public.m2_story_photos')))[0].rows,[{photo_id:pb.photo_id}]);
      await assert.rejects(()=>insert(db,'m2_story_photos',photo(A,PB)),errorCode('23514'));
    });
    await t.test('new foreign keys and owner predicates have leading indexes',async()=>{
      const missing=(await db.query(`SELECT c.conrelid::regclass::text AS table_name,a.attname
        FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1]
        WHERE c.contype='f' AND c.conrelid IN ('public.m2_actions'::regclass,
          'public.m2_story_photos'::regclass,'public.m2_selected_passages'::regclass)
        AND NOT EXISTS(SELECT 1 FROM pg_index i WHERE i.indrelid=c.conrelid
          AND i.indisvalid AND i.indpred IS NULL AND i.indkey[0]=a.attnum)`)).rows;
      assert.deepEqual(missing,[]);
    });
    await t.test('image metadata bounds and immutable identity reject invalid privileged writes',async()=>{
      await assert.rejects(()=>insert(db,'m2_story_photos',{...photo(A,PA),width:2049}),errorCode('23514'));
      await assert.rejects(()=>db.query('UPDATE public.m2_story_photos SET owner_id=$1 WHERE photo_id=$2',[B,pa.photo_id]),errorCode('55000'));
      await assert.rejects(()=>db.query("UPDATE public.m2_story_photos SET caption='Changed' WHERE photo_id=$1",[pa.photo_id]),errorCode('55000'));
      await db.query("UPDATE public.m2_story_photos SET caption='Summer',version=version+1 WHERE photo_id=$1",[pa.photo_id]);
    });
    await t.test('new private bucket cannot inherit a broad permissive storage policy',async()=>{
      // Deliberately simulate an unsafe future permissive policy; restrictions still bind.
      await db.exec('CREATE POLICY fictional_broad_read ON storage.objects FOR SELECT TO anon,authenticated USING(true)');
      await db.exec('CREATE POLICY fictional_broad_insert ON storage.objects FOR INSERT TO authenticated WITH CHECK(true)');
      await db.query("INSERT INTO storage.buckets VALUES('memy-story-photos-m2','memy-story-photos-m2',false)");
      await db.query("INSERT INTO storage.objects(bucket_id,name) VALUES('memy-story-photos-m2',$1),('memy-story-photos-m2',$2)",[pa.object_name,pb.object_name]);
      const query=()=>db.query("SELECT name FROM storage.objects WHERE bucket_id='memy-story-photos-m2'");
      assert.deepEqual((await user(db,A,query)).rows,[{name:pa.object_name}]);
      assert.deepEqual((await user(db,B,query)).rows,[{name:pb.object_name}]);
      assert.equal((await asRole(db,'anon',null,query)).rows.length,0);
      await db.query("INSERT INTO storage.objects(bucket_id,name) VALUES('book-images','fictional-legacy-public.jpg')");
      assert.equal((await asRole(db,'anon',null,()=>db.query("SELECT name FROM storage.objects WHERE bucket_id='book-images'"))).rows.length,1);
      await assert.rejects(()=>user(db,A,()=>db.query("INSERT INTO storage.objects(bucket_id,name) VALUES('memy-story-photos-m2',$1)",[pa.object_name+'/raw'])),errorCode('42501'));
    });
    await t.test('English and Swedish selections use exact Unicode code points after emoji',async()=>{
      english=await source(db,A,PA,SA,'en','We sailed 🛶 to Bristol. We baked bread on Sunday.');
      swedish=await source(db,B,PB,SB,'sv','Vi reste 🛶 till Malmö. Vi åt blåbär vid sjön.');
      selEn=await selection(db,english,A,'We baked bread on Sunday.');
      selSv=await selection(db,swedish,B,'Vi åt blåbär vid sjön.');
      await insert(db,'m2_selected_passages',selEn);await insert(db,'m2_selected_passages',selSv);
      const read=()=>db.query('SELECT excerpt FROM public.m2_selected_passages');
      assert.deepEqual((await user(db,A,read)).rows,[{excerpt:selEn.excerpt}]);
      assert.deepEqual((await user(db,B,read)).rows,[{excerpt:selSv.excerpt}]);
      assert.notEqual(selSv.start_codepoint,swedish.text.indexOf(selSv.excerpt));
    });
    await t.test('wrong ranges/hash, assistant messages and cross-owner/session attachments are rejected',async()=>{
      for(const change of [{start_codepoint:selEn.start_codepoint+1,end_codepoint:selEn.end_codepoint+1},
        {source_sha256:'0'.repeat(64)},{owner_id:B},{project_id:PB},{session_id:SB},{memory_id:selSv.memory_id}])
        await assert.rejects(()=>insert(db,'m2_selected_passages',{...selEn,passage_id:randomUUID(),...change}),errorCode('23514'));
      const assistant=(await db.query("SELECT id FROM public.real_conversation_messages WHERE session_id=$1 AND role='assistant'",[SA])).rows[0].id;
      await assert.rejects(()=>insert(db,'m2_selected_passages',{...selEn,passage_id:randomUUID(),source_message_id:assistant}),errorCode('23514'));
      await assert.rejects(()=>insert(db,'m2_selected_passages',{...selEn,passage_id:randomUUID()}),errorCode('23505'));
    });
    await t.test('selection originals cannot change when the reviewed memory is corrected or rejected',async()=>{
      await assert.rejects(()=>db.query("UPDATE public.m2_selected_passages SET excerpt='Rewritten' WHERE passage_id=$1",[selSv.passage_id]),errorCode('55000'));
      const memory=(await db.query('SELECT version FROM public.real_memories WHERE id=$1',[selSv.memory_id])).rows[0];
      const corrected=(await user(db,B,()=>db.query('SELECT public.review_real_memory($1,$2,$3,$4) AS row',
        [selSv.memory_id,memory.version,'confirmed','Vi åt hallon vid sjön.']))).rows[0].row;
      await user(db,B,()=>db.query('SELECT public.review_real_memory($1,$2,$3,$4)',
        [selSv.memory_id,corrected.version,'rejected',null]));
      const sourceText=(await db.query('SELECT text FROM public.real_conversation_messages WHERE id=$1',[swedish.id])).rows[0].text;
      assert.equal(sourceText,swedish.text);assert.equal(memory.version,1);
      assert.equal((await db.query('SELECT excerpt FROM public.m2_selected_passages WHERE passage_id=$1',[selSv.passage_id])).rows[0].excerpt,selSv.excerpt);
      assert.equal((await db.query('SELECT status FROM public.real_memories WHERE id=$1',[selSv.memory_id])).rows[0].status,'rejected');
      await assert.rejects(()=>insert(db,'m2_selected_passages',{...selSv,passage_id:randomUUID()}),errorCode('23514'));
    });
    await t.test('soft-deleted projects hide metadata and private object reads',async()=>{
      await db.query('UPDATE public.books SET is_deleted=true WHERE id=$1',[PA]);
      assert.equal((await user(db,A,()=>db.query('SELECT * FROM public.m2_story_photos'))).rows.length,0);
      assert.equal((await user(db,A,()=>db.query('SELECT * FROM public.m2_selected_passages'))).rows.length,0);
      assert.equal((await user(db,A,()=>db.query("SELECT name FROM storage.objects WHERE bucket_id='memy-story-photos-m2'"))).rows.length,0);
      await db.query('UPDATE public.books SET is_deleted=false WHERE id=$1',[PA]);
    });
    await t.test('rollback refuses nonempty data without deleting M1 or M2 rows',async()=>{
      await assert.rejects(()=>db.exec(awaitableRollback),errorCode('55000'));
      await db.exec('ROLLBACK');
      assert.equal((await db.query('SELECT count(*)::int AS n FROM public.m2_story_photos')).rows[0].n,2);
      assert.equal((await db.query('SELECT count(*)::int AS n FROM public.books')).rows[0].n,2);
    });
  }finally{await db.close();}
});

const awaitableRollback=await readFile(new URL('./rollback-draft.sql',import.meta.url),'utf8');
test('empty draft rollback preserves M1 books, users, functions and policies',async()=>{
  const db=await setup();
  try{
    const before=(await db.query('SELECT id FROM public.books ORDER BY id')).rows;
    await db.exec(awaitableRollback);
    assert.equal((await db.query("SELECT to_regclass('public.m2_story_photos') AS id")).rows[0].id,null);
    assert.deepEqual((await db.query('SELECT id FROM public.books ORDER BY id')).rows,before);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM pg_proc WHERE proname='save_real_memory_from_message'")).rows[0].n,2);
  }finally{await db.close();}
});

test('rollback also refuses orphaned private objects when M2 tables are empty',async()=>{
  const db=await setup();
  try{
    await db.exec("INSERT INTO storage.buckets VALUES('memy-story-photos-m2','memy-story-photos-m2',false)");
    await db.exec("INSERT INTO storage.objects(bucket_id,name) VALUES('memy-story-photos-m2','fictional-pending-object')");
    await assert.rejects(()=>db.exec(awaitableRollback),errorCode('55000'));
    await db.exec('ROLLBACK');
    assert.equal((await db.query("SELECT to_regclass('public.m2_story_photos') IS NOT NULL AS present")).rows[0].present,true);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM storage.objects WHERE bucket_id='memy-story-photos-m2'")).rows[0].n,1);
  }finally{await db.close();}
});
