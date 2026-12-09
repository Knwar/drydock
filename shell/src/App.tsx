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
import { useAppearance } from './lib/appearance';
import { CollectionView } from './views/CollectionView';
import { GraphView } from './views/GraphView';
import { NoteView } from './views/NoteView';
import { PackagePage } from './views/PackagePage';
import { RecordView } from './views/RecordView';
import { ReviewSheet } from './views/ReviewSheet';
import { SettingsOverlay } from './views/SettingsView';
import { AgentsView, SessionView } from './views/AgentsView';
import { HomeView } from './views/HomeView';
import { TagView } from './views/TagView';
import { NewWorkspace, WorkspaceList, WorkspacePage } from './views/WorkspacesView';
import { Onboarding } from './views/WorkspaceStart';
import { api, useQuery } from './lib/api';

/** Where the user was before Settings opened over it: the page shown under Settings, and where closing it goes back to. */
let under: string[] = [];

/** The page for a route (Settings is not one: it opens over the page you were on). */
function viewFor(route: string[]) {
  const [section, a, b] = route;
  if (section === 'notes' && a) return <NoteView key={a} id={a} />;
  if (section === 'notes') return <div className="page"><h1>Notes</h1><p className="muted">Pick a note in the sidebar, or start one with the + beside Notes.</p></div>;
  if (section === 'c' && a && b) return <RecordView key={`${a}/${b}`} collection={a} id={b} />;
  if (section === 'c' && a) return <CollectionView key={a} collection={a} />;
  if (section === 'p' && a && b) return <PackagePage key={route.join('/')} pkg={a} id={b} params={route.slice(3)} />;
  if (section === 'workspaces' && a === 'new') return <NewWorkspace />;
  if (section === 'workspaces' && a) return <WorkspacePage key={a} id={a} tab={b} open={route[3]} />;
  if (section === 'workspaces') return <WorkspaceList />;
  if (section === 'graph') return <GraphView />;
  if (section === 'tags' && a) return <TagView key={a} tag={a} />;
  if (section === 'agents' && a === 'with' && b) return <AgentsView key={b} profile={b} />;
  if (section === 'agents' && a) return <SessionView key={a} id={a} />;
  if (section === 'agents') return <AgentsView />;
  if (section === 'glossary') return <GlossaryView />;
  if (section === 'pr' && a) return <div key={a} className="pr-page"><ReviewSheet ids={a.split(',')} title="Pull request" /></div>;
  if (section === 'home') return <HomeView open={a} />;
  return <HomeView />;
}

export function App() {
  const route = useRoute();
  useAppearance();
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

  // Settings opens over the page you were on (old addresses too: #/packages, #/inspector)
  const [section, a] = route;
  const settings = section === 'settings' ? (a ?? null) : section === 'packages' ? 'addons' : section === 'inspector' ? 'developer' : undefined;
  if (settings === undefined) under = route;
  const close = () => {
    location.hash = '/' + under.map(encodeURIComponent).join('/');
  };
  const view = viewFor(under);

  return (
    <PermissionTray>
      <div className={`app${drawer ? ' drawer-open' : ''}`}>
        <header className="mbar">
          <button className="mbar-btn" aria-label="Open the menu" aria-expanded={drawer} onClick={() => setDrawer(true)}><Menu size={20} aria-hidden /></button>
          <a href="#/" className="mbar-brand">Drydock</a>
          <button className="mbar-btn" aria-label="Search or run a command" onClick={() => setPalette(true)}><Search size={19} aria-hidden /></button>
        </header>
        {drawer && <button className="drawer-scrim" aria-label="Close the menu" onClick={() => setDrawer(false)} />}
        <Sidebar route={settings === undefined ? route : under} openPalette={() => (setDrawer(false), setPalette(true))} />
        <main className="main" inert={settings !== undefined ? true : undefined}>{view}</main>
        {settings !== undefined && <SettingsOverlay section={settings} close={close} />}
        {palette && <CommandPalette close={() => setPalette(false)} />}
      </div>
    </PermissionTray>
  );
}
