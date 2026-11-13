// The notes vault as a tree: folders (collapsible, remembered), notes,
// new note / new folder / today's note, and drag a note onto a folder to move it.
import { useEffect, useMemo, useState } from 'react';
import { api, message, useQuery } from '../lib/api';
import { baseName, folderOf, join, newNote, openDaily } from '../lib/notes';
import { go, href } from '../lib/router';

const KEY = 'drydock-open-folders';
const load = (): Set<string> => {
  try {
    return new Set(JSON.parse(localStorage.getItem(KEY) ?? '[]'));
  } catch {
    return new Set();
  }
};

const agents = (path: string) => path === 'Agents' || path.startsWith('Agents/');

interface Folder {
  path: string;
  folders: Folder[];
  notes: string[];
}

function build(folders: string[], notes: string[]): Folder {
  const root: Folder = { path: '', folders: [], notes: [] };
  const byPath = new Map([['', root]]);
  const ensure = (path: string): Folder => {
    let f = byPath.get(path);
    if (!f) {
      f = { path, folders: [], notes: [] };
      byPath.set(path, f);
      ensure(folderOf(path)).folders.push(f);
    }
    return f;
  };
  for (const p of folders) ensure(p);
  for (const id of notes) ensure(folderOf(id)).notes.push(id);
  const sort = (f: Folder) => {
    f.folders.sort((a, b) => a.path.localeCompare(b.path));
    f.notes.sort((a, b) => baseName(a).localeCompare(baseName(b)));
    f.folders.forEach(sort);
  };
  sort(root);
  return root;
}

export function FileTree({ current }: { current: string | null }) {
  const tree = useQuery(() => api.call('notes.tree'), [], ['notes']);
  const [open, setOpen] = useState(load);
  const [making, setMaking] = useState<string | null>(null); // the folder a new folder goes in
  const [name, setName] = useState('');
  const [over, setOver] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // agents' notes (soul, memory, learnings) are opened from Settings › Agents, not here
  const root = useMemo(() => build((tree.data?.folders ?? []).filter((f) => !agents(f)), (tree.data?.notes ?? []).map((n) => n.id).filter((id) => !agents(id))), [tree.data]);

  // the open note's folders stay open
  useEffect(() => {
    if (!current) return;
    const parts = folderOf(current).split('/').filter(Boolean);
    if (!parts.length) return;
    setOpen((o) => new Set([...o, ...parts.map((_, i) => parts.slice(0, i + 1).join('/'))]));
  }, [current]);
  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify([...open]));
    } catch {
      /* private mode */
    }
  }, [open]);

  const toggle = (p: string) => setOpen((o) => (o.has(p) ? new Set([...o].filter((x) => x !== p)) : new Set([...o, p])));
  const run = (fn: () => Promise<unknown>) => fn().then(() => setError(null), (e) => setError(message(e)));
  const mkdir = () =>
    run(async () => {
      const n = name.trim();
      if (n) await api.call('notes.mkdir', { path: join(making ?? '', n) });
      setOpen((o) => new Set([...o, join(making ?? '', n)]));
      setMaking(null);
      setName('');
    });
  const moveInto = (id: string, folder: string) =>
    run(async () => {
      const to = join(folder, baseName(id));
      if (to === id) return;
      await api.call('notes.move', { from: id, to });
      if (current === id) go('notes', to);
    });

  const drop = (folder: string) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes('text/x-note')) return;
      e.preventDefault();
      setOver(folder);
    },
    onDragLeave: () => setOver(null),
    onDrop: (e: React.DragEvent) => {
      setOver(null);
      const id = e.dataTransfer.getData('text/x-note');
      if (id) moveInto(id, folder);
    },
  });

  const render = (f: Folder, depth: number): React.ReactNode => (
    <>
      {f.folders.map((sub) => (
        <div key={sub.path}>
          <div className={`tree-row folder${over === sub.path ? ' drop' : ''}`} style={{ paddingLeft: 8 + depth * 12 }} {...drop(sub.path)}>
            <button className="tree-toggle" aria-expanded={open.has(sub.path)} onClick={() => toggle(sub.path)}>
              <span className="caret">{open.has(sub.path) ? '▾' : '▸'}</span> {baseName(sub.path)}
            </button>
            <span className="tree-actions">
              <button title={`New note in ${sub.path}`} aria-label={`New note in ${sub.path}`} onClick={() => run(() => newNote(sub.path))}>+</button>
              <button title={`New folder in ${sub.path}`} aria-label={`New folder in ${sub.path}`} onClick={() => { setMaking(sub.path); setOpen((o) => new Set([...o, sub.path])); }}>⊞</button>
              {!sub.folders.length && !sub.notes.length && <button title={`Remove the empty folder ${sub.path}`} aria-label={`Remove the empty folder ${sub.path}`} onClick={() => run(() => api.call('notes.rmdir', { path: sub.path }))}>×</button>}
            </span>
          </div>
          {open.has(sub.path) && render(sub, depth + 1)}
        </div>
      ))}
      {making === f.path && (
        <div className="tree-row" style={{ paddingLeft: 8 + depth * 12 }}>
          <input autoFocus className="input" style={{ width: '100%', padding: '2px 6px' }} placeholder="Folder name" aria-label="New folder name" value={name}
            onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') mkdir(); if (e.key === 'Escape') setMaking(null); }} onBlur={() => (name.trim() ? mkdir() : setMaking(null))} />
        </div>
      )}
      {f.notes.map((id) => (
        <a key={id} href={href('notes', id)} draggable onDragStart={(e) => e.dataTransfer.setData('text/x-note', id)} className={`tree-row note${current === id ? ' on' : ''}`} style={{ paddingLeft: 8 + depth * 12 + 14 }}>
          {baseName(id)}
        </a>
      ))}
    </>
  );

  return (
    <section>
      <h4 {...drop('')} className={over === '' ? 'drop' : undefined}>
        Notes
        <span>
          <button title="Graph of your notes" aria-label="Graph of your notes" onClick={() => go('graph')}>⋰</button>
          <button title="Today’s daily note" aria-label="Today’s daily note" onClick={() => run(openDaily)}>◷</button>
          <button title="New folder" aria-label="New folder" onClick={() => setMaking('')}>⊞</button>
          <button title="New note" aria-label="New note" onClick={() => run(() => newNote())}>+</button>
        </span>
      </h4>
      {error && <div className="pill r" style={{ margin: '0 8px' }}>{error}</div>}
      {tree.data && !tree.data.notes.length && !tree.data.folders.length && making === null && <div className="empty">No notes yet</div>}
      {render(root, 0)}
    </section>
  );
}
