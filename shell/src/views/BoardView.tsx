// The idea board: columns of cards, stored as one JSON file per board.
import type { Entity } from '@drydock/sdk';
import { useEffect, useRef, useState } from 'react';
import { api, message, onChange } from '../lib/api';

interface Card {
  id: string;
  text: string;
}
interface Column {
  id: string;
  title: string;
  cards: Card[];
}

const uid = () => Math.random().toString(36).slice(2, 10);

export function BoardView({ id }: { id: string }) {
  const [board, setBoard] = useState<Entity | null | undefined>(undefined);
  const [title, setTitle] = useState('');
  const [columns, setColumns] = useState<Column[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const drag = useRef<{ card: string; from: string } | null>(null);
  const hash = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pending = useRef(false);

  const load = async () => {
    const b = await api.call('entities.get', { collection: 'boards', id });
    setBoard(b);
    if (!b) return;
    hash.current = b.hash;
    setTitle(typeof b.props.title === 'string' ? b.props.title : id);
    setColumns(Array.isArray(b.props.columns) ? (b.props.columns as Column[]) : []);
  };
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  useEffect(() => onChange((c) => c.collection === 'boards' && c.id === id && c.hash !== hash.current && !pending.current && load()), [id]);

  /** Change the board and save it shortly after. */
  const update = (next: Column[], nextTitle = title) => {
    setColumns(next);
    setTitle(nextTitle);
    pending.current = true;
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      try {
        const saved = await api.call('entities.save', { collection: 'boards', id, props: { ...board?.props, title: nextTitle, columns: next }, ifHash: hash.current });
        hash.current = saved.hash;
        setBoard(saved);
        setError(null);
      } catch (e) {
        setError(message(e));
      } finally {
        pending.current = false;
      }
    }, 400);
  };

  const edit = (colId: string, fn: (c: Column) => Column) => update(columns.map((c) => (c.id === colId ? fn(c) : c)));

  /** Move a card to the end of another column (by drag, or by its arrow buttons). */
  const move = (cardId: string, from: string, to: string) => {
    const card = columns.find((c) => c.id === from)?.cards.find((c) => c.id === cardId);
    if (!card || from === to) return;
    update(columns.map((c) => ({ ...c, cards: c.id === to ? [...c.cards, card] : c.cards.filter((x) => x.id !== card.id) })));
  };

  const drop = (to: string) => {
    const d = drag.current;
    setOver(null);
    drag.current = null;
    if (d) move(d.card, d.from, to);
  };

  if (board === undefined) return <div className="page muted">Loading…</div>;
  if (board === null) return <div className="page"><div className="error">There is no board “{id}”.</div></div>;
  return (
    <div className="page wide">
      <input className="note-title" value={title} aria-label="Board title" onChange={(e) => update(columns, e.target.value)} />
      <p className="sub mono">boards/{id}.json</p>
      {error && <div className="error">{error}</div>}
      <div className="board">
        {columns.map((col, ci) => (
          <div
            key={col.id}
            className={`col${over === col.id ? ' drop' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(col.id);
            }}
            onDragLeave={() => setOver(null)}
            onDrop={() => drop(col.id)}
          >
            <input className="col-title" value={col.title} aria-label="Column title" onChange={(e) => edit(col.id, (c) => ({ ...c, title: e.target.value }))} />
            {col.cards.map((card) => (
              <div key={card.id} className="bcard" draggable onDragStart={() => (drag.current = { card: card.id, from: col.id })}>
                <button className="x" title="Remove card" aria-label="Remove card" onClick={() => edit(col.id, (c) => ({ ...c, cards: c.cards.filter((x) => x.id !== card.id) }))}>×</button>
                {ci < columns.length - 1 && <button className="x" title={`Move to ${columns[ci + 1].title}`} aria-label={`Move to ${columns[ci + 1].title}`} onClick={() => move(card.id, col.id, columns[ci + 1].id)}>→</button>}
                {ci > 0 && <button className="x" title={`Move to ${columns[ci - 1].title}`} aria-label={`Move to ${columns[ci - 1].title}`} onClick={() => move(card.id, col.id, columns[ci - 1].id)}>←</button>}
                <textarea
                  rows={Math.max(1, card.text.split('\n').length)}
                  value={card.text}
                  placeholder="An idea…"
                  aria-label="Card"
                  onChange={(e) => edit(col.id, (c) => ({ ...c, cards: c.cards.map((x) => (x.id === card.id ? { ...x, text: e.target.value } : x)) }))}
                />
              </div>
            ))}
            <button className="btn" onClick={() => edit(col.id, (c) => ({ ...c, cards: [...c.cards, { id: uid(), text: '' }] }))}>+ Card</button>
          </div>
        ))}
        <button className="btn" onClick={() => update([...columns, { id: uid(), title: 'New column', cards: [] }])}>+ Column</button>
      </div>
    </div>
  );
}
