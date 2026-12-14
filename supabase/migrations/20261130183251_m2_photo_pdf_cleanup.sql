-- Local-only M2 Day 3 candidate. No Storage bucket or cron job is created.
BEGIN;

-- Durable deletion tombstones deliberately survive accounts/projects. Recheck
-- absence daily: an upload whose HTTP response was lost may arrive very late.
-- Never erase these identities merely because one DELETE returned success.
ALTER TABLE memy_m2_private.photo_cleanup_jobs
  ADD COLUMN job_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  ADD COLUMN claim_token uuid,
  ADD COLUMN lease_until timestamptz,
  ADD COLUMN attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),
  ADD COLUMN last_confirmed_at timestamptz,
  ADD COLUMN last_error_code text CHECK(last_error_code='PHOTO_STORAGE_UNAVAILABLE'),
  ADD CONSTRAINT m2_cleanup_path CHECK(object_name ~
    '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/photo\.jpg$'),
  ADD CONSTRAINT m2_cleanup_lease CHECK((claim_token IS NULL)=(lease_until IS NULL));
CREATE INDEX m2_cleanup_available ON memy_m2_private.photo_cleanup_jobs(available_at,job_id);

CREATE FUNCTION memy_m2_private.photo_path_not_retired() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM memy_m2_private.photo_cleanup_jobs WHERE object_name=NEW.object_name) THEN
    RAISE EXCEPTION 'Object identity retired' USING ERRCODE='M2001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER m2_photo_not_retired BEFORE INSERT ON public.m2_story_photos
  FOR EACH ROW EXECUTE FUNCTION memy_m2_private.photo_path_not_retired();

CREATE FUNCTION memy_m2_private.claim_photo_cleanup(p_limit integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE jobs jsonb;
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 20 THEN
    RAISE EXCEPTION 'Invalid cleanup batch' USING ERRCODE='22023';
  END IF;
  WITH picked AS (
    SELECT j.job_id FROM memy_m2_private.photo_cleanup_jobs j
    WHERE j.available_at<=now() AND (j.lease_until IS NULL OR j.lease_until<=now())
      AND NOT EXISTS(SELECT 1 FROM public.m2_story_photos p WHERE p.object_name=j.object_name)
    ORDER BY j.available_at,j.job_id FOR UPDATE OF j SKIP LOCKED LIMIT p_limit
  ), claimed AS (
    UPDATE memy_m2_private.photo_cleanup_jobs j SET claim_token=gen_random_uuid(),
      lease_until=now()+interval '5 minutes',attempts=least(j.attempts::bigint+1,2147483647)::integer
    FROM picked WHERE j.job_id=picked.job_id
    RETURNING j.job_id,j.object_name,j.claim_token,j.lease_until
  ) SELECT coalesce(jsonb_agg(to_jsonb(claimed) ORDER BY job_id),'[]') INTO jobs FROM claimed;
  RETURN jsonb_build_object('jobs',jobs);
END $$;

CREATE FUNCTION memy_m2_private.finish_photo_cleanup(p_job uuid,p_token uuid,p_success boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE j memy_m2_private.photo_cleanup_jobs;
BEGIN
  SELECT * INTO j FROM memy_m2_private.photo_cleanup_jobs WHERE job_id=p_job FOR UPDATE;
  IF NOT FOUND OR p_token IS NULL OR p_success IS NULL OR j.claim_token IS DISTINCT FROM p_token
    OR j.lease_until<=now() OR j.lease_until IS NULL THEN
    RAISE EXCEPTION 'Cleanup lease unavailable' USING ERRCODE='M2007';
  END IF;
  IF EXISTS(SELECT 1 FROM public.m2_story_photos p WHERE p.object_name=j.object_name) THEN
    RAISE EXCEPTION 'Photo is still referenced' USING ERRCODE='M2007';
  END IF;
  UPDATE memy_m2_private.photo_cleanup_jobs SET claim_token=NULL,lease_until=NULL,
    last_confirmed_at=CASE WHEN p_success THEN now() ELSE last_confirmed_at END,
    last_error_code=CASE WHEN p_success THEN NULL ELSE 'PHOTO_STORAGE_UNAVAILABLE' END,
    available_at=now()+CASE WHEN p_success THEN interval '1 day'
      ELSE make_interval(secs=>least(21600,60*power(2,least(j.attempts-1,9)))::integer) END
    WHERE job_id=p_job;
  RETURN jsonb_build_object('recorded',true);
END $$;

CREATE FUNCTION memy_m2_private.photo_cleanup_status() RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object('total',count(*),'due',count(*) FILTER(WHERE available_at<=now()
   AND (lease_until IS NULL OR lease_until<=now())),
   'leased',count(*) FILTER(WHERE lease_until>now()),
   'retrying',count(*) FILTER(WHERE last_error_code IS NOT NULL),
   'confirmed',count(*) FILTER(WHERE last_confirmed_at IS NOT NULL))
 FROM memy_m2_private.photo_cleanup_jobs
$$;

-- Keep even explicit, verified deletions available for later absence sweeps.
CREATE OR REPLACE FUNCTION memy_m2_private.finish_photo_action(p_owner uuid,p_action uuid,p_token uuid,p_sha256 text) RETURNS jsonb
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
    UPDATE memy_m2_private.photo_cleanup_jobs SET last_confirmed_at=now(),available_at=now()+interval '1 day'
      WHERE object_name=p.object_name;
    finished_result:=jsonb_build_object('photo_id',p.photo_id,'deleted',true);
  END IF;
  UPDATE public.m2_actions SET status='completed',result=finished_result,error_code=NULL,updated_at=now() WHERE action_id=p_action;
  RETURN memy_m2_private.action_public(p_action);
END $$;

-- Versioned exports keep text/caption snapshots, not duplicated image bytes.
-- A deleted image makes its old export unavailable; no historical PDF is rewritten.
CREATE TABLE public.m2_photo_exports (
  export_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES public.books(id) ON DELETE CASCADE,
  draft_id uuid NOT NULL REFERENCES public.real_story_drafts(draft_id) ON DELETE CASCADE,
  snapshot_sha256 text NOT NULL CHECK(snapshot_sha256 ~ '^[a-f0-9]{64}$'),
  snapshot jsonb NOT NULL CHECK(jsonb_typeof(snapshot)='object'),
  filename text NOT NULL CHECK(length(filename)<=100 AND filename ~ '^memy-[a-z0-9]+(-[a-z0-9]+)*\.pdf$'),
  byte_size integer NOT NULL CHECK(byte_size BETWEEN 1 AND 2000000),
  page_count integer NOT NULL CHECK(page_count BETWEEN 1 AND 100),
  pdf_sha256 text NOT NULL CHECK(pdf_sha256 ~ '^[a-f0-9]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(owner_id,snapshot_sha256)
);
CREATE INDEX m2_exports_project ON public.m2_photo_exports(project_id,created_at,export_id);
CREATE INDEX m2_exports_draft ON public.m2_photo_exports(draft_id);
ALTER TABLE public.m2_photo_exports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.m2_photo_exports FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER m2_export_immutable BEFORE UPDATE ON public.m2_photo_exports
  FOR EACH ROW EXECUTE FUNCTION public.real_ai_reject_update();

-- Called within an owner-scoped transaction, always project before draft locks.
CREATE FUNCTION memy_m2_private.pdf_snapshot(p_draft uuid,p_revision integer,p_photos jsonb,
  p_title_page boolean,p_page_numbers boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE who uuid:=auth.uid(); pid uuid; b public.books; d public.real_story_drafts;
  v jsonb; p public.m2_story_photos; photos jsonb:='[]'; ids uuid[]:='{}'; id uuid; ver integer;
BEGIN
  IF who IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501'; END IF;
  IF p_revision IS NULL OR p_revision<1 OR p_title_page IS NULL OR p_page_numbers IS NULL
    OR p_photos IS NULL OR jsonb_typeof(p_photos)<>'array' OR jsonb_array_length(p_photos)>10 THEN
    RAISE EXCEPTION 'Invalid PDF selection' USING ERRCODE='22023';
  END IF;
  SELECT project_id INTO pid FROM public.real_story_drafts WHERE draft_id=p_draft AND owner_id=who;
  PERFORM memy_m2_private.owned_project(who,pid,true);
  SELECT b0.* INTO b FROM public.books b0 WHERE b0.id=pid;
  SELECT * INTO d FROM public.real_story_drafts WHERE draft_id=p_draft AND owner_id=who FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Draft unavailable' USING ERRCODE='P0002'; END IF;
  IF d.revision<>p_revision THEN RAISE EXCEPTION 'Draft changed' USING ERRCODE='M2008'; END IF;
  FOR v IN SELECT value FROM jsonb_array_elements(p_photos) LOOP
    IF jsonb_typeof(v)<>'object' THEN
      RAISE EXCEPTION 'Invalid photo selection' USING ERRCODE='22023'; END IF;
    IF (SELECT count(*) FROM jsonb_object_keys(v))<>2
      OR NOT(v ? 'photo_id' AND v ? 'version') OR jsonb_typeof(v->'version')<>'number'
      OR (v->>'version') !~ '^[1-9][0-9]{0,9}$' THEN
      RAISE EXCEPTION 'Invalid photo selection' USING ERRCODE='22023';
    END IF;
    BEGIN id:=(v->>'photo_id')::uuid; ver:=(v->>'version')::integer;
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
      RAISE EXCEPTION 'Invalid photo selection' USING ERRCODE='22023'; END;
    IF id=ANY(ids) OR id IS NULL THEN RAISE EXCEPTION 'Duplicate photo' USING ERRCODE='22023'; END IF;
    ids:=array_append(ids,id);
    SELECT * INTO p FROM public.m2_story_photos WHERE photo_id=id AND owner_id=who AND project_id=pid
      AND status='ready' AND include_in_pdf;
    IF NOT FOUND THEN RAISE EXCEPTION 'Selected photo unavailable' USING ERRCODE='M2009'; END IF;
    IF p.version<>ver THEN RAISE EXCEPTION 'Photo changed' USING ERRCODE='M2008'; END IF;
    photos:=photos||jsonb_build_array(memy_m2_private.photo_internal(p.photo_id));
  END LOOP;
  RETURN jsonb_build_object('owner_id',who,'project_id',pid,'draft_id',d.draft_id,'draft_version',d.version,
    'draft_revision',d.revision,'language',d.language,'title',b.title,'content',d.content,
    'content_sha256',encode(sha256(convert_to(d.content,'UTF8')),'hex'),
    'include_title_page',p_title_page,'include_page_numbers',p_page_numbers,
    'renderer_version','memy_real_photo_pdf_v1','photos',photos);
END $$;

CREATE FUNCTION memy_m2_private.pdf_public(p_export uuid) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object('export_id',e.export_id,'project_id',e.project_id,'draft_id',e.draft_id,
  'draft_version',e.snapshot->'draft_version','draft_revision',e.snapshot->'draft_revision',
  'language',e.snapshot->'language','title',e.snapshot->'title','format','pdf',
  'include_title_page',e.snapshot->'include_title_page','include_page_numbers',e.snapshot->'include_page_numbers',
  'renderer_version',e.snapshot->'renderer_version','content_sha256',e.snapshot->'content_sha256',
  'snapshot_sha256',e.snapshot_sha256,'filename',e.filename,'byte_size',e.byte_size,'page_count',e.page_count,
  'pdf_sha256',e.pdf_sha256,'created_at',e.created_at,
  'photos',(SELECT coalesce(jsonb_agg(jsonb_build_object('photo_id',v->'photo_id','version',v->'version') ORDER BY n),'[]')
    FROM jsonb_array_elements(e.snapshot->'photos') WITH ORDINALITY AS x(v,n)))
 FROM public.m2_photo_exports e WHERE e.export_id=p_export
$$;

CREATE FUNCTION memy_m2_private.load_photo_pdf(p_draft uuid,p_revision integer,p_photos jsonb,
 p_title_page boolean,p_page_numbers boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s jsonb; h text; e uuid;
BEGIN
 s:=memy_m2_private.pdf_snapshot(p_draft,p_revision,p_photos,p_title_page,p_page_numbers);
 h:=encode(sha256(convert_to(s::text,'UTF8')),'hex');
 SELECT export_id INTO e FROM public.m2_photo_exports WHERE owner_id=auth.uid() AND snapshot_sha256=h;
 RETURN jsonb_build_object('snapshot',s,'snapshot_sha256',h,'export',memy_m2_private.pdf_public(e));
END $$;

CREATE FUNCTION memy_m2_private.record_photo_pdf(p_draft uuid,p_revision integer,p_photos jsonb,
 p_title_page boolean,p_page_numbers boolean,p_snapshot_sha256 text,p_filename text,
 p_bytes integer,p_pages integer,p_pdf_sha256 text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE s jsonb; h text; e public.m2_photo_exports;
BEGIN
 s:=memy_m2_private.pdf_snapshot(p_draft,p_revision,p_photos,p_title_page,p_page_numbers);
 h:=encode(sha256(convert_to(s::text,'UTF8')),'hex');
 IF h IS DISTINCT FROM p_snapshot_sha256 THEN RAISE EXCEPTION 'PDF source changed' USING ERRCODE='M2008'; END IF;
 IF p_filename IS NULL OR length(p_filename)>100 OR p_filename !~ '^memy-[a-z0-9]+(-[a-z0-9]+)*\.pdf$'
   OR p_bytes IS NULL OR p_bytes NOT BETWEEN 1 AND 2000000 OR p_pages IS NULL OR p_pages NOT BETWEEN 1 AND 100
   OR p_pdf_sha256 IS NULL OR p_pdf_sha256 !~ '^[a-f0-9]{64}$' THEN
   RAISE EXCEPTION 'Invalid PDF metadata' USING ERRCODE='22023'; END IF;
 SELECT * INTO e FROM public.m2_photo_exports WHERE owner_id=auth.uid() AND snapshot_sha256=h;
 IF FOUND THEN
   IF (e.filename,e.byte_size,e.page_count,e.pdf_sha256) IS DISTINCT FROM (p_filename,p_bytes,p_pages,p_pdf_sha256) THEN
     RAISE EXCEPTION 'Renderer changed' USING ERRCODE='M2008'; END IF;
 ELSE
   INSERT INTO public.m2_photo_exports(owner_id,project_id,draft_id,snapshot_sha256,snapshot,
     filename,byte_size,page_count,pdf_sha256) VALUES(auth.uid(),(s->>'project_id')::uuid,p_draft,h,s,
     p_filename,p_bytes,p_pages,p_pdf_sha256) RETURNING * INTO e;
 END IF;
 RETURN memy_m2_private.pdf_public(e.export_id);
END $$;

CREATE FUNCTION memy_m2_private.get_photo_pdf(p_export uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE e public.m2_photo_exports; v jsonb;
BEGIN
 SELECT * INTO e FROM public.m2_photo_exports WHERE export_id=p_export AND owner_id=auth.uid();
 IF NOT FOUND THEN RAISE EXCEPTION 'Export unavailable' USING ERRCODE='P0002'; END IF;
 PERFORM memy_m2_private.owned_project(auth.uid(),e.project_id);
 FOR v IN SELECT value FROM jsonb_array_elements(e.snapshot->'photos') LOOP
   IF NOT EXISTS(SELECT 1 FROM public.m2_story_photos p WHERE p.photo_id=(v->>'photo_id')::uuid
     AND p.owner_id=auth.uid() AND p.project_id=e.project_id AND p.status='ready'
     AND p.object_name=v->>'object_name' AND p.content_sha256=v->>'content_sha256') THEN
     RAISE EXCEPTION 'Historical image unavailable' USING ERRCODE='M2009'; END IF;
 END LOOP;
 RETURN jsonb_build_object('snapshot',e.snapshot,'snapshot_sha256',e.snapshot_sha256,
   'export',memy_m2_private.pdf_public(e.export_id));
END $$;

CREATE FUNCTION memy_m2_private.list_photo_pdfs(p_project uuid,p_limit integer,p_after_time timestamptz,p_after_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE items jsonb;
BEGIN
 PERFORM memy_m2_private.owned_project(auth.uid(),p_project);
 IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 OR (p_after_time IS NULL)<>(p_after_id IS NULL) THEN
   RAISE EXCEPTION 'Invalid page' USING ERRCODE='22023'; END IF;
 SELECT coalesce(jsonb_agg(memy_m2_private.pdf_public(export_id) ORDER BY created_at,export_id),'[]') INTO items
 FROM (SELECT export_id,created_at FROM public.m2_photo_exports WHERE project_id=p_project AND owner_id=auth.uid()
   AND (p_after_time IS NULL OR (created_at,export_id)>(p_after_time,p_after_id))
   ORDER BY created_at,export_id LIMIT p_limit) AS page;
 RETURN jsonb_build_object('items',items);
END $$;

-- Invoker wrappers expose only the intended role boundary. No scheduler/public worker.
CREATE FUNCTION public.m2_load_photo_pdf(p_draft uuid,p_revision integer,p_photos jsonb,p_title_page boolean,p_page_numbers boolean) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$ SELECT memy_m2_private.load_photo_pdf(p_draft,p_revision,p_photos,p_title_page,p_page_numbers) $$;
CREATE FUNCTION public.m2_record_photo_pdf(p_draft uuid,p_revision integer,p_photos jsonb,p_title_page boolean,p_page_numbers boolean,
 p_snapshot_sha256 text,p_filename text,p_bytes integer,p_pages integer,p_pdf_sha256 text) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$ SELECT memy_m2_private.record_photo_pdf(p_draft,p_revision,p_photos,p_title_page,p_page_numbers,p_snapshot_sha256,p_filename,p_bytes,p_pages,p_pdf_sha256) $$;
CREATE FUNCTION public.m2_get_photo_pdf(p_export uuid) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$ SELECT memy_m2_private.get_photo_pdf(p_export) $$;
CREATE FUNCTION public.m2_list_photo_pdfs(p_project uuid,p_limit integer,p_after_time timestamptz,p_after_id uuid) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$ SELECT memy_m2_private.list_photo_pdfs(p_project,p_limit,p_after_time,p_after_id) $$;
CREATE FUNCTION public.m2_claim_photo_cleanup(p_limit integer) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$ SELECT memy_m2_private.claim_photo_cleanup(p_limit) $$;
CREATE FUNCTION public.m2_finish_photo_cleanup(p_job uuid,p_token uuid,p_success boolean) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$ SELECT memy_m2_private.finish_photo_cleanup(p_job,p_token,p_success) $$;
CREATE FUNCTION public.m2_photo_cleanup_status() RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$ SELECT memy_m2_private.photo_cleanup_status() $$;

REVOKE ALL ON FUNCTION memy_m2_private.photo_path_not_retired(),memy_m2_private.claim_photo_cleanup(integer),
 memy_m2_private.finish_photo_cleanup(uuid,uuid,boolean),memy_m2_private.photo_cleanup_status(),
 memy_m2_private.pdf_snapshot(uuid,integer,jsonb,boolean,boolean),memy_m2_private.pdf_public(uuid),
 memy_m2_private.load_photo_pdf(uuid,integer,jsonb,boolean,boolean),
 memy_m2_private.record_photo_pdf(uuid,integer,jsonb,boolean,boolean,text,text,integer,integer,text),
 memy_m2_private.get_photo_pdf(uuid),memy_m2_private.list_photo_pdfs(uuid,integer,timestamptz,uuid),
 public.m2_load_photo_pdf(uuid,integer,jsonb,boolean,boolean),
 public.m2_record_photo_pdf(uuid,integer,jsonb,boolean,boolean,text,text,integer,integer,text),
 public.m2_get_photo_pdf(uuid),public.m2_list_photo_pdfs(uuid,integer,timestamptz,uuid),
 public.m2_claim_photo_cleanup(integer),public.m2_finish_photo_cleanup(uuid,uuid,boolean),public.m2_photo_cleanup_status()
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.m2_load_photo_pdf(uuid,integer,jsonb,boolean,boolean),
 public.m2_record_photo_pdf(uuid,integer,jsonb,boolean,boolean,text,text,integer,integer,text),
 public.m2_get_photo_pdf(uuid),public.m2_list_photo_pdfs(uuid,integer,timestamptz,uuid),
 memy_m2_private.load_photo_pdf(uuid,integer,jsonb,boolean,boolean),
 memy_m2_private.record_photo_pdf(uuid,integer,jsonb,boolean,boolean,text,text,integer,integer,text),
 memy_m2_private.get_photo_pdf(uuid),memy_m2_private.list_photo_pdfs(uuid,integer,timestamptz,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.m2_claim_photo_cleanup(integer),public.m2_finish_photo_cleanup(uuid,uuid,boolean),public.m2_photo_cleanup_status(),
 memy_m2_private.claim_photo_cleanup(integer),memy_m2_private.finish_photo_cleanup(uuid,uuid,boolean),
 memy_m2_private.photo_cleanup_status() TO service_role;
COMMIT;
