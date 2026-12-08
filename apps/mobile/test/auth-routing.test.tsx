import { getComponent } from './component-probe';
import { openMyStories, openSettings } from './root-shell-helpers';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { renderRouter } from 'expo-router/testing-library';
import { router } from 'expo-router';
import { AppState, BackHandler, type AppStateStatus } from 'react-native';
import { createMobileAuth, type AuthSnapshot, type MobileAuth } from '../src/auth/client';
import { readMobileAuthConfig } from '../src/auth/config';
import { AuthError } from '../src/auth/errors';
import { authCopy } from '../src/auth-copy';
import RootLayout from '../src/app/_layout';
import Entry from '../src/app/index';
import Language from '../src/app/language';
import Introduction from '../src/app/introduction';
import Welcome from '../src/app/welcome';
import Login from '../src/app/login';
import Authenticated from '../src/app/authenticated';
import Register from '../src/app/register';
import Confirm from '../src/app/auth/confirm';
import { introCopy } from '../src/intro-copy';
import { entranceCopy } from '../src/entrance-copy';
import { copy, type Language as Locale } from '../src/i18n';
import { PREFERENCES_KEY } from '../src/onboarding/preferences';
import { redirectSystemPath } from '../src/app/+native-intent';
import { createStoryCopy } from '../src/create-story-copy';
import { storiesCopy } from '../src/stories-copy';
import { rootNavigationCopy } from '../src/root-navigation-copy';
import { StoriesHome } from '../src/stories/StoriesHome';

jest.mock('../src/stories/StoriesHome', () => { const actual = jest.requireActual<typeof import('../src/stories/StoriesHome')>('../src/stories/StoriesHome'); return { ...actual, StoriesHome: jest.requireActual<typeof import('./component-probe')>('./component-probe').observeComponent(actual.StoriesHome) }; });
jest.mock('../src/auth/client', () => ({ createMobileAuth: jest.fn() }));
jest.mock('../src/auth/config', () => ({ readMobileAuthConfig: jest.fn() }));
const routes = { _layout: RootLayout, index: Entry, language: Language, introduction: Introduction,
  welcome: Welcome, login: Login, authenticated: Authenticated, register: Register, 'auth/confirm': Confirm };
let snapshot: AuthSnapshot;
let listeners: Set<() => void>;
let auth: MobileAuth;
function publish(next: AuthSnapshot) { snapshot = next; listeners.forEach((listener) => listener()); }
beforeEach(async () => {
  await AsyncStorage.clear(); jest.clearAllMocks();
  snapshot = { status: 'signed-out', user: null, error: null }; listeners = new Set();
  auth = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    restore: jest.fn(async () => {}),
    getAccessToken: jest.fn(async () => null),
    signIn: jest.fn(async (email) => publish({ status: 'signed-in', user: { id: email, email }, error: null })),
    signOut: jest.fn(async () => publish({ status: 'signed-out', user: null, error: null })),
    setForeground: jest.fn(), dispose: jest.fn(),
  };
  jest.mocked(createMobileAuth).mockReturnValue(auth);
  jest.mocked(readMobileAuthConfig).mockReturnValue({ supabaseUrl: 'https://edbkuunyeyxnyenmmqud.supabase.co', publishableKey: 'sb_publishable_synthetic_test_key_only' });
});
async function openWelcome(language: Locale = 'en') {
  await AsyncStorage.setItem(PREFERENCES_KEY, JSON.stringify({ version: 1, language, completed: true }));
  const view = await renderRouter(routes, { initialUrl: '/' });
  await screen.findByRole('header', { name: copy[language].welcomeTitle });
  return view;
}
async function openLogin(language: Locale = 'en') {
  await fireEvent.press(screen.getByRole('button', { name: introCopy[language].login }));
  await screen.findByRole('header', { name: authCopy[language].title });
}
async function fill(language: Locale = 'en', email = 'a@example.test') {
  await fireEvent.changeText(screen.getByLabelText(authCopy[language].email), email);
  await fireEvent.changeText(screen.getByLabelText(authCopy[language].password), 'synthetic-password');
  await fireEvent.press(screen.getByRole('button', { name: authCopy[language].signIn }));
}
function appStack(flow: Awaited<ReturnType<typeof renderRouter>>) {
  const root = flow.getRouterState()!;
  // Expo Router's test container wraps the actual application stack in __root.
  return root.routes[0]?.name === '__root' && root.routes[0].state ? root.routes[0].state : root;
}

describe('actual native login routes with mocked auth services', () => {
  it.each<Locale>(['en', 'sv'])('persists Settings language and returns real authenticated Replay to Settings in %s', async language => {
    const flow = await openWelcome(language); await openLogin(language); await fill(language);
    await screen.findByRole('header', { name: rootNavigationCopy[language].homeTitle });
    expect(auth.getAccessToken).not.toHaveBeenCalled();
    await openSettings(language);
    const next = language === 'en' ? 'sv' : 'en';
    await fireEvent.press(screen.getByRole('radio', { name: next === 'sv' ? 'Svenska' : 'English' }));
    await screen.findByRole('header', { name: rootNavigationCopy[next].settingsTitle });
    await waitFor(() => expect(AsyncStorage.setItem).toHaveBeenLastCalledWith(PREFERENCES_KEY,
      JSON.stringify({ version: 1, language: next, completed: true })));
    expect(JSON.parse((await AsyncStorage.getItem(PREFERENCES_KEY))!))
      .toEqual({ version: 1, language: next, completed: true });
    await fireEvent.press(screen.getByRole('button', { name: rootNavigationCopy[next].replay }));
    for (const scene of [0, 1, 2] as const) {
      await screen.findByRole('header', { name: introCopy[next].scenes[scene].title });
      await fireEvent.press(screen.getByRole('button', { name: scene === 2 ? introCopy[next].enter : introCopy[next].next }));
      if (scene < 2) expect(flow.getSearchParams().scene).toBe(String(scene + 1));
    }
    await screen.findByRole('header', { name: rootNavigationCopy[next].settingsTitle });
    expect(flow.getPathname()).toBe('/authenticated');
    expect(screen.queryByRole('header', { name: copy[next].welcomeTitle })).toBeNull();
    expect(JSON.parse((await AsyncStorage.getItem(PREFERENCES_KEY))!)).toEqual({ version: 1, language: next, completed: true });
    expect(auth.getAccessToken).not.toHaveBeenCalled(); expect(globalThis.fetch).not.toHaveBeenCalled();
  }, 15_000);
  it('rejects the previous account’s captured Replay callback after account replacement', async () => {
    await openWelcome(); await openLogin(); await fill();
    await screen.findByRole('header', { name: rootNavigationCopy.en.homeTitle });
    const previous = getComponent(StoriesHome).props.onReplayIntroduction;
    await act(() => publish({ status: 'signed-in', user: { id: 'b@example.test', email: 'b@example.test' }, error: null }));
    await openSettings(); await screen.findByText('b@example.test');
    await act(() => { expect(previous()).toBe(false); });
    expect(screen.getByRole('header', { name: rootNavigationCopy.en.settingsTitle })).toBeOnTheScreen();
    expect(screen.queryByText('a@example.test')).toBeNull(); expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it.each<Locale>(['en', 'sv'])('logs in and signs out through the existing entrance in %s', async (language) => {
    await openWelcome(language);
    expect(screen.getByRole('button', { name: entranceCopy[language].previewRegistration })).toBeEnabled();
    expect(screen.queryByRole('button', { name: introCopy[language].guest })).toBeNull();
    expect(screen.getByText(entranceCopy[language].availability)).toBeOnTheScreen();
    await openLogin(language); await fill(language);
    await openSettings(language); await screen.findByText('a@example.test');
    await fireEvent.press(screen.getByRole('button', { name: authCopy[language].signOut }));
    await screen.findByRole('header', { name: copy[language].welcomeTitle });
    expect(screen.queryByText('a@example.test')).toBeNull();
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(JSON.parse((await AsyncStorage.getItem(PREFERENCES_KEY))!)).toEqual({ version: 1, language, completed: true });
  });
  it('guards direct authenticated entry when there is no verified user', async () => {
    await renderRouter(routes, { initialUrl: '/authenticated' });
    await screen.findByRole('header', { name: copy.sv.languageTitle });
    expect(screen.queryByText(authCopy.sv.signedIn)).toBeNull();
    expect(screen.queryByRole('header', { name: authCopy.sv.title })).toBeNull();
  });
  it('restores only a verified service account at application entry', async () => {
    snapshot = { status: 'signed-in', user: { id: 'verified-a', email: 'a@example.test' }, error: null };
    await renderRouter(routes, { initialUrl: '/' });
    await openSettings('sv'); await screen.findByText('a@example.test');
    expect(screen.getByRole('button', { name: authCopy.sv.signOut })).toBeEnabled();
  });
  it('removes account details and offers cleanup retry after failed sign-out', async () => {
    await openWelcome(); await openLogin(); await fill(); await openSettings(); await screen.findByText('a@example.test');
    jest.mocked(auth.signOut).mockImplementationOnce(async () => {
      publish({ status: 'blocked', user: null, error: 'cleanup' }); throw new AuthError('cleanup');
    });
    await fireEvent.press(screen.getByRole('button', { name: authCopy.en.signOut }));
    await screen.findByText(authCopy.en.errors.cleanup);
    expect(screen.getByRole('header', { name: copy.en.welcomeTitle })).toBeOnTheScreen();
    expect(screen.queryByText('a@example.test')).toBeNull();
    expect(screen.queryByRole('button', { name: introCopy.en.login })).toBeNull();
    expect(screen.queryByLabelText(authCopy.en.password)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: authCopy.en.retryCleanup }));
    await waitFor(() => expect(screen.getByRole('button', { name: introCopy.en.login })).toBeEnabled());
    expect(screen.queryByLabelText(authCopy.en.password)).toBeNull();
  });
  it('does not retain a previous account after sign-out and another sign-in', async () => {
    await openWelcome(); await openLogin(); await fill(); await openSettings(); await screen.findByText('a@example.test');
    await fireEvent.press(screen.getByRole('button', { name: authCopy.en.signOut }));
    await screen.findByRole('header', { name: copy.en.welcomeTitle });
    await openLogin();
    expect(screen.getByLabelText(authCopy.en.email).props.value).toBe('');
    expect(screen.getByLabelText(authCopy.en.password).props.value).toBe('');
    await fill('en', 'b@example.test'); await openSettings(); await screen.findByText('b@example.test');
    expect(screen.queryByText('a@example.test')).toBeNull();
  });
  it('cancels pending login when Back returns to Welcome', async () => {
    await openWelcome(); await openLogin();
    let finish!: () => void;
    jest.mocked(auth.signIn).mockImplementationOnce(() => {
      publish({ status: 'busy', user: null, error: null });
      return new Promise<void>((resolve) => { finish = resolve; });
    });
    await fill(); await fireEvent.press(screen.getByRole('button', { name: authCopy.en.back }));
    await screen.findByRole('header', { name: copy.en.welcomeTitle });
    expect(auth.signOut).toHaveBeenCalledTimes(1);
    await act(async () => { finish(); });
    expect(screen.queryByText('a@example.test')).toBeNull();
  });

  it('cancels pending login through Android hardware Back too', async () => {
    const original = BackHandler.addEventListener;
    let hardwareBack: (() => boolean | null | undefined) | undefined;
    BackHandler.addEventListener = jest.fn((event, listener) => {
      if (event === 'hardwareBackPress') hardwareBack = () => listener({ type: 'hardwareBackPress', timeStamp: 0 });
      return original(event, listener);
    });
    try {
      await openWelcome(); await openLogin();
      let finish!: () => void;
      jest.mocked(auth.signIn).mockImplementationOnce(() => {
        publish({ status: 'busy', user: null, error: null });
        return new Promise<void>((resolve) => { finish = resolve; });
      });
      await fill();
      await act(() => { expect(hardwareBack?.()).toBe(true); });
      await screen.findByRole('header', { name: copy.en.welcomeTitle });
      expect(auth.signOut).toHaveBeenCalledTimes(1);
      await act(async () => { finish(); });
      expect(screen.queryByText('a@example.test')).toBeNull();
    } finally { BackHandler.addEventListener = original; }
  });
});

describe('canonical entrance and in-memory login intent', () => {
  const coldPaths = ['/login', '/authenticated', '/welcome'] as const;

  it.each(coldPaths)('opens first-use language selection from cold %s', async (path) => {
    const flow = await renderRouter(routes, { initialUrl: path });
    await screen.findByRole('header', { name: copy.sv.languageTitle });
    expect(flow.getPathname()).toBe('/language');
    expect(screen.queryByRole('header', { name: authCopy.sv.title })).toBeNull();
    expect(auth.signIn).not.toHaveBeenCalled();
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it.each(coldPaths)('opens Welcome for a returning signed-out visitor from cold %s', async (path) => {
    await AsyncStorage.setItem(PREFERENCES_KEY, JSON.stringify({ version: 1, language: 'sv', completed: true }));
    const flow = await renderRouter(routes, { initialUrl: path });
    await screen.findByRole('header', { name: copy.sv.welcomeTitle });
    expect(flow.getPathname()).toBe('/welcome');
    expect(screen.queryByRole('header', { name: authCopy.sv.title })).toBeNull();
    expect(screen.getByRole('button', { name: introCopy.sv.replay })).toBeEnabled();
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it.each(coldPaths)('opens the authenticated screen for a verified session from cold %s', async (path) => {
    snapshot = { status: 'signed-in', user: { id: 'verified-a', email: 'a@example.test' }, error: null };
    const flow = await renderRouter(routes, { initialUrl: path });
    await openSettings('sv'); await screen.findByText('a@example.test');
    expect(flow.getPathname()).toBe('/authenticated');
    expect(screen.queryByRole('header', { name: authCopy.sv.title })).toBeNull();
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it('returns to Welcome after sign-out from a verified account with no saved onboarding preferences', async () => {
    snapshot = { status: 'signed-in', user: { id: 'verified-a', email: 'a@example.test' }, error: null };
    const flow = await renderRouter(routes, { initialUrl: '/' });
    await openSettings('sv'); await screen.findByText('a@example.test');
    expect(await AsyncStorage.getItem(PREFERENCES_KEY)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: authCopy.sv.signOut }));
    await screen.findByRole('header', { name: copy.sv.welcomeTitle });
    expect(flow.getPathname()).toBe('/welcome');
    expect(await AsyncStorage.getItem(PREFERENCES_KEY)).toBeNull();
    expect(screen.queryByLabelText(authCopy.sv.password)).toBeNull();
    expect(screen.queryByText('a@example.test')).toBeNull();
    expect(auth.signIn).not.toHaveBeenCalled();
  });

  it('returns to Welcome after displayed account verification is lost without inventing onboarding completion', async () => {
    snapshot = { status: 'signed-in', user: { id: 'verified-a', email: 'a@example.test' }, error: null };
    const flow = await renderRouter(routes, { initialUrl: '/' });
    await openSettings('sv'); await screen.findByText('a@example.test');
    expect(await AsyncStorage.getItem(PREFERENCES_KEY)).toBeNull();
    await act(() => publish({ status: 'signed-out', user: null, error: 'session' }));
    await screen.findByRole('header', { name: copy.sv.welcomeTitle });
    expect(flow.getPathname()).toBe('/welcome');
    expect(await AsyncStorage.getItem(PREFERENCES_KEY)).toBeNull();
    expect(screen.queryByLabelText(authCopy.sv.password)).toBeNull();
    expect(screen.queryByText('a@example.test')).toBeNull();
    expect(auth.signIn).not.toHaveBeenCalled();
  });

  it.each(coldPaths)('waits for delayed restoration at %s without false sign-out or a login flash', async (path) => {
    snapshot = { status: 'checking', user: null, error: null };
    let finish!: () => void;
    jest.mocked(auth.restore).mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    await renderRouter(routes, { initialUrl: path });
    await waitFor(() => expect(auth.restore).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('header', { name: authCopy.sv.title })).toBeNull();
    expect(auth.signOut).not.toHaveBeenCalled();
    await act(async () => {
      publish({ status: 'signed-in', user: { id: 'restored-a', email: 'restored@example.test' }, error: null });
      finish();
    });
    await openSettings('sv'); await screen.findByText('restored@example.test');
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it.each(['/login?loginRequested=true', '/login?intent=login', '/login?from=welcome'])('never accepts a URL claim as Welcome login intent: %s', async (path) => {
    await AsyncStorage.setItem(PREFERENCES_KEY, JSON.stringify({ version: 1, language: 'en', completed: true }));
    await renderRouter(routes, { initialUrl: path });
    await screen.findByRole('header', { name: copy.en.welcomeTitle });
    expect(screen.queryByLabelText(authCopy.en.password)).toBeNull();
    expect(auth.signIn).not.toHaveBeenCalled();
  });

  it('does not persist Welcome login intent or input values across a router remount', async () => {
    const first = await openWelcome(); await openLogin();
    await fireEvent.changeText(screen.getByLabelText(authCopy.en.email), 'typed@example.test');
    await fireEvent.changeText(screen.getByLabelText(authCopy.en.password), 'synthetic-unsent-password');
    await first.unmount();
    const relaunched = await renderRouter(routes, { initialUrl: '/login' });
    await screen.findByRole('header', { name: copy.en.welcomeTitle });
    expect(relaunched.getPathname()).toBe('/welcome');
    expect(screen.queryByLabelText(authCopy.en.password)).toBeNull();
    await openLogin();
    expect(screen.getByLabelText(authCopy.en.email).props.value).toBe('');
    expect(screen.getByLabelText(authCopy.en.password).props.value).toBe('');
    expect(auth.signIn).not.toHaveBeenCalled();
  });

  it('requires another Welcome button press after leaving Login with Back', async () => {
    await openWelcome(); await openLogin();
    await fireEvent.press(screen.getByRole('button', { name: authCopy.en.back }));
    await screen.findByRole('header', { name: copy.en.welcomeTitle });
    await act(() => router.navigate('/login'));
    await screen.findByRole('header', { name: copy.en.welcomeTitle });
    expect(screen.queryByLabelText(authCopy.en.password)).toBeNull();
    await openLogin();
    expect(screen.getByLabelText(authCopy.en.password)).toBeOnTheScreen();
  });

  it('does not expose a stale Login through stack Back after success or sign-out', async () => {
    const flow = await openWelcome(); await openLogin(); await fill(); await openSettings(); await screen.findByText('a@example.test');
    await waitFor(() => expect(appStack(flow).routes.map(route => route.name)).toEqual(['authenticated']));
    expect(router.canGoBack()).toBe(false);
    expect(screen.queryByLabelText(authCopy.en.password)).toBeNull();
    expect(auth.signOut).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: authCopy.en.signOut }));
    await screen.findByRole('header', { name: copy.en.welcomeTitle });
    await waitFor(() => expect(appStack(flow).routes.map(route => route.name)).toEqual(['welcome']));
    expect(router.canGoBack()).toBe(false);
    expect(screen.queryByLabelText(authCopy.en.password)).toBeNull();
    expect(screen.queryByText('a@example.test')).toBeNull();
    expect(auth.signOut).toHaveBeenCalledTimes(1);
  });

  it.each(['/', ...coldPaths])('keeps cold session-recovery entry %s on Welcome without inventing preferences', async path => {
    snapshot = { status: 'signed-out', user: null, error: 'session' };
    const flow = await renderRouter(routes, { initialUrl: path });
    await screen.findByRole('header', { name: copy.sv.welcomeTitle });
    expect(flow.getPathname()).toBe('/welcome');
    expect(router.canGoBack()).toBe(false);
    expect(await AsyncStorage.getItem(PREFERENCES_KEY)).toBeNull();
    expect(auth.signIn).not.toHaveBeenCalled(); expect(auth.signOut).not.toHaveBeenCalled();
    expect(screen.queryByLabelText(authCopy.sv.password)).toBeNull();
  });

  it('offers cleanup retry at cold Welcome even without saved preferences', async () => {
    snapshot = { status: 'blocked', user: null, error: 'cleanup' };
    const flow = await renderRouter(routes, { initialUrl: '/' });
    await screen.findByText(authCopy.sv.errors.cleanup);
    expect(flow.getPathname()).toBe('/welcome'); expect(router.canGoBack()).toBe(false);
    expect(screen.queryByRole('button', { name: introCopy.sv.login })).toBeNull();
    expect(await AsyncStorage.getItem(PREFERENCES_KEY)).toBeNull();
    expect(auth.signOut).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: authCopy.sv.retryCleanup }));
    await waitFor(() => expect(screen.getByRole('button', { name: introCopy.sv.login })).toBeEnabled());
    expect(flow.getPathname()).toBe('/welcome');
    expect(await AsyncStorage.getItem(PREFERENCES_KEY)).toBeNull();
  });

  it.each(['checking', 'busy'] as const)('retains history while %s, then resets only the verified focused route without replacing its key', async status => {
    const flow = await openWelcome();
    await act(() => { publish({ status, user: null, error: null }); router.push('/authenticated'); });
    await waitFor(() => expect(flow.getPathname()).toBe('/authenticated'));
    const before = appStack(flow);
    const key = before.routes[before.index ?? 0].key;
    expect(before.routes.length).toBeGreaterThan(1);
    expect(screen.queryByText('a@example.test')).toBeNull();
    expect(auth.signOut).not.toHaveBeenCalled();
    await act(() => publish({ status: 'signed-in', user: { id: 'verified-a', email: 'a@example.test' }, error: null }));
    await openSettings(); await screen.findByText('a@example.test');
    await waitFor(() => expect(appStack(flow).routes.map(route => route.name)).toEqual(['authenticated']));
    expect(appStack(flow).routes[0].key).toBe(key);
    expect(auth.signOut).not.toHaveBeenCalled(); expect(auth.signIn).not.toHaveBeenCalled();
  });

  it.each(['checking', 'busy'] as const)('does not clear public history until Welcome is eligible and auth is no longer %s', async status => {
    const flow = await openWelcome();
    await act(() => router.push('/language'));
    await act(() => { publish({ status, user: null, error: null }); router.push('/welcome'); });
    await waitFor(() => expect(flow.getPathname()).toBe('/welcome'));
    const before = appStack(flow);
    const key = before.routes[before.index ?? 0].key;
    expect(before.routes.length).toBeGreaterThan(1);
    await act(() => publish({ status: 'signed-out', user: null, error: null }));
    await screen.findByRole('header', { name: copy.en.welcomeTitle });
    await waitFor(() => expect(appStack(flow).routes.map(route => route.name)).toEqual(['welcome']));
    expect(appStack(flow).routes[0].key).toBe(key);
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it('defers authenticated history cleanup while backgrounded and preserves the verified route on foreground', async () => {
    const original = AppState.addEventListener;
    const changes = new Set<(state: AppStateStatus) => void>();
    AppState.addEventListener = (event, listener) => {
      const changed = listener as (state: AppStateStatus) => void;
      if (event === 'change') changes.add(changed);
      const subscription = original(event, listener);
      return { remove: () => { changes.delete(changed); subscription.remove(); } };
    };
    let flow: Awaited<ReturnType<typeof openWelcome>> | undefined;
    try {
      flow = await openWelcome();
      await act(() => {
        [...changes].forEach(listener => listener('background'));
        publish({ status: 'signed-in', user: { id: 'verified-a', email: 'a@example.test' }, error: null });
        router.push('/authenticated');
      });
      await waitFor(() => expect(flow!.getPathname()).toBe('/authenticated'));
      const before = appStack(flow);
      const key = before.routes[before.index ?? 0].key;
      expect(before.routes.length).toBeGreaterThan(1);
      expect(screen.queryByText('a@example.test')).toBeNull();
      expect(auth.signOut).not.toHaveBeenCalled();
      await act(() => [...changes].forEach(listener => listener('active')));
      await openSettings(); await screen.findByText('a@example.test');
      await waitFor(() => expect(appStack(flow!).routes.map(route => route.name)).toEqual(['authenticated']));
      expect(appStack(flow).routes[0].key).toBe(key);
      expect(auth.signOut).not.toHaveBeenCalled(); expect(auth.signIn).not.toHaveBeenCalled();
    } finally { await flow?.unmount(); AppState.addEventListener = original; }
  });

  it('removes an in-memory private draft on session expiry and never reveals it to the next account', async () => {
    await openWelcome(); await openLogin(); await fill(); await openSettings(); await screen.findByText('a@example.test');
    await openMyStories();
    await fireEvent.press(screen.getByRole('button', { name: storiesCopy.en.createStory }));
    await screen.findByLabelText(createStoryCopy.en.titleLabel);
    await fireEvent.changeText(screen.getByLabelText(createStoryCopy.en.titleLabel), 'Private account A draft');
    await act(() => publish({ status: 'checking', user: null, error: null }));
    expect(screen.queryByLabelText(createStoryCopy.en.titleLabel)).toBeNull();
    await act(() => publish({ status: 'signed-out', user: null, error: 'session' }));
    await screen.findByRole('header', { name: copy.en.welcomeTitle });
    expect(screen.queryByText('a@example.test')).toBeNull();
    expect(screen.queryByLabelText(authCopy.en.password)).toBeNull();
    await openLogin(); await fill('en', 'b@example.test'); await openSettings(); await screen.findByText('b@example.test');
    await openMyStories();
    await fireEvent.press(screen.getByRole('button', { name: storiesCopy.en.createStory }));
    await screen.findByLabelText(createStoryCopy.en.titleLabel);
    expect(screen.getByLabelText(createStoryCopy.en.titleLabel).props.value).toBe('');
    expect(screen.queryByText('Private account A draft')).toBeNull();
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it('offers the last story only to the account reverified as its owner', async () => {
    await openWelcome(); await openLogin(); await fill();
    await screen.findByRole('header', { name: rootNavigationCopy.en.homeTitle });
    const target = { projectId: '80000000-0000-4000-8000-000000000001', section: 'memories' as const };
    const owner = { id: 'a@example.test', email: 'a@example.test' };
    await act(() => getComponent(StoriesHome).props.onRememberStory?.(owner.id, target));
    await act(() => publish({ status: 'checking', user: null, error: null }));
    await act(() => publish({ status: 'signed-in', user: owner, error: null }));
    await waitFor(() => expect(getComponent(StoriesHome).props.initialStoryResume).toEqual(target));
    const captured = getComponent(StoriesHome).props.onRememberStory;
    await act(() => publish({ status: 'checking', user: null, error: null }));
    await act(() => publish({ status: 'signed-in', user: { id: 'b@example.test', email: 'b@example.test' }, error: null }));
    await screen.findByRole('header', { name: rootNavigationCopy.en.homeTitle });
    await act(() => captured?.(owner.id, target));
    expect(getComponent(StoriesHome).props.initialStoryResume).toBeUndefined();
  });

  it('preserves Replay after returning from Login without changing the saved language or completion', async () => {
    await openWelcome('sv'); await openLogin('sv');
    await fireEvent.press(screen.getByRole('button', { name: authCopy.sv.back }));
    await screen.findByRole('header', { name: copy.sv.welcomeTitle });
    await fireEvent.press(screen.getByRole('button', { name: introCopy.sv.replay }));
    await screen.findByRole('header', { name: introCopy.sv.scenes[0].title });
    await fireEvent.press(screen.getByRole('button', { name: introCopy.sv.skip }));
    await screen.findByRole('header', { name: copy.sv.welcomeTitle });
    expect(JSON.parse((await AsyncStorage.getItem(PREFERENCES_KEY))!)).toEqual({ version: 1, language: 'sv', completed: true });
  });

  it('maps a warm native link through the root decision without retaining Login intent (adapter test)', async () => {
    await openWelcome(); await openLogin();
    const target = await redirectSystemPath({ path: 'exp://192.168.1.25:8083/--/login?from=welcome', initial: false });
    expect(target).toBe('/');
    await act(() => router.navigate(target as '/'));
    await screen.findByRole('header', { name: copy.en.welcomeTitle });
    await act(() => router.navigate('/login'));
    await screen.findByRole('header', { name: copy.en.welcomeTitle });
    expect(screen.queryByLabelText(authCopy.en.password)).toBeNull();
    expect(auth.signIn).not.toHaveBeenCalled();
    // This drives the exported native-intent adapter and actual route guards;
    // it does not launch Expo Go or prove physical QR handling.
  });

  it('preserves intentional Login across ordinary native background and foreground events', async () => {
    const original = AppState.addEventListener;
    const changes = new Set<(state: AppStateStatus) => void>();
    AppState.addEventListener = (event, listener) => {
      const changed = listener as (state: AppStateStatus) => void;
      if (event === 'change') changes.add(changed);
      const subscription = original(event, listener);
      return { remove: () => { changes.delete(changed); subscription.remove(); } };
    };
    let view: Awaited<ReturnType<typeof openWelcome>> | undefined;
    try {
      view = await openWelcome(); await openLogin();
      await fireEvent.changeText(screen.getByLabelText(authCopy.en.password), 'synthetic-unsent-password');
      await act(() => [...changes].forEach((listener) => listener('background')));
      expect(screen.queryByLabelText(authCopy.en.password)).toBeNull();
      await act(() => [...changes].forEach((listener) => listener('active')));
      await screen.findByRole('header', { name: authCopy.en.title });
      expect(screen.getByLabelText(authCopy.en.password).props.value).toBe('');
      expect(auth.signOut).not.toHaveBeenCalled();
      expect(auth.signIn).not.toHaveBeenCalled();
    } finally { await view?.unmount(); AppState.addEventListener = original; }
  });
});
