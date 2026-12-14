import './native-tree';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { AppState, Platform, Pressable, type AppStateStatus } from 'react-native';
import { getComponents } from './component-probe';
import { LoginScreen } from '../src/screens/LoginScreen';
import { AuthError } from '../src/auth/errors';
import { createRememberedEmailStore, rememberedEmailStore, REMEMBERED_EMAIL_KEY } from '../src/preferences/remembered-email';
import { authCopy } from '../src/auth-copy';
import type { Language } from '../src/i18n';

const email='reader@invalid.test', password='  fictional password  ';
beforeEach(async()=>{await AsyncStorage.clear();jest.clearAllMocks();});
afterEach(()=>jest.restoreAllMocks());
it('keeps an injected fictional email preference separate from device storage',async()=>{
  const emailStore={read:jest.fn(async()=>email),write:jest.fn(async()=>true)};
  await render(<LoginScreen language="en" busy={false} error={null} onSignIn={async()=>{}} onBack={()=>{}} emailStore={emailStore}/>);
  await waitFor(()=>expect(screen.getByLabelText(authCopy.en.email).props.value).toBe(email));
  await fireEvent.press(screen.getByRole('checkbox',{name:authCopy.en.rememberEmail}));
  expect(emailStore.write).toHaveBeenCalledWith(null);expect(AsyncStorage.getItem).not.toHaveBeenCalled();expect(AsyncStorage.setItem).not.toHaveBeenCalled();expect(AsyncStorage.removeItem).not.toHaveBeenCalled();
});
async function setup(language:Language,signIn=jest.fn(async()=>{}),onUseSetupCode?:()=>void) {
  const view=await render(<LoginScreen language={language} busy={false} error={null} onSignIn={signIn} onBack={jest.fn()} onUseSetupCode={onUseSetupCode}/>);
  return {view,signIn,text:authCopy[language]};
}
async function fill(language:Language) {
  const text=authCopy[language];
  await fireEvent.changeText(screen.getByLabelText(text.email),email);
  await fireEvent.changeText(screen.getByLabelText(text.password),password);
}
describe.each<Language>(['sv','en'])('accessible %s sign-in',language=>{
  it('keeps a wrong password editable in RAM and allows an explicit correction',async()=>{
    const signIn=jest.fn(async():Promise<void>=>{throw new AuthError('credentials');});
    const {text}=await setup(language,signIn);await fill(language);
    await fireEvent(screen.getByLabelText(text.password),'submitEditing');
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert')).toHaveTextContent(text.errors.credentials);
    expect(screen.getByLabelText(text.password).props.value).toBe(password);
    expect(screen.getByLabelText(text.password).props.secureTextEntry).toBe(true);
    await fireEvent.changeText(screen.getByLabelText(text.password),'corrected fictional input');
    expect(screen.queryByRole('alert')).toBeNull();
    signIn.mockImplementation(async()=>{});
    await fireEvent(screen.getByLabelText(text.password),'submitEditing');
    expect(signIn).toHaveBeenLastCalledWith(email,'corrected fictional input');
    expect(screen.getByLabelText(text.password).props.value).toBe('');
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  });
  it('remembers only an opted-in email, never password or session',async()=>{
    const {text,signIn}=await setup(language);await fill(language);
    expect(screen.getByRole('checkbox',{name:text.rememberEmail}).props.accessibilityState.checked).toBe(false);
    await fireEvent.press(screen.getByRole('checkbox',{name:text.rememberEmail}));
    await fireEvent.press(screen.getByRole('button',{name:text.signIn}));
    await waitFor(()=>expect(AsyncStorage.setItem).toHaveBeenCalledWith(REMEMBERED_EMAIL_KEY,email));
    expect(signIn).toHaveBeenCalledWith(email,password);
    expect(await AsyncStorage.getAllKeys()).toEqual([REMEMBERED_EMAIL_KEY]);
    expect(await AsyncStorage.getItem(REMEMBERED_EMAIL_KEY)).toBe(email);
    await fireEvent.press(screen.getByRole('checkbox',{name:text.rememberEmail}));
    await waitFor(async()=>expect(await AsyncStorage.getItem(REMEMBERED_EMAIL_KEY)).toBeNull());
  });
  it('restores a remembered email without filling a password or automatically signing in',async()=>{
    await AsyncStorage.setItem(REMEMBERED_EMAIL_KEY,email);
    const {text,signIn}=await setup(language);
    await waitFor(()=>expect(screen.getByLabelText(text.email).props.value).toBe(email));
    expect(screen.getByLabelText(text.password).props.value).toBe('');
    expect(signIn).not.toHaveBeenCalled();
  });
  it('does not overwrite newly typed email when storage finishes late',async()=>{
    let finish!:(value:string|null)=>void;
    jest.spyOn(rememberedEmailStore,'read').mockReturnValue(new Promise(resolve=>{finish=resolve;}));
    const {text}=await setup(language);
    await fireEvent.changeText(screen.getByLabelText(text.email),'new@invalid.test');
    await act(()=>finish(email));
    expect(screen.getByLabelText(text.email).props.value).toBe('new@invalid.test');
  });
  it('offers help without sending email, resetting credentials or signing in',async()=>{
    const useCode=jest.fn();const {text,signIn}=await setup(language,undefined,useCode);
    await fill(language);await fireEvent.press(screen.getByRole('button',{name:text.needHelp}));
    expect(screen.getByText(text.loginHelp)).toBeOnTheScreen();
    expect(signIn).not.toHaveBeenCalled();expect(globalThis.fetch).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button',{name:text.useSetupCode}));
    expect(useCode).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText(text.password).props.value).toBe('');
  });
  it('clears a retained failed password on background and never restores it',async()=>{
    let change:((state:AppStateStatus)=>void)|undefined;
    const original=AppState.addEventListener;
    jest.spyOn(AppState,'addEventListener').mockImplementation((event,listener)=>{
      if(event==='change'){change=listener;return{remove:jest.fn()};}
      return original(event,listener);
    });
    const {text}=await setup(language,jest.fn(async()=>{throw new AuthError('credentials');}));await fill(language);
    await fireEvent.press(screen.getByRole('button',{name:text.signIn}));
    await act(()=>change?.('background'));
    expect(screen.getByLabelText(text.password).props.value).toBe('');
    await act(()=>change?.('active'));
    expect(screen.getByLabelText(text.password).props.value).toBe('');
  });
  it('rejects copied labels instead of saving or sending them as an email',async()=>{
    const {text,signIn}=await setup(language);await fill(language);
    await fireEvent.changeText(screen.getByLabelText(text.email),'Email: '+email);
    await fireEvent.press(screen.getByRole('button',{name:text.signIn}));
    expect(screen.getByRole('alert')).toHaveTextContent(text.invalidEmail);
    expect(signIn).not.toHaveBeenCalled();
    expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  });
});
it('serializes delayed saves before a later forget request',async()=>{
  let finish!:()=>void;let saved:string|null=null;
  const storage={getItem:jest.fn(async()=>saved),setItem:jest.fn((_key:string,value:string)=>new Promise<void>(resolve=>{finish=()=>{saved=value;resolve();};})),removeItem:jest.fn(async()=>{saved=null;})};
  const store=createRememberedEmailStore(storage);
  const first=store.write(email);await Promise.resolve();const remove=store.write(null);
  expect(storage.removeItem).not.toHaveBeenCalled();finish();await Promise.all([first,remove]);
  expect(saved).toBeNull();expect(storage.removeItem).toHaveBeenCalledTimes(1);
});
it('exposes the remembered-email checked state to browser screen readers',async()=>{
  jest.replaceProperty(Platform,'OS','web');
  const {text}=await setup('sv');
  const checkboxProps=()=>getComponents(Pressable).find(node=>node.props.accessibilityRole==='checkbox')!.props;
  expect(checkboxProps()['aria-checked']).toBe(false);
  await fireEvent.press(screen.getByRole('checkbox',{name:text.rememberEmail}));
  expect(checkboxProps()['aria-checked']).toBe(true);
});
it('tolerates unavailable preference storage without exposing its error',async()=>{
  const storage={getItem:jest.fn(async()=>{throw new Error('private storage detail');}),setItem:jest.fn(async()=>{throw new Error('private storage detail');}),removeItem:jest.fn(async()=>{throw new Error('private storage detail');})};
  const store=createRememberedEmailStore(storage);
  expect(await store.read()).toBeNull();expect(await store.write(email)).toBe(false);
});
it('never persists credential-shaped JSON or copied address labels',async()=>{
  const storage={getItem:jest.fn(async()=>null),setItem:jest.fn(async()=>{}),removeItem:jest.fn(async()=>{})};
  const store=createRememberedEmailStore(storage);
  for(const bad of ['Email:'+email,JSON.stringify({email,password}),email+'\nprivate',email+' '.repeat(260)])expect(await store.write(bad)).toBe(false);
  expect(storage.setItem).not.toHaveBeenCalled();
});
