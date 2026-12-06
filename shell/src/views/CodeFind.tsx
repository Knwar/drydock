// Finding things in a workspace's code, as in an editor: going to a file by a
// few letters of its path (Cmd/Ctrl+P), and searching the text of every file
// (Cmd/Ctrl+Shift+F). The daemon lists and searches; this only draws.
import { CaseSensitive, Regex } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, message } from '../lib/api';
import { fuzzy } from '../lib/code';

/** The letters that matched, marked. */
function marked(text: string, hits: Set<number>, offset = 0): ReactNode[] {
  return [...text].map((ch, i) => (hits.has(i + offset) ? <b key={i} className="qo-hit">{ch}</b> : ch));
}

/** Go to a file: a palette over the Code tab. Up and down choose, Enter opens, Escape closes. */
export function QuickOpen({ id, recent, onPick, close }: { id: string; recent: string[]; onPick: (path: string) => void; close: () => void }) {
  const [files, setFiles] = useState<string[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    api.call('workspaces.findFiles', { id }).then(
      (r) => (setFiles(r.files), setNote(r.truncated ? `Only the first ${r.files.length.toLocaleString()} files are listed.` : null)),
      (e) => (setFiles([]), setNote(message(e))),
    );
  }, [id]);
  const found = useMemo(() => fuzzy(q, files ?? [], recent, 60), [q, files, recent]);
  useEffect(() => setSel(0), [q]);
  useEffect(() => {
    list.current?.children[sel]?.scrollIntoView({ block: 'nearest' });
  }, [sel]);
  const pick = (path: string) => (close(), onPick(path));
  return (
    <div className="veil" onMouseDown={close}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Go to a file" onMouseDown={(e) => e.stopPropagation()}>
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls="qo-list"
          aria-activedescendant={found[sel] ? `qo-${sel}` : undefined}
          aria-label="File name"
          placeholder="Go to a file by its name…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') (e.preventDefault(), setSel((s) => Math.min(s + 1, found.length - 1)));
            else if (e.key === 'ArrowUp') (e.preventDefault(), setSel((s) => Math.max(s - 1, 0)));
            else if (e.key === 'Enter' && found[sel]) (e.preventDefault(), pick(found[sel].path));
            else if (e.key === 'Escape') (e.preventDefault(), close());
          }}
        />
        <ul id="qo-list" role="listbox" aria-label="Files" ref={list}>
          {files === null && <li className="muted">Loading the files…</li>}
          {files && !found.length && <li className="muted">{q ? 'No file matches.' : 'No files.'}</li>}
          {found.map((f, i) => {
            const cut = f.path.lastIndexOf('/') + 1;
            const hits = new Set(f.hits);
            return (
              <li key={f.path} id={`qo-${i}`} role="option" aria-selected={i === sel} className={i === sel ? 'on' : ''} onMouseEnter={() => setSel(i)} onClick={() => pick(f.path)}>
                <span>{marked(f.path.slice(cut), hits, cut)}</span>
                <span className="snip">{marked(f.path.slice(0, cut), hits)}</span>
                {!q && recent.includes(f.path) && <span className="kind" style={{ marginLeft: 'auto', minWidth: 0 }}>opened lately</span>}
              </li>
            );
          })}
        </ul>
        {note && <div className="muted qo-note">{note}</div>}
      </div>
    </div>
  );
}

type Results = Awaited<ReturnType<typeof api.call<'workspaces.search'>>>;

/** The line, with what was searched for marked (a plain search only: a pattern's matches are git's to say). */
function hit(text: string, q: string, matchCase: boolean, regex: boolean): ReactNode {
  if (regex || !q) return text;
  const at = (matchCase ? text : text.toLowerCase()).indexOf(matchCase ? q : q.toLowerCase());
  if (at < 0) return text;
  return <>{text.slice(0, at)}<mark className="sr-hit">{text.slice(at, at + q.length)}</mark>{text.slice(at + q.length)}</>;
}

/** Search in files: the side panel's Search view. Clicking a line opens the file at it. */
export function SearchPanel({ id, onOpen, focus }: { id: string; onOpen: (path: string, line: number, pin: boolean) => void; focus: number }) {
  const [q, setQ] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [regex, setRegex] = useState(false);
  const [r, setR] = useState<Results | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shut, setShut] = useState<Set<string>>(new Set());
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    box.current?.focus();
    box.current?.select();
  }, [focus]);
  // searched as you type, a moment after you stop
  useEffect(() => {
    if (!q.trim()) return void (setR(null), setError(null));
    const t = setTimeout(() => {
      setBusy(true);
      api.call('workspaces.search', { id, query: q, matchCase, regex }).then(
        (x) => (setR(x), setError(null), setShut(new Set()), setBusy(false)),
        (e) => (setError(message(e)), setR(null), setBusy(false)),
      );
    }, 300);
    return () => clearTimeout(t);
  }, [q, matchCase, regex, id]);
  const count = r?.results.reduce((n, f) => n + f.lines.length, 0) ?? 0;
  return (
    <div className="sr">
      <div className="sr-box">
        <input ref={box} className="input" placeholder="Search in files" aria-label="Search in files" value={q} onChange={(e) => setQ(e.target.value)} />
        <button type="button" className={`sr-opt${matchCase ? ' on' : ''}`} aria-pressed={matchCase} title="Match case" aria-label="Match case" onClick={() => setMatchCase((x) => !x)}><CaseSensitive size={16} aria-hidden /></button>
        <button type="button" className={`sr-opt${regex ? ' on' : ''}`} aria-pressed={regex} title="Use a regular expression" aria-label="Use a regular expression" onClick={() => setRegex((x) => !x)}><Regex size={15} aria-hidden /></button>
      </div>
      <div className="muted sr-sum" aria-live="polite">
        {busy ? 'Searching…' : error ? '' : r && !r.git ? '' : r ? (count ? `${count}${r.truncated ? '+' : ''} result${count === 1 ? '' : 's'} in ${r.results.length} file${r.results.length === 1 ? '' : 's'}${r.truncated ? ' (only the first are shown)' : ''}` : 'Nothing found.') : 'Files git tracks, and new ones it does not ignore.'}
      </div>
      {error && <div className="error sr-sum">{error}</div>}
      {r && !r.git && <div className="muted sr-sum">Searching needs git: this workspace’s folder is not a git repository yet. Set a remote under Settings (it sets git up), or run git init in it.</div>}
      {r?.results.map((f) => {
        const open = !shut.has(f.path);
        const name = f.path.split('/').pop()!;
        return (
          <div key={f.path} className="sr-file">
            <button type="button" className="ide-row sr-head" aria-expanded={open} onClick={() => setShut((s) => (open ? new Set(s).add(f.path) : new Set([...s].filter((x) => x !== f.path))))} title={f.path}>
              <span className="ide-name">{name} <span className="muted">{f.path.slice(0, -name.length - 1)}</span></span>
              <span className="pill">{f.lines.length}</span>
            </button>
            {open && f.lines.map((l) => (
              <button key={l.line} type="button" className="ide-row sr-line" onClick={() => onOpen(f.path, l.line, false)} onDoubleClick={() => onOpen(f.path, l.line, true)} title={`${f.path}, line ${l.line}`}>
                <span className="muted sr-n">{l.line}</span>
                <span className="ide-name mono">{hit(l.text.trim(), q, matchCase, regex)}</span>
              </button>
            ))}
          </div>
        );
      })}
    </div>
  );
}
