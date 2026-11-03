import { api, useQuery } from '../lib/api';
import { newNote, titleOf } from '../lib/create';
import { href } from '../lib/router';
import { findPage, inSlot, pageRoute, useUi } from '../lib/ui';

interface Props {
  route: string[];
  theme: string;
  toggleTheme: () => void;
  openPalette: () => void;
}

export function Sidebar({ route, theme, toggleTheme, openPalette }: Props) {
  const notes = useQuery(() => api.call('entities.list', { collection: 'notes', limit: 50 }), [], ['notes']);
  const ui = useUi();
  const collections = useQuery(() => api.call('collections.list'), []);
  const packages = useQuery(() => api.call('packages.list'), []);
  // a package with its own UI shows its data there; list only the user's collections and schema-only packages'
  const withUi = new Set((packages.data ?? []).filter((p) => p.hasUi).map((p) => p.name));
  const listed = (collections.data ?? []).filter((c) => !c.archived && !(c.schema?.owner && withUi.has(c.schema.owner)));
  const on = (...r: string[]) => (r.every((x, i) => route[i] === x) && route.length === r.length ? 'on' : undefined);

  return (
    <nav className="side">
      <div className="brand">
        <a href="#/" style={{ padding: 0, fontWeight: 600, color: 'var(--text)' }}>Drydock</a>
        <button className="btn" style={{ padding: '1px 8px' }} onClick={toggleTheme} title="Switch light and dark">{theme === 'dark' ? '☾' : '☀'}</button>
      </div>
      <button className="search" onClick={openPalette}>Search or run…  <span className="muted" style={{ float: 'right' }}>⌘K</span></button>

      <section>
        <h4>Notes <button title="New note" onClick={() => newNote()}>+</button></h4>
        {notes.data?.length === 0 && <div className="empty">No notes yet</div>}
        {notes.data?.map((n) => <a key={n.id} href={href('notes', n.id)} className={on('notes', n.id)}>{titleOf(n)}</a>)}
      </section>

      {/* what packages placed in the sidebar */}
      <section>
        {inSlot(ui.data, 'shell.sidebar').map((link) => {
          const page = findPage(ui.data, link.page!, link.package);
          if (!page) return null;
          const to = pageRoute(page.package, page.id);
          return <a key={`${link.package}:${link.id}`} href={href(...to)} className={route[0] === 'p' && route[1] === page.package && route[2] === page.id ? 'on' : undefined}>{link.label}</a>;
        })}
      </section>

      {listed.length > 0 && <section>
        <h4>Collections</h4>
        {listed.map((c) => <a key={c.name} href={href('c', c.name)} className={on('c', c.name)}>{c.schema?.title ?? c.name}</a>)}
      </section>}

      <section style={{ marginTop: 'auto' }}>
        <a href={href('settings')} className={route[0] === 'settings' ? 'on' : undefined}>Settings</a>
      </section>
    </nav>
  );
}
