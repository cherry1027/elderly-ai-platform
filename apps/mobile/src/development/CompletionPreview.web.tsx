import { useRef, useState } from 'react';
import { View } from 'react-native';
import type { Language } from '../i18n';
import type { StoryProject } from '../api/story-projects';
import { AuthError } from '../auth/errors';
import { createRememberedEmailStore } from '../preferences/remembered-email';
import { LoginScreen } from '../screens/LoginScreen';
import { WelcomeScreen } from '../screens/WelcomeScreen';
import { HomeScreen } from '../screens/HomeScreen';
import { MyStoriesScreen } from '../screens/MyStoriesScreen';
import { SettingsScreen } from '../screens/SettingsScreen';
import { IntroductionScreen } from '../screens/IntroductionScreen';
import { StoryDetailsScreen } from '../screens/StoryDetailsScreen';
import { EditStoryScreen } from '../screens/EditStoryScreen';
import { CreateStoryScreen } from '../screens/CreateStoryScreen';
import { AuthenticatedShell } from '../navigation/AuthenticatedShell';
import type { LeaveHandle } from '../navigation/useGuardedLeave';
import type { RootTab } from '../root-navigation-copy';
import type { IntroScene } from '../intro-copy';
const sample:StoryProject={id:'11111111-1111-4111-8111-111111111111',title:'Ett påhittat sommarminne',description:'En berättelse som bara finns i denna lokala demonstration.',language:'sv',status:'draft',created_at:'2026-12-07T00:00:00Z',updated_at:'2026-12-07T00:00:00Z'};
/** Uses the real presentation components with explicit RAM callbacks, never Auth. */
export default function CompletionPreview({language,onLanguage}:{language:Language;onLanguage:(v:Language)=>void}) {
  const [screen,setScreen]=useState<'welcome'|'login'|'home'|'stories'|'settings'|'intro'|'details'|'edit'|'create'>('welcome');
  const [scene,setScene]=useState<IntroScene>(0),[projects,setProjects]=useState([sample]),[selected,setSelected]=useState(sample.id);
  const [notice,setNotice]=useState('');const leave=useRef<LeaveHandle>(null);
  const [emailStore]=useState(()=>{let value:string|null=null;return createRememberedEmailStore({getItem:async()=>value,setItem:async(_key,v)=>{value=v;},removeItem:async()=>{value=null;}});});
  const project=projects.find(p=>p.id===selected)??projects[0];
  const close=()=>setScreen('welcome'),intro=()=>{setScene(0);setScreen('intro');};
  const navigate=(tab:RootTab)=>{const next=()=>setScreen(tab);if(leave.current)leave.current.requestLeave(next);else next();};
  const unsupported=()=>setNotice(language==='sv'?'Detta kontrolleras i avsnitten ovan. Inga riktiga tjänster anropas.':'Use the sections above to check this flow. No real service is called.');
  let content;
  if(screen==='welcome')content=<WelcomeScreen language={language} primaryAction={{label:language==='sv'?'Öppna exempelinloggning':'Open sample sign-in',onPress:()=>setScreen('login')}} onChangeLanguage={()=>onLanguage(language==='sv'?'en':'sv')} onReplayIntroduction={intro}/>;
  else if(screen==='login')content=<LoginScreen language={language} busy={false} error={null} emailStore={emailStore} onBack={close} onUseSetupCode={()=>setNotice(language==='sv'?'Kodåterställning kräver en riktig autentiserad testmiljö. Den anropas inte här.':'Code recovery needs an approved authentication test environment. It is not called here.')}
    onSignIn={async(email,password)=>{if(email!=='reader@invalid.test'||password!=='sample-only')throw new AuthError('credentials');setNotice('');setScreen('home');}}/>;
  else if(screen==='intro')content=<IntroductionScreen key={scene} language={language} scene={scene} onNext={()=>setScene(Math.min(2,scene+1) as IntroScene)} onBack={()=>scene?setScene((scene-1) as IntroScene):close()} onSkip={close} onEnter={close}/>;
  else {
    let page;
    if(screen==='home')page=<HomeScreen language={language} onOpenStories={()=>setScreen('stories')} onCreateStory={()=>setScreen('create')}/>;
    else if(screen==='settings')page=<SettingsScreen language={language} onSelectLanguage={onLanguage} onReplayIntroduction={intro} onSignOut={close} user={{email:'reader@invalid.test'}}/>;
    else if(screen==='details')page=<StoryDetailsScreen language={language} state={{status:'ready',project}} onBack={()=>setScreen('stories')} onEdit={()=>setScreen('edit')} onRefresh={()=>{}} onSignOut={close} onConversation={unsupported} onReviewMemories={unsupported} onGenerate={unsupported}/>;
    else if(screen==='edit')page=<EditStoryScreen language={language} project={project} state={{status:'idle'}} leaveRef={leave} onBack={()=>setScreen('details')} onSignOut={close} onSubmit={input=>{setProjects(old=>old.map(p=>p.id===selected?{...p,...input}:p));setScreen('details');}}/>;
    else if(screen==='create')page=<CreateStoryScreen language={language} state={{status:'idle'}} serviceAvailable leaveRef={leave} onBack={()=>setScreen('stories')} onSignOut={close} onSubmit={input=>{const next={...sample,...input,id:`11111111-1111-4111-8111-${String(projects.length+1).padStart(12,'0')}`};setProjects(old=>[...old,next]);setSelected(next.id);setScreen('details');}}/>;
    else page=<MyStoriesScreen language={language} root user={{id:'fictional',email:'reader@invalid.test'}} state={{status:'ready',projects}} onRefresh={()=>{}} onCreateStory={()=>setScreen('create')} onOpenStory={id=>{setSelected(id);setScreen('details');}} onSignOut={close}/>;
    content=<AuthenticatedShell language={language} tab={screen==='settings'?'settings':screen==='home'?'home':'stories'} onSelectTab={navigate}>{page}</AuthenticatedShell>;
  }
  return <details><summary style={{minHeight:56,padding:12,fontSize:22}}>{language==='sv'?'Lokalt exempel: inloggning, navigation och hjälp':'Local sample: sign-in, navigation and help'}</summary>
    <p>{language==='sv'?'Endast påhittade uppgifter:':'Fictional credentials only:'} reader@invalid.test / sample-only. {language==='sv'?'Inget konto kontaktas. E-postvalet finns bara i minnet.':'No account is contacted. Email preference exists only in memory.'}</p>
    {notice&&<p role="status">{notice}</p>}<View style={{minHeight:650}}>{content}</View>
  </details>;
}
