import { useEffect, useState, useSyncExternalStore } from 'react';
import { Platform, Text, View } from 'react-native';
import { Screen } from '../components/Screen';
import { LargeButton } from '../components/LargeButton';
import { MemoriesContent, SavedWordsContent } from '../real-ai/StoryContent';
import { reviewRealMemory, type RealMemory } from '../real-ai/api';
import { apiBackoff } from '../api/backoff';
import { createPassageClient } from './client';
import { createPassageFixture, fixtureIds } from './fixture';
import { passageCopy } from './copy';
import type { Language } from '../i18n';
import PhotoPreview from '../photos/PhotoPreview';
import CompletionPreview from '../development/CompletionPreview.web';
import ChapterPrototype from '../development/ChapterPrototype.web';
export function isPassagePreview() {
  return __DEV__ && Platform.OS === 'web' && typeof window !== 'undefined' &&
    !!window.location && ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname) && window.location.pathname === '/m2-passages-preview';
}
export default function PassagePreview() { return <Preview />; }
function Preview() {
  const [fixture] = useState(createPassageFixture);
  useEffect(() => { apiBackoff.activate(fixtureIds.owner); return () => apiBackoff.clear(); }, []);
  const [client] = useState(() => createPassageClient({ mode: 'offline-fixture', request: fixture.request }));
  const [language, setLanguage] = useState<Language>('sv');
  const [reviewing, setReviewing] = useState(false);
  const memories=useSyncExternalStore(fixture.subscribe,fixture.getSnapshot,fixture.getSnapshot);
  const [corrections, setCorrections] = useState<Record<string, string>>({}), [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(false);
  const review = async (memory: RealMemory, status: 'confirmed' | 'rejected') => {
    if (busy) return; setBusy(true); setFailure(false);
    try {
      await reviewRealMemory(fixture.scope, memory, status, status === 'confirmed' ? corrections[memory.id] : undefined);
      setCorrections({});
    } catch { setFailure(true); } finally { setBusy(false); }
  };
  return <Screen><View style={{ width: '100%', gap: 16 }}>
    <LargeButton language={language} label={language === 'sv' ? 'English' : 'Svenska'}
      onPress={() => setLanguage(language === 'sv' ? 'en' : 'sv')} />
    <View style={reviewing ? { display: 'none' } : undefined} accessibilityElementsHidden={reviewing} importantForAccessibility={reviewing ? 'no-hide-descendants' : 'auto'}>
      <SavedWordsContent language={language} storyLanguage="sv" messages={fixture.messages} memories={memories} loaded blocked={false}
        onSave={() => {}} onShareMemory={() => {}} passageSelection={{ language, client,
          context: { ownerId: fixtureIds.owner, scope: fixture.scope, messages: fixture.messages },
          onReview: () => { setReviewing(true); } }} />
    </View>
    {reviewing && <>
      <Text allowFontScaling>{passageCopy[language].demo}</Text>
      <LargeButton language={language} label={passageCopy[language].title} onPress={() => setReviewing(false)} />
      {failure && <Text accessibilityRole="alert">{passageCopy[language].failed}</Text>}
      <MemoriesContent language={language} storyLanguage="sv" memories={memories} corrections={corrections} blocked={busy} busy={busy}
        onCorrection={(id, value) => setCorrections(previous => ({ ...previous, [id]: value }))}
        onReview={(memory, status) => { void review(memory, status); }} onShareMemory={() => setReviewing(false)} />
    </>}
    <PhotoPreview language={language} reviewKey={JSON.stringify(memories.map(m=>[m.id,m.version,m.status,m.corrected_value]))}
      reviewText={memories.filter(m=>m.status==='confirmed').map(m=>m.corrected_value??m.value).join('\n')}
      pendingReview={memories.some(m=>m.status==='pending')} readReviewState={fixture.reviewState} onReview={()=>{setReviewing(true);}} />
    <CompletionPreview language={language} onLanguage={setLanguage}/>
    <ChapterPrototype language={language}/>
  </View></Screen>;
}
