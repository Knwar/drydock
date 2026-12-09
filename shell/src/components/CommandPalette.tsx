// ⌘K: jump to anything, run a command, or search every entity's text.
import { useSchemeToggle } from '../lib/appearance';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { newNote, openDaily } from '../lib/notes';
import { go } from '../lib/router';
import { inSlot, useUi } from '../lib/ui';
import { runAction } from './Catalog';

interface Item {
  key: string;
  kind: string;
  label: string;
  snippet?: string;
  run: () => void;
}

const open = (collection: string, id: string) => (collection === 'notes' ? go('notes', id) : go('c', collection, id));

export function CommandPalette({ close }: { close: () => void }) {
  const look = useSchemeToggle();
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Item[]>([]);
  const [sel, setSel] = useState(0);
  const ui = useUi();

  const commands = useMemo<Item[]>(
    () => [
      { key: 'new-note', kind: 'Command', label: 'New note', run: () => void newNote('', q.trim() || 'Untitled') },
      { key: 'new-workspace', kind: 'Command', label: 'New workspace', run: () => go('workspaces', 'new') },
      { key: 'workspaces', kind: 'Go to', label: 'Workspaces', run: () => go('workspaces') },
      { key: 'daily', kind: 'Command', label: 'Today’s daily note', run: () => void openDaily() },
      { key: 'graph', kind: 'Go to', label: 'Graph of notes', run: () => go('graph') },
      { key: 'settings', kind: 'Go to', label: 'Settings', run: () => go('settings') },
      { key: 'appearance', kind: 'Go to', label: 'Appearance and themes', run: () => go('settings', 'appearance') },
      { key: 'packages', kind: 'Go to', label: 'Add-ons', run: () => go('settings', 'addons') },
      { key: 'ai', kind: 'Go to', label: 'AI accounts', run: () => go('settings', 'ai') },
      { key: 'inspector', kind: 'Go to', label: 'Developer tools', run: () => go('settings', 'developer') },
      ...inSlot(ui.data, 'shell.commands').map((c) => ({ key: `${c.package}:${c.id}`, kind: c.package, label: c.label!, run: () => void runAction(c.action!, { pkg: c.package, scope: { params: [], context: {} }, ui: ui.data }).catch(() => {}) })),
      ...(look.canToggle ? [{ key: 'theme', kind: 'Command', label: 'Switch light and dark', run: look.toggle }] : []),
    ],
    [q, look.canToggle, look.scheme, ui.data],
  );

  useEffect(() => {
    if (!q.trim()) return setHits([]);
    const t = setTimeout(async () => {
      const found = await api.call('search', { q, limit: 12 }).catch(() => []);
      setHits(found.map((h) => ({ key: `${h.collection}/${h.id}`, kind: h.collection, label: h.id, snippet: h.snippet, run: () => open(h.collection, h.id) })));
    }, 120);
    return () => clearTimeout(t);
  }, [q]);

  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const items = [...commands.filter((c) => !words.length || words.every((w) => c.label.toLowerCase().includes(w)) || c.key.startsWith('new')), ...hits];
  const run = (i: Item | undefined) => {
    if (!i) return;
    close();
    i.run();
  };

  return (
    <div className="veil" onMouseDown={close}>
      <div className="palette" onMouseDown={(e) => e.stopPropagation()}>
        <input
          autoFocus
          placeholder="Search notes and records, or run a command…"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setSel(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') close();
            if (e.key === 'ArrowDown') setSel((s) => Math.min(s + 1, items.length - 1));
            if (e.key === 'ArrowUp') setSel((s) => Math.max(s - 1, 0));
            if (e.key === 'Enter') run(items[sel]);
          }}
        />
        <ul>
          {items.map((i, n) => (
            <li key={i.key} className={n === sel ? 'on' : undefined} onMouseEnter={() => setSel(n)} onClick={() => run(i)}>
              <span className="kind">{i.kind}</span>
              <span>{i.label === 'New note' && q.trim() ? `New note “${q.trim()}”` : i.label}</span>
              {i.snippet && <span className="snip">{i.snippet}</span>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
