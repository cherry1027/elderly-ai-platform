-- LOCAL DESIGN ONLY. Not an application migration. No hosted execution.
-- Deliberately deny client writes until Day 2's narrow transactions are ready.
BEGIN;
CREATE SCHEMA memy_m2_private;
REVOKE ALL ON SCHEMA memy_m2_private FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE public.m2_actions (
  action_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES public.books(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('photo_upload','photo_update','photo_delete','passage_save')),
  action_key uuid NOT NULL,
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
COMMIT;
