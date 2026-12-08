// The shell: one sidebar, one view at a time, and the command palette. On a
// narrow screen (a phone) the sidebar is a drawer behind a top bar. It holds
// no state of its own; everything it shows comes from the daemon's API. The
// permission tray sits over every page, in a corner of the frame.
import { GlossaryView } from './components/Term';
import { useEffect, useState } from 'react';
import { CommandPalette } from './components/CommandPalette';
import { PermissionTray } from './components/PermissionTray';
import { Menu, Search } from 'lucide-react';
import { Sidebar } from './components/Sidebar';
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

export function App() {
  const route = useRoute();
  const [theme, toggleTheme] = useTheme();
  useThemeTokens();
  const [palette, setPalette] = useState(false);
  // the sidebar as a drawer, on a narrow screen: it closes when you go somewhere
  const [drawer, setDrawer] = useState(false);
  const at = route.join('/');
  useEffect(() => setDrawer(false), [at]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawer(false);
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
  else if (section === 'notes') view = <div className="page"><h1>Notes</h1><p className="muted">Pick a note in the sidebar, or start one with the + beside Notes.</p></div>;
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
  else if (section === 'glossary') view = <GlossaryView />;
  else if (section === 'pr' && a) view = <div key={a} className="pr-page"><ReviewSheet ids={a.split(',')} title="Pull request" /></div>;
  // old addresses
  else if (section === 'packages') view = <SettingsView section="packages" />;
  else if (section === 'inspector') view = <SettingsView section="inspector" />;
  else if (section === 'home') view = <HomeView open={a} />;
  else view = <HomeView />;

  return (
    <PermissionTray>
      <div className={`app${drawer ? ' drawer-open' : ''}`}>
        <header className="mbar">
          <button className="mbar-btn" aria-label="Open the menu" aria-expanded={drawer} onClick={() => setDrawer(true)}><Menu size={20} aria-hidden /></button>
          <a href="#/" className="mbar-brand">Drydock</a>
          <button className="mbar-btn" aria-label="Search or run a command" onClick={() => setPalette(true)}><Search size={19} aria-hidden /></button>
        </header>
        {drawer && <button className="drawer-scrim" aria-label="Close the menu" onClick={() => setDrawer(false)} />}
        <Sidebar route={route} theme={theme} toggleTheme={toggleTheme} openPalette={() => (setDrawer(false), setPalette(true))} />
        <main className="main">{view}</main>
        {palette && <CommandPalette close={() => setPalette(false)} toggleTheme={toggleTheme} />}
      </div>
    </PermissionTray>
  );
}
