-- Combined stories are immutable, owner-bound snapshots of saved chapter revisions.
BEGIN;

CREATE TABLE memy_m2_private.combined_story_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  action_key uuid NOT NULL,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120 AND title = btrim(title)),
  language text NOT NULL CHECK (language IN ('en', 'sv')),
  mode text NOT NULL CHECK (mode IN ('preview', 'ai')),
  selection jsonb NOT NULL CHECK (jsonb_array_length(selection) BETWEEN 4 AND 5),
  status text NOT NULL DEFAULT 'in_progress'
    CHECK (status IN ('in_progress', 'completed', 'failed', 'uncertain')),
  claim_token uuid NOT NULL DEFAULT gen_random_uuid(),
  source_sha256 text,
  story jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, action_key),
  CHECK ((status = 'completed') = (story IS NOT NULL))
);

CREATE TABLE memy_m2_private.combined_story_sources (
  story_id uuid NOT NULL REFERENCES memy_m2_private.combined_story_jobs(id) ON DELETE CASCADE,
  draft_id uuid NOT NULL REFERENCES public.real_story_drafts(draft_id) ON DELETE CASCADE,
  PRIMARY KEY (story_id, draft_id)
);

CREATE INDEX combined_story_sources_draft
  ON memy_m2_private.combined_story_sources(draft_id, story_id);
CREATE INDEX combined_story_jobs_completed_owner
  ON memy_m2_private.combined_story_jobs(owner_id, created_at DESC, id DESC)
  WHERE status = 'completed';

ALTER TABLE memy_m2_private.combined_story_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE memy_m2_private.combined_story_sources ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE memy_m2_private.combined_story_jobs, memy_m2_private.combined_story_sources
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION memy_m2_private.normalize_combined_selection(p_chapters jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  chapter jsonb;
  ids uuid[] := '{}';
  draft_id uuid;
  revision integer;
  selection jsonb := '[]';
BEGIN
  IF p_chapters IS NULL OR jsonb_typeof(p_chapters) <> 'array' THEN
    RAISE EXCEPTION 'Invalid chapter selection' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_chapters) NOT BETWEEN 4 AND 5 THEN
    RAISE EXCEPTION 'Select four or five saved chapters' USING ERRCODE = '22023';
  END IF;
  FOR chapter IN SELECT value FROM jsonb_array_elements(p_chapters) WITH ORDINALITY AS item(value, ordinal)
    ORDER BY ordinal LOOP
    IF jsonb_typeof(chapter) <> 'object' THEN
      RAISE EXCEPTION 'Invalid chapter selection' USING ERRCODE = '22023';
    END IF;
    IF (SELECT count(*) FROM jsonb_object_keys(chapter)) <> 2
       OR jsonb_typeof(chapter->'id') IS DISTINCT FROM 'string'
       OR jsonb_typeof(chapter->'revision') IS DISTINCT FROM 'number'
       OR (chapter->>'revision') !~ '^[1-9][0-9]{0,9}$' THEN
      RAISE EXCEPTION 'Invalid chapter selection' USING ERRCODE = '22023';
    END IF;
    BEGIN
      draft_id := (chapter->>'id')::uuid;
      revision := (chapter->>'revision')::integer;
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
      RAISE EXCEPTION 'Invalid chapter selection' USING ERRCODE = '22023';
    END;
    IF draft_id = ANY(ids) THEN
      RAISE EXCEPTION 'Select each chapter once' USING ERRCODE = '22023';
    END IF;
    ids := array_append(ids, draft_id);
    selection := selection || jsonb_build_array(jsonb_build_object('id', draft_id, 'revision', revision));
  END LOOP;
  RETURN selection;
END;
$$;

CREATE FUNCTION memy_m2_private.lock_combined_sources(p_owner uuid, p_language text, p_selection jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  chapter jsonb;
  selected_ids uuid[];
  source record;
  review_context jsonb;
  sources jsonb := '[]';
BEGIN
  SELECT array_agg((value->>'id')::uuid) INTO selected_ids FROM jsonb_array_elements(p_selection);

  -- Match the editor's lock order. Sort each set so overlapping compositions
  -- cannot obtain the same project or draft locks in opposite orders.
  PERFORM b.id FROM public.books b
   WHERE b.user_id = p_owner AND NOT b.is_deleted
     AND b.id IN (
       SELECT d.project_id FROM public.real_story_drafts d
       WHERE d.owner_id = p_owner AND d.draft_id = ANY(selected_ids)
     )
   ORDER BY b.id FOR UPDATE;
  PERFORM d.draft_id FROM public.real_story_drafts d
   JOIN public.books b ON b.id = d.project_id
   WHERE d.owner_id = p_owner AND d.draft_id = ANY(selected_ids)
     AND b.user_id = p_owner AND NOT b.is_deleted
   ORDER BY d.draft_id FOR UPDATE OF d;

  FOR chapter IN SELECT value FROM jsonb_array_elements(p_selection) WITH ORDINALITY AS item(value, ordinal)
    ORDER BY ordinal LOOP
    SELECT d.draft_id, d.project_id, d.revision, d.language, d.content, d.source_memories,
           b.title, b.language AS project_language
      INTO source
      FROM public.real_story_drafts d JOIN public.books b ON b.id = d.project_id
     WHERE d.draft_id = (chapter->>'id')::uuid AND d.owner_id = p_owner
       AND b.user_id = p_owner AND NOT b.is_deleted;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Saved chapter unavailable' USING ERRCODE = 'P0002';
    END IF;
    IF source.language <> p_language OR source.project_language <> p_language THEN
      RAISE EXCEPTION 'All chapters must use the story language' USING ERRCODE = '22023';
    END IF;
    IF char_length(source.content) NOT BETWEEN 1 AND 40000 OR char_length(source.title) NOT BETWEEN 1 AND 120 THEN
      RAISE EXCEPTION 'Saved chapter is outside the composition limits' USING ERRCODE = '22023';
    END IF;
    IF source.revision <> (chapter->>'revision')::integer THEN
      RAISE EXCEPTION 'Saved chapter changed' USING ERRCODE = 'PT409';
    END IF;
    review_context := public.real_story_context(source.project_id);
    IF source.source_memories IS DISTINCT FROM review_context->'source_memories'
       OR jsonb_array_length(review_context->'blocking_clarifications') <> 0
       OR NOT EXISTS (
         SELECT 1 FROM memy_m2_private.draft_review_snapshots snapshot
         WHERE snapshot.draft_id = source.draft_id
           AND snapshot.review_sha256 = memy_m2_private.review_fingerprint(source.project_id)
       ) THEN
      RAISE EXCEPTION 'Update the saved chapter from reviewed memories before combining' USING ERRCODE = 'PT409';
    END IF;
    sources := sources || jsonb_build_array(jsonb_build_object(
      'id', source.draft_id, 'revision', source.revision, 'title', source.title, 'content', source.content));
  END LOOP;
  RETURN sources;
END;
$$;

CREATE FUNCTION memy_m2_private.combined_sources_visible(p_story_id uuid, p_owner uuid, p_expected_count integer)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT count(*) = p_expected_count
    FROM memy_m2_private.combined_story_sources s
    JOIN public.real_story_drafts d ON d.draft_id = s.draft_id
    JOIN public.books b ON b.id = d.project_id
   WHERE s.story_id = p_story_id AND d.owner_id = p_owner
     AND b.user_id = p_owner AND NOT b.is_deleted
$$;

CREATE FUNCTION public.m2_list_combinable_chapters(p_language text, p_limit integer, p_offset integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE who uuid := auth.uid();
BEGIN
  IF who IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF p_language IS NULL OR p_language NOT IN ('en', 'sv')
     OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50
     OR p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 100000 THEN
    RAISE EXCEPTION 'Invalid chapter list' USING ERRCODE = '22023';
  END IF;
  RETURN (
    WITH page AS MATERIALIZED (
      SELECT b.title, d.draft_id, d.revision, d.content, d.updated_at
        FROM public.books b
        CROSS JOIN LATERAL (
          SELECT r.draft_id, r.revision, r.content, r.updated_at FROM public.real_story_drafts r
           WHERE r.project_id = b.id AND r.owner_id = who AND r.language = p_language
           ORDER BY r.version DESC LIMIT 1
        ) d
       WHERE b.user_id = who AND NOT b.is_deleted AND b.language = p_language
       ORDER BY d.updated_at DESC, d.draft_id DESC LIMIT p_limit + 1 OFFSET p_offset
    )
    SELECT jsonb_build_object(
      'items', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'id', draft_id, 'title', title, 'revision', revision,
          'excerpt', left(content, 240), 'word_count', regexp_count(content, '[^[:space:]]+')
        ) ORDER BY updated_at DESC, draft_id DESC)
        FROM (SELECT * FROM page ORDER BY updated_at DESC, draft_id DESC LIMIT p_limit) items
      ), '[]'::jsonb),
      'has_more', (SELECT count(*) > p_limit FROM page)
    )
  );
END;
$$;

CREATE FUNCTION public.m2_reserve_combined_story(p_owner_id uuid, p_action_key uuid, p_title text,
  p_language text, p_chapters jsonb, p_mode text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  selected jsonb;
  sources jsonb;
  job memy_m2_private.combined_story_jobs;
BEGIN
  IF p_owner_id IS NULL OR p_action_key IS NULL OR p_title IS NULL OR p_title <> btrim(p_title)
     OR char_length(p_title) NOT BETWEEN 1 AND 120 OR p_title ~ '[[:cntrl:]]'
     OR p_language IS NULL OR p_language NOT IN ('en', 'sv')
     OR p_mode IS NULL OR p_mode NOT IN ('preview', 'ai') THEN
    RAISE EXCEPTION 'Invalid story request' USING ERRCODE = '22023';
  END IF;
  selected := memy_m2_private.normalize_combined_selection(p_chapters);
  INSERT INTO memy_m2_private.combined_story_jobs (owner_id, action_key, title, language, mode, selection)
    VALUES (p_owner_id, p_action_key, p_title, p_language, p_mode, selected)
    ON CONFLICT (owner_id, action_key) DO NOTHING RETURNING * INTO job;
  IF FOUND THEN
    sources := memy_m2_private.lock_combined_sources(p_owner_id, p_language, selected);
    UPDATE memy_m2_private.combined_story_jobs SET source_sha256 = encode(sha256(convert_to(sources::text, 'UTF8')), 'hex')
     WHERE id = job.id;
    INSERT INTO memy_m2_private.combined_story_sources (story_id, draft_id)
      SELECT job.id, (value->>'id')::uuid FROM jsonb_array_elements(selected);
    RETURN jsonb_build_object('id', job.id, 'status', job.status, 'claimed', true,
      'claim_token', job.claim_token, 'sources', sources, 'story', NULL);
  END IF;

  SELECT * INTO job FROM memy_m2_private.combined_story_jobs
   WHERE owner_id = p_owner_id AND action_key = p_action_key;
  IF NOT FOUND THEN RAISE EXCEPTION 'Story unavailable' USING ERRCODE = 'P0002'; END IF;
  IF job.title <> p_title OR job.language <> p_language OR job.mode <> p_mode OR job.selection <> selected THEN
    RAISE EXCEPTION 'Story request key already used' USING ERRCODE = 'PT409';
  END IF;
  IF NOT memy_m2_private.combined_sources_visible(job.id, p_owner_id, jsonb_array_length(selected)) THEN
    RAISE EXCEPTION 'Story unavailable' USING ERRCODE = 'P0002';
  END IF;
  RETURN jsonb_build_object('id', job.id, 'status', job.status, 'claimed', false,
    'claim_token', NULL, 'sources', NULL, 'story', job.story);
END;
$$;

CREATE FUNCTION public.m2_finish_combined_story(p_owner_id uuid, p_story_id uuid, p_claim_token uuid,
  p_chapters jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  job memy_m2_private.combined_story_jobs;
  sources jsonb;
  source jsonb;
  chapter jsonb;
  paragraph jsonb;
  published jsonb := '[]';
  next_story jsonb;
  position integer := 0;
  character_count integer;
  word_count integer := 0;
BEGIN
  SELECT * INTO job FROM memy_m2_private.combined_story_jobs
   WHERE id = p_story_id AND owner_id = p_owner_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Story unavailable' USING ERRCODE = 'P0002'; END IF;
  IF job.claim_token IS DISTINCT FROM p_claim_token THEN
    RAISE EXCEPTION 'Invalid story claim' USING ERRCODE = '42501';
  END IF;
  IF job.status = 'completed' THEN
    IF NOT memy_m2_private.combined_sources_visible(job.id, p_owner_id, jsonb_array_length(job.selection)) THEN
      RAISE EXCEPTION 'Story unavailable' USING ERRCODE = 'P0002';
    END IF;
    RETURN job.story;
  END IF;
  IF job.status <> 'in_progress' THEN RAISE EXCEPTION 'Story claim ended' USING ERRCODE = 'PT409'; END IF;

  -- Source locks come before the existing job lock, the same order used by
  -- the hard-source deletion trigger when it removes dependent snapshots.
  sources := memy_m2_private.lock_combined_sources(p_owner_id, job.language, job.selection);
  SELECT * INTO job FROM memy_m2_private.combined_story_jobs
   WHERE id = p_story_id AND owner_id = p_owner_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Story unavailable' USING ERRCODE = 'P0002'; END IF;
  IF job.status = 'completed' THEN RETURN job.story; END IF;
  IF job.status <> 'in_progress' THEN RAISE EXCEPTION 'Story claim ended' USING ERRCODE = 'PT409'; END IF;
  IF job.source_sha256 IS DISTINCT FROM encode(sha256(convert_to(sources::text, 'UTF8')), 'hex') THEN
    RAISE EXCEPTION 'Saved chapter changed' USING ERRCODE = 'PT409';
  END IF;

  IF p_chapters IS NULL OR jsonb_typeof(p_chapters) <> 'array' THEN
    RAISE EXCEPTION 'Invalid composed chapters' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_chapters) <> jsonb_array_length(sources)
     OR octet_length(p_chapters::text) > 1500000 THEN
    RAISE EXCEPTION 'Invalid composed chapters' USING ERRCODE = '22023';
  END IF;
  FOR chapter IN SELECT value FROM jsonb_array_elements(p_chapters) WITH ORDINALITY AS item(value, ordinal)
    ORDER BY ordinal LOOP
    source := sources->position;
    position := position + 1;
    IF jsonb_typeof(chapter) <> 'object' THEN
      RAISE EXCEPTION 'Invalid composed chapter' USING ERRCODE = '22023';
    END IF;
    IF (SELECT count(*) FROM jsonb_object_keys(chapter)) <> 3
       OR (chapter->'id') IS DISTINCT FROM (source->'id')
       OR (chapter->'title') IS DISTINCT FROM (source->'title')
       OR jsonb_typeof(chapter->'paragraphs') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'Invalid composed chapter' USING ERRCODE = '22023';
    END IF;
    IF jsonb_array_length(chapter->'paragraphs') NOT BETWEEN 1 AND 500 THEN
      RAISE EXCEPTION 'Invalid composed chapter' USING ERRCODE = '22023';
    END IF;
    character_count := 0;
    FOR paragraph IN SELECT value FROM jsonb_array_elements(chapter->'paragraphs') LOOP
      IF jsonb_typeof(paragraph) <> 'string' OR (paragraph #>> '{}') !~ '[^[:space:]]' THEN
        RAISE EXCEPTION 'Invalid composed paragraph' USING ERRCODE = '22023';
      END IF;
      character_count := character_count + char_length(paragraph #>> '{}');
      word_count := word_count + regexp_count(paragraph #>> '{}', '[^[:space:]]+');
    END LOOP;
    IF character_count + 2 * (jsonb_array_length(chapter->'paragraphs') - 1) > 42000 THEN
      RAISE EXCEPTION 'Composed chapter is too long' USING ERRCODE = '22023';
    END IF;
    published := published || jsonb_build_array(chapter);
  END LOOP;
  next_story := jsonb_build_object('id', job.id, 'title', job.title, 'language', job.language,
    'mode', job.mode, 'chapters', published, 'word_count', word_count);
  UPDATE memy_m2_private.combined_story_jobs SET status = 'completed', story = next_story
   WHERE id = job.id;
  RETURN next_story;
END;
$$;

CREATE FUNCTION public.m2_fail_combined_story(p_owner_id uuid, p_story_id uuid, p_claim_token uuid,
  p_uncertain boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE job memy_m2_private.combined_story_jobs;
BEGIN
  IF p_uncertain IS NULL THEN RAISE EXCEPTION 'Invalid story outcome' USING ERRCODE = '22023'; END IF;
  SELECT * INTO job FROM memy_m2_private.combined_story_jobs
   WHERE id = p_story_id AND owner_id = p_owner_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Story unavailable' USING ERRCODE = 'P0002'; END IF;
  IF job.claim_token IS DISTINCT FROM p_claim_token THEN
    RAISE EXCEPTION 'Invalid story claim' USING ERRCODE = '42501';
  END IF;
  IF job.status = 'in_progress' THEN
    UPDATE memy_m2_private.combined_story_jobs SET status = CASE WHEN p_uncertain THEN 'uncertain' ELSE 'failed' END
     WHERE id = job.id RETURNING * INTO job;
  END IF;
  RETURN jsonb_build_object('id', job.id, 'status', job.status);
END;
$$;

CREATE FUNCTION public.m2_get_combined_story(p_story_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE who uuid := auth.uid(); story jsonb;
BEGIN
  IF who IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  SELECT j.story INTO story FROM memy_m2_private.combined_story_jobs j
   WHERE j.id = p_story_id AND j.owner_id = who AND j.status = 'completed'
     AND memy_m2_private.combined_sources_visible(j.id, who, jsonb_array_length(j.selection));
  IF NOT FOUND THEN RAISE EXCEPTION 'Story unavailable' USING ERRCODE = 'P0002'; END IF;
  RETURN story;
END;
$$;

CREATE FUNCTION public.m2_list_combined_stories(p_limit integer, p_offset integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE who uuid := auth.uid();
BEGIN
  IF who IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50
     OR p_offset IS NULL OR p_offset NOT BETWEEN 0 AND 100000 THEN
    RAISE EXCEPTION 'Invalid story list' USING ERRCODE = '22023';
  END IF;
  RETURN (
    WITH page AS MATERIALIZED (
      SELECT j.id, j.title, j.language, j.mode, j.story->'word_count' AS word_count, j.created_at
        FROM memy_m2_private.combined_story_jobs j
       WHERE j.owner_id = who AND j.status = 'completed'
         AND memy_m2_private.combined_sources_visible(j.id, who, jsonb_array_length(j.selection))
       ORDER BY j.created_at DESC, j.id DESC LIMIT p_limit + 1 OFFSET p_offset
    )
    SELECT jsonb_build_object(
      'items', COALESCE((
        SELECT jsonb_agg(jsonb_build_object('id', id, 'title', title, 'language', language, 'mode', mode,
          'word_count', word_count) ORDER BY created_at DESC, id DESC)
        FROM (SELECT * FROM page ORDER BY created_at DESC, id DESC LIMIT p_limit) items
      ), '[]'::jsonb),
      'has_more', (SELECT count(*) > p_limit FROM page)
    )
  );
END;
$$;

CREATE FUNCTION memy_m2_private.remove_combined_stories_for_draft() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM memy_m2_private.combined_story_jobs j USING memy_m2_private.combined_story_sources s
   WHERE s.draft_id = OLD.draft_id AND j.id = s.story_id;
  RETURN OLD;
END;
$$;
CREATE TRIGGER m2_remove_combined_stories_for_draft BEFORE DELETE ON public.real_story_drafts
  FOR EACH ROW EXECUTE FUNCTION memy_m2_private.remove_combined_stories_for_draft();

REVOKE ALL ON FUNCTION memy_m2_private.normalize_combined_selection(jsonb),
  memy_m2_private.lock_combined_sources(uuid,text,jsonb), memy_m2_private.combined_sources_visible(uuid,uuid,integer),
  memy_m2_private.remove_combined_stories_for_draft()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.m2_reserve_combined_story(uuid,uuid,text,text,jsonb,text),
  public.m2_finish_combined_story(uuid,uuid,uuid,jsonb), public.m2_fail_combined_story(uuid,uuid,uuid,boolean),
  public.m2_get_combined_story(uuid), public.m2_list_combined_stories(integer,integer),
  public.m2_list_combinable_chapters(text,integer,integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.m2_reserve_combined_story(uuid,uuid,text,text,jsonb,text),
  public.m2_finish_combined_story(uuid,uuid,uuid,jsonb), public.m2_fail_combined_story(uuid,uuid,uuid,boolean)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.m2_get_combined_story(uuid), public.m2_list_combined_stories(integer,integer),
  public.m2_list_combinable_chapters(text,integer,integer) TO authenticated;

COMMIT;
