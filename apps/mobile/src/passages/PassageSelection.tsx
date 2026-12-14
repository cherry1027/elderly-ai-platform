import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';
import { LargeButton } from '../components/LargeButton';
import { useGuardedLeave } from '../navigation/useGuardedLeave';
import { colors, headingFont } from '../theme';
import { accessibilityLanguages, type Language } from '../i18n';
import type { PassageClient } from './client';
import { contextIdentity, PassageController, type PassageContext } from './controller';
import { passageCopy } from './copy';
import OriginalSelection from './OriginalSelection';
export interface PassageSelectionProps {
  language: Language; context: PassageContext; client: PassageClient;
  blocked?: boolean;
  onReview(memoryId?: string): void;
}
export function PassageSelection(props: PassageSelectionProps) {
  if (!props.client.enabled) return null;
  return <SelectionScreen key={contextIdentity(props.context)} {...props} />;
}
function SelectionScreen({ language, context, client, onReview, blocked = false }: PassageSelectionProps) {
  const [controller] = useState(() => new PassageController(client, context, undefined, undefined, blocked));
  useLayoutEffect(() => controller.setBlocked(blocked), [controller, blocked]);
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const [focus, setFocus] = useState({ id: '', count: 0 });
  const t = passageCopy[language];
  useEffect(() => {
    controller.activate();
    const listener = AppState.addEventListener('change', next => { if (next !== 'active') controller.interrupt(); });
    return () => { listener.remove(); controller.dispose(); };
  }, [controller]);
  const unresolved = state.saveOutcome === 'unresolved';
  const visibleItems = state.items.filter(item => item.session_id === context.scope.sessionId);
  const leave = useGuardedLeave({ language, dirty: !!state.selection && state.actionStatus !== 'completed',
    uncertain: unresolved, onCheckSavedResult: () => { void controller.check(); }, checkDisabled: blocked || state.busy });
  const clear = () => {
    const id = state.selection?.message.id ?? '';
    controller.cancel(); setFocus(previous => ({ id, count: previous.count + 1 }));
  };
  const button = (label: string, onPress: () => void, disabled = state.busy) =>
    <LargeButton language={language} label={label} onPress={() => { if (!blocked) onPress(); }} disabled={blocked || disabled} variant="secondary" />;
  return <View style={styles.root} accessibilityLanguage={accessibilityLanguages[language]}>
    <Text accessibilityRole="header" allowFontScaling style={styles.heading}>{t.title}</Text>
    <Text allowFontScaling style={styles.body}>{t.demo}</Text>
    <Text allowFontScaling style={styles.body}>{t.help}</Text>
    <Text allowFontScaling style={styles.body}>{t.confirm}</Text>
    {context.messages.filter(m => m.role === 'user' && m.project_id === context.scope.projectId && m.session_id === context.scope.sessionId && m.language === context.scope.language).map((message, index) =>
      <OriginalSelection key={message.id} text={message.text} label={`${t.original} ${index + 1}`} language={context.scope.language}
        disabled={blocked || state.busy || !!state.intention} focusRequest={focus.id === message.id ? focus.count : 0}
        onSelect={(start, end) => controller.select(message, start, end)} />)}
    <Text accessibilityRole="status" accessibilityLiveRegion="polite" allowFontScaling style={styles.body}>
      {state.feedback === 'review' ? t.conflict : t[state.feedback]}
    </Text>
    {state.selection && <View style={styles.preview}>
      <Text accessibilityRole="header" allowFontScaling style={styles.heading}>{t.preview}</Text>
      <Text selectable allowFontScaling accessibilityLanguage={accessibilityLanguages[context.scope.language]} style={styles.body}>{state.selection.excerpt}</Text>
      {button(state.saveOutcome === 'proven-unsent' ? t.retry : t.save, () => { void controller.save(); },
        state.busy || (state.intention ? state.saveOutcome !== 'proven-unsent' : state.feedback !== 'selected'))}
      {button(t.change, () => leave.requestLeave(clear))}
      {button(t.cancel, () => leave.requestLeave(clear))}
    </View>}
    {state.intention && <>
      {button(t.check, () => { void controller.check(); })}
      {unresolved && button(t.reconcile, () => { void controller.check(true); })}
    </>}
    {(state.result || state.feedback === 'review') && <>
      {state.result && <>
        {state.saveOutcome === 'completed' && state.feedback !== 'completed' && <Text allowFontScaling style={styles.body}>{t.lastChecked}</Text>}
        <Text allowFontScaling style={styles.body}>{t[state.result.status]}</Text>
        <Text selectable allowFontScaling style={styles.body}>{state.result.corrected_value ?? state.result.excerpt}</Text>
      </>}
      {button(t.review, () => onReview(state.result?.memory_id))}
    </>}
    {button(t.list, () => { void controller.list(); })}
    {state.listed && !visibleItems.length && <Text allowFontScaling style={styles.body}>{t.empty}</Text>}
    {visibleItems.map(item => <View key={item.passage_id} style={styles.preview}>
      <Text selectable allowFontScaling style={styles.body}>{item.excerpt}</Text>
      <Text allowFontScaling style={styles.body}>{t[item.status]}</Text>
      {item.corrected_value !== null && <Text allowFontScaling style={styles.body}>{t.correction}: {item.corrected_value}</Text>}
      {button(t.review, () => onReview(item.memory_id))}
    </View>)}
    {state.cursor && button(t.more, () => { void controller.list(true); })}
    <Text allowFontScaling style={styles.body}>{t.refresh}</Text>
    {leave.dialog}
  </View>;
}
const styles = StyleSheet.create({ root: { gap: 16, width: '100%' },
  body: { color: colors.ink, fontSize: 21, lineHeight: 32, flexShrink: 1 },
  heading: { color: colors.forest, fontFamily: headingFont, fontSize: 26, lineHeight: 36 },
  preview: { backgroundColor: colors.paper, borderRadius: 16, padding: 16, gap: 12 },
});
