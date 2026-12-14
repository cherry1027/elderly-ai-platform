-- Additive M2 media/passages. Local verification only; not applied to hosted Supabase.
-- Public write tables remain denied; narrow owner-checked RPCs follow.
BEGIN;
CREATE SCHEMA memy_m2_private;
REVOKE ALL ON SCHEMA memy_m2_private FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE public.m2_actions (
  action_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES public.books(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('photo_upload','photo_update','photo_delete','passage_save')),
  action_key uuid NOT NULL,
  resource_id uuid NOT NULL,
  request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
  status text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress','completed','failed','uncertain')),
  claim_token uuid NOT NULL DEFAULT gen_random_uuid(),
  result jsonb,
  error_code text CHECK (error_code ~ '^[A-Z0-9_]{1,80}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(owner_id,kind,action_key),
  CHECK ((status='completed' AND result IS NOT NULL AND error_code IS NULL)
    OR (status='in_progress' AND result IS NULL AND error_code IS NULL)
    OR (status IN ('failed','uncertain') AND result IS NULL AND error_code IS NOT NULL))
);
CREATE INDEX m2_actions_project ON public.m2_actions(project_id,created_at,action_id);

CREATE TABLE public.m2_story_photos (
  photo_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES public.books(id) ON DELETE CASCADE,
  bucket_id text NOT NULL DEFAULT 'memy-story-photos-m2' CHECK (bucket_id='memy-story-photos-m2'),
  object_name text NOT NULL UNIQUE,
  caption text NOT NULL DEFAULT '' CHECK (char_length(caption)<=500),
  content_type text NOT NULL DEFAULT 'image/jpeg' CHECK (content_type='image/jpeg'),
  byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 5242880),
  width integer NOT NULL CHECK (width BETWEEN 1 AND 2048),
  height integer NOT NULL CHECK (height BETWEEN 1 AND 2048),
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[a-f0-9]{64}$'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ready','deleting')),
  include_in_pdf boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1 CHECK (version>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (object_name=owner_id::text||'/'||project_id::text||'/'||photo_id::text||'/photo.jpg')
);
CREATE INDEX m2_photos_project ON public.m2_story_photos(project_id,created_at,photo_id);
CREATE INDEX m2_photos_owner ON public.m2_story_photos(owner_id,project_id);

CREATE TABLE public.m2_selected_passages (
  passage_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES public.books(id) ON DELETE CASCADE,
  session_id uuid NOT NULL REFERENCES public.conversation_sessions(id) ON DELETE CASCADE,
  source_message_id uuid NOT NULL REFERENCES public.real_conversation_messages(id) ON DELETE CASCADE,
  memory_id uuid NOT NULL REFERENCES public.real_memories(id) ON DELETE CASCADE,
  source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[a-f0-9]{64}$'),
  start_codepoint integer NOT NULL CHECK (start_codepoint>=0),
  end_codepoint integer NOT NULL,
  excerpt text NOT NULL CHECK (char_length(excerpt) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_codepoint>start_codepoint AND end_codepoint-start_codepoint=char_length(excerpt)),
  UNIQUE(owner_id,source_message_id,start_codepoint,end_codepoint)
);
CREATE INDEX m2_passages_project ON public.m2_selected_passages(project_id,created_at,passage_id);
CREATE INDEX m2_passages_session ON public.m2_selected_passages(session_id);
CREATE INDEX m2_passages_source ON public.m2_selected_passages(source_message_id);
CREATE INDEX m2_passages_memory ON public.m2_selected_passages(memory_id);

CREATE FUNCTION memy_m2_private.project_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF TG_OP='UPDATE' THEN
    IF (NEW.owner_id,NEW.project_id) IS DISTINCT FROM (OLD.owner_id,OLD.project_id) THEN
      RAISE EXCEPTION 'Ownership is immutable' USING ERRCODE='55000';
    END IF;
    IF TG_TABLE_NAME='m2_actions' THEN
      IF (NEW.action_id,NEW.kind,NEW.action_key,NEW.request_sha256,NEW.claim_token,NEW.created_at)
        IS DISTINCT FROM (OLD.action_id,OLD.kind,OLD.action_key,OLD.request_sha256,OLD.claim_token,OLD.created_at) THEN
        RAISE EXCEPTION 'Action identity is immutable' USING ERRCODE='55000';
      END IF;
    ELSE
      IF (NEW.photo_id,NEW.bucket_id,NEW.object_name,NEW.content_sha256,NEW.byte_size,NEW.width,NEW.height,NEW.created_at)
        IS DISTINCT FROM (OLD.photo_id,OLD.bucket_id,OLD.object_name,OLD.content_sha256,OLD.byte_size,OLD.width,OLD.height,OLD.created_at)
        OR NEW.version<>OLD.version+1
        OR (OLD.status='deleting' AND NEW.status<>'deleting')
        OR (OLD.status='ready' AND NEW.status='pending') THEN
        RAISE EXCEPTION 'Invalid photo revision' USING ERRCODE='55000';
      END IF;
    END IF;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.books b
    WHERE b.id=NEW.project_id AND b.user_id=NEW.owner_id AND NOT b.is_deleted) THEN
    RAISE EXCEPTION 'Owned project unavailable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER m2_action_guard BEFORE INSERT OR UPDATE ON public.m2_actions
  FOR EACH ROW EXECUTE FUNCTION memy_m2_private.project_guard();
CREATE TRIGGER m2_photo_guard BEFORE INSERT OR UPDATE ON public.m2_story_photos
  FOR EACH ROW EXECUTE FUNCTION memy_m2_private.project_guard();

CREATE FUNCTION memy_m2_private.passage_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF TG_OP='UPDATE' THEN
    RAISE EXCEPTION 'Selected original is immutable' USING ERRCODE='55000';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.real_conversation_messages m
    JOIN public.conversation_sessions s ON s.id=m.session_id AND s.project_id=m.project_id
    JOIN public.books b ON b.id=m.project_id
    JOIN public.real_memories r ON r.id=NEW.memory_id AND r.source_message_id=m.id
    WHERE m.id=NEW.source_message_id AND m.role='user'
      AND m.owner_id=NEW.owner_id AND b.user_id=NEW.owner_id AND NOT b.is_deleted
      AND m.project_id=NEW.project_id AND m.session_id=NEW.session_id
      AND r.owner_id=NEW.owner_id AND r.project_id=NEW.project_id AND r.session_id=NEW.session_id
      AND r.status='confirmed' AND r.corrected_value IS NULL
      AND r.evidence=NEW.excerpt
      AND NEW.end_codepoint<=char_length(m.text)
      AND NEW.excerpt=substring(m.text FROM NEW.start_codepoint+1 FOR NEW.end_codepoint-NEW.start_codepoint)
      AND NEW.source_sha256=encode(sha256(convert_to(m.text,'UTF8')),'hex')) THEN
    RAISE EXCEPTION 'Source range unavailable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER m2_passage_guard BEFORE INSERT OR UPDATE ON public.m2_selected_passages
  FOR EACH ROW EXECUTE FUNCTION memy_m2_private.passage_guard();
REVOKE ALL ON FUNCTION memy_m2_private.project_guard() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION memy_m2_private.passage_guard() FROM PUBLIC,anon,authenticated,service_role;

ALTER TABLE public.m2_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.m2_story_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.m2_selected_passages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.m2_actions,public.m2_story_photos,public.m2_selected_passages
  FROM PUBLIC,anon,authenticated,service_role;
-- Recovery reads must use a narrow Day 2 RPC that omits claim_token.
GRANT SELECT ON public.m2_story_photos,public.m2_selected_passages TO authenticated;
CREATE POLICY m2_photos_owned ON public.m2_story_photos FOR SELECT TO authenticated
  USING(owner_id=(SELECT auth.uid()) AND EXISTS(SELECT 1 FROM public.books b
    WHERE b.id=project_id AND b.user_id=(SELECT auth.uid()) AND NOT b.is_deleted));
CREATE POLICY m2_passages_owned ON public.m2_selected_passages FOR SELECT TO authenticated
  USING(owner_id=(SELECT auth.uid()) AND EXISTS(SELECT 1 FROM public.books b
    WHERE b.id=project_id AND b.user_id=(SELECT auth.uid()) AND NOT b.is_deleted));

-- Bucket creation is a future Storage API operation with public=false. No bucket
-- or object is created here. These policies do not authorize unvalidated uploads.
CREATE POLICY m2_photo_storage_read ON storage.objects FOR SELECT TO authenticated
  USING(bucket_id='memy-story-photos-m2' AND EXISTS(SELECT 1 FROM public.m2_story_photos p
    WHERE p.object_name=storage.objects.name AND p.status='ready' AND p.owner_id=(SELECT auth.uid())));
CREATE POLICY m2_photo_storage_isolate ON storage.objects AS RESTRICTIVE FOR SELECT TO authenticated
  USING(bucket_id<>'memy-story-photos-m2' OR EXISTS(SELECT 1 FROM public.m2_story_photos p
    WHERE p.object_name=storage.objects.name AND p.status='ready' AND p.owner_id=(SELECT auth.uid())));
CREATE POLICY m2_photo_no_anon_read ON storage.objects AS RESTRICTIVE FOR SELECT TO anon
  USING(bucket_id<>'memy-story-photos-m2');
CREATE POLICY m2_photo_no_client_insert ON storage.objects AS RESTRICTIVE FOR INSERT TO anon,authenticated
  WITH CHECK(bucket_id<>'memy-story-photos-m2');
CREATE POLICY m2_photo_no_client_update ON storage.objects AS RESTRICTIVE FOR UPDATE TO anon,authenticated
  USING(bucket_id<>'memy-story-photos-m2') WITH CHECK(bucket_id<>'memy-story-photos-m2');
CREATE POLICY m2_photo_no_client_delete ON storage.objects AS RESTRICTIVE FOR DELETE TO anon,authenticated
  USING(bucket_id<>'memy-story-photos-m2');

-- Cleanup survives project/account cascades. It contains object identities only,
-- never image bytes or captions. The Day 3 cleanup worker must drain these jobs
-- before hosted activation; no Storage API is invoked by a database trigger.
CREATE TABLE memy_m2_private.photo_cleanup_jobs (
  object_name text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  available_at timestamptz NOT NULL DEFAULT now()+interval '2 minutes'
);
ALTER TABLE memy_m2_private.photo_cleanup_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON memy_m2_private.photo_cleanup_jobs FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION memy_m2_private.queue_photo_cleanup() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ BEGIN
  INSERT INTO memy_m2_private.photo_cleanup_jobs(object_name) VALUES(OLD.object_name) ON CONFLICT DO NOTHING;
  RETURN OLD;
END $$;
CREATE TRIGGER m2_photo_cleanup BEFORE DELETE ON public.m2_story_photos
  FOR EACH ROW EXECUTE FUNCTION memy_m2_private.queue_photo_cleanup();

CREATE OR REPLACE FUNCTION memy_m2_private.project_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF TG_OP='UPDATE' THEN
    IF (NEW.owner_id,NEW.project_id) IS DISTINCT FROM (OLD.owner_id,OLD.project_id) THEN
      RAISE EXCEPTION 'Ownership is immutable' USING ERRCODE='55000';
    END IF;
    IF TG_TABLE_NAME='m2_actions' THEN
      IF (NEW.action_id,NEW.kind,NEW.action_key,NEW.resource_id,NEW.request_sha256,NEW.claim_token,NEW.created_at)
        IS DISTINCT FROM (OLD.action_id,OLD.kind,OLD.action_key,OLD.resource_id,OLD.request_sha256,OLD.claim_token,OLD.created_at)
        OR (OLD.status IN ('completed','failed') AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD)) THEN
        RAISE EXCEPTION 'Action identity or terminal result is immutable' USING ERRCODE='55000';
      END IF;
    ELSE
      IF (NEW.photo_id,NEW.bucket_id,NEW.object_name,NEW.content_sha256,NEW.byte_size,NEW.width,NEW.height,NEW.created_at)
        IS DISTINCT FROM (OLD.photo_id,OLD.bucket_id,OLD.object_name,OLD.content_sha256,OLD.byte_size,OLD.width,OLD.height,OLD.created_at)
        OR NOT (NEW.version=OLD.version+1 OR (OLD.status='pending' AND NEW.status='ready' AND NEW.version=OLD.version
          AND (NEW.caption,NEW.include_in_pdf) IS NOT DISTINCT FROM (OLD.caption,OLD.include_in_pdf)))
        OR (OLD.status='ready' AND NEW.status='pending') THEN
        RAISE EXCEPTION 'Invalid photo revision' USING ERRCODE='55000';
      END IF;
    END IF;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.books b WHERE b.id=NEW.project_id AND b.user_id=NEW.owner_id AND NOT b.is_deleted) THEN
    RAISE EXCEPTION 'Owned project unavailable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION memy_m2_private.owned_project(p_owner uuid,p_project uuid,p_lock boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$ BEGIN
  IF p_owner IS NULL THEN RAISE EXCEPTION 'Sign-in required' USING ERRCODE='42501'; END IF;
  IF p_lock THEN
    PERFORM 1 FROM public.books WHERE id=p_project AND user_id=p_owner AND NOT is_deleted FOR UPDATE;
  ELSE
    PERFORM 1 FROM public.books WHERE id=p_project AND user_id=p_owner AND NOT is_deleted;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'Owned resource unavailable' USING ERRCODE='P0002'; END IF;
END $$;

CREATE FUNCTION memy_m2_private.photo_internal(p_id uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT to_jsonb(p)-'bucket_id'-'updated_at' FROM public.m2_story_photos p WHERE p.photo_id=p_id;
$$;
CREATE FUNCTION memy_m2_private.photo_public(p_id uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT memy_m2_private.photo_internal(p_id)-'owner_id'-'object_name'-'content_sha256';
$$;
CREATE FUNCTION memy_m2_private.passage_public(p_id uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT (to_jsonb(p)-'owner_id')||jsonb_build_object('status',m.status,'corrected_value',m.corrected_value,'version',m.version)
  FROM public.m2_selected_passages p JOIN public.real_memories m ON m.id=p.memory_id
  WHERE p.passage_id=p_id AND m.owner_id=p.owner_id AND m.project_id=p.project_id;
$$;
CREATE FUNCTION memy_m2_private.action_public(p_id uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT jsonb_build_object('action_id',a.action_id,'project_id',a.project_id,'kind',a.kind,'status',a.status,
    'result',CASE WHEN a.kind='passage_save' AND a.status='completed' THEN memy_m2_private.passage_public(a.resource_id) ELSE a.result END,
    'error_code',a.error_code) FROM public.m2_actions a WHERE a.action_id=p_id;
$$;
CREATE FUNCTION memy_m2_private.photo_claim(p_id uuid,p_replayed boolean) RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
  SELECT memy_m2_private.action_public(a.action_id)||jsonb_build_object('replayed',p_replayed,
    'claim_token',CASE WHEN a.status IN ('in_progress','uncertain') THEN a.claim_token END,
    'photo',memy_m2_private.photo_internal(a.resource_id)) FROM public.m2_actions a WHERE a.action_id=p_id;
$$;

-- Photo entrypoints are service-only: the HTTP layer passes the verified Auth
-- identity. No request-body owner or user_metadata claim is an authority.
CREATE FUNCTION memy_m2_private.prepare_photo_action(p_owner uuid,p_project uuid,p_kind text,p_key uuid,p_hash text,
  p_photo uuid,p_expected_version integer,p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.m2_actions; p public.m2_story_photos; project uuid:=p_project; ident uuid;
BEGIN
  IF p_owner IS NULL OR p_key IS NULL OR p_kind IS NULL OR p_kind NOT IN ('photo_upload','photo_update','photo_delete')
    OR p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$' OR p_payload IS NULL OR jsonb_typeof(p_payload)<>'object' THEN
    RAISE EXCEPTION 'Invalid action' USING ERRCODE='22023';
  END IF;
  SELECT * INTO a FROM public.m2_actions WHERE owner_id=p_owner AND kind=p_kind AND action_key=p_key;
  IF FOUND THEN project:=a.project_id;
  ELSIF p_kind<>'photo_upload' THEN
    SELECT * INTO p FROM public.m2_story_photos WHERE photo_id=p_photo AND owner_id=p_owner;
    IF NOT FOUND THEN RAISE EXCEPTION 'Owned resource unavailable' USING ERRCODE='P0002'; END IF;
    project:=p.project_id;
  END IF;
  PERFORM memy_m2_private.owned_project(p_owner,project,true);
  SELECT * INTO a FROM public.m2_actions WHERE owner_id=p_owner AND kind=p_kind AND action_key=p_key FOR UPDATE;
  IF FOUND THEN
    IF a.request_sha256<>p_hash OR (p_project IS NOT NULL AND a.project_id<>p_project)
      OR (p_kind<>'photo_upload' AND a.resource_id IS DISTINCT FROM p_photo) THEN
      RAISE EXCEPTION 'Action conflict' USING ERRCODE='M2001';
    END IF;
    RETURN memy_m2_private.photo_claim(a.action_id,true);
  END IF;
  ident:=gen_random_uuid();
  IF p_kind='photo_upload' THEN
    IF p_photo IS NOT NULL OR NOT (p_payload ?& ARRAY['caption','include_in_pdf','byte_size','width','height','content_sha256'])
      OR (p_payload-ARRAY['caption','include_in_pdf','byte_size','width','height','content_sha256'])<>'{}'::jsonb
      OR jsonb_typeof(p_payload->'caption')<>'string' OR char_length(p_payload->>'caption')>500
      OR jsonb_typeof(p_payload->'include_in_pdf')<>'boolean'
      OR jsonb_typeof(p_payload->'byte_size')<>'number' OR jsonb_typeof(p_payload->'width')<>'number'
      OR jsonb_typeof(p_payload->'height')<>'number' OR (p_payload->>'content_sha256') !~ '^[a-f0-9]{64}$' THEN
      RAISE EXCEPTION 'Invalid photo' USING ERRCODE='22023';
    END IF;
    IF (SELECT count(*) FROM public.m2_story_photos WHERE project_id=project)>=10 THEN
      RAISE EXCEPTION 'Photo limit reached' USING ERRCODE='M2003';
    END IF;
    INSERT INTO public.m2_actions(action_id,owner_id,project_id,kind,action_key,resource_id,request_sha256)
      VALUES(ident,p_owner,project,p_kind,p_key,ident,p_hash) RETURNING * INTO a;
    INSERT INTO public.m2_story_photos(photo_id,owner_id,project_id,object_name,caption,include_in_pdf,byte_size,width,height,content_sha256)
      VALUES(ident,p_owner,project,p_owner::text||'/'||project::text||'/'||ident::text||'/photo.jpg',
        p_payload->>'caption',(p_payload->>'include_in_pdf')::boolean,(p_payload->>'byte_size')::integer,
        (p_payload->>'width')::integer,(p_payload->>'height')::integer,p_payload->>'content_sha256');
  ELSE
    SELECT * INTO p FROM public.m2_story_photos WHERE photo_id=p_photo AND owner_id=p_owner AND project_id=project FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Owned resource unavailable' USING ERRCODE='P0002'; END IF;
    IF p.status<>'ready' OR p_expected_version IS NULL OR p.version<>p_expected_version THEN
      RAISE EXCEPTION 'Photo version changed' USING ERRCODE='M2002';
    END IF;
    INSERT INTO public.m2_actions(action_id,owner_id,project_id,kind,action_key,resource_id,request_sha256)
      VALUES(ident,p_owner,project,p_kind,p_key,p_photo,p_hash) RETURNING * INTO a;
    IF p_kind='photo_update' THEN
      IF p_payload='{}'::jsonb OR (p_payload-ARRAY['caption','include_in_pdf'])<>'{}'::jsonb
        OR (p_payload ? 'caption' AND (jsonb_typeof(p_payload->'caption')<>'string' OR char_length(p_payload->>'caption')>500))
        OR (p_payload ? 'include_in_pdf' AND jsonb_typeof(p_payload->'include_in_pdf')<>'boolean') THEN
        RAISE EXCEPTION 'Invalid photo update' USING ERRCODE='22023';
      END IF;
      UPDATE public.m2_story_photos SET caption=CASE WHEN p_payload ? 'caption' THEN p_payload->>'caption' ELSE caption END,
        include_in_pdf=CASE WHEN p_payload ? 'include_in_pdf' THEN (p_payload->>'include_in_pdf')::boolean ELSE include_in_pdf END,
        version=version+1,updated_at=now() WHERE photo_id=p_photo;
      UPDATE public.m2_actions SET status='completed',result=memy_m2_private.photo_public(p_photo),updated_at=now() WHERE action_id=ident;
    ELSE
      IF p_payload<>'{}'::jsonb THEN RAISE EXCEPTION 'Invalid deletion' USING ERRCODE='22023'; END IF;
      UPDATE public.m2_story_photos SET status='deleting',version=version+1,updated_at=now() WHERE photo_id=p_photo;
    END IF;
  END IF;
  RETURN memy_m2_private.photo_claim(ident,false);
END $$;

CREATE FUNCTION memy_m2_private.finish_photo_action(p_owner uuid,p_action uuid,p_token uuid,p_sha256 text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.m2_actions; p public.m2_story_photos; finished_result jsonb;
BEGIN
  SELECT * INTO a FROM public.m2_actions WHERE action_id=p_action AND owner_id=p_owner AND kind IN ('photo_upload','photo_delete');
  IF NOT FOUND THEN RAISE EXCEPTION 'Owned action unavailable' USING ERRCODE='P0002'; END IF;
  PERFORM memy_m2_private.owned_project(p_owner,a.project_id,true);
  SELECT * INTO a FROM public.m2_actions WHERE action_id=p_action FOR UPDATE;
  IF a.claim_token IS DISTINCT FROM p_token THEN RAISE EXCEPTION 'Claim unavailable' USING ERRCODE='42501'; END IF;
  IF a.status='completed' THEN RETURN memy_m2_private.action_public(p_action); END IF;
  IF a.status NOT IN ('in_progress','uncertain') THEN RAISE EXCEPTION 'Action closed' USING ERRCODE='M2007'; END IF;
  SELECT * INTO p FROM public.m2_story_photos WHERE photo_id=a.resource_id AND owner_id=p_owner AND project_id=a.project_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Owned resource unavailable' USING ERRCODE='P0002'; END IF;
  IF a.kind='photo_upload' THEN
    IF p.status<>'pending' OR p.content_sha256 IS DISTINCT FROM p_sha256 THEN
      RAISE EXCEPTION 'Photo cannot be confirmed' USING ERRCODE='M2001';
    END IF;
    UPDATE public.m2_story_photos SET status='ready',updated_at=now() WHERE photo_id=p.photo_id;
    finished_result:=memy_m2_private.photo_public(p.photo_id);
  ELSE
    IF p.status<>'deleting' THEN RAISE EXCEPTION 'Deletion cannot be confirmed' USING ERRCODE='M2001'; END IF;
    DELETE FROM public.m2_story_photos WHERE photo_id=p.photo_id;
    -- The caller has just verified object absence. This completed deletion does
    -- not need another cleanup job; cascade/failure jobs remain separately.
    DELETE FROM memy_m2_private.photo_cleanup_jobs WHERE object_name=p.object_name;
    finished_result:=jsonb_build_object('photo_id',p.photo_id,'deleted',true);
  END IF;
  UPDATE public.m2_actions SET status='completed',result=finished_result,error_code=NULL,updated_at=now() WHERE action_id=p_action;
  RETURN memy_m2_private.action_public(p_action);
END $$;

CREATE FUNCTION memy_m2_private.fail_photo_action(p_owner uuid,p_action uuid,p_token uuid,p_uncertain boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.m2_actions;
BEGIN
  SELECT * INTO a FROM public.m2_actions WHERE action_id=p_action AND owner_id=p_owner AND kind IN ('photo_upload','photo_delete');
  IF NOT FOUND THEN RAISE EXCEPTION 'Owned action unavailable' USING ERRCODE='P0002'; END IF;
  PERFORM memy_m2_private.owned_project(p_owner,a.project_id,true);
  SELECT * INTO a FROM public.m2_actions WHERE action_id=p_action FOR UPDATE;
  IF a.claim_token IS DISTINCT FROM p_token OR p_uncertain IS NULL THEN RAISE EXCEPTION 'Claim unavailable' USING ERRCODE='42501'; END IF;
  IF a.status IN ('completed','failed') THEN RETURN memy_m2_private.action_public(p_action); END IF;
  IF NOT p_uncertain THEN
    IF a.kind='photo_upload' THEN DELETE FROM public.m2_story_photos WHERE photo_id=a.resource_id AND status='pending';
    ELSE UPDATE public.m2_story_photos SET status='ready',version=version+1,updated_at=now() WHERE photo_id=a.resource_id AND status='deleting'; END IF;
  END IF;
  UPDATE public.m2_actions SET status=CASE WHEN p_uncertain THEN 'uncertain' ELSE 'failed' END,
    error_code=CASE WHEN p_uncertain THEN 'M2_ACTION_UNCERTAIN' ELSE 'PHOTO_STORAGE_UNAVAILABLE' END,updated_at=now() WHERE action_id=p_action;
  RETURN memy_m2_private.action_public(p_action);
END $$;

CREATE FUNCTION memy_m2_private.get_photo_record(p_owner uuid,p_photo uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE p public.m2_story_photos;
BEGIN
  SELECT * INTO p FROM public.m2_story_photos WHERE photo_id=p_photo AND owner_id=p_owner AND status='ready';
  IF NOT FOUND THEN RAISE EXCEPTION 'Owned photo unavailable' USING ERRCODE='P0002'; END IF;
  PERFORM memy_m2_private.owned_project(p_owner,p.project_id);
  RETURN memy_m2_private.photo_internal(p_photo);
END $$;

CREATE FUNCTION memy_m2_private.get_photo_action(p_owner uuid,p_kind text,p_key uuid,p_reconcile boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.m2_actions;
BEGIN
  SELECT * INTO a FROM public.m2_actions WHERE owner_id=p_owner AND kind=p_kind AND action_key=p_key AND kind IN ('photo_upload','photo_delete','photo_update');
  IF NOT FOUND THEN RAISE EXCEPTION 'Owned action unavailable' USING ERRCODE='P0002'; END IF;
  PERFORM memy_m2_private.owned_project(p_owner,a.project_id,true);
  SELECT * INTO a FROM public.m2_actions WHERE action_id=a.action_id FOR UPDATE;
  IF p_reconcile AND a.status='in_progress' AND a.updated_at<now()-interval '2 minutes' THEN
    UPDATE public.m2_actions SET status='uncertain',error_code='M2_ACTION_UNCERTAIN',updated_at=now() WHERE action_id=a.action_id;
  END IF;
  RETURN memy_m2_private.photo_claim(a.action_id,true);
END $$;

-- Authenticated functions always derive the owner from the verified JWT.
CREATE FUNCTION memy_m2_private.list_photos(p_project uuid,p_limit integer,p_after_time timestamptz,p_after_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ BEGIN
  PERFORM memy_m2_private.owned_project(auth.uid(),p_project);
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 OR (p_after_time IS NULL)<>(p_after_id IS NULL) THEN
    RAISE EXCEPTION 'Invalid page' USING ERRCODE='22023'; END IF;
  RETURN jsonb_build_object('items',COALESCE((SELECT jsonb_agg(page.payload ORDER BY page.created_at,page.photo_id) FROM (
    SELECT p.created_at,p.photo_id,memy_m2_private.photo_public(p.photo_id) AS payload FROM public.m2_story_photos p
    WHERE p.project_id=p_project AND p.owner_id=auth.uid() AND p.status='ready'
      AND (p_after_time IS NULL OR (p.created_at,p.photo_id)>(p_after_time,p_after_id))
    ORDER BY p.created_at,p.photo_id LIMIT p_limit+1) page),'[]'::jsonb));
END $$;
CREATE FUNCTION memy_m2_private.list_passages(p_project uuid,p_limit integer,p_after_time timestamptz,p_after_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ BEGIN
  PERFORM memy_m2_private.owned_project(auth.uid(),p_project);
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 OR (p_after_time IS NULL)<>(p_after_id IS NULL) THEN
    RAISE EXCEPTION 'Invalid page' USING ERRCODE='22023'; END IF;
  RETURN jsonb_build_object('items',COALESCE((SELECT jsonb_agg(page.payload ORDER BY page.created_at,page.passage_id) FROM (
    SELECT p.created_at,p.passage_id,memy_m2_private.passage_public(p.passage_id) AS payload FROM public.m2_selected_passages p
    WHERE p.project_id=p_project AND p.owner_id=auth.uid()
      AND (p_after_time IS NULL OR (p.created_at,p.passage_id)>(p_after_time,p_after_id))
    ORDER BY p.created_at,p.passage_id LIMIT p_limit+1) page),'[]'::jsonb));
END $$;

CREATE FUNCTION memy_m2_private.save_passage(p_session uuid,p_key uuid,p_source uuid,p_sha256 text,
  p_start integer,p_end integer,p_excerpt text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE owner uuid:=auth.uid(); project uuid; source public.real_conversation_messages; a public.m2_actions;
  selection public.m2_selected_passages; memory jsonb; request_hash text; ident uuid:=gen_random_uuid();
BEGIN
  IF owner IS NULL THEN RAISE EXCEPTION 'Sign-in required' USING ERRCODE='42501'; END IF;
  SELECT project_id INTO project FROM public.conversation_sessions WHERE id=p_session;
  PERFORM memy_m2_private.owned_project(owner,project,true);
  IF p_key IS NULL OR p_source IS NULL OR p_sha256 IS NULL OR p_sha256 !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid selection' USING ERRCODE='22023'; END IF;
  request_hash:=encode(sha256(convert_to(jsonb_build_array(p_session,p_source,p_sha256,p_start,p_end,p_excerpt)::text,'UTF8')),'hex');
  SELECT * INTO a FROM public.m2_actions WHERE owner_id=owner AND kind='passage_save' AND action_key=p_key FOR UPDATE;
  IF FOUND THEN
    IF a.project_id<>project OR a.request_sha256<>request_hash THEN RAISE EXCEPTION 'Action conflict' USING ERRCODE='M2001'; END IF;
    RETURN jsonb_build_object('replayed',true,'passage',memy_m2_private.passage_public(a.resource_id));
  END IF;
  SELECT * INTO source FROM public.real_conversation_messages
    WHERE id=p_source AND owner_id=owner AND session_id=p_session AND project_id=project AND role='user';
  IF NOT FOUND THEN RAISE EXCEPTION 'Owned original unavailable' USING ERRCODE='P0002'; END IF;
  IF p_sha256<>encode(sha256(convert_to(source.text,'UTF8')),'hex') THEN
    RAISE EXCEPTION 'Source changed' USING ERRCODE='M2004'; END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_excerpt IS NULL OR p_start<0 OR p_end>char_length(source.text)
    OR p_end<=p_start OR char_length(p_excerpt) NOT BETWEEN 1 AND 1000 OR length(btrim(p_excerpt))=0
    OR p_end-p_start<>char_length(p_excerpt) OR substring(source.text FROM p_start+1 FOR p_end-p_start)<>p_excerpt THEN
    RAISE EXCEPTION 'Invalid source range' USING ERRCODE='M2005'; END IF;
  BEGIN
    memory:=memy_private.save_real_memory_from_message(p_session,p_source,p_excerpt);
  EXCEPTION WHEN SQLSTATE '40001' OR SQLSTATE 'PT409' THEN
    RAISE EXCEPTION 'Memory requires review' USING ERRCODE='M2006';
  END;
  SELECT * INTO selection FROM public.m2_selected_passages
    WHERE owner_id=owner AND source_message_id=p_source AND start_codepoint=p_start AND end_codepoint=p_end;
  IF NOT FOUND THEN
    INSERT INTO public.m2_selected_passages(owner_id,project_id,session_id,source_message_id,memory_id,source_sha256,start_codepoint,end_codepoint,excerpt)
      VALUES(owner,project,p_session,p_source,(memory->>'id')::uuid,p_sha256,p_start,p_end,p_excerpt) RETURNING * INTO selection;
  END IF;
  INSERT INTO public.m2_actions(action_id,owner_id,project_id,kind,action_key,resource_id,request_sha256,status,result)
    VALUES(ident,owner,project,'passage_save',p_key,selection.passage_id,request_hash,'completed',memy_m2_private.passage_public(selection.passage_id));
  RETURN jsonb_build_object('replayed',false,'passage',memy_m2_private.passage_public(selection.passage_id));
END $$;

CREATE FUNCTION memy_m2_private.get_action(p_kind text,p_key uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.m2_actions;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign-in required' USING ERRCODE='42501'; END IF;
  SELECT * INTO a FROM public.m2_actions WHERE owner_id=auth.uid() AND kind=p_kind AND action_key=p_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'Owned action unavailable' USING ERRCODE='P0002'; END IF;
  PERFORM memy_m2_private.owned_project(auth.uid(),a.project_id);
  RETURN memy_m2_private.action_public(a.action_id);
END $$;

-- Exposed wrappers are invokers; actual privileged work is private, narrowly
-- granted and always checks the trusted owner/project before touching rows.
CREATE FUNCTION public.m2_prepare_photo_action(p_owner uuid,p_project uuid,p_kind text,p_key uuid,p_hash text,p_photo uuid,p_expected_version integer,p_payload jsonb) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$ SELECT memy_m2_private.prepare_photo_action(p_owner,p_project,p_kind,p_key,p_hash,p_photo,p_expected_version,p_payload) $$;
CREATE FUNCTION public.m2_finish_photo_action(p_owner uuid,p_action uuid,p_token uuid,p_sha256 text) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$ SELECT memy_m2_private.finish_photo_action(p_owner,p_action,p_token,p_sha256) $$;
CREATE FUNCTION public.m2_fail_photo_action(p_owner uuid,p_action uuid,p_token uuid,p_uncertain boolean) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$ SELECT memy_m2_private.fail_photo_action(p_owner,p_action,p_token,p_uncertain) $$;
CREATE FUNCTION public.m2_get_photo_record(p_owner uuid,p_photo uuid) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$ SELECT memy_m2_private.get_photo_record(p_owner,p_photo) $$;
CREATE FUNCTION public.m2_get_photo_action(p_owner uuid,p_kind text,p_key uuid,p_reconcile boolean) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$ SELECT memy_m2_private.get_photo_action(p_owner,p_kind,p_key,p_reconcile) $$;
CREATE FUNCTION public.m2_list_photos(p_project uuid,p_limit integer,p_after_time timestamptz,p_after_id uuid) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$ SELECT memy_m2_private.list_photos(p_project,p_limit,p_after_time,p_after_id) $$;
CREATE FUNCTION public.m2_list_passages(p_project uuid,p_limit integer,p_after_time timestamptz,p_after_id uuid) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$ SELECT memy_m2_private.list_passages(p_project,p_limit,p_after_time,p_after_id) $$;
CREATE FUNCTION public.m2_save_passage(p_session uuid,p_key uuid,p_source uuid,p_sha256 text,p_start integer,p_end integer,p_excerpt text) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$ SELECT memy_m2_private.save_passage(p_session,p_key,p_source,p_sha256,p_start,p_end,p_excerpt) $$;
CREATE FUNCTION public.m2_get_action(p_kind text,p_key uuid) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$ SELECT memy_m2_private.get_action(p_kind,p_key) $$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA memy_m2_private FROM PUBLIC,anon,authenticated,service_role;
GRANT USAGE ON SCHEMA memy_m2_private TO authenticated,service_role;
DO $grants$ DECLARE entry record; BEGIN
  FOR entry IN SELECT p.oid::regprocedure AS signature,p.proname,n.nspname
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND left(p.proname,3)='m2_' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC,anon,authenticated,service_role',entry.signature);
  END LOOP;
END $grants$;
GRANT EXECUTE ON FUNCTION public.m2_prepare_photo_action(uuid,uuid,text,uuid,text,uuid,integer,jsonb),
  public.m2_finish_photo_action(uuid,uuid,uuid,text),public.m2_fail_photo_action(uuid,uuid,uuid,boolean),
  public.m2_get_photo_record(uuid,uuid),public.m2_get_photo_action(uuid,text,uuid,boolean),
  memy_m2_private.prepare_photo_action(uuid,uuid,text,uuid,text,uuid,integer,jsonb),
  memy_m2_private.finish_photo_action(uuid,uuid,uuid,text),memy_m2_private.fail_photo_action(uuid,uuid,uuid,boolean),
  memy_m2_private.get_photo_record(uuid,uuid),memy_m2_private.get_photo_action(uuid,text,uuid,boolean)
TO service_role;
GRANT EXECUTE ON FUNCTION public.m2_list_photos(uuid,integer,timestamptz,uuid),public.m2_list_passages(uuid,integer,timestamptz,uuid),
  public.m2_save_passage(uuid,uuid,uuid,text,integer,integer,text),public.m2_get_action(text,uuid),
  memy_m2_private.list_photos(uuid,integer,timestamptz,uuid),memy_m2_private.list_passages(uuid,integer,timestamptz,uuid),
  memy_m2_private.save_passage(uuid,uuid,uuid,text,integer,integer,text),memy_m2_private.get_action(text,uuid)
TO authenticated;
COMMIT;
