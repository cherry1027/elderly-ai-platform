-- LOCAL DESIGN ONLY. Fail rather than delete even one user's M2 row.
BEGIN;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM public.m2_actions)
    OR EXISTS(SELECT 1 FROM public.m2_story_photos)
    OR EXISTS(SELECT 1 FROM public.m2_selected_passages) THEN
    RAISE EXCEPTION 'Nonempty M2 data requires a reviewed preservation/cleanup plan' USING ERRCODE='55000';
  END IF;
  IF EXISTS(SELECT 1 FROM storage.objects WHERE bucket_id='memy-story-photos-m2') THEN
    RAISE EXCEPTION 'M2 objects require a reviewed cleanup plan before schema rollback' USING ERRCODE='55000';
  END IF;
END $$;
DROP POLICY m2_photo_storage_read ON storage.objects;
DROP POLICY m2_photo_storage_isolate ON storage.objects;
DROP POLICY m2_photo_no_anon_read ON storage.objects;
DROP POLICY m2_photo_no_client_insert ON storage.objects;
DROP POLICY m2_photo_no_client_update ON storage.objects;
DROP POLICY m2_photo_no_client_delete ON storage.objects;
DROP TABLE public.m2_selected_passages;
DROP TABLE public.m2_story_photos;
DROP TABLE public.m2_actions;
DROP FUNCTION memy_m2_private.passage_guard();
DROP FUNCTION memy_m2_private.project_guard();
DROP SCHEMA memy_m2_private;
COMMIT;
