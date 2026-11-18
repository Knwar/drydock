// The shell: the app rail, a sidebar for where you are, one view at a time,
// and the command palette. It holds no state of its own; everything it shows
// comes from the daemon's API.
import { useEffect, useState } from 'react';
import { CommandPalette } from './components/CommandPalette';
import { AppRail, ContextSidebar, placeOf } from './components/Sidebar';
import { useRoute } from './lib/router';
import { useTheme } from './lib/theme';
import { useThemeTokens } from './lib/theme-tokens';
import { CollectionView } from './views/CollectionView';
import { GraphView } from './views/GraphView';
import { NoteView } from './views/NoteView';
import { PackagePage } from './views/PackagePage';
import { RecordView } from './views/RecordView';
import { ReviewSheet } from './views/ReviewSheet';
import { SettingsView } from './views/SettingsView';
import { AgentsView, SessionView } from './views/AgentsView';
import { HomeView } from './views/HomeView';
import { TagView } from './views/TagView';
import { NewWorkspace, WorkspaceList, WorkspacePage } from './views/WorkspacesView';
import { Onboarding } from './views/WorkspaceStart';
import { api, useQuery } from './lib/api';
import { useUi } from './lib/ui';

export function App() {
  const route = useRoute();
  const [theme, toggleTheme] = useTheme();
  useThemeTokens();
  const [palette, setPalette] = useState(false);
  const ui = useUi();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette((p) => !p);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // first run on this machine: where workspaces go, before anything else
  const setup = useQuery(() => api.call('setup.status', {}), []);
  if (setup.data && !setup.data.projects) return <Onboarding suggested={setup.data.suggested} onDone={setup.reload} />;

  const [section, a, b] = route;
  let view;
  if (section === 'notes' && a) view = <NoteView key={a} id={a} />;
  else if (section === 'notes') view = <div className="page"><h1>Notes</h1><p className="muted">Pick a note on the left, or start one with its +.</p></div>;
  else if (section === 'c' && a && b) view = <RecordView key={`${a}/${b}`} collection={a} id={b} />;
  else if (section === 'c' && a) view = <CollectionView key={a} collection={a} />;
  else if (section === 'p' && a && b) view = <PackagePage key={route.join('/')} pkg={a} id={b} params={route.slice(3)} />;
  else if (section === 'workspaces' && a === 'new') view = <NewWorkspace />;
  else if (section === 'workspaces' && a) view = <WorkspacePage key={a} id={a} tab={b} open={route[3]} />;
  else if (section === 'workspaces') view = <WorkspaceList />;
  else if (section === 'graph') view = <GraphView />;
  else if (section === 'tags' && a) view = <TagView key={a} tag={a} />;
  else if (section === 'agents' && a === 'with' && b) view = <AgentsView key={b} profile={b} />;
  else if (section === 'agents' && a) view = <SessionView key={a} id={a} />;
  else if (section === 'agents') view = <AgentsView />;
  else if (section === 'settings') view = <SettingsView section={a} />;
  else if (section === 'pr' && a) view = <div key={a} className="pr-page"><ReviewSheet ids={a.split(',')} title="Pull request" /></div>;
  // old addresses
  else if (section === 'packages') view = <SettingsView section="packages" />;
  else if (section === 'inspector') view = <SettingsView section="inspector" />;
  else if (section === 'home') view = <HomeView open={a} />;
  else view = <HomeView />;

  const place = placeOf(route, ui.data);
  return (
    <div className="app">
      <AppRail place={place} theme={theme} toggleTheme={toggleTheme} openPalette={() => setPalette(true)} />
      <ContextSidebar route={route} place={place} />
      <main className="main">{view}</main>
      {palette && <CommandPalette close={() => setPalette(false)} toggleTheme={toggleTheme} />}
    </div>
  );
}
