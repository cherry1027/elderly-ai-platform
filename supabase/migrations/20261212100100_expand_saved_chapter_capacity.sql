-- Increase saved chapter, manual revision, and PDF snapshot capacity.
-- Original generated drafts and all AI input/output budgets stay at their existing limits.
BEGIN;

ALTER TABLE public.story_drafts
  DROP CONSTRAINT story_drafts_content_check,
  ADD CONSTRAINT story_drafts_content_check CHECK (
    length(btrim(content)) > 0 AND char_length(content) <= 40000
  );

ALTER TABLE public.story_edit_history
  DROP CONSTRAINT story_edit_history_previous_content_check,
  DROP CONSTRAINT story_edit_history_content_check,
  ADD CONSTRAINT story_edit_history_previous_content_check CHECK (
    length(btrim(previous_content)) > 0 AND char_length(previous_content) <= 40000
  ),
  ADD CONSTRAINT story_edit_history_content_check CHECK (
    length(btrim(content)) > 0 AND char_length(content) <= 40000
  );

-- Retain the trimmed constraint semantics for pre-existing real rows. New real
-- edits additionally enforce the full character count in the owner-checked RPC.
ALTER TABLE public.real_story_drafts
  DROP CONSTRAINT real_story_drafts_content_check,
  ADD CONSTRAINT real_story_drafts_content_check CHECK (
    length(btrim(content)) BETWEEN 1 AND 40000
  );

ALTER TABLE public.real_story_exports
  DROP CONSTRAINT real_story_exports_content_check,
  ADD CONSTRAINT real_story_exports_content_check CHECK (
    length(btrim(content)) BETWEEN 1 AND 40000
  );

CREATE OR REPLACE FUNCTION public.edit_story_draft(
  p_draft_id uuid,
  p_expected_revision integer,
  p_content text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_project_id uuid;
  v_draft public.story_drafts%ROWTYPE;
  v_previous_content text;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required' USING ERRCODE = '42501';
  END IF;
  IF p_draft_id IS NULL OR p_expected_revision IS NULL OR p_expected_revision < 1
     OR p_content IS NULL OR length(btrim(p_content)) = 0
     OR char_length(p_content) > 40000 THEN
    RAISE EXCEPTION 'Invalid story edit request' USING ERRCODE = '22023';
  END IF;

  SELECT d.project_id INTO v_project_id
  FROM public.story_drafts AS d WHERE d.id = p_draft_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Owned story draft was not found' USING ERRCODE = 'P0002';
  END IF;
  PERFORM 1 FROM public.books AS b
  WHERE b.id = v_project_id
    AND b.user_id = v_user_id
    AND NOT b.is_deleted
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Owned story draft was not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT d.* INTO v_draft
  FROM public.story_drafts AS d
  WHERE d.id = p_draft_id AND d.project_id = v_project_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Owned story draft was not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_draft.revision = p_expected_revision + 1
     AND v_draft.content = p_content THEN
    RETURN public.story_draft_response(v_draft.id);
  END IF;
  IF v_draft.revision <> p_expected_revision THEN
    RAISE EXCEPTION 'Story draft revision has changed' USING ERRCODE = '55000';
  END IF;
  IF v_draft.content = p_content THEN
    RETURN public.story_draft_response(v_draft.id);
  END IF;

  v_previous_content := v_draft.content;
  UPDATE public.story_drafts AS d
  SET content = p_content,
      status = 'edited',
      revision = d.revision + 1
  WHERE d.id = v_draft.id
  RETURNING d.* INTO v_draft;

  INSERT INTO public.story_edit_history (
    draft_id, revision, previous_content, content
  ) VALUES (
    v_draft.id, v_draft.revision, v_previous_content, v_draft.content
  );
  INSERT INTO public.story_verification_results (
    draft_id, revision, status, unsupported_claims, method, reason
  ) VALUES (
    v_draft.id, v_draft.revision, 'needs_review', '[]'::jsonb,
    'manual_unverified', 'Manual edits require review'
  );
  RETURN public.story_draft_response(v_draft.id);
END;
$$;

CREATE OR REPLACE FUNCTION public.edit_real_story_draft(p_draft_id uuid,p_expected_revision integer,p_content text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE d public.real_story_drafts; previous_content text; pid uuid;
BEGIN
  SELECT project_id INTO pid FROM public.real_story_drafts WHERE draft_id=p_draft_id AND owner_id=auth.uid();
  PERFORM 1 FROM public.books WHERE id=pid AND user_id=auth.uid() AND NOT is_deleted FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Draft unavailable' USING ERRCODE='P0002'; END IF;
  SELECT * INTO d FROM public.real_story_drafts WHERE draft_id=p_draft_id AND owner_id=auth.uid() FOR UPDATE;
  IF p_expected_revision IS NULL OR p_expected_revision<1 OR p_content IS NULL OR length(btrim(p_content)) = 0 OR char_length(p_content) > 40000 THEN
    RAISE EXCEPTION 'Invalid edit' USING ERRCODE='22023';
  END IF;
  IF d.revision<>p_expected_revision THEN
    IF d.revision=p_expected_revision+1 AND d.content=p_content THEN RETURN to_jsonb(d)-ARRAY['owner_id','operation_id']; END IF;
    RAISE EXCEPTION 'Draft revision changed' USING ERRCODE='PT409';
  END IF;
  IF d.content=p_content THEN RETURN to_jsonb(d)-ARRAY['owner_id','operation_id']; END IF;
  previous_content:=d.content;
  UPDATE public.real_story_drafts SET content=p_content,revision=revision+1,status='edited',updated_at=now(),
    verification=jsonb_build_object('status','needs_review','method','manual_unverified','unsupported_claims','[]'::jsonb,
      'checked_revision',revision+1,'checked_at',now(),'sources_current',false,'reason','Manual revision requires human review')
    WHERE draft_id=d.draft_id RETURNING * INTO d;
  INSERT INTO public.real_story_edits(owner_id,project_id,draft_id,revision,previous_content,content)
    VALUES(d.owner_id,d.project_id,d.draft_id,d.revision,previous_content,d.content);
  RETURN to_jsonb(d)-ARRAY['owner_id','operation_id'];
END $$;

COMMIT;
