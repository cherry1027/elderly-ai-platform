// Local PostgreSQL primitives and fictional accounts only. Never a hosted URL.
import {readFile,readdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {createHash,randomUUID} from 'node:crypto';
const {PGlite}=createRequire(import.meta.url)('@electric-sql/pglite');
export const A='aa220000-0000-4000-8000-000000000001',B='bb220000-0000-4000-8000-000000000001';
export const PA='cc220000-0000-4000-8000-000000000001',PB='dd220000-0000-4000-8000-000000000001';
export const SA='ee220000-0000-4000-8000-000000000001',SB='ff220000-0000-4000-8000-000000000001';
export const hash=value=>createHash('sha256').update(value,'utf8').digest('hex');
export async function setup({through=null}={}){
 const db=new PGlite();
 await db.exec(`CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
  CREATE SCHEMA auth; CREATE SCHEMA storage; CREATE SCHEMA extensions;
  CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,raw_user_meta_data jsonb DEFAULT '{}');
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
  CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean);
  CREATE TABLE storage.objects(id uuid DEFAULT gen_random_uuid(),bucket_id text,name text);
  ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
  CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE AS $$ SELECT string_to_array(name,'/') $$;
  GRANT USAGE ON SCHEMA public,auth,storage TO anon,authenticated;
  GRANT EXECUTE ON FUNCTION auth.uid() TO anon,authenticated;
  GRANT SELECT,INSERT,UPDATE,DELETE ON storage.objects TO anon,authenticated;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon,authenticated;`);
 const dir=new URL('../migrations/',import.meta.url);
 for(const name of (await readdir(dir)).filter(n=>n.endsWith('.sql')&&(!through||n<=through)).sort()){
  const sql=(await readFile(new URL(name,dir),'utf8')).replace(/^CREATE EXTENSION IF NOT EXISTS pg_(?:cron|net) .*;\s*$/gm,'');
  try{await db.exec(sql);}catch(error){throw new Error(`Local migration failed: ${name}`,{cause:error});}
 }
 await db.query('INSERT INTO auth.users(id,email) VALUES($1,$2),($3,$4)',[A,'m2-english@example.invalid',B,'m2-svenska@example.invalid']);
 await db.query('INSERT INTO public.books(id,user_id,title,language) VALUES($1,$2,$3,$4),($5,$6,$7,$8)',[PA,A,'Local English','en',PB,B,'Lokala svenska','sv']);
 await db.query('INSERT INTO public.conversation_sessions(id,project_id,language) VALUES($1,$2,$3),($4,$5,$6)',[SA,PA,'en',SB,PB,'sv']);
 return db;
}
export async function role(db,name,owner,fn){
 if(!['anon','authenticated','service_role'].includes(name))throw Error('Fixture role denied');
 await db.exec(`SET ROLE ${name}`);
 await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)",[owner??'']);
 try{return await fn();}finally{await db.exec('RESET ROLE;RESET request.jwt.claim.sub');}
}
export const user=(db,who,fn)=>role(db,'authenticated',who,fn);
export const server=(db,fn)=>role(db,'service_role',null,fn);
export async function rpc(db,name,args,types){
 if(!/^[a-z][a-z0-9_]*$/.test(name)||types.some(t=>!['uuid','text','jsonb','integer','boolean','timestamptz'].includes(t)))throw Error('Fixture RPC denied');
 return (await db.query(`SELECT public.${name}(${args.map((_,i)=>`$${i+1}::${types[i]}`).join(',')}) AS result`,args)).rows[0].result;
}
export const payload=(changes={})=>({caption:'A fictional summer',include_in_pdf:true,byte_size:200,width:640,height:480,content_sha256:'a'.repeat(64),...changes});
export const prepare=(db,{owner=A,project=PA,kind='photo_upload',key=randomUUID(),digest=hash(key),photo=null,version=null,body=payload()}={})=>server(db,()=>rpc(db,'m2_prepare_photo_action',
 [owner,project,kind,key,digest,photo,version,body],['uuid','uuid','text','uuid','text','uuid','integer','jsonb']));
export const finish=(db,a,owner=A,sha='a'.repeat(64))=>server(db,()=>rpc(db,'m2_finish_photo_action',[owner,a.action_id,a.claim_token,sha],['uuid','uuid','uuid','text']));
export const fail=(db,a,uncertain=true,owner=A)=>server(db,()=>rpc(db,'m2_fail_photo_action',[owner,a.action_id,a.claim_token,uncertain],['uuid','uuid','uuid','boolean']));
export const listPhotos=(db,owner=A,project=PA,limit=20,time=null,id=null)=>user(db,owner,()=>rpc(db,'m2_list_photos',[project,limit,time,id],['uuid','integer','timestamptz','uuid']));
export const listPassages=(db,owner=A,project=PA)=>user(db,owner,()=>rpc(db,'m2_list_passages',[project,20,null,null],['uuid','integer','timestamptz','uuid']));
export const save=(db,{owner=A,session=SA,key=randomUUID(),source,sha=hash(source.text),start=0,end=Array.from(source.text).length,excerpt=source.text})=>user(db,owner,()=>rpc(db,'m2_save_passage',
 [session,key,source.id,sha,start,end,excerpt],['uuid','uuid','uuid','text','integer','integer','text']));
export async function source(db,{owner=A,project=PA,session=SA,text='We baked bread on Sunday.',typed=false}={}){
 const prov={mode:'real',provider:'openai',model:'offline-fixture',version:1};
 const claim=kind=>server(db,()=>rpc(db,'claim_real_ai_operation',[owner,project,session,kind,randomUUID(),hash(randomUUID())],['uuid','uuid','uuid','text','uuid','text']));
 const complete=(op,data)=>server(db,()=>rpc(db,'complete_real_ai_operation',[owner,op.operation_id,op.claim_token,data,prov],['uuid','uuid','uuid','jsonb','jsonb']));
 const original=typed
  ? {input_text:text}
  : {source_transcript_id:(await complete(await claim('transcription'),{text})).transcript_id};
 const turn=await complete(await claim('conversation'),{...original,assistant_text:'Tell me more.',memories:[]});
 return turn.user_message;
}
export async function draft(db,{owner=A,project=PA,session=SA,text='We baked bread on Sunday.'}={}){
 const original=await source(db,{owner,project,session,text:text.slice(0,900)});
 await save(db,{owner,session,source:original});
 const context=await user(db,owner,()=>rpc(db,'get_real_story_context',[project],['uuid']));
 const operation=await server(db,()=>rpc(db,'claim_real_ai_operation',[owner,project,null,'generation',randomUUID(),hash(randomUUID())],
  ['uuid','uuid','uuid','text','uuid','text']));
 return server(db,()=>rpc(db,'complete_real_ai_operation',[owner,operation.operation_id,operation.claim_token,
  {content:text,source_memories:context.source_memories,model_review:{unsupported_claims:[]}},
  {mode:'real',provider:'openai',model:'offline-fixture',version:1}],['uuid','uuid','uuid','jsonb','jsonb']));
}
// Test-only scripted writer. It consumes actual reviewed SQL context without
// calling AI; this is persistence/review integration, not model quality proof.
export async function draftFromReviewed(db,{owner=A,project=PA}={}){
 const context=await user(db,owner,()=>rpc(db,'get_real_story_generation_context',[project],['uuid']));
 const text=context.source_memories.map(memory=>memory.corrected_value??memory.value).join('\n\n');
 const operation=await server(db,()=>rpc(db,'claim_real_ai_operation',[owner,project,null,'generation',randomUUID(),hash(randomUUID())],
  ['uuid','uuid','uuid','text','uuid','text']));
 return server(db,()=>rpc(db,'complete_real_ai_operation',[owner,operation.operation_id,operation.claim_token,
  {content:text,source_memories:context.source_memories,context_token:context.context_token,
   rejected_details:context.rejected_details,model_review:{unsupported_claims:[]}},
  {mode:'real',provider:'openai',model:'offline-scripted-writer',version:1}],['uuid','uuid','uuid','jsonb','jsonb']));
}
