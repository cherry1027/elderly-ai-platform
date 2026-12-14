import type { RealMemory, RealMessage, RealScope } from '../real-ai/api';
import type { Passage, PassageAction } from './client';
import type { PassageInput } from './selection';
export const fixtureIds = { owner: '10000000-0000-4000-8000-000000000001', project: '10000000-0000-4000-8000-000000000002',
  session: '10000000-0000-4000-8000-000000000003', message: '10000000-0000-4000-8000-000000000004' };
const date = '2026-12-03T00:00:00Z';
/** Fictional RAM service. Every unknown URL throws; there is no fetch fallback. */
export function createPassageFixture() {
  const messages: RealMessage[] = [{ id: fixtureIds.message, project_id: fixtureIds.project, session_id: fixtureIds.session,
    language: 'sv', role: 'user', text: '  Påhittat minne: Åsa såg en båt 🚣.\nVi gick hem. Vi gick hem. Cafe\u0301 vid sjön.  ',
    sequence: 1, source_transcript_id: null, source_text_input_id: fixtureIds.message,
    provenance: { mode: 'original', provider: 'user', model: null, version: 1 }, created_at: date }];
  const passages: Passage[] = [], memories: RealMemory[] = [];
  let snapshot:RealMemory[]=[];const listeners=new Set<()=>void>();
  const publish=()=>{snapshot=memories.map(m=>({...m}));listeners.forEach(listener=>listener());};
  const actions = new Map<string, { input: string; action: PassageAction }>();
  // RAM-only opaque passage cursors, scoped to this fixture project/resource.
  const cursors = new Map<string, string>();
  const requests: { path: string; method: string }[] = [];
  let serial = 10;
  const id = () => `10000000-0000-4000-8000-${String(++serial).padStart(12, '0')}`;
  const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
  const error = (code: string, status = 409) => response({ error: { code, message: 'Fictional demonstration response.' } }, status);
  const current = (p: Passage): Passage => {
    const m = memories.find(m => m.id === p.memory_id)!;
    return { ...p, status: m.status, corrected_value: m.corrected_value, version: m.version };
  };
  const request: typeof fetch = async (url, init) => {
    const parsed = new URL(String(url));
    if (parsed.origin !== 'http://192.168.254.254:8765') throw new Error('Fixture origin only.');
    const path = parsed.pathname, method = init?.method ?? 'GET'; requests.push({ path, method });
    if (method === 'POST' && path === `/api/v2/story-sessions/${fixtureIds.session}/passages`) {
      const body = String(init?.body), input = JSON.parse(body) as PassageInput;
      const key = new Headers(init?.headers).get('Idempotency-Key');
      if (!key) return error('VALIDATION_ERROR', 422);
      const saved = actions.get(key);
      if (saved) return saved.input !== body ? error('M2_ACTION_CONFLICT') : response(current(saved.action.result!));
      const original = messages.find(m => m.id === input.source_message_id);
      if (!original || Array.from(original.text).slice(input.start_codepoint, input.end_codepoint).join('') !== input.excerpt) return error('PASSAGE_RANGE_INVALID', 422);
      const prior = passages.find(p => p.source_message_id === input.source_message_id && p.excerpt === input.excerpt);
      if (prior && (current(prior).status !== 'confirmed' || current(prior).corrected_value !== null)) return error('PASSAGE_REVIEW_CONFLICT');
      const memory: RealMemory = { id: id(), project_id: fixtureIds.project, session_id: fixtureIds.session,
        source_message_id: input.source_message_id, value: input.excerpt, evidence: input.excerpt, fact_type: 'event',
        year: null, slot: null, status: 'confirmed', uncertain: false, corrected_value: null, clarification_question: null,
        version: 1, created_at: date, updated_at: date };
      memories.push(memory);
      const passage: Passage = { ...input, passage_id: id(), memory_id: memory.id, project_id: fixtureIds.project,
        session_id: fixtureIds.session, status: 'confirmed', corrected_value: null, version: 1, created_at: date };
      passages.push(passage);
      actions.set(key, { input: body, action: { action_id: id(), project_id: fixtureIds.project,
        kind: 'passage_save', status: 'completed', error_code: null, result: passage } });
      publish();
      return response(passage, 201);
    }
    if (method === 'GET' && path === `/api/v2/story-projects/${fixtureIds.project}/passages`) {
      const rawLimit = parsed.searchParams.get('limit') ?? '20', cursor = parsed.searchParams.get('cursor');
      const limit = Number(rawLimit);
      if (!/^\d+$/.test(rawLimit) || !Number.isInteger(limit) || limit < 1 || limit > 50) return error('VALIDATION_ERROR', 422);
      const anchor = cursor === null ? null : cursors.get(cursor);
      if (cursor !== null && !anchor) return error('M2_CURSOR_INVALID', 422);
      const offset = anchor === null ? 0 : passages.findIndex(p => p.passage_id === anchor) + 1;
      if (anchor && offset === 0) return error('M2_CURSOR_INVALID', 422);
      const items = passages.slice(offset, offset + limit).map(current);
      const next_cursor = offset + items.length < passages.length ? id() : null;
      if (next_cursor) cursors.set(next_cursor, items[items.length - 1].passage_id);
      return response({ items, next_cursor });
    }
    const actionMatch = path.match(/^\/api\/v2\/actions\/by-key\/passage_save\/([a-f0-9-]+)(\/reconcile)?$/);
    if (actionMatch && method === (actionMatch[2] ? 'POST' : 'GET')) {
      const saved = actions.get(actionMatch[1]);
      return saved ? response({ ...saved.action, result: current(saved.action.result!) }) : error('RESOURCE_NOT_FOUND', 404);
    }
    const memory = memories.find(m => path === `/api/v2/memories/${m.id}`);
    if (method === 'PATCH' && memory) {
      const body = JSON.parse(String(init?.body));
      if (body.expected_version !== memory.version) return error('VERSION_CONFLICT');
      memory.version++; memory.status = body.status; memory.corrected_value = body.corrected_value ?? null;
      publish();
      return response(memory);
    }
    throw new Error('No endpoint exists in this offline fixture.');
  };
  const scope: RealScope = { baseUrl: 'http://192.168.254.254:8765', projectId: fixtureIds.project, sessionId: fixtureIds.session,
    language: 'sv', getAccessToken: async () => 'fictional-fixture-only', request };
  return { scope, messages, request, requests, memories: () => memories.map(m => ({ ...m })),
    getSnapshot:()=>snapshot,subscribe:(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};},
    reviewState:()=>({key:JSON.stringify(memories.map(m=>[m.id,m.version,m.status,m.corrected_value])),
      text:memories.filter(m=>m.status==='confirmed').map(m=>m.corrected_value??m.value).join('\n'),pending:memories.some(m=>m.status==='pending')}) };
}
