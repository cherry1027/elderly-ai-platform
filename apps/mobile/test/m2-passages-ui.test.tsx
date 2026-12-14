import { createHash } from 'node:crypto';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Platform } from 'react-native';
import { digestStringAsync, randomUUID } from 'expo-crypto';
import { createPassageFixture, fixtureIds } from '../src/passages/fixture';
import { createPassageClient } from '../src/passages/client';
import { SavedWordsContent, storyContentCopy } from '../src/real-ai/StoryContent';
import { passageCopy } from '../src/passages/copy';
import { leaveCopy } from '../src/navigation/useGuardedLeave';
import BrowserPreview, { isPassagePreview } from '../src/passages/PassagePreview.web';
import type { OriginalSelectionProps } from '../src/passages/OriginalSelection';
import BrowserSelection from '../src/passages/OriginalSelection.web';
import { RealAiError, reviewRealMemory } from '../src/real-ai/api';
import { apiBackoff, parseRetryAdvice } from '../src/api/backoff';
import { preparePassage } from '../src/passages/selection';

// The shared component test exercises browser UTF-16 events with an RN test control.
// Real textarea/keyboard and phone acceptance are separately documented as pending.
jest.mock('../src/photos/PhotoPreview',()=>{
  const {Text}=jest.requireActual('react-native');
  return {__esModule:true,default:(props:{reviewKey:string;reviewText:string;readReviewState:()=>{key:string}})=><Text testID="pdf-source-state">{JSON.stringify([props.reviewKey,props.reviewText,props.readReviewState().key])}</Text>};
});
jest.mock('../src/development/CompletionPreview.web',()=>({__esModule:true,default:()=>null}));
jest.mock('../src/development/ChapterPrototype.web',()=>({__esModule:true,default:()=>null}));
jest.mock('../src/passages/OriginalSelection', () => {
  const { TextInput } = jest.requireActual('react-native');
  return { __esModule: true, default: (props: OriginalSelectionProps) =>
    <TextInput accessibilityLabel={props.label} value={props.text} editable={false}
      onSelectionChange={(e: { nativeEvent: { selection: { start: number; end: number } } }) => props.onSelect(e.nativeEvent.selection.start, e.nativeEvent.selection.end)} /> };
});
const platform = Platform.OS;
beforeEach(() => {
  apiBackoff.clear();
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
  jest.mocked(digestStringAsync).mockImplementation(async (_a, s) => createHash('sha256').update(s).digest('hex'));
  jest.mocked(randomUUID).mockReturnValue('20000000-0000-4000-8000-000000000001');
});
afterEach(() => Object.defineProperty(Platform, 'OS', { configurable: true, value: platform }));
function props(language: 'en' | 'sv', enabled = true) {
  const fixture = createPassageFixture(), onReview = jest.fn(), onSave = jest.fn();
  const client = enabled ? createPassageClient({ mode: 'offline-fixture', request: fixture.request }) : createPassageClient();
  return { fixture, onReview, onSave, value: { language, storyLanguage: 'sv' as const, messages: fixture.messages, memories: [],
    blocked: false, loaded: true, onSave, onShareMemory: jest.fn(), passageSelection: { language, client, onReview,
      context: { ownerId: fixtureIds.owner, scope: fixture.scope, messages: fixture.messages } } } };
}
async function select(label: string) {
  // RNTL fireEvent suppresses TextInput events when editable=false. A real
  // readonly textarea still emits selection events; exercise that bridge here.
  await act(() => screen.getByLabelText(label).props.onSelectionChange({ nativeEvent: { selection: { start: 2, end: 9 } } }));
}
describe('bilingual saved-word extension and pilot isolation', () => {
  it('updates the parent PDF source props immediately after saving without opening Review',async()=>{
    await render(<BrowserPreview/>);expect(screen.getByTestId('pdf-source-state').props.children).toBe('["[]","","[]"]');
    await select(`${passageCopy.sv.original} 1`);
    await act(()=>fireEvent.press(screen.getByRole('button',{name:passageCopy.sv.save})));
    const [key,text,authoritative]=JSON.parse(screen.getByTestId('pdf-source-state').props.children);
    expect(text).toBe('Påhitta');expect(key).toBe(authoritative);expect(JSON.parse(key)).toHaveLength(1);
    expect(screen.getByRole('header',{name:passageCopy.sv.title})).toBeTruthy();
  });
  it('honors parent blocking even if the fixture injection asks to be unblocked', async () => {
    const f = props('en'), t = passageCopy.en;
    const token = jest.fn(f.fixture.scope.getAccessToken); f.fixture.scope.getAccessToken = token;
    await render(<SavedWordsContent {...f.value} blocked passageSelection={{ ...f.value.passageSelection, blocked: false }} />);
    await select(`${t.original} 1`); // Bypass the disabled test control to test controller admission.
    expect(screen.queryByText(t.preview)).toBeNull();
    expect(screen.getByRole('button', { name: t.list })).toBeDisabled();
    await act(() => fireEvent.press(screen.getByRole('button', { name: t.list })));
    expect(f.fixture.requests).toHaveLength(0); expect(token).not.toHaveBeenCalled();
  });
  it('propagates a parent block while hashing and never sends the late hash', async () => {
    const f = props('en'), t = passageCopy.en;
    let resolve!: (hash: string) => void;
    jest.mocked(digestStringAsync).mockImplementationOnce(() => new Promise<string>(done => { resolve = done; }));
    await render(<SavedWordsContent {...f.value} />); await select(`${t.original} 1`);
    await act(() => fireEvent.press(screen.getByRole('button', { name: t.save })));
    expect(screen.getByText(t.hashing)).toBeTruthy();
    await screen.rerender(<SavedWordsContent {...f.value} blocked />);
    await act(async () => { resolve(createHash('sha256').update(f.fixture.messages[0].text).digest('hex')); await Promise.resolve(); });
    await screen.rerender(<SavedWordsContent {...f.value} />);
    expect(f.fixture.requests).toHaveLength(0); expect(screen.getByText(t.selected)).toBeTruthy();
  });
  it.each(['en', 'sv'] as const)('offers explicit %s retry for proven-unsent admission only', async language => {
    const f = props(language), t = passageCopy[language];
    let now = Date.now(); const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      apiBackoff.activate(fixtureIds.owner);
      apiBackoff.capture().record(f.fixture.scope.baseUrl, parseRetryAdvice(503, 'API_BUSY', '1')!);
      await render(<SavedWordsContent {...f.value} />); await select(`${t.original} 1`);
      await act(() => fireEvent.press(screen.getByRole('button', { name: t.save })));
      expect(screen.getByText(t.unsent)).toBeTruthy(); expect(f.fixture.requests).toHaveLength(0);
      await act(() => { now += 2000; apiBackoff.refresh(); });
      expect(f.fixture.requests).toHaveLength(0);
      await act(() => fireEvent.press(screen.getByRole('button', { name: t.retry })));
      expect(f.fixture.requests.filter(r => r.method === 'POST')).toHaveLength(1);
      expect(screen.getByText(t.completed)).toBeTruthy();
    } finally { clock.mockRestore(); apiBackoff.clear(); }
  });
  it('shows more after a real 20-item fixture page and displays all 21 current decisions', async () => {
    const f = props('en'), t = passageCopy.en;
    for (let i = 0; i < 21; i++) await f.value.passageSelection.client.save(f.fixture.scope,
      `20000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      await preparePassage(f.fixture.messages[0], f.fixture.scope, 2, i + 3));
    await render(<SavedWordsContent {...f.value} />);
    await act(() => fireEvent.press(screen.getByRole('button', { name: t.list })));
    expect(screen.getAllByRole('button', { name: t.review })).toHaveLength(20);
    await reviewRealMemory(f.fixture.scope, f.fixture.memories()[20], 'rejected');
    await act(() => fireEvent.press(screen.getByRole('button', { name: t.more })));
    expect(screen.getAllByRole('button', { name: t.review })).toHaveLength(21);
    expect(screen.getByText(t.rejected)).toBeTruthy();
    expect(screen.queryByRole('button', { name: t.more })).toBeNull();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it.each(['en', 'sv'] as const)('previews %s selection with explicit save, cancel and review', async language => {
    const f = props(language), t = passageCopy[language]; await render(<SavedWordsContent {...f.value} />);
    expect(screen.getByText(t.demo)).toBeTruthy(); expect(screen.getByText(t.confirm)).toBeTruthy();
    await select(`${t.original} 1`);
    expect(screen.getByText('Påhitta')).toBeTruthy(); expect(f.fixture.requests).toHaveLength(0);
    await act(() => fireEvent.press(screen.getByRole('button', { name: t.save })));
    expect(screen.getAllByText(t.confirmed).length).toBeGreaterThan(0);
    expect(f.fixture.requests.filter(r => r.method === 'POST')).toHaveLength(1);
    await act(() => fireEvent.press(screen.getAllByRole('button', { name: t.review })[0]));
    expect(f.onReview).toHaveBeenCalledWith(f.fixture.memories()[0].id);
    expect(f.onSave).not.toHaveBeenCalled(); expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it('uses the existing leave guard and sends nothing on cancelled selection', async () => {
    const f = props('en'), t = passageCopy.en; await render(<SavedWordsContent {...f.value} />);
    await select(`${t.original} 1`);
    await act(() => fireEvent.press(screen.getByRole('button', { name: t.cancel })));
    expect(screen.getByText(leaveCopy.en.title)).toBeTruthy();
    await act(() => fireEvent.press(screen.getByRole('button', { name: leaveCopy.en.discard })));
    expect(screen.queryByText(t.preview)).toBeNull(); expect(f.fixture.requests).toHaveLength(0);
  });
  it.each(['web', 'ios'] as const)('retains original M1 behavior on default-off %s', async platform => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: platform });
    const f = props('en', false); await render(<SavedWordsContent {...f.value} />);
    expect(screen.queryByText(passageCopy.en.demo)).toBeNull();
    await act(() => fireEvent.press(screen.getByRole('button', { name: storyContentCopy.en.saveAsMemory })));
    expect(f.onSave).toHaveBeenCalledTimes(1); expect(f.fixture.requests).toHaveLength(0);
  });
  it('never replaces native saved words even when a fixture is injected', async () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
    const f = props('en'); await render(<SavedWordsContent {...f.value} />);
    expect(screen.queryByText(passageCopy.en.demo)).toBeNull(); expect(f.fixture.requests).toHaveLength(0);
  });
  it('invalidates old selection on source replacement', async () => {
    const f = props('en'); await render(<SavedWordsContent {...f.value} />);
    await select(`${passageCopy.en.original} 1`);
    const value = { ...f.value, passageSelection: { ...f.value.passageSelection, context: { ...f.value.passageSelection.context,
      messages: [{ ...f.fixture.messages[0], text: 'A different original' }] } } };
    await screen.rerender(<SavedWordsContent {...value} />);
    expect(screen.queryByText(passageCopy.en.preview)).toBeNull(); expect(f.fixture.requests).toHaveLength(0);
  });
  it('does not activate the fixture route in a normal runtime', () => { expect(isPassagePreview()).toBe(false); });
  it('opens owned review without inventing an ID after a review conflict', async () => {
    const f = props('en'), t = passageCopy.en;
    f.value.passageSelection.client.save = jest.fn(async () => { throw new RealAiError('conflict', 409, false, 'PASSAGE_REVIEW_CONFLICT'); });
    await render(<SavedWordsContent {...f.value} />);
    await select(`${t.original} 1`);
    await act(() => fireEvent.press(screen.getByRole('button', { name: t.save })));
    expect(screen.getByText(t.conflict)).toBeTruthy();
    await act(() => fireEvent.press(screen.getByRole('button', { name: t.review })));
    expect(f.onReview).toHaveBeenCalledWith(undefined);
    expect(f.fixture.requests).toHaveLength(0);
  });
  it('keeps an uncertain save behind the existing leave warning and checks its original key', async () => {
    const f = props('en'), t = passageCopy.en;
    const save = jest.fn(async () => { throw new RealAiError('network', undefined, true); });
    const check = jest.fn(async () => { throw new RealAiError('not-found', 404); });
    f.value.passageSelection.client.save = save; f.value.passageSelection.client.check = check;
    await render(<SavedWordsContent {...f.value} />); await select(`${t.original} 1`);
    await act(() => fireEvent.press(screen.getByRole('button', { name: t.save })));
    await act(() => fireEvent.press(screen.getByRole('button', { name: t.cancel })));
    expect(screen.getByText(leaveCopy.en.uncertain)).toBeTruthy();
    // The RN test renderer also exposes the underlying screen; the modal is last.
    await act(() => fireEvent.press(screen.getAllByRole('button', { name: leaveCopy.en.check }).at(-1)!));
    expect(check.mock.calls[0].slice(1, 3)).toEqual(save.mock.calls[0].slice(1, 3));
    expect(save).toHaveBeenCalledTimes(1); expect(screen.getByText(t.uncertain)).toBeTruthy();
  });
  it('keeps the actual browser control readonly, labelled and maps DOM offsets to original words', async () => {
    const onSelect = jest.fn();
    await render(<BrowserSelection text={'Å\r\n🚣 word word'} label="Original words" language="sv" disabled={false} focusRequest={0} onSelect={onSelect} />);
    const control = screen.getByLabelText('Original words');
    expect(control.props).toMatchObject({ readOnly: true, 'aria-label': 'Original words', lang: 'sv', disabled: false });
    expect(control.props.style).toMatchObject({ width: '100%', minWidth: 0, fontSize: '1.3125rem' });
    await act(() => control.props.onSelect({ currentTarget: { value: 'Å\n🚣 word word', selectionStart: 10, selectionEnd: 14 } }));
    expect(onSelect).toHaveBeenCalledWith(11, 15);
  });
});
