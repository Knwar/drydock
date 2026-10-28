// The shell: a sidebar, one view at a time, and the command palette. It holds
// no state of its own; everything it shows comes from the daemon's API.
import { useEffect, useState } from 'react';
import { CommandPalette } from './components/CommandPalette';
import { Sidebar } from './components/Sidebar';
import { useRoute } from './lib/router';
import { useTheme } from './lib/theme';
import { useThemeTokens } from './lib/theme-tokens';
import { BoardView } from './views/BoardView';
import { CollectionView } from './views/CollectionView';
import { Home } from './views/Home';
import { InspectorView } from './views/InspectorView';
import { NoteView } from './views/NoteView';
import { PackagesView } from './views/PackagesView';
import { RecordView } from './views/RecordView';

export function App() {
  const route = useRoute();
  const [theme, toggleTheme] = useTheme();
  useThemeTokens();
  const [palette, setPalette] = useState(false);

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

  const [section, a, b] = route;
  let view;
  if (section === 'notes' && a) view = <NoteView key={a} id={a} />;
  else if (section === 'boards' && a) view = <BoardView key={a} id={a} />;
  else if (section === 'c' && a && b) view = <RecordView key={`${a}/${b}`} collection={a} id={b} />;
  else if (section === 'c' && a) view = <CollectionView key={a} collection={a} />;
  else if (section === 'packages') view = <PackagesView />;
  else if (section === 'inspector') view = <InspectorView />;
  else view = <Home />;

  return (
    <div className="app">
      <Sidebar route={route} theme={theme} toggleTheme={toggleTheme} openPalette={() => setPalette(true)} />
      <main className="main">{view}</main>
      {palette && <CommandPalette close={() => setPalette(false)} toggleTheme={toggleTheme} />}
    </div>
  );
}
