-- Local M2 Day 4 review guard. Existing M1 exports and historical M2 downloads are unchanged.
BEGIN;
-- Opaque review fingerprints for future drafts only. Existing drafts are not
-- backfilled: their original omission context cannot safely be reconstructed.
CREATE TABLE memy_m2_private.draft_review_snapshots (
  draft_id uuid PRIMARY KEY REFERENCES public.real_story_drafts(draft_id) ON DELETE CASCADE,
  review_sha256 text NOT NULL CHECK(review_sha256 ~ '^[a-f0-9]{64}$')
);
ALTER TABLE memy_m2_private.draft_review_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON memy_m2_private.draft_review_snapshots FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION memy_m2_private.review_fingerprint(p_project uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT encode(sha256(convert_to(jsonb_build_object(
   'sources',c.ctx->'source_memories','blocking',c.ctx->'blocking_clarifications',
   'omissions',memy_private.real_story_rejected_details(p_project))::text,'UTF8')),'hex')
 FROM (SELECT public.real_story_context(p_project) AS ctx) c
$$;
CREATE FUNCTION memy_m2_private.capture_draft_review() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.books b WHERE b.id=NEW.project_id AND b.user_id=NEW.owner_id AND NOT b.is_deleted) THEN
   RAISE EXCEPTION 'Owned draft unavailable' USING ERRCODE='23514'; END IF;
 INSERT INTO memy_m2_private.draft_review_snapshots(draft_id,review_sha256)
   VALUES(NEW.draft_id,memy_m2_private.review_fingerprint(NEW.project_id));
 RETURN NEW;
END $$;
CREATE TRIGGER m2_capture_draft_review AFTER INSERT ON public.real_story_drafts
 FOR EACH ROW EXECUTE FUNCTION memy_m2_private.capture_draft_review();
CREATE TRIGGER m2_draft_review_immutable BEFORE UPDATE ON memy_m2_private.draft_review_snapshots
 FOR EACH ROW EXECUTE FUNCTION public.real_ai_reject_update();
REVOKE ALL ON FUNCTION memy_m2_private.review_fingerprint(uuid),memy_m2_private.capture_draft_review()
 FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE FUNCTION memy_m2_private.pdf_snapshot(p_draft uuid,p_revision integer,p_photos jsonb,
  p_title_page boolean,p_page_numbers boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE who uuid:=auth.uid(); pid uuid; b public.books; d public.real_story_drafts;
  v jsonb; ctx jsonb; p public.m2_story_photos; photos jsonb:='[]'; ids uuid[]:='{}'; id uuid; ver integer;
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
  ctx:=public.real_story_context(pid);
  IF d.source_memories IS DISTINCT FROM ctx->'source_memories'
    OR jsonb_array_length(ctx->'blocking_clarifications')<>0
    OR NOT EXISTS(SELECT 1 FROM memy_m2_private.draft_review_snapshots r WHERE r.draft_id=d.draft_id
      AND r.review_sha256=memy_m2_private.review_fingerprint(pid)) THEN
    RAISE EXCEPTION 'Update draft from reviewed memories before a new photo PDF' USING ERRCODE='M2010';
  END IF;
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

REVOKE ALL ON FUNCTION memy_m2_private.pdf_snapshot(uuid,integer,jsonb,boolean,boolean) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
