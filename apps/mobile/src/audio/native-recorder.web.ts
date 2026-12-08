/** Real, foreground-only browser capture for the approved HTTPS browser app. */
import { randomUUID } from 'expo-crypto';
import { readWebStaging } from '../web-staging';
import type { AudioRecording } from '../api/audio-transcripts';
import type { RecorderDependencies, RecordingDriver, RecordingFailureStage, RecordingSleepScope } from './native-recorder';
import { clearBrowserRecordings, discardBrowserRecording, getBrowserRecordingBlob, saveBrowserRecording } from './browser-recordings';
export type { RecordingDriver, RecordingStatus, RecordingFailureStage, RecorderDependencies, RecordingSleepScope } from './native-recorder';
export const MAX_RECORDING_MS = 60_000;
const MAX_BYTES = 25_000_000;
const SLEEP_BUFFER_MS = 10 * 60_000;
const FINISH_SLEEP_MS = 1500;
type Clip = { blob: Blob; durationMs: number };
type SleepingRecording = { key: string; expiry: number; result: Promise<Clip | null>; clear(): void };
// A single bounded snapshot, only in this tab's memory. Nothing survives a
// tab close, reload, account change or OS eviction, and nothing is uploaded here.
let sleepingRecording: SleepingRecording | undefined;
export function clearSleepingBrowserRecording() { sleepingRecording?.clear(); }
export function hasSleepingBrowserRecording(scope: string) {
  return !!sleepingRecording && sleepingRecording.key === scope && sleepingRecording.expiry > Date.now();
}
function beginSleepingRecording(key: string) {
  clearSleepingBrowserRecording();
  let settle!: (value: Clip | null) => void;
  const result = new Promise<Clip | null>(resolve => { settle = resolve; });
  const clear = () => {
    settle(null); clearTimeout(expiration);
    window.removeEventListener('pagehide', clear);
    if (sleepingRecording === entry) sleepingRecording = undefined;
  };
  const entry = { key, expiry: Date.now() + SLEEP_BUFFER_MS, result, clear };
  const expiration = setTimeout(clear, SLEEP_BUFFER_MS);
  window.addEventListener('pagehide', clear);
  sleepingRecording = entry;
  return settle;
}
export class RecordingFailure extends Error {
  constructor(readonly stage: RecordingFailureStage, operation: 'start' | 'stop' = 'start') {
    super(operation === 'stop' ? 'Recording could not be prepared.' : 'Microphone recording is unavailable.');
    this.name = 'RecordingFailure';
  }
}
export function createRecordingId(): string {
  const value = randomUUID();
  if (!/^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i.test(value)) throw new RecordingFailure('creation');
  return value;
}
let captureOwner: object | null = null;

export function createNativeRecorder(_injected?: RecorderDependencies, sleep?: RecordingSleepScope): RecordingDriver {
  const owner = {};
  let disposed = false, permission = false, interrupted = false, started = 0, duration = 0;
  let stream: MediaStream | null = null, recorder: MediaRecorder | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let chunks: Blob[] = [], total = 0, pending: Promise<AudioRecording> | null = null;
  let prepared: AudioRecording | null = null;
  let transfer: ((value: Clip | null) => void) | null = null;
  let sleepTimer: ReturnType<typeof setTimeout> | null = null;
  let requesting: Promise<boolean> | null = null;
  let resolve: ((value: AudioRecording) => void) | null = null, reject: ((error: Error) => void) | null = null;
  const foreground = () => readWebStaging() !== null && typeof document !== 'undefined' && document.visibilityState !== 'hidden';
  const release = () => {
    if (timer) clearTimeout(timer); timer = null;
    if (stream) for (const track of stream.getTracks()) { track.onended = null; track.stop(); }
    stream = null; permission = false;
    if (captureOwner === owner) captureOwner = null;
  };
  const fail = () => {
    duration = currentDuration(); started = 0;
    interrupted = true; chunks = []; total = 0;
    transfer?.(null); transfer = null;
    if (sleepTimer) clearTimeout(sleepTimer); sleepTimer = null;
    reject?.(new RecordingFailure('interrupted', 'stop')); resolve = reject = null;
    const previous = recorder; recorder = null;
    if (previous) { previous.onstop = null; previous.ondataavailable = null; previous.onerror = null; }
    try { if (previous?.state !== 'inactive') previous?.stop(); } catch { /* cleanup always continues */ }
    release();
  };
  const currentDuration = () => started ? Math.min(MAX_RECORDING_MS, Math.max(1, Date.now() - started)) : duration;
  const finish = () => {
    duration = currentDuration(); started = 0;
    try {
      if (interrupted || total < 1 || total > MAX_BYTES) throw new RecordingFailure('finalization', 'stop');
      const type = recorder?.mimeType.split(';')[0] || chunks[0]?.type.split(';')[0];
      const blob = new Blob(chunks, { type });
      if (transfer) {
        transfer({ blob, durationMs: duration });
        reject?.(new RecordingFailure('interrupted', 'stop'));
      } else {
        if (disposed || !foreground()) throw new RecordingFailure('finalization', 'stop');
        prepared = saveBrowserRecording(blob, owner, duration);
        resolve?.(prepared);
      }
    } catch { transfer?.(null); reject?.(new RecordingFailure('finalization', 'stop')); }
    finally {
      transfer = null;
      if (sleepTimer) clearTimeout(sleepTimer); sleepTimer = null;
      chunks = []; total = 0; resolve = reject = null; release();
    }
  };
  const background = () => {
    if (foreground() || transfer) return;
    if (sleep?.canRetain() && (started || prepared) && typeof window !== 'undefined') {
      const settle = beginSleepingRecording(sleep.key);
      if (prepared) {
        try { settle({ blob: getBrowserRecordingBlob(prepared), durationMs: prepared.durationMs }); }
        catch { settle(null); }
      } else if (recorder) {
        transfer = settle;
        sleepTimer = setTimeout(fail, FINISH_SLEEP_MS);
        try { if (recorder.state !== 'inactive') recorder.stop(); }
        catch { fail(); }
        release();
        return;
      } else settle(null);
    }
    fail(); prepared = null; clearBrowserRecordings(owner);
  };
  const pageHide = () => { fail(); prepared = null; clearBrowserRecordings(owner); };
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', background);
  if (typeof window !== 'undefined') window.addEventListener('pagehide', pageHide);
  return {
    async requestPermission() {
      if (disposed || !foreground() || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined' ||
          (captureOwner && captureOwner !== owner)) { release(); return false; }
      if (stream && permission) return true;
      if (requesting) return requesting;
      captureOwner = owner;
      requesting = (async () => {
        try {
          const granted = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 }, video: false });
          if (disposed || !foreground() || captureOwner !== owner) { for (const track of granted.getTracks()) track.stop(); release(); return false; }
          stream = granted; permission = true;
          for (const track of stream.getTracks()) track.onended = () => { if (foreground()) fail(); else background(); };
          return true;
        } catch { release(); return false; }
        finally { requesting = null; }
      })();
      return requesting;
    },
    async start() {
      if (disposed || !foreground() || !permission || !stream || captureOwner !== owner || recorder?.state === 'recording') throw new RecordingFailure('startup');
      const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find(value => MediaRecorder.isTypeSupported(value));
      if (!type) { release(); throw new RecordingFailure('creation'); }
      interrupted = false; duration = 0; started = 0; chunks = []; total = 0; prepared = null;
      try {
        const instance = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 64_000 });
        recorder = instance;
        pending = new Promise<AudioRecording>((ok, no) => { resolve = ok; reject = no; });
        void pending.catch(() => {});
        recorder.ondataavailable = event => {
          if (recorder !== instance || (disposed && !transfer) || interrupted || !event.data.size) return;
          total += event.data.size;
          if (total > MAX_BYTES) fail(); else chunks.push(event.data);
        };
        recorder.onerror = () => { if (recorder === instance) fail(); };
        recorder.onstop = () => { if (recorder === instance) finish(); };
        recorder.start(250); started = Date.now();
        timer = setTimeout(() => { if (recorder?.state === 'recording') { duration = MAX_RECORDING_MS; recorder.stop(); } }, MAX_RECORDING_MS);
      } catch { fail(); throw new RecordingFailure('startup'); }
    },
    async stop() {
      if (disposed || interrupted || !pending || !recorder || !foreground()) throw new RecordingFailure('interrupted', 'stop');
      if (recorder.state === 'recording') { duration = currentDuration(); recorder.stop(); }
      return pending;
    },
    getStatus() {
      return { durationMs: currentDuration(), isRecording: recorder?.state === 'recording', interrupted };
    },
    async discard(recording) {
      if (prepared?.uri === recording.uri) prepared = null;
      discardBrowserRecording(recording, owner);
    },
    async recoverAfterSleep() {
      if (!sleep || disposed || !foreground() || !hasSleepingBrowserRecording(sleep.key)) return null;
      const entry = sleepingRecording!;
      const clip = await entry.result;
      if (disposed || !foreground() || sleepingRecording !== entry || !hasSleepingBrowserRecording(sleep.key)) return null;
      entry.clear();
      if (!clip) return { recording: null };
      try {
        prepared = saveBrowserRecording(clip.blob, owner, clip.durationMs);
        return { recording: prepared };
      } catch { return { recording: null }; }
    },
    async dispose() {
      if (disposed) return;
      // AppState can unmount the workspace before this driver's visibility
      // listener runs. Finish the same local clip in either event order.
      background(); disposed = true;
      if (!transfer) fail();
      prepared = null; clearBrowserRecordings(owner);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', background);
      if (typeof window !== 'undefined') window.removeEventListener('pagehide', pageHide);
      if (!transfer) recorder = null;
      pending = null;
    },
  };
}
