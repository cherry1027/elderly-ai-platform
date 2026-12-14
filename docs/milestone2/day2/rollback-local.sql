-- Local empty-schema rollback only. Not executed against any hosted project.
-- Refuse every M2 row/job/object; never delete user data or use CASCADE.
BEGIN;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM public.m2_actions) OR EXISTS(SELECT 1 FROM public.m2_story_photos)
    OR EXISTS(SELECT 1 FROM public.m2_selected_passages)
    OR EXISTS(SELECT 1 FROM memy_m2_private.photo_cleanup_jobs)
    OR EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='memy-story-photos-m2') THEN
    RAISE EXCEPTION 'M2 data requires a reviewed preservation and cleanup plan' USING ERRCODE='55000';
  END IF;
END $$;
DROP FUNCTION public.m2_prepare_photo_action(uuid,uuid,text,uuid,text,uuid,integer,jsonb);
DROP FUNCTION public.m2_finish_photo_action(uuid,uuid,uuid,text);
DROP FUNCTION public.m2_fail_photo_action(uuid,uuid,uuid,boolean);
DROP FUNCTION public.m2_get_photo_record(uuid,uuid);
DROP FUNCTION public.m2_get_photo_action(uuid,text,uuid,boolean);
DROP FUNCTION public.m2_list_photos(uuid,integer,timestamptz,uuid);
DROP FUNCTION public.m2_list_passages(uuid,integer,timestamptz,uuid);
DROP FUNCTION public.m2_save_passage(uuid,uuid,uuid,text,integer,integer,text);
DROP FUNCTION public.m2_get_action(text,uuid);
DROP POLICY m2_photo_storage_read ON storage.objects;
DROP POLICY m2_photo_storage_isolate ON storage.objects;
DROP POLICY m2_photo_no_anon_read ON storage.objects;
DROP POLICY m2_photo_no_client_insert ON storage.objects;
DROP POLICY m2_photo_no_client_update ON storage.objects;
DROP POLICY m2_photo_no_client_delete ON storage.objects;
DROP TRIGGER m2_action_guard ON public.m2_actions;
DROP TRIGGER m2_photo_guard ON public.m2_story_photos;
DROP TRIGGER m2_photo_cleanup ON public.m2_story_photos;
DROP TRIGGER m2_passage_guard ON public.m2_selected_passages;
DROP FUNCTION memy_m2_private.prepare_photo_action(uuid,uuid,text,uuid,text,uuid,integer,jsonb);
DROP FUNCTION memy_m2_private.finish_photo_action(uuid,uuid,uuid,text);
DROP FUNCTION memy_m2_private.fail_photo_action(uuid,uuid,uuid,boolean);
DROP FUNCTION memy_m2_private.get_photo_record(uuid,uuid);
DROP FUNCTION memy_m2_private.get_photo_action(uuid,text,uuid,boolean);
DROP FUNCTION memy_m2_private.list_photos(uuid,integer,timestamptz,uuid);
DROP FUNCTION memy_m2_private.list_passages(uuid,integer,timestamptz,uuid);
DROP FUNCTION memy_m2_private.save_passage(uuid,uuid,uuid,text,integer,integer,text);
DROP FUNCTION memy_m2_private.get_action(text,uuid);
DROP FUNCTION memy_m2_private.photo_claim(uuid,boolean);
DROP FUNCTION memy_m2_private.action_public(uuid);
DROP FUNCTION memy_m2_private.passage_public(uuid);
DROP FUNCTION memy_m2_private.photo_public(uuid);
DROP FUNCTION memy_m2_private.photo_internal(uuid);
DROP FUNCTION memy_m2_private.owned_project(uuid,uuid,boolean);
DROP FUNCTION memy_m2_private.project_guard();
DROP FUNCTION memy_m2_private.passage_guard();
DROP FUNCTION memy_m2_private.queue_photo_cleanup();
DROP TABLE public.m2_selected_passages;
DROP TABLE public.m2_story_photos;
DROP TABLE public.m2_actions;
DROP TABLE memy_m2_private.photo_cleanup_jobs;
DROP SCHEMA memy_m2_private;
COMMIT;
