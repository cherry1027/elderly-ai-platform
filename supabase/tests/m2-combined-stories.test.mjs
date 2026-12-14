import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {after, before, test} from 'node:test';
import {A, B, PA, PB, SA, SB, draft, role, rpc, save, server, setup, source, user} from './m2-fixtures.mjs';

const code = expected => error => error.code === expected;
let db;
let sources;
let other;

function listing(owner = A, language = 'en', limit = 50, offset = 0) {
  return user(db, owner, () => rpc(db, 'm2_list_combinable_chapters', [language, limit, offset],
    ['text', 'integer', 'integer']));
}

const selection = drafts => drafts.map(row => ({id: row.draft_id, revision: row.revision}));

function reserve(chapters, key = randomUUID(), title = 'A life by the water', mode = 'ai', owner = A) {
  return server(db, () => rpc(db, 'm2_reserve_combined_story', [owner, key, title, 'en', chapters, mode],
    ['uuid', 'uuid', 'text', 'text', 'jsonb', 'text']));
}

function finish(job, chapters, token = job.claim_token) {
  return server(db, () => rpc(db, 'm2_finish_combined_story', [A, job.id, token, chapters],
    ['uuid', 'uuid', 'uuid', 'jsonb']));
}

function end(job, uncertain) {
  return server(db, () => rpc(db, 'm2_fail_combined_story', [A, job.id, job.claim_token, uncertain],
    ['uuid', 'uuid', 'uuid', 'boolean']));
}

function get(id, owner = A) {
  return user(db, owner, () => rpc(db, 'm2_get_combined_story', [id], ['uuid']));
}

function listBooks(owner = A, limit = 50, offset = 0) {
  return user(db, owner, () => rpc(db, 'm2_list_combined_stories', [limit, offset], ['integer', 'integer']));
}

function result(job) {
  return job.sources.map(row => ({id: row.id, title: row.title, paragraphs: [row.content]}));
}

async function makeChapter(owner, project, session, title, text, language = 'en') {
  if (![PA, PB].includes(project)) {
    await db.query('INSERT INTO public.books(id,user_id,title,language) VALUES($1,$2,$3,$4)',
      [project, owner, title, language]);
    await db.query('INSERT INTO public.conversation_sessions(id,project_id,language) VALUES($1,$2,$3)',
      [session, project, language]);
  }
  return draft(db, {owner, project, session, text});
}

before(async () => {
  db = await setup();
  sources = [await makeChapter(A, PA, SA, 'Home', 'I grew up near the river.')];
  for (const [title, text] of [
    ['School', 'I walked to school beside the canal.'],
    ['My first job', 'I repaired bicycles in a small shop.'],
    ['An afternoon in Malmö', 'I took the ferry from Malmö.'],
    ['Going home', 'I went home to the river.'],
  ]) {
    sources.push(await makeChapter(A, randomUUID(), randomUUID(), title, text));
  }
  other = await makeChapter(B, PB, SB, 'Hemma', 'Jag bodde nära havet.', 'sv');
});

after(async () => db?.close());

test('chapter list is owned, localized, limited, and only lists the newest draft of each project', async () => {
  const page = await listing(A, 'en', 3);
  assert.equal(page.items.length, 3);
  assert.equal(page.has_more, true);
  assert.deepEqual(Object.keys(page.items[0]).sort(), ['excerpt', 'id', 'revision', 'title', 'word_count']);
  assert.equal((await listing(A, 'en', 3, 3)).has_more, false);
  assert.deepEqual(await listing(A, 'sv'), {items: [], has_more: false});
  assert.deepEqual((await listing(B, 'sv')).items.map(row => row.id), [other.draft_id]);
  const latest = await draft(db, {owner: A, project: PA, session: SA, text: 'I remember the river.'});
  const ids = (await listing()).items.map(row => row.id);
  assert.equal(ids.length, 5);
  assert.ok(ids.includes(latest.draft_id));
  assert.ok(!ids.includes(sources[0].draft_id));
  sources[0] = latest;
});

test('only the backend can claim, publish or finish story actions', async () => {
  const selected = selection(sources.slice(0, 4));
  for (const name of ['authenticated', 'anon']) {
    await assert.rejects(() => role(db, name, A, () => rpc(db, 'm2_reserve_combined_story',
      [A, randomUUID(), 'River', 'en', selected, 'ai'], ['uuid', 'uuid', 'text', 'text', 'jsonb', 'text'])),
    code('42501'));
  }
  await assert.rejects(() => user(db, A, () => db.query('SELECT * FROM memy_m2_private.combined_story_jobs')), code('42501'));
  await assert.rejects(() => role(db, 'anon', null, () => rpc(db, 'm2_list_combined_stories', [20, 0],
    ['integer', 'integer'])), code('42501'));
  await assert.rejects(() => reserve([...selected.slice(0, 3), {id: other.draft_id, revision: 1}]), code('P0002'));
  assert.deepEqual(await listBooks(), {items: [], has_more: false});
});

test('four to five distinct ordered owned revisions are required and chapter metadata cannot be altered', async () => {
  const five = selection(sources);
  await assert.rejects(() => reserve(five.slice(0, 3)), code('22023'));
  await assert.rejects(() => reserve([...five, five[0]]), code('22023'));
  await assert.rejects(() => reserve([...five.slice(0, 3), five[0]]), code('22023'));
  await assert.rejects(() => reserve([{...five[0], revision: 2147483648}, ...five.slice(1, 4)]), code('22023'));
  await assert.rejects(() => reserve([{...five[0], revision: 2}, ...five.slice(1, 4)]), code('PT409'));
  const job = await reserve(five);
  const output = result(job);
  await assert.rejects(() => finish(job, output, randomUUID()), code('42501'));
  await assert.rejects(() => finish(job, output.slice(0, 4)), code('22023'));
  await assert.rejects(() => finish(job, [...output].reverse()), code('22023'));
  await assert.rejects(() => finish(job, [{...output[0], title: 'Changed'}, ...output.slice(1)]), code('22023'));
  await assert.rejects(() => finish(job, [{...output[0], paragraphs: ['  ']}, ...output.slice(1)]), code('22023'));
  await assert.rejects(() => finish(job, [{...output[0], paragraphs: ['x'.repeat(42001)]}, ...output.slice(1)]),
    code('22023'));
  await assert.rejects(() => get(job.id), code('P0002'));
  await end(job, false);
});

test('completion is idempotent, immutable, and only visible to the owner', async () => {
  const selected = selection([...sources].reverse());
  const key = randomUUID();
  const job = await reserve(selected, key);
  assert.ok(job.claimed && job.claim_token);
  assert.equal(job.status, 'in_progress');
  assert.deepEqual(job.sources.map(row => row.id), selected.map(row => row.id));
  assert.deepEqual(await reserve(selected, key),
    {id: job.id, status: 'in_progress', claimed: false, claim_token: null, sources: null, story: null});
  await assert.rejects(() => reserve([...selected].reverse(), key), code('PT409'));
  await assert.rejects(() => reserve(selected, key, 'A life by the water', 'preview'), code('PT409'));
  const output = result(job);
  const saved = await finish(job, output);
  assert.deepEqual(saved, {
    id: job.id, title: 'A life by the water', language: 'en', mode: 'ai', chapters: output, word_count: 30,
  });
  const changed = [{...output[0], paragraphs: ['Replacement.']}, ...output.slice(1)];
  assert.deepEqual(await finish(job, changed), saved);
  assert.deepEqual(await get(job.id), saved);
  await assert.rejects(() => get(job.id, B), code('P0002'));
  assert.deepEqual(await listBooks(B), {items: [], has_more: false});
  const page = await listBooks(A, 1, 0);
  assert.deepEqual(page, {items: [{id: saved.id, title: saved.title, language: 'en', mode: 'ai', word_count: 30}],
    has_more: false});
  assert.deepEqual(await reserve(selected, key),
    {id: job.id, status: 'completed', claimed: false, claim_token: null, sources: null, story: saved});
});

test('source revisions are rechecked on completion and interrupted actions stay terminal', async () => {
  const selected = selection(sources.slice(0, 4));
  const key = randomUUID();
  const job = await reserve(selected, key);
  const edited = await user(db, A, () => rpc(db, 'edit_real_story_draft',
    [sources[0].draft_id, sources[0].revision, 'I grew up beside the river. I returned many years later.'],
    ['uuid', 'integer', 'text']));
  await assert.rejects(() => finish(job, result(job)), code('PT409'));
  const ended = await end(job, true);
  assert.deepEqual(ended, {id: job.id, status: 'uncertain'});
  assert.deepEqual(await end(job, false), ended);
  const replay = await reserve(selected, key);
  assert.deepEqual(replay, {id: job.id, status: 'uncertain', claimed: false, claim_token: null, sources: null,
    story: null});
  await assert.rejects(() => finish(job, result(job)), code('PT409'));

  sources[0] = edited;
  const next = await reserve(selection(sources.slice(0, 4)));
  await db.query('UPDATE public.books SET title=$1 WHERE id=$2', ['A different title', PA]);
  await assert.rejects(() => finish(next, result(next)), code('PT409'));
  assert.equal((await end(next, false)).status, 'failed');

  const afterEdit = await listBooks();
  assert.equal(afterEdit.items.length, 1);
  const previous = await get(afterEdit.items[0].id);
  assert.equal(previous.chapters.at(-1).paragraphs[0], 'I remember the river.');
});

test('a long revision plus transitions can be stored and a source erasure hides or removes its derived book', async () => {
  const longContent = 'I remember my friend. '.repeat(2000).slice(0, 40000).trimEnd();
  const longDraft = await user(db, A, () => rpc(db, 'edit_real_story_draft',
    [sources[1].draft_id, sources[1].revision, longContent], ['uuid', 'integer', 'text']));
  const current = [sources[0], longDraft, ...sources.slice(2)];
  const job = await reserve(selection(current), randomUUID(), 'My longer story', 'preview');
  const chapters = result(job);
  chapters[1].paragraphs.unshift('That time in my life led to new memories.');
  const saved = await finish(job, chapters);
  assert.deepEqual(saved.chapters[1].paragraphs, [chapters[1].paragraphs[0], longContent]);

  const project = longDraft.project_id;
  await db.query('UPDATE public.books SET is_deleted=true WHERE id=$1', [project]);
  await assert.rejects(() => get(saved.id), code('P0002'));
  await assert.rejects(() => finish(job, chapters), code('P0002'));
  assert.deepEqual(await listBooks(), {items: [], has_more: false});
  await db.query('UPDATE public.books SET is_deleted=false WHERE id=$1', [project]);
  assert.deepEqual(await get(saved.id), saved);

  await db.query('DELETE FROM public.books WHERE id=$1', [project]);
  await assert.rejects(() => get(saved.id), code('P0002'));
  const retained = await db.query('SELECT count(*)::int AS n FROM memy_m2_private.combined_story_jobs WHERE id=$1',
    [saved.id]);
  assert.equal(retained.rows[0].n, 0);
});

test('a changed omission review blocks new claims and completion while saved copies remain historical', async () => {
  const project = randomUUID(), session = randomUUID();
  const reviewed = await makeChapter(A, project, session, 'New chapter', 'I lived by the sea.');
  const picked = selection([reviewed, sources[0], ...sources.slice(2, 4)]);
  const published = await reserve(picked);
  const historical = await finish(published, result(published));
  const pending = await reserve(picked);

  const original = await source(db, {owner: A, project, session, text: 'I shared a childhood address.'});
  const memory = await save(db, {owner: A, session, source: original});
  await user(db, A, () => rpc(db, 'review_real_memory', [memory.passage.memory_id, 1, 'rejected', null],
    ['uuid', 'integer', 'text', 'text']));
  const context = await user(db, A, () => rpc(db, 'get_real_story_context', [project], ['uuid']));
  assert.deepEqual(context.source_memories, reviewed.source_memories);
  await assert.rejects(() => reserve(picked), code('PT409'));
  await assert.rejects(() => finish(pending, result(pending)), code('PT409'));
  assert.deepEqual(await get(historical.id), historical);
});
