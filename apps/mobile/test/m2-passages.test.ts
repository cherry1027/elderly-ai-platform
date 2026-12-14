import { createHash } from 'node:crypto';
import { digestStringAsync, randomUUID } from 'expo-crypto';
import { apiBackoff, parseRetryAdvice } from '../src/api/backoff';
import { createPassageFixture, fixtureIds } from '../src/passages/fixture';
import { createPassageClient, decodePassage } from '../src/passages/client';
import { PassageController } from '../src/passages/controller';
import { preparePassage, selectOriginal, textareaOffset } from '../src/passages/selection';
import { reviewRealMemory, RealAiError } from '../src/real-ai/api';

const key = '20000000-0000-4000-8000-000000000001';
const hash = async (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const failure = (code: string, status: number) => response({ error: { code, message: 'Synthetic error' } }, status);
const deferred = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>(r => { resolve = r; }); return { promise, resolve }; };
function setup(request?: typeof fetch, hashing = hash) {
  const fixture = createPassageFixture();
  const transport = jest.fn(request ?? fixture.request);
  const client = createPassageClient({ mode: 'offline-fixture', request: transport });
  const context = { ownerId: fixtureIds.owner, scope: fixture.scope, messages: fixture.messages };
  const controller = new PassageController(client, context, hashing, () => key);
  return { fixture, transport, client, context, controller };
}
beforeEach(() => { apiBackoff.clear(); jest.mocked(digestStringAsync).mockImplementation((_algorithm, s) => hash(s)); jest.mocked(randomUUID).mockReturnValue(key); });

describe('exact original selection, independent Python hashlib known vectors', () => {
  it.each([
    ['Hello world', '64ec88ca00b268e5ba1a35678a1b5316d212f4f366b2477232534a8aeca37f3c'],
    ['ÅÄÖ åäö', 'a6d52584162802305abd4215fefac951d19609ee880b2bf6367aeecfbc21d3b4'],
    ['  Åsa 🚣\nCafe\u0301. Same. Same.  ', '33f9df177d983c6825f7001f543ca8166f4ef7d301e8eed01c1f45ae518c6abb'],
    ['A\r\n🚣 B', '1872e468b55b82af0f524447e8b0c35f4a7a34c89fd888a3b5464ba67977bd5b'],
  ])('hashes the complete unmodified original %s', async (text, expected) => {
    const f = setup(); const message = { ...f.fixture.messages[0], text };
    const input = await preparePassage(message, f.fixture.scope, 0, text.length);
    expect(input.source_sha256).toBe(expected); expect(input.excerpt).toBe(text);
    expect(digestStringAsync).toHaveBeenCalledWith('SHA-256', text);
  });
  it('keeps repeated phrases at different positions and code points after emoji', () => {
    const text = '🚣 Same. Same.';
    expect(selectOriginal(text, 9, 14)).toEqual({ start_codepoint: 8, end_codepoint: 13, excerpt: 'Same.' });
    expect(selectOriginal(text, 3, 8).start_codepoint).toBe(2);
  });
  it('maps textarea CRLF positions to exact original with combining marks', () => {
    const text = 'A\r\n🚣 e\u0301', displayed = 'A\n🚣 e\u0301';
    expect(textareaOffset(text, displayed, 2)).toBe(3);
    expect(selectOriginal(text, textareaOffset(text, displayed, 2), textareaOffset(text, displayed, 7)))
      .toEqual({ start_codepoint: 3, end_codepoint: 7, excerpt: '🚣 e\u0301' });
    expect(() => textareaOffset(text, 'different', 1)).toThrow();
  });
  it.each([[-1, 1], [0, 0], [2, 1], [0, 10], [0.5, 2], [1, 2], [0, 1]])('rejects invalid/surrogate boundaries %s %s', (start, end) => {
    expect(() => selectOriginal('🚣 ab', start, end)).toThrow();
  });
  it('rejects blank, oversized, malformed Unicode and too-long sources', () => {
    for (const text of ['   ', 'a'.repeat(1001), '\ud800x', '\0a']) expect(() => selectOriginal(text, 0, text.length)).toThrow();
    expect(() => selectOriginal('a'.repeat(32001), 0, 2)).toThrow();
    expect(selectOriginal('a'.repeat(1000), 0, 1000).excerpt.length).toBe(1000);
  });
  it.each(['role', 'project_id', 'session_id', 'language'] as const)('rejects wrong source %s', async field => {
    const f = setup(), message = { ...f.fixture.messages[0], [field]: 'wrong' };
    await expect(preparePassage(message as typeof f.fixture.messages[0], f.fixture.scope, 0, 5)).rejects.toThrow();
  });
});

describe('default-off transport and safe contract recovery', () => {
  it.each([[503, 'API_BUSY'], [429, 'RATE_LIMITED']] as const)('explicitly retries proven-unsent %s using the original frozen intention', async (status, code) => {
    const f = setup(), token = jest.fn(f.fixture.scope.getAccessToken), hashing = jest.fn(hash), uuid = jest.fn(() => key);
    const controller = new PassageController(f.client, { ...f.context, scope: { ...f.fixture.scope, getAccessToken: token } }, hashing, uuid);
    let now = Date.now(); const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      apiBackoff.activate(fixtureIds.owner);
      apiBackoff.capture().record(f.fixture.scope.baseUrl, parseRetryAdvice(status, code, '1')!);
      controller.select(f.fixture.messages[0], 2, 9); await controller.save();
      const intention = controller.getSnapshot().intention!;
      expect(Object.isFrozen(intention.input)).toBe(true);
      expect(controller.getSnapshot().saveOutcome).toBe('proven-unsent');
      expect(token).not.toHaveBeenCalled(); expect(f.transport).not.toHaveBeenCalled();
      await controller.save(); // Still blocked: no credential or transport access.
      expect(token).not.toHaveBeenCalled(); expect(f.transport).not.toHaveBeenCalled();
      now += 2000; apiBackoff.refresh(); await Promise.resolve();
      expect(f.transport).not.toHaveBeenCalled(); // Expiry never retries automatically.
      await controller.check(); // A missing action does not erase independent local proof.
      expect(controller.getSnapshot().saveOutcome).toBe('proven-unsent');
      await controller.save(); await controller.save();
      const writes = f.transport.mock.calls.filter(([, init]) => init?.method === 'POST');
      expect(writes).toHaveLength(1);
      expect(writes[0][1]?.body).toBe(JSON.stringify(intention.input));
      expect(new Headers(writes[0][1]?.headers).get('Idempotency-Key')).toBe(intention.key);
      expect(controller.getSnapshot().intention).toBe(intention);
      expect(hashing).toHaveBeenCalledTimes(1); expect(uuid).toHaveBeenCalledTimes(1);
    } finally { clock.mockRestore(); apiBackoff.clear(); }
  });
  it('does not grant retry from server backoff advice after transport dispatch', async () => {
    const f = setup(async () => failure('API_BUSY', 503));
    f.controller.select(f.fixture.messages[0], 2, 9); await f.controller.save();
    expect(f.controller.getSnapshot().saveOutcome).toBe('unresolved');
    await f.controller.save(); expect(f.transport).toHaveBeenCalledTimes(1);
  });
  it('blocks selection and every operation at controller admission', async () => {
    const f = setup(), token = jest.fn(f.fixture.scope.getAccessToken);
    const controller = new PassageController(f.client, { ...f.context, scope: { ...f.fixture.scope, getAccessToken: token } }, hash, () => key, true);
    controller.select(f.fixture.messages[0], 2, 9);
    await controller.save(); await controller.list(); await controller.check(); await controller.check(true);
    expect(controller.getSnapshot().selection).toBeNull(); expect(f.transport).not.toHaveBeenCalled(); expect(token).not.toHaveBeenCalled();
  });
  it('invalidates hashing when parent blocking begins, including after the block clears', async () => {
    const h = deferred<string>(), f = setup(undefined, () => h.promise);
    f.controller.select(f.fixture.messages[0], 2, 9); const saving = f.controller.save();
    f.controller.setBlocked(true); f.controller.setBlocked(false);
    h.resolve(await hash(f.fixture.messages[0].text)); await saving;
    expect(f.transport).not.toHaveBeenCalled(); expect(f.controller.getSnapshot().intention).toBeNull();
    expect(f.controller.getSnapshot()).toMatchObject({ feedback: 'selected', busy: false });
  });
  it.each(['background', 'parent-block'] as const)('keeps a dispatched write uncertain after %s and ignores its late result', async cause => {
    const r = deferred<Response>(), f = setup(); f.transport.mockImplementationOnce(() => r.promise);
    f.controller.select(f.fixture.messages[0], 2, 9); const saving = f.controller.save();
    for (let i = 0; i < 12; i++) await Promise.resolve();
    expect(f.transport).toHaveBeenCalledTimes(1);
    const [url, init] = f.transport.mock.calls[0];
    if (cause === 'background') f.controller.interrupt(); else f.controller.setBlocked(true);
    r.resolve(await f.fixture.request(url, init)); await saving;
    expect(f.controller.getSnapshot()).toMatchObject({ saveOutcome: 'unresolved', feedback: 'uncertain', result: null, busy: false });
    f.controller.setBlocked(false); await f.controller.save(); expect(f.transport).toHaveBeenCalledTimes(1);
    await f.controller.check(); expect(f.controller.getSnapshot().saveOutcome).toBe('completed');
  });
  it('keeps a completed save completed after background and resume without requests', async () => {
    const f = setup(); f.controller.select(f.fixture.messages[0], 2, 9); await f.controller.save();
    const result = f.controller.getSnapshot().result;
    f.controller.interrupt(); f.controller.activate(); await f.controller.save();
    expect(f.controller.getSnapshot()).toMatchObject({ saveOutcome: 'completed', actionStatus: 'completed', feedback: 'completed', result });
    expect(f.transport).toHaveBeenCalledTimes(1);
  });
  it('interrupts hashing without dispatch and requires a fresh explicit save', async () => {
    const h = deferred<string>(), f = setup(undefined, () => h.promise);
    f.controller.select(f.fixture.messages[0], 2, 9); const saving = f.controller.save();
    f.controller.interrupt(); h.resolve(await hash(f.fixture.messages[0].text)); await saving;
    expect(f.controller.getSnapshot()).toMatchObject({ saveOutcome: 'none', feedback: 'selected', busy: false });
    expect(f.transport).not.toHaveBeenCalled();
  });
  it('preserves completion while interrupting a review-status refresh and accepts only a new explicit check', async () => {
    const f = setup(); f.controller.select(f.fixture.messages[0], 2, 9); await f.controller.save();
    const saved = f.controller.getSnapshot().result;
    await reviewRealMemory(f.fixture.scope, f.fixture.memories()[0], 'rejected');
    const r = deferred<Response>(); f.transport.mockImplementationOnce(() => r.promise);
    const checking = f.controller.check(); for (let i = 0; i < 12; i++) await Promise.resolve();
    expect(f.controller.getSnapshot()).toMatchObject({ saveOutcome: 'completed', actionStatus: 'completed', feedback: 'refreshing', result: saved });
    f.controller.interrupt(); const [url, init] = f.transport.mock.calls[1]; r.resolve(await f.fixture.request(url, init)); await checking;
    expect(f.controller.getSnapshot()).toMatchObject({ saveOutcome: 'completed', actionStatus: 'completed', feedback: 'refreshNeeded', result: saved });
    await f.controller.save(); expect(f.transport).toHaveBeenCalledTimes(2);
    await f.controller.check(); expect(f.controller.getSnapshot().result?.status).toBe('rejected');
    expect(f.controller.getSnapshot().feedback).toBe('completed');
  });
  it('paginates 21 actual fixture passages and returns current review decisions on both pages', async () => {
    const f = setup();
    for (let i = 0; i < 21; i++) await f.client.save(f.fixture.scope, `20000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      await preparePassage(f.fixture.messages[0], f.fixture.scope, 2, i + 3, hash));
    await reviewRealMemory(f.fixture.scope, f.fixture.memories()[0], 'confirmed', 'Rättade ord');
    const first = await f.client.list(f.fixture.scope); expect(first.items).toHaveLength(20); expect(first.next_cursor).toBeTruthy();
    expect(first.items[0]).toMatchObject({ status: 'confirmed', corrected_value: 'Rättade ord', version: 2 });
    await reviewRealMemory(f.fixture.scope, f.fixture.memories()[20], 'rejected');
    const last = await f.client.list(f.fixture.scope, first.next_cursor);
    expect(last.items).toHaveLength(1); expect(last.next_cursor).toBeNull(); expect(last.items[0]).toMatchObject({ status: 'rejected', version: 2 });
    expect(new Set([...first.items, ...last.items].map(p => p.passage_id)).size).toBe(21);
    const small = await (await f.fixture.request(`${f.fixture.scope.baseUrl}/api/v2/story-projects/${fixtureIds.project}/passages?limit=7`)).json();
    expect(small.items).toHaveLength(7); expect(small.next_cursor).toBeTruthy();
    await expect(f.client.list(f.fixture.scope, 'unissued-cursor')).rejects.toMatchObject({ status: 422, code: 'M2_CURSOR_INVALID' });
    for (const limit of ['0', '51', '1.5']) expect((await f.fixture.request(`${f.fixture.scope.baseUrl}/api/v2/story-projects/${fixtureIds.project}/passages?limit=${limit}`)).status).toBe(422);
  });
  it('blocks all four M2 operations before credentials or transport in default pilot', async () => {
    const f = setup(), client = createPassageClient(), token = jest.fn();
    const scope = { ...f.fixture.scope, getAccessToken: token, request: f.transport };
    const input = await preparePassage(f.fixture.messages[0], scope, 2, 9, hash);
    for (const operation of [() => client.save(scope, key, input), () => client.list(scope),
      () => client.check(scope, key, input), () => client.check(scope, key, input, true)]) {
      await expect(operation()).rejects.toMatchObject({ code: 'M2_MEDIA_DISABLED' });
    }
    expect(token).not.toHaveBeenCalled(); expect(f.transport).not.toHaveBeenCalled(); expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it('selection sends nothing; locks before async hashing and sends one explicit intention', async () => {
    const wait = deferred<string>(), f = setup(undefined, () => wait.promise);
    f.controller.select(f.fixture.messages[0], 2, 9); expect(f.transport).not.toHaveBeenCalled();
    const saved = f.controller.save(); await f.controller.save();
    expect(f.controller.getSnapshot().feedback).toBe('hashing'); expect(f.transport).not.toHaveBeenCalled();
    wait.resolve(await hash(f.fixture.messages[0].text)); await saved;
    expect(f.transport).toHaveBeenCalledTimes(1); expect(f.controller.getSnapshot().result?.status).toBe('confirmed');
    expect(new Headers(f.transport.mock.calls[0][1]?.headers).get('Idempotency-Key')).toBe(key);
  });
  it.each(['confirmed', 'rejected'] as const)('recovers CURRENT %s review rather than reconfirming original', async status => {
    const f = setup(); f.controller.select(f.fixture.messages[0], 2, 9); await f.controller.save();
    const memory = f.fixture.memories()[0];
    await reviewRealMemory(f.fixture.scope, memory, status, status === 'confirmed' ? 'Rättade ord' : undefined);
    await f.controller.check();
    expect(f.controller.getSnapshot().actionStatus).toBe('completed');
    expect(f.controller.getSnapshot().result).toMatchObject({ status, version: 2, corrected_value: status === 'confirmed' ? 'Rättade ord' : null });
    const intention = f.controller.getSnapshot().intention!;
    expect((await f.client.save(f.fixture.scope, intention.key, intention.input)).status).toBe(status);
    expect(f.fixture.memories()).toHaveLength(1);
  });
  it('retains key after lost response, missing action and uncertain/failed checks; never resubmits', async () => {
    const f = setup(async (_url, init) => { if (init?.method === 'POST') throw new Error('lost response'); return failure('RESOURCE_NOT_FOUND', 404); });
    f.controller.select(f.fixture.messages[0], 2, 9); await f.controller.save(); const intention = f.controller.getSnapshot().intention;
    await f.controller.check(); await f.controller.save();
    expect(f.controller.getSnapshot().intention).toBe(intention); expect(f.controller.getSnapshot().feedback).toBe('uncertain');
    for (const status of ['in_progress', 'uncertain', 'failed'] as const) {
      f.transport.mockResolvedValueOnce(response({ action_id: key, project_id: fixtureIds.project, kind: 'passage_save', status, result: null, error_code: null }));
      await f.controller.check(true); expect(f.controller.getSnapshot().actionStatus).toBe(status);
      expect(f.controller.getSnapshot().intention).toBe(intention);
    }
    expect(f.transport.mock.calls.filter(([url]) => String(url).endsWith('/passages'))).toHaveLength(1);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it.each([
    ['PASSAGE_REVIEW_CONFLICT', 409, 'review'], ['PASSAGE_SOURCE_CHANGED', 409, 'reselect'],
    ['PASSAGE_RANGE_INVALID', 422, 'reselect'], ['M2_ACTION_CONFLICT', 409, 'uncertain'],
    ['M2_MEDIA_DISABLED', 503, 'unavailable'], ['M2_NOT_CONFIGURED', 503, 'unavailable'],
    ['PHOTO_STORAGE_NOT_CONFIGURED', 503, 'unavailable'],
    ['INVALID_ACCESS_TOKEN', 401, 'auth'],
  ])('handles %s without invented IDs or automatic retry', async (code, status, expected) => {
    const f = setup(async () => failure(String(code), Number(status)));
    f.controller.select(f.fixture.messages[0], 2, 9); await f.controller.save();
    expect(f.controller.getSnapshot().feedback).toBe(expected); expect(f.controller.getSnapshot().result).toBeNull();
    expect(f.transport).toHaveBeenCalledTimes(1);
  });
  it('does not turn a disabled feature into sign-in from contradictory generic advice', async () => {
    const f = setup(async () => new Response(JSON.stringify({ error: { code: 'M2_MEDIA_DISABLED' } }),
      { status: 503, headers: { 'x-memy-recovery': 'sign-in' } }));
    f.controller.select(f.fixture.messages[0], 2, 9); await f.controller.save();
    expect(f.controller.getSnapshot().feedback).toBe('unavailable');
    expect(f.transport).toHaveBeenCalledTimes(1);
  });
  it.each(['owner', 'origin', 'project', 'session', 'source'] as const)('invalidates %s during hashing and request', async change => {
    for (const phase of ['hash', 'request']) {
      const h = deferred<string>(), r = deferred<Response>();
      const f = setup(phase === 'request' ? async () => r.promise : undefined, phase === 'hash' ? () => h.promise : hash);
      f.controller.select(f.fixture.messages[0], 2, 9); const save = f.controller.save();
      for (let i = 0; i < 5; i++) await Promise.resolve();
      const next = { ...f.context, scope: { ...f.context.scope }, messages: [...f.context.messages] };
      if (change === 'owner') next.ownerId = 'another-owner';
      if (change === 'origin') next.scope.baseUrl = 'http://192.168.254.253:8765';
      if (change === 'project') next.scope.projectId = key;
      if (change === 'session') next.scope.sessionId = key;
      if (change === 'source') next.messages = [{ ...next.messages[0], text: 'Changed source' }];
      f.controller.updateContext(next); h.resolve(await hash(f.fixture.messages[0].text)); r.resolve(failure('M2_ACTION_FAILED', 409)); await save;
      expect(f.controller.getSnapshot()).toMatchObject({ feedback: 'idle', selection: null, intention: null, result: null });
      if (phase === 'hash') expect(f.transport).not.toHaveBeenCalled();
    }
  });
  it('validates owned result, exact saved input and action kind', async () => {
    const f = setup(); f.controller.select(f.fixture.messages[0], 2, 9); await f.controller.save();
    const state = f.controller.getSnapshot(), result = state.result!, intention = state.intention!;
    for (const bad of [{ ...result, project_id: key }, { ...result, source_sha256: '0'.repeat(64) },
      { ...result, excerpt: 'changed' }, { ...result, session_id: key }]) {
      expect(() => decodePassage(bad, f.fixture.scope, intention.input)).toThrow(RealAiError);
    }
    f.transport.mockResolvedValueOnce(response({ action_id: key, project_id: fixtureIds.project, kind: 'photo_upload', status: 'completed', result, error_code: null }));
    await f.controller.check(); expect(f.controller.getSnapshot()).toMatchObject({ feedback: 'refreshNeeded', saveOutcome: 'completed', result });
  });
  it('lists with opaque cursor and rejects cursor abuse without auto retry', async () => {
    const f = setup(); f.controller.select(f.fixture.messages[0], 2, 9); await f.controller.save();
    const item = f.controller.getSnapshot().result!;
    f.transport.mockResolvedValueOnce(response({ items: [item], next_cursor: 'opaque+/=' })); await f.controller.list();
    f.transport.mockResolvedValueOnce(response({ items: [item], next_cursor: null })); await f.controller.list(true);
    expect(String(f.transport.mock.calls.at(-1)![0])).toContain('cursor=opaque%2B%2F%3D');
    expect(f.controller.getSnapshot().items).toHaveLength(1);
    await expect(f.client.list(f.fixture.scope, 'x'.repeat(1025))).rejects.toThrow();
  });
  it('never falls back to real transport or calls paid endpoints', async () => {
    const f = setup(); f.controller.select(f.fixture.messages[0], 2, 9); await f.controller.save(); await f.controller.list(); await f.controller.check(true);
    expect(f.fixture.requests.every(r => /passages|actions\/by-key\/passage_save/.test(r.path))).toBe(true);
    await expect(f.fixture.request('http://192.168.254.254:8765/api/v2/generate')).rejects.toThrow();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
