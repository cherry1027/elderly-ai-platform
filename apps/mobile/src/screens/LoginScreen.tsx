import { useEffect, useRef, useState, type ComponentRef } from 'react';
import {
  AppState, Keyboard, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View, type ScrollView,
} from 'react-native';
import { authErrorKind, type AuthErrorKind } from '../auth/errors';
import { isLoginEmail, rememberedEmailStore } from '../preferences/remembered-email';
import { authCopy } from '../auth-copy';
import { AccountAction, AccountHeading, AccountNotice, AccountScreen, PasswordVisibility, accountStyles } from '../components/AccountPresentation';
import { accessibilityLanguages, type Language } from '../i18n';

interface LoginScreenProps {
  language: Language;
  onSignIn: (email: string, password: string) => Promise<void>;
  onBack: () => void;
  busy: boolean;
  error: AuthErrorKind | null;
  blocked?: boolean;
  onRetryCleanup?: () => void;
  onUseSetupCode?: () => void;
  emailStore?: typeof rememberedEmailStore;
}

export function LoginScreen({ language, onSignIn, onBack, busy, error, blocked = false, onRetryCleanup, onUseSetupCode, emailStore = rememberedEmailStore }: LoginScreenProps) {
  const text = authCopy[language];
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);
  const [working, setWorking] = useState(false);
  const [validation, setValidation] = useState<'required' | 'invalidEmail' | null>(null);
  const [failureKind, setFailureKind] = useState<AuthErrorKind | null>(null);
  const [showRemoteError, setShowRemoteError] = useState(true);
  const [helpOpen, setHelpOpen] = useState(false);
  const [remember, setRemember] = useState(false);
  const [preferenceNotice, setPreferenceNotice] = useState<'rememberUnavailable' | 'forgetUnavailable' | null>(null);
  const touchedEmail = useRef(false);
  const preferenceIntent = useRef(0);
  const [focusedInput, setFocusedInput] = useState<'email' | 'password' | null>(null);
  const mounted = useRef(true);
  const submitting = useRef(false);
  const generation = useRef(0);
  const emailInput = useRef<ComponentRef<typeof TextInput>>(null);
  const passwordInput = useRef<ComponentRef<typeof TextInput>>(null);
  const scrollView = useRef<ComponentRef<typeof ScrollView>>(null);
  const formTop = useRef(0);
  const disabled = busy || working || blocked;

  useEffect(() => {
    mounted.current = true;
    const preference = preferenceIntent.current;
    void emailStore.read().then(saved => {
      if (mounted.current && preference === preferenceIntent.current && !touchedEmail.current && saved) {
        setEmail(saved); setRemember(true);
      }
    });
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') { setPassword(''); setVisible(false); }
    });
    return () => { mounted.current = false; generation.current += 1; subscription.remove(); };
  }, [emailStore]);

  function edit() { setValidation(null); setFailureKind(null); setShowRemoteError(false); }

  function savePreference(value: string | null) {
    const intent = ++preferenceIntent.current;
    void emailStore.write(value).then(saved => {
      if (mounted.current && preferenceIntent.current === intent) {
        setPreferenceNotice(saved ? null : value === null ? 'forgetUnavailable' : 'rememberUnavailable');
      }
    });
  }

  function toggleRemember() {
    if (disabled) return;
    const next = !remember;
    touchedEmail.current = true; ++preferenceIntent.current;
    setRemember(next); setPreferenceNotice(null);
    if (!next) savePreference(null);
  }

  async function submit() {
    if (disabled || submitting.current) return;
    const cleanedEmail = email.trim();
    if (!cleanedEmail || !password) {
      setValidation('required');
      (!cleanedEmail ? emailInput : passwordInput).current?.focus();
      return;
    }
    if (!isLoginEmail(cleanedEmail)) {
      setValidation('invalidEmail'); emailInput.current?.focus(); return;
    }
    submitting.current = true;
    const attempt = ++generation.current;
    let correctableCredentials = false;
    // Only an explicitly opted-in email is persisted; never the password.
    if (remember) savePreference(cleanedEmail);
    setWorking(true); setFailureKind(null); setShowRemoteError(true); setValidation(null); Keyboard.dismiss();
    try { await onSignIn(cleanedEmail, password); }
    catch (failure) {
      correctableCredentials = authErrorKind(failure) === 'credentials';
      if (mounted.current && generation.current === attempt) setFailureKind(authErrorKind(failure));
    }
    finally {
      if (mounted.current && generation.current === attempt) {
        submitting.current = false; setWorking(false); setVisible(false);
        // A verified wrong-credentials failure is safe to correct in-place.
        // Success, unknown/transport errors, background and Back still clear it.
        if (!correctableCredentials) setPassword('');
      }
    }
  }

  function back() {
    generation.current += 1;
    submitting.current = false;
    setPassword(''); setVisible(false); setWorking(false); Keyboard.dismiss(); onBack();
  }

  const message = validation ? text[validation] : (showRemoteError || blocked) && error ? text.errors[error] : failureKind ? text.errors[failureKind] : null;

  useEffect(() => {
    if (!message) return;
    let active = true;
    const reveal = () => { if (active && !Keyboard.isVisible()) scrollView.current?.scrollTo({ y: Math.max(0, formTop.current - 16), animated: false }); };
    reveal();
    const shown = Keyboard.addListener('keyboardDidShow', reveal);
    const hidden = Keyboard.addListener('keyboardDidHide', reveal);
    return () => { active = false; shown.remove(); hidden.remove(); };
  }, [message]);

  return <KeyboardAvoidingView style={styles.keyboard} enabled={Platform.OS !== 'ios'} behavior="height">
    <AccountScreen compact keyboardAware scrollViewRef={scrollView} onContentLayout={() => {
      if (message && !Keyboard.isVisible()) scrollView.current?.scrollTo({ y: Math.max(0, formTop.current - 16), animated: false });
    }}>
      <AccountHeading language={language} title={text.title} description={text.introduction} />
      <View style={accountStyles.form} onLayout={(event) => {
        formTop.current = event.nativeEvent.layout.y;
        if (message && !Keyboard.isVisible()) scrollView.current?.scrollTo({ y: Math.max(0, formTop.current - 16), animated: false });
      }}>
        {message && <AccountNotice language={language} message={message} />}
        <View style={accountStyles.field}>
          <Text allowFontScaling style={accountStyles.label} accessibilityLanguage={accessibilityLanguages[language]}>{text.email}</Text>
          <TextInput ref={emailInput} accessibilityLabel={text.email} accessibilityLanguage={accessibilityLanguages[language]}
            allowFontScaling style={[accountStyles.input, focusedInput === 'email' && accountStyles.focused]}
            value={email} onChangeText={(value) => { touchedEmail.current = true; setEmail(value); edit(); }}
            editable={!disabled} keyboardType="email-address" autoCapitalize="none" autoCorrect={false}
            autoComplete="username" textContentType="username" returnKeyType="next" submitBehavior="submit"
            onFocus={() => setFocusedInput('email')} onBlur={() => setFocusedInput(null)}
            onSubmitEditing={() => passwordInput.current?.focus()} />
          <Text allowFontScaling style={accountStyles.help} accessibilityLanguage={accessibilityLanguages[language]}>{text.emailHelp}</Text>
        </View>
        <View style={accountStyles.field}>
          <Text allowFontScaling style={accountStyles.label} accessibilityLanguage={accessibilityLanguages[language]}>{text.password}</Text>
          <TextInput ref={passwordInput} accessibilityLabel={text.password} accessibilityLanguage={accessibilityLanguages[language]}
            allowFontScaling style={[accountStyles.input, focusedInput === 'password' && accountStyles.focused]}
            value={password} onChangeText={(value) => { setPassword(value); edit(); }}
            editable={!disabled} secureTextEntry={!visible} autoCapitalize="none" autoCorrect={false}
            autoComplete="current-password" textContentType="password" returnKeyType="done" submitBehavior="blurAndSubmit"
            onFocus={() => setFocusedInput('password')} onBlur={() => setFocusedInput(null)}
            onSubmitEditing={() => { void submit(); }} />
          <Text allowFontScaling style={accountStyles.help} accessibilityLanguage={accessibilityLanguages[language]}>{text.passwordHelp}</Text>
          <PasswordVisibility label={visible ? text.hidePassword : text.showPassword} language={language}
            disabled={disabled} selected={visible} onPress={() => setVisible((value) => !value)} />
        </View>
        <AccountAction label={busy || working ? text.signingIn : text.signIn} language={language}
          disabled={disabled} busy={busy || working} onPress={() => { void submit(); }} />
        <View style={accountStyles.field}>
          <Pressable accessibilityRole="checkbox" accessibilityLabel={text.rememberEmail}
            accessibilityLanguage={accessibilityLanguages[language]} accessibilityState={{ checked: remember, disabled }}
            {...(Platform.OS === 'web' ? { 'aria-checked': remember } : {})}
            disabled={disabled} onPress={toggleRemember} style={styles.remember}>
            <Text allowFontScaling accessibilityElementsHidden style={styles.check}>{remember ? '☑' : '☐'}</Text>
            <Text allowFontScaling style={styles.rememberLabel}>{text.rememberEmail}</Text>
          </Pressable>
          <Text allowFontScaling style={accountStyles.help} accessibilityLanguage={accessibilityLanguages[language]}>{text.rememberHelp}</Text>
          {preferenceNotice && <AccountNotice language={language} urgent={false} message={text[preferenceNotice]} />}
        </View>
        {blocked && onRetryCleanup && <AccountAction label={text.retryCleanup} language={language}
          disabled={busy || working} busy={busy} secondary onPress={onRetryCleanup} />}
        <AccountAction label={helpOpen ? text.closeHelp : text.needHelp} language={language}
          disabled={busy || working} secondary onPress={() => setHelpOpen(value => !value)} />
        {helpOpen && <View style={accountStyles.field}>
          <AccountNotice language={language} urgent={false} message={text.loginHelp} />
          {onUseSetupCode && <AccountAction language={language} label={text.useSetupCode} disabled={disabled}
            secondary onPress={() => { generation.current += 1; setPassword(''); setVisible(false); onUseSetupCode(); }} />}
        </View>}
        <AccountAction label={text.back} language={language} quiet onPress={back} />
      </View>
    </AccountScreen>
  </KeyboardAvoidingView>;
}

const styles = StyleSheet.create({
  keyboard: { flex: 1 },
  remember: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 12 },
  check: { fontSize: 30, lineHeight: 38, color: accountStyles.label.color },
  rememberLabel: { flex: 1, fontSize: 20, lineHeight: 29, color: accountStyles.label.color },
});
