import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import type { RealMessage, RealScope } from '../real-ai/api';

export interface PassageInput {
  source_message_id: string; source_sha256: string; start_codepoint: number; end_codepoint: number; excerpt: string;
}
export class SelectionError extends Error { constructor() { super('Choose a nonblank passage of up to 1,000 characters.'); } }
export const hashOriginal = (text: string) => digestStringAsync(CryptoDigestAlgorithm.SHA256, text);
export function assertSource(message: RealMessage, scope: RealScope) {
  if (message.role !== 'user' || message.project_id !== scope.projectId || message.session_id !== scope.sessionId ||
      message.language !== scope.language || !message.text.trim() || Array.from(message.text).length > 32000 ||
      /[\0\uD800-\uDFFF]/u.test(message.text)) throw new SelectionError();
}
/** Offsets come from the same original textarea, never an excerpt text search. */
export function selectOriginal(text: string, start: number, end: number) {
  const boundary = (at: number) => !(at > 0 && at < text.length &&
    /[\uD800-\uDBFF]/.test(text[at - 1]) && /[\uDC00-\uDFFF]/.test(text[at]));
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > text.length ||
      !boundary(start) || !boundary(end) || /[\0\uD800-\uDFFF]/u.test(text)) throw new SelectionError();
  const excerpt = text.slice(start, end), count = Array.from(excerpt).length;
  if (!excerpt.trim() || count > 1000 || Array.from(text).length > 32000) throw new SelectionError();
  return { start_codepoint: Array.from(text.slice(0, start)).length,
    end_codepoint: Array.from(text.slice(0, end)).length, excerpt };
}
export async function preparePassage(message: RealMessage, scope: RealScope, start: number, end: number,
  hash: (value: string) => Promise<string> = hashOriginal): Promise<PassageInput> {
  assertSource(message, scope);
  const range = selectOriginal(message.text, start, end);
  const source_sha256 = await hash(message.text);
  if (!/^[a-f0-9]{64}$/.test(source_sha256)) throw new SelectionError();
  return { source_message_id: message.id, source_sha256, ...range };
}

/** HTML textarea normalizes CRLF/CR to LF; map DOM positions back, without text searching. */
export function textareaOffset(original: string, displayed: string, offset: number): number {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > displayed.length ||
      original.replace(/\r\n?/g, '\n') !== displayed) throw new SelectionError();
  let dom = 0, source = 0;
  while (dom < offset) {
    if (original[source] === '\r' && original[source + 1] === '\n') source++;
    source++; dom++;
  }
  return source;
}
