import { Blob as NodeBlob } from 'node:buffer';
import Constants from 'expo-constants';
import { saveBrowserRecording, getBrowserRecordingBlob, discardBrowserRecording, clearBrowserRecordings } from '../src/audio/browser-recordings';
import { createRecordingUpload } from '../src/audio/recording-upload.web';
import { clearSleepingBrowserRecording, createNativeRecorder, hasSleepingBrowserRecording, MAX_RECORDING_MS } from '../src/audio/native-recorder.web';
import { createLiveTalk } from '../src/real-ai/live-talk.web';
import { createRealPlayback } from '../src/real-ai/native-playback.web';
import { createSecureSessionStorage, MOBILE_AUTH_STORAGE_KEY } from '../src/auth/secure-storage.web';
import { readWebStaging } from '../src/web-staging';
import { realIds, realProvenance, realScope, realTranscript } from './real-ai-fixtures';
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: null } }));
jest.mock('../src/web-staging', () => ({ readWebStaging: jest.fn(() => ({ webOrigin: 'https://memy-web.example.test', apiOrigin: 'https://memy-api.example.test' })) }));
type Listener = () => void;
const documentListeners = new Map<string, Set<Listener>>(), windowListeners = new Map<string, Set<Listener>>();
const add = (map: Map<string, Set<Listener>>) => (key: string, listener: Listener) => { if (!map.has(key)) map.set(key, new Set()); map.get(key)!.add(listener); };
const remove = (map: Map<string, Set<Listener>>) => (key: string, listener: Listener) => { map.get(key)?.delete(listener); };
const documentFake = { visibilityState: 'visible', addEventListener: add(documentListeners), removeEventListener: remove(documentListeners) };
const windowFake = { addEventListener: add(windowListeners), removeEventListener: remove(windowListeners) };
const track = { stop: jest.fn(), onended: null as null | (() => void) };
const stream = { getTracks: () => [track] };
const getUserMedia = jest.fn(async () => stream);
let nextUrl = 0;
const createObjectURL = jest.fn((_value: Blob) => `blob:synthetic-${++nextUrl}`), revokeObjectURL = jest.fn();
class FakeRecorder {
  static isTypeSupported = () => true;
  static instances: FakeRecorder[] = [];
  state = 'inactive'; mimeType: string;
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null; onerror: (() => void) | null = null;
  constructor(_stream: unknown, options: {mimeType: string}) { this.mimeType = options.mimeType; FakeRecorder.instances.push(this); }
  start() { this.state = 'recording'; }
  stop() { this.state = 'inactive'; this.onstop?.(); }
}
class CapturedFormData { entries: unknown[][] = []; append(...args: unknown[]) { this.entries.push(args); } }
const originals = new Map<string, PropertyDescriptor | undefined>();
function install(key: string, value: unknown) { if (!originals.has(key)) originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { configurable: true, value }); }
beforeAll(() => {
  install('document', documentFake); install('window', windowFake); install('navigator', { mediaDevices: { getUserMedia } });
  install('Blob', NodeBlob); install('FormData', CapturedFormData); install('MediaRecorder', FakeRecorder);
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL });
});
beforeEach(() => { documentFake.visibilityState = 'visible'; FakeRecorder.instances = []; getUserMedia.mockResolvedValue(stream); jest.mocked(readWebStaging).mockReturnValue({ webOrigin: 'https://memy-web.example.test', apiOrigin: 'https://memy-api.example.test' }); });
afterEach(() => { clearSleepingBrowserRecording(); jest.useRealTimers(); });
afterAll(() => { for (const [key, descriptor] of originals) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); } });
it('keeps browser login only in RAM, rejects foreign keys and clears retired storage', async () => {
  const storage = createSecureSessionStorage(); await storage.setItem(MOBILE_AUTH_STORAGE_KEY, 'synthetic-session');
  expect(await storage.getItem(MOBILE_AUTH_STORAGE_KEY)).toBe('synthetic-session');
  await expect(storage.getItem('another-project')).rejects.toThrow(); storage.close();
  await expect(storage.getItem(MOBILE_AUTH_STORAGE_KEY)).rejects.toThrow(); await storage.clear();
  const next = createSecureSessionStorage(); expect(await next.getItem(MOBILE_AUTH_STORAGE_KEY)).toBeNull(); await next.clear();
});
it.each(['audio/webm', 'audio/mp4'])('uploads the exact owned %s Blob with consent fields', type => {
  const owner = {}, recording = saveBrowserRecording(new Blob(['synthetic audio'], { type }), owner, 1000);
  const data = createRecordingUpload(recording, 'sv', () => { throw new Error('invalid'); }) as unknown as CapturedFormData;
  expect(data.entries[0]).toEqual(['file', getBrowserRecordingBlob(recording), type === 'audio/webm' ? 'recording.webm' : 'recording.m4a']);
  expect(data.entries.slice(1)).toEqual([['language', 'sv'], ['consent', 'true']]); clearBrowserRecordings(owner);
  expect(() => getBrowserRecordingBlob(recording)).toThrow();
});
it('rejects foreign/tampered files, enforces owner cleanup and never uses native File', () => {
  const owner = {}, recording = saveBrowserRecording(new Blob(['synthetic'], { type: 'audio/webm' }), owner, 1000);
  discardBrowserRecording(recording, {}); expect(getBrowserRecordingBlob(recording)).toBeInstanceOf(Blob);
  expect(() => createRecordingUpload({ ...recording, size: 1 }, 'en', () => { throw new Error('invalid'); })).toThrow('invalid');
  expect(() => createRecordingUpload({ ...recording, uri: 'blob:foreign' }, 'en', () => { throw new Error('invalid'); })).toThrow('invalid');
  clearBrowserRecordings(owner); expect(revokeObjectURL).toHaveBeenCalledWith(recording.uri);
});
it('requires an approved secure foreground before requesting microphone permission or upload', async () => {
  jest.mocked(readWebStaging).mockReturnValue(null); const recorder = createNativeRecorder();
  expect(await recorder.requestPermission()).toBe(false); expect(getUserMedia).not.toHaveBeenCalled(); await recorder.dispose();
  const owner = {}, recording = saveBrowserRecording(new Blob(['audio'], { type: 'audio/mp4' }), owner, 1000);
  expect(() => createRecordingUpload(recording, 'en', () => { throw new Error('invalid'); })).toThrow('invalid'); clearBrowserRecordings(owner);
});
it('deduplicates permission prompts, saves genuine capture, stops tracks and revokes on departure', async () => {
  const recorder = createNativeRecorder(); await Promise.all([recorder.requestPermission(), recorder.requestPermission()]);
  expect(getUserMedia).toHaveBeenCalledTimes(1); await recorder.start(); const native = FakeRecorder.instances[0];
  native.ondataavailable?.({ data: new Blob(['actual synthetic captured bytes'], { type: 'audio/webm' }) });
  const recording = await recorder.stop(); expect(recording.type).toBe('audio/webm'); expect(recording.durationMs).toBeGreaterThan(0);
  expect(track.stop).toHaveBeenCalled(); expect(getBrowserRecordingBlob(recording).size).toBe(recording.size);
  for (const listener of windowListeners.get('pagehide') ?? []) listener();
  expect(() => getBrowserRecordingBlob(recording)).toThrow(); await recorder.dispose();
});
it('interrupts background capture without producing a false saved recording or automatic upload', async () => {
  const recorder = createNativeRecorder(); await recorder.requestPermission(); await recorder.start();
  const native = FakeRecorder.instances[0], staleStop = native.onstop;
  native.ondataavailable?.({ data: new Blob(['synthetic'], { type: 'audio/webm' }) });
  documentFake.visibilityState = 'hidden'; for (const listener of documentListeners.get('visibilitychange') ?? []) listener();
  await expect(recorder.stop()).rejects.toMatchObject({ stage: 'interrupted' }); expect(track.stop).toHaveBeenCalled();
  documentFake.visibilityState = 'visible'; await recorder.requestPermission(); await recorder.start();
  const stops = track.stop.mock.calls.length; staleStop?.(); expect(track.stop.mock.calls.length).toBe(stops);
  await recorder.dispose(); expect(globalThis.fetch).not.toHaveBeenCalled();
});
it('keeps a finishing sleep-interrupted clip only for the same verified capture scope', async () => {
  const scope = { key: 'owner:story:sv:session', canRetain: () => true };
  const previous = createNativeRecorder(undefined, scope);
  await previous.requestPermission(); await previous.start();
  const native = FakeRecorder.instances[0];
  // Safari can deliver its final data and stop events after the route unmounts.
  native.stop = () => { native.state = 'inactive'; };
  native.ondataavailable?.({ data: new Blob(['first'], { type: 'audio/webm' }) });
  documentFake.visibilityState = 'hidden';
  await previous.dispose();
  expect(track.stop).toHaveBeenCalled();
  native.ondataavailable?.({ data: new Blob([' last'], { type: 'audio/webm' }) });
  native.onstop?.();
  expect(hasSleepingBrowserRecording(scope.key)).toBe(true);
  documentFake.visibilityState = 'visible';
  const wrong = createNativeRecorder(undefined, { ...scope, key: 'another-owner:story:sv:session' });
  expect(await wrong.recoverAfterSleep?.()).toBeNull(); await wrong.dispose();
  const resumed = createNativeRecorder(undefined, scope);
  const recovered = await resumed.recoverAfterSleep?.();
  expect(recovered?.recording).toBeTruthy();
  expect(await getBrowserRecordingBlob(recovered!.recording!).text()).toBe('first last');
  expect(await resumed.recoverAfterSleep?.()).toBeNull();
  await resumed.discard(recovered!.recording!); await resumed.dispose();
  expect(() => getBrowserRecordingBlob(recovered!.recording!)).toThrow();
  expect(globalThis.fetch).not.toHaveBeenCalled();
});
it.each(['already dispatched', 'page departed'] as const)('cannot revive local audio when the recording was %s', async reason => {
  const scope = { key: 'owner:story:en:session', canRetain: () => reason !== 'already dispatched' };
  const recorder = createNativeRecorder(undefined, scope);
  await recorder.requestPermission(); await recorder.start();
  FakeRecorder.instances[0].ondataavailable?.({ data: new Blob(['synthetic clip'], { type: 'audio/webm' }) });
  documentFake.visibilityState = 'hidden';
  for (const listener of documentListeners.get('visibilitychange') ?? []) listener();
  if (reason === 'page departed') for (const listener of windowListeners.get('pagehide') ?? []) listener();
  await recorder.dispose();
  documentFake.visibilityState = 'visible';
  const next = createNativeRecorder(undefined, scope);
  expect(await next.recoverAfterSleep?.()).toBeNull(); await next.dispose();
});
it('reports a sleep-interrupted clip as lost when Safari has provided no data', async () => {
  const scope = { key: 'owner:story:en:session', canRetain: () => true };
  const recorder = createNativeRecorder(undefined, scope);
  await recorder.requestPermission(); await recorder.start();
  documentFake.visibilityState = 'hidden'; await recorder.dispose();
  documentFake.visibilityState = 'visible';
  const next = createNativeRecorder(undefined, scope);
  expect(await next.recoverAfterSleep?.()).toEqual({ recording: null }); await next.dispose();
});
it('cancels a permission grant that arrives after disposal and stops its tracks', async () => {
  let resolve!: (value: typeof stream) => void; getUserMedia.mockImplementationOnce(() => new Promise(yes => { resolve = yes; }));
  const recorder = createNativeRecorder(), permission = recorder.requestPermission(); await recorder.dispose(); resolve(stream);
  expect(await permission).toBe(false); expect(track.stop).toHaveBeenCalled();
});
it.each(['hidden page', 'suspended playback'] as const)('starts PCM in order and releases it on %s', async reason => {
  jest.useFakeTimers();
  const sources: { onended: (() => void) | null; start: jest.Mock; stop: jest.Mock; connect: jest.Mock; disconnect: jest.Mock }[] = [];
  const outputListeners = new Set<Listener>();
  const browserAudio = {
    currentTime: 3, destination: {}, state: 'suspended', baseLatency: 0,
    resume: jest.fn(async () => { browserAudio.state = 'running'; }),
    close: jest.fn(async () => { browserAudio.state = 'closed'; }),
    addEventListener: (_name: string, listener: Listener) => outputListeners.add(listener),
    removeEventListener: (_name: string, listener: Listener) => outputListeners.delete(listener),
    createBuffer: (_channels: number, length: number, sampleRate: number) => {
      const samples = new Float32Array(length);
      return { duration: length / sampleRate, getChannelData: () => samples };
    },
    createBufferSource: () => {
      const source = { onended: null, start: jest.fn(), stop: jest.fn(), connect: jest.fn(), disconnect: jest.fn() };
      sources.push(source);
      return source;
    },
  };
  Object.defineProperty(windowFake, 'AudioContext', { configurable: true, value: class { constructor() { return browserAudio; } } });
  const player = createRealPlayback(), started = jest.fn(), finished = jest.fn(), interrupted = jest.fn();
  try {
    expect(player.openStream?.(started, finished)).toBeUndefined();
    player.prepareStream?.();
    const lease = player.openStream?.(started, finished, interrupted);
    const audio = new Uint8Array(12000).fill(4);
    expect(lease?.push(audio)).toBe(true);
    expect(lease?.push(audio)).toBe(true);
    expect(sources[0].start).toHaveBeenCalledWith(3.05);
    expect(sources[1].start.mock.calls[0][0]).toBeCloseTo(3.30);
    if (reason === 'hidden page') {
      jest.advanceTimersByTime(100);
      expect(started).toHaveBeenCalledTimes(1);
      expect(lease?.finish()).toBe(true);
      documentFake.visibilityState = 'hidden';
      for (const listener of documentListeners.get('visibilitychange') ?? []) listener();
      expect(interrupted).not.toHaveBeenCalled();
    } else {
      browserAudio.state = 'interrupted';
      for (const listener of outputListeners) listener();
      jest.advanceTimersByTime(100);
      expect(started).not.toHaveBeenCalled();
      expect(interrupted).toHaveBeenCalledTimes(1);
      expect(lease?.finish()).toBe(false);
    }
    expect(sources.every(source => source.stop.mock.calls.length === 1)).toBe(true);
    expect(finished).toHaveBeenCalledTimes(1);
    expect(outputListeners.size).toBe(0);
    expect(lease?.push(audio)).toBe(false);
  } finally {
    await player.dispose();
    expect(browserAudio.close).toHaveBeenCalledTimes(1);
    Reflect.deleteProperty(windowFake, 'AudioContext');
  }
});
it('keeps both parts of a recording when the user pauses before stopping', async () => {
  jest.useFakeTimers();
  const recorder = createNativeRecorder();
  try {
    await recorder.requestPermission(); await recorder.start();
    const native = FakeRecorder.instances[0];
    const stoppedBeforeCapture = track.stop.mock.calls.length;
    jest.advanceTimersByTime(1000);
    native.ondataavailable?.({ data: new Blob(['first synthetic passage'], { type: 'audio/webm' }) });
    jest.advanceTimersByTime(8000);
    expect(recorder.getStatus().isRecording).toBe(true);
    expect(track.stop).toHaveBeenCalledTimes(stoppedBeforeCapture);
    native.ondataavailable?.({ data: new Blob(['second synthetic passage'], { type: 'audio/webm' }) });
    jest.advanceTimersByTime(1000);
    const recording = await recorder.stop();
    expect(recording).toMatchObject({ type: 'audio/webm', durationMs: 10_000 });
    await expect(getBrowserRecordingBlob(recording).text()).resolves.toBe('first synthetic passagesecond synthetic passage');
    expect(track.stop).toHaveBeenCalledTimes(stoppedBeforeCapture + 1);
  } finally { await recorder.dispose(); }
});
it('keeps the completed audio available when the recording reaches its time limit', async () => {
  jest.useFakeTimers();
  const recorder = createNativeRecorder();
  try {
    await recorder.requestPermission(); await recorder.start();
    FakeRecorder.instances[0].ondataavailable?.({ data: new Blob(['synthetic capture'], { type: 'audio/webm' }) });
    jest.advanceTimersByTime(MAX_RECORDING_MS - 1);
    expect(recorder.getStatus().isRecording).toBe(true);
    jest.advanceTimersByTime(1);
    expect(recorder.getStatus()).toEqual({ durationMs: MAX_RECORDING_MS, isRecording: false, interrupted: false });
    const recording = await recorder.stop();
    expect(recording.durationMs).toBe(MAX_RECORDING_MS);
    await expect(getBrowserRecordingBlob(recording).text()).resolves.toBe('synthetic capture');
  } finally { await recorder.dispose(); }
});
it.each(['normal', 'limit', 'quiet-pause', 'stalled', 'safari-resume', 'interrupted', 'no-running'] as const)('keeps Live Talk capture and explicit submission safe through %s', async scenario => {
  jest.useFakeTimers();
  const apiOrigin = 'https://memy-pilot-api.onrender.com', webOrigin = 'https://memy-visual-redesign-preview.onrender.com';
  const priorConfig = Constants.expoConfig;
  Constants.expoConfig = { name: 'Memy test', slug: 'memy-test', extra: { memyStagingApiOrigin: apiOrigin } };
  jest.mocked(readWebStaging).mockReturnValue({ webOrigin, apiOrigin });
  Object.defineProperty(windowFake, 'location', { configurable: true, value: { origin: webOrigin } });
  const node = () => ({ connect: jest.fn(), disconnect: jest.fn() });
  const processor = { ...node(), onaudioprocess: null as null | ((frame: { inputBuffer: { getChannelData(channel: number): Float32Array } }) => void) };
  const engine = { state: scenario === 'no-running' ? 'interrupted' : 'running', onstatechange: null as null | (() => void),
    resume: jest.fn(async () => { if (scenario !== 'no-running') engine.state = 'running'; }),
    close: jest.fn(async () => {}), sampleRate: 24_000, destination: {},
    createMediaStreamSource: node, createScriptProcessor: () => processor, createGain: () => ({ ...node(), gain: { value: 1 } }) };
  Object.defineProperty(windowFake, 'AudioContext', { configurable: true, value: class { constructor() { return engine; } } });
  if (scenario === 'safari-resume') getUserMedia.mockImplementationOnce(async () => { engine.state = 'suspended'; return stream; });
  let socket: TestSocket | undefined;
  class TestSocket {
    static OPEN = 1;
    static CLOSING = 2;
    readyState = TestSocket.OPEN;
    send = jest.fn();
    close = jest.fn();
    onopen?: () => void;
    onmessage?: (event: { data: unknown }) => void;
    constructor() { socket = this; }
    receive(item: object) { this.onmessage?.({ data: JSON.stringify(item) }); }
  }
  const stopsBefore = track.stop.mock.calls.length;
  install('WebSocket', TestSocket);
  const driver = createLiveTalk()!;
  const events = { onOperation: jest.fn(), onReady: jest.fn(), onLimitReached: jest.fn(), onInputStopped: jest.fn(),
    onVoice: jest.fn(), onSaving: jest.fn() };
  let microphoneFrames: ReturnType<typeof setInterval> | undefined;
  try {
    const run = driver.run({ ...realScope(), baseUrl: apiOrigin }, realIds.key, events);
    const outcome = run.catch(error => error);
    await jest.advanceTimersByTimeAsync(0);
    if (scenario === 'no-running') {
      expect(await outcome).toMatchObject({ code: 'LIVE_TALK_MICROPHONE_UNAVAILABLE', mayHaveWritten: false });
      expect(socket).toBeUndefined(); expect(track.stop).toHaveBeenCalled(); return;
    }
    if (scenario === 'safari-resume') expect(engine.resume).toHaveBeenCalledTimes(2);
    socket!.onopen?.();
    socket!.receive({ type: 'operation', id: realIds.memory });
    socket!.receive({ type: 'ready' });
    socket!.onmessage?.({ data: Uint8Array.of(1, 2).buffer });
    expect(events.onVoice).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalledTimes(stopsBefore);
    if (scenario === 'stalled' || scenario === 'interrupted') {
      FakeRecorder.instances[0].ondataavailable?.({ data: new Blob(['retained microphone words'], { type: 'audio/webm' }) });
      if (scenario === 'interrupted') { engine.state = 'interrupted'; engine.onstatechange?.(); }
      else await jest.advanceTimersByTimeAsync(4500);
      expect(await outcome).toMatchObject({ code: 'LIVE_TALK_MICROPHONE_UNAVAILABLE', mayHaveWritten: false });
      expect(socket!.send).not.toHaveBeenCalledWith('stop');
      const retained = await driver.takeRecording?.();
      await expect(getBrowserRecordingBlob(retained!.recording).text()).resolves.toBe('retained microphone words');
      await retained!.dispose(); expect(globalThis.fetch).not.toHaveBeenCalled(); return;
    }
    if (scenario === 'limit' || scenario === 'quiet-pause') {
      microphoneFrames = setInterval(() => processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(2048) } }), 100);
      await jest.advanceTimersByTimeAsync(scenario === 'limit' ? 60_000 : 10_000);
    }
    if (scenario === 'limit') {
      expect(events.onLimitReached).toHaveBeenCalledTimes(1);
      expect(track.stop).toHaveBeenCalledTimes(stopsBefore + 1);
    }
    expect(socket!.send).not.toHaveBeenCalledWith('stop');
    expect(events.onInputStopped).not.toHaveBeenCalled();
    driver.stopInput(); driver.stopInput();
    expect(socket!.send.mock.calls.filter(([value]) => value === 'stop')).toHaveLength(1);
    expect(events.onInputStopped).toHaveBeenCalledTimes(1);
    socket!.onmessage?.({ data: Uint8Array.of(1, 2).buffer });
    expect(events.onVoice).toHaveBeenCalledTimes(1);
    socket!.receive({ type: 'saving' });
    const transcript = realTranscript({ provenance: { ...realProvenance, model: 'gpt-live-1' } });
    socket!.receive({ type: 'saved', transcript, turn: null, memories_checked: false });
    expect(await outcome).toMatchObject({ transcript });
  } finally {
    clearInterval(microphoneFrames);
    driver.dispose();
    Constants.expoConfig = priorConfig;
    Reflect.deleteProperty(windowFake, 'location');
    Reflect.deleteProperty(windowFake, 'AudioContext');
  }
});
it.each(['before-done', 'after-done', 'provider-error', 'transport-error', 'background'] as const)('handles a Live Talk interruption %s without losing or automatically resending audio', async interruption => {
  jest.useFakeTimers();
  const apiOrigin = 'https://memy-pilot-api.onrender.com', webOrigin = 'https://memy-visual-redesign-preview.onrender.com';
  const priorConfig = Constants.expoConfig;
  Constants.expoConfig = { name: 'Memy test', slug: 'memy-test', extra: { memyStagingApiOrigin: apiOrigin } };
  jest.mocked(readWebStaging).mockReturnValue({ webOrigin, apiOrigin });
  Object.defineProperty(windowFake, 'location', { configurable: true, value: { origin: webOrigin } });
  const node = () => ({ connect: jest.fn(), disconnect: jest.fn() });
  const engine = { resume: jest.fn(async () => {}), close: jest.fn(async () => {}), sampleRate: 24_000, destination: {},
    createMediaStreamSource: node, createScriptProcessor: () => ({ ...node(), onaudioprocess: null }),
    createGain: () => ({ ...node(), gain: { value: 1 } }) };
  Object.defineProperty(windowFake, 'AudioContext', { configurable: true, value: class { constructor() { return engine; } } });
  let socket: TestSocket | undefined;
  class TestSocket {
    static OPEN = 1; static CLOSING = 2;
    readyState = 1;
    send = jest.fn(); close = jest.fn();
    onopen?: () => void; onclose?: () => void; onerror?: () => void;
    onmessage?: (event: { data: unknown }) => void;
    constructor() { socket = this; }
    receive(item: object) { this.onmessage?.({ data: JSON.stringify(item) }); }
  }
  install('WebSocket', TestSocket);
  const driver = createLiveTalk()!, controller = new AbortController();
  const events = { onOperation: jest.fn(), onReady: jest.fn(), onLimitReached: jest.fn(), onInputStopped: jest.fn(),
    onVoice: jest.fn(), onSaving: jest.fn() };
  try {
    const result = driver.run({ ...realScope(), baseUrl: apiOrigin, signal: controller.signal }, realIds.key, events).catch(error => error);
    await jest.advanceTimersByTimeAsync(0);
    socket!.onopen?.();
    socket!.receive({ type: 'operation', id: realIds.memory });
    socket!.receive({ type: 'ready' });
    FakeRecorder.instances[0].ondataavailable?.({ data: new Blob(['the captured original words'], { type: 'audio/webm' }) });
    await jest.advanceTimersByTimeAsync(1500);
    if (interruption === 'after-done') driver.stopInput();
    if (interruption === 'background') controller.abort();
    if (interruption === 'provider-error') socket!.receive({ type: 'error', code: 'LIVE_TALK_INCOMPLETE' });
    else if (interruption === 'transport-error') socket!.onerror?.();
    else socket!.onclose?.();
    expect(await result).toMatchObject({ mayHaveWritten: true });
    const retained = await driver.takeRecording?.();
    driver.dispose();
    if (interruption === 'background') expect(retained).toBeNull();
    else {
      expect(retained?.recording.durationMs).toBe(1500);
      await expect(getBrowserRecordingBlob(retained!.recording).text()).resolves.toBe('the captured original words');
      await retained!.dispose();
      expect(() => getBrowserRecordingBlob(retained!.recording)).toThrow();
    }
    expect(events.onVoice).not.toHaveBeenCalled();
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(socket!.send.mock.calls.filter(([value]) => value === 'stop')).toHaveLength(interruption === 'after-done' ? 1 : 0);
  } finally {
    driver.dispose(); Constants.expoConfig = priorConfig;
    Reflect.deleteProperty(windowFake, 'location'); Reflect.deleteProperty(windowFake, 'AudioContext');
  }
});

class FakeAudio {
  static instances: FakeAudio[] = [];
  src = ''; onended: (() => void) | null = null; onerror: (() => void) | null = null;
  play = jest.fn<Promise<void>, []>(async () => {});
  pause = jest.fn(); load = jest.fn();
  constructor() { FakeAudio.instances.push(this); }
  removeAttribute(attribute: string) { if (attribute === 'src') this.src = ''; }
}
function playbackFixture() {
  install('Audio', FakeAudio);
  FakeAudio.instances = [];
  const bytes = new Uint8Array(64);
  bytes.set(Buffer.from('RIFF'), 0); bytes.set(Buffer.from('WAVE'), 8);
  return { playback: createRealPlayback(), bytes, finish: jest.fn(), failed: jest.fn() };
}
it('primes an unmuted Blob in the gesture and rotates that same element to the delayed reply', async () => {
  const { playback, bytes, finish, failed } = playbackFixture();
  try {
    playback.prepare?.();
    const player = FakeAudio.instances[0], primerUrl = player.src;
    expect(player.play).toHaveBeenCalledTimes(1);
    const primer = createObjectURL.mock.lastCall?.[0] as Blob;
    expect(primer.type).toBe('audio/wav');
    const primerBytes = new Uint8Array(await primer.arrayBuffer());
    expect(primerBytes.length).toBeGreaterThan(44);
    expect(primerBytes.subarray(44).every(byte => byte === 0)).toBe(true);
    await playback.play(bytes, finish, failed);
    expect(FakeAudio.instances).toEqual([player]);
    expect(player.play).toHaveBeenCalledTimes(2);
    expect(player.src).not.toBe(primerUrl);
    expect(revokeObjectURL).toHaveBeenCalledWith(primerUrl);
    player.onended?.();
    expect(finish).toHaveBeenCalledTimes(1);
    expect(failed).not.toHaveBeenCalled();
  } finally { await playback.dispose(); }
});
it('reports a late HTML media error as a failure and allows same-element manual replay', async () => {
  const { playback, bytes, finish, failed } = playbackFixture();
  try {
    await playback.play(bytes, finish, failed);
    const player = FakeAudio.instances[0], staleError = player.onerror, failedUrl = player.src;
    player.onerror?.();
    expect(failed).toHaveBeenCalledTimes(1); expect(finish).not.toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalledWith(failedUrl);
    playback.prepare?.();
    const replay = playback.play(bytes, finish, failed);
    expect(player.play).toHaveBeenCalledTimes(3); // the cached replay starts in the tap, not in a microtask
    await replay;
    staleError?.();
    expect(failed).toHaveBeenCalledTimes(1);
    player.onended?.();
    expect(finish).toHaveBeenCalledTimes(1);
  } finally { await playback.dispose(); }
});
it('rejects an early media error even before the browser settles the play promise', async () => {
  const { playback, bytes, finish, failed } = playbackFixture();
  try {
    playback.prepare?.();
    const player = FakeAudio.instances[0];
    player.play.mockImplementationOnce(() => new Promise(() => {}));
    const result = playback.play(bytes, finish, failed);
    player.onerror?.();
    await expect(result).rejects.toThrow('played safely');
    expect(finish).not.toHaveBeenCalled(); expect(failed).not.toHaveBeenCalled();
  } finally { await playback.dispose(); }
});
it('requests the playback route only for the real clip and restores it when hidden', async () => {
  const { playback, bytes, finish, failed } = playbackFixture();
  const session = { type: 'auto' };
  install('navigator', { mediaDevices: { getUserMedia }, audioSession: session });
  try {
    playback.prepare?.(); expect(session.type).toBe('auto');
    await playback.play(bytes, finish, failed);
    expect(session.type).toBe('playback');
    const player = FakeAudio.instances[0], staleEnd = player.onended;
    player.pause.mockClear();
    for (const listener of windowListeners.get('pagehide') ?? []) listener();
    expect(player.pause).toHaveBeenCalledTimes(1);
    expect(player.onended).toBeNull(); expect(session.type).toBe('auto');
    staleEnd?.();
    expect(finish).not.toHaveBeenCalled(); expect(failed).not.toHaveBeenCalled();
  } finally { await playback.dispose(); install('navigator', { mediaDevices: { getUserMedia } }); }
});
