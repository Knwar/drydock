import { api, useQuery } from '../lib/api';
import { newBoard, newNote, titleOf } from '../lib/create';
import { href } from '../lib/router';

interface Props {
  route: string[];
  theme: string;
  toggleTheme: () => void;
  openPalette: () => void;
}

export function Sidebar({ route, theme, toggleTheme, openPalette }: Props) {
  const notes = useQuery(() => api.call('entities.list', { collection: 'notes', limit: 50 }), [], ['notes']);
  const boards = useQuery(() => api.call('entities.list', { collection: 'boards', limit: 50 }), [], ['boards']);
  const collections = useQuery(() => api.call('collections.list'), []);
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

      <section>
        <h4>Boards <button title="New board" onClick={() => newBoard()}>+</button></h4>
        {boards.data?.length === 0 && <div className="empty">No boards yet</div>}
        {boards.data?.map((b) => <a key={b.id} href={href('boards', b.id)} className={on('boards', b.id)}>{titleOf(b)}</a>)}
      </section>

      <section>
        <h4>Collections</h4>
        {collections.data?.filter((c) => !c.archived).length === 0 && <div className="empty">Install a package to add some</div>}
        {collections.data?.filter((c) => !c.archived).map((c) => <a key={c.name} href={href('c', c.name)} className={on('c', c.name)}>{c.schema?.title ?? c.name}</a>)}
      </section>

      <section style={{ marginTop: 'auto' }}>
        <a href={href('packages')} className={on('packages')}>Packages</a>
        <a href={href('inspector')} className={on('inspector')}>Hook inspector</a>
      </section>
    </nav>
  );
}
