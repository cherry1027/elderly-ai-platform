-- Empty-state local rollback only. No CASCADE, no user-data removal.
BEGIN;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM public.m2_photo_exports)
    OR EXISTS(SELECT 1 FROM memy_m2_private.photo_cleanup_jobs) THEN
    RAISE EXCEPTION 'M2 Day 3 data or cleanup intent exists; rollback refused' USING ERRCODE='55000';
  END IF;
END $$;
DROP FUNCTION public.m2_load_photo_pdf(uuid,integer,jsonb,boolean,boolean);
DROP FUNCTION public.m2_record_photo_pdf(uuid,integer,jsonb,boolean,boolean,text,text,integer,integer,text);
DROP FUNCTION public.m2_get_photo_pdf(uuid);
DROP FUNCTION public.m2_list_photo_pdfs(uuid,integer,timestamptz,uuid);
DROP FUNCTION public.m2_claim_photo_cleanup(integer);
DROP FUNCTION public.m2_finish_photo_cleanup(uuid,uuid,boolean);
DROP FUNCTION public.m2_photo_cleanup_status();
DROP FUNCTION memy_m2_private.load_photo_pdf(uuid,integer,jsonb,boolean,boolean);
DROP FUNCTION memy_m2_private.record_photo_pdf(uuid,integer,jsonb,boolean,boolean,text,text,integer,integer,text);
DROP FUNCTION memy_m2_private.get_photo_pdf(uuid);
DROP FUNCTION memy_m2_private.list_photo_pdfs(uuid,integer,timestamptz,uuid);
DROP FUNCTION memy_m2_private.pdf_snapshot(uuid,integer,jsonb,boolean,boolean);
DROP FUNCTION memy_m2_private.pdf_public(uuid);
DROP FUNCTION memy_m2_private.claim_photo_cleanup(integer);
DROP FUNCTION memy_m2_private.finish_photo_cleanup(uuid,uuid,boolean);
DROP FUNCTION memy_m2_private.photo_cleanup_status();
DROP TRIGGER m2_photo_not_retired ON public.m2_story_photos;
DROP FUNCTION memy_m2_private.photo_path_not_retired();
DROP TABLE public.m2_photo_exports;
DROP INDEX memy_m2_private.m2_cleanup_available;
ALTER TABLE memy_m2_private.photo_cleanup_jobs
  DROP CONSTRAINT m2_cleanup_path,DROP CONSTRAINT m2_cleanup_lease,
  DROP COLUMN job_id,DROP COLUMN claim_token,DROP COLUMN lease_until,
  DROP COLUMN attempts,DROP COLUMN last_confirmed_at,DROP COLUMN last_error_code;

-- Restore the exact previous Day 2 finish behavior after the new objects are gone.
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
    -- The caller has just verified object absence. This completed deletion does
    -- not need another cleanup job; cascade/failure jobs remain separately.
    DELETE FROM memy_m2_private.photo_cleanup_jobs WHERE object_name=p.object_name;
    finished_result:=jsonb_build_object('photo_id',p.photo_id,'deleted',true);
  END IF;
  UPDATE public.m2_actions SET status='completed',result=finished_result,error_code=NULL,updated_at=now() WHERE action_id=p_action;
  RETURN memy_m2_private.action_public(p_action);
END $$;


COMMIT;
