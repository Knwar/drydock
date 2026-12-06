// A workspace's files, as in an editor: the folder as a tree (folders opened
// as they are needed and remembered, what git ignores dimmed, what changed
// marked with git's letter; moved through with the keyboard) and a file,
// coloured by its language, with line numbers, a line marked, and its changes
// against the last commit; Code puts them together. Read-only: changes to a
// workspace's files are made by agents and go through review.
import type { FileContent, FileEntry } from '@drydock/sdk';
import { ChevronDown, ChevronRight, File, FileCode, FileImage, FileJson, FileText, Folder, FolderOpen } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import css from 'highlight.js/lib/languages/css';
import dart from 'highlight.js/lib/languages/dart';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import go from 'highlight.js/lib/languages/go';
import gradle from 'highlight.js/lib/languages/gradle';
import ini from 'highlight.js/lib/languages/ini';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import kotlin from 'highlight.js/lib/languages/kotlin';
import markdown from 'highlight.js/lib/languages/markdown';
import python from 'highlight.js/lib/languages/python';
import rust from 'highlight.js/lib/languages/rust';
import sql from 'highlight.js/lib/languages/sql';
import swift from 'highlight.js/lib/languages/swift';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';
import { api, message } from '../lib/api';
import { foldersAbove, treeKey, type Row } from '../lib/code';
import { DiffText } from '../components/DiffText';

for (const [name, lang] of Object.entries({ bash, css, dart, dockerfile, go, gradle, ini, java, javascript, json, kotlin, markdown, python, rust, sql, swift, typescript, xml, yaml })) hljs.registerLanguage(name, lang);

const BY_EXT: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  json: 'json', md: 'markdown', css: 'css', scss: 'css', html: 'xml', xml: 'xml', svg: 'xml', plist: 'xml', py: 'python', dart: 'dart',
  yaml: 'yaml', yml: 'yaml', sh: 'bash', zsh: 'bash', swift: 'swift', kt: 'kotlin', kts: 'kotlin', java: 'java', go: 'go', rs: 'rust',
  sql: 'sql', toml: 'ini', ini: 'ini', properties: 'properties', gradle: 'gradle',
};
const languageOf = (path: string) => {
  const name = path.split('/').pop()!.toLowerCase();
  if (name === 'dockerfile') return 'dockerfile';
  return BY_EXT[name.split('.').pop() ?? ''];
};

const IMAGE = /\.(png|jpe?g|gif|webp|ico|bmp)$/i;
function Icon({ e, open }: { e: FileEntry; open: boolean }) {
  if (e.dir) return open ? <FolderOpen size={15} /> : <Folder size={15} />;
  if (IMAGE.test(e.name)) return <FileImage size={15} />;
  if (/\.json$/i.test(e.name)) return <FileJson size={15} />;
  if (/\.(md|txt)$/i.test(e.name)) return <FileText size={15} />;
  return languageOf(e.name) ? <FileCode size={15} /> : <File size={15} />;
}

const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);


/** git's letter on a file, coloured as editors do. */
export const LETTER_CLASS: Record<string, string> = { M: 'a', R: 'a', C: 'a', A: 'g', U: 'g', D: 'r', '!': 'r' };
const LETTER_NAME: Record<string, string> = { M: 'changed', R: 'renamed', C: 'copied', A: 'added', U: 'new, not tracked', D: 'deleted', '!': 'in conflict' };
export const letterName = (l: string) => LETTER_NAME[l] ?? l;

const store = {
  get<T>(key: string, fallback: T): T {
    try {
      const v = localStorage.getItem(key);
      return v ? (JSON.parse(v) as T) : fallback;
    } catch {
      return fallback;
    }
  },
  set(key: string, v: unknown) {
    try {
      localStorage.setItem(key, JSON.stringify(v));
    } catch {}
  },
};
export { store as localStore };

/**
 * The folder as a tree. One click on a file opens it in preview (onPick, pin
 * false), a double click keeps it. Keyboard: up and down, right and left to
 * open and close folders (or go to the parent), Enter or Space to open, a letter
 * to jump to a name. The folders left open are remembered per workspace.
 */
export function FilesTree({ id, file, onPick, marks, reveal, collapse, refresh }: { id: string; file?: string; onPick: (path: string, pin: boolean) => void; marks: { files: Map<string, string>; dirs: Set<string> }; reveal?: { path: string; n: number }; collapse?: number; refresh?: number }) {
  const KEY = `drydock.code.${id}.open`;
  const [dirs, setDirs] = useState<Record<string, FileEntry[]>>({});
  const [open, setOpen] = useState<Set<string>>(() => new Set(['', ...store.get<string[]>(KEY, [])]));
  const [focus, setFocus] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const loading = useRef(new Set<string>());

  const load = (path: string) => {
    if (loading.current.has(path)) return;
    loading.current.add(path);
    api.call('workspaces.files', { id, path }).then(
      (r) => (loading.current.delete(path), setDirs((d) => ({ ...d, [path]: r.entries }))),
      (e) => {
        loading.current.delete(path);
        // a folder remembered open that is not there any more is forgotten
        if (path) setOpen((o) => new Set([...o].filter((x) => x !== path)));
        else setError(message(e));
      },
    );
  };
  useEffect(() => {
    for (const p of open) load(p);
  }, [id]);
  // what is listed again when the folder changes (git's status moved)
  useEffect(() => {
    if (refresh) for (const p of Object.keys(dirs)) if (open.has(p)) load(p);
  }, [refresh]);
  useEffect(() => store.set(KEY, [...open].filter(Boolean)), [open]);
  useEffect(() => {
    if (collapse) setOpen(new Set(['']));
  }, [collapse]);

  const expand = (paths: string[]) => {
    setOpen((o) => new Set([...o, ...paths]));
    for (const p of paths) if (!dirs[p]) load(p);
  };
  // the open file's folders open with it, and it is shown
  useEffect(() => {
    if (file) expand(foldersAbove(file));
  }, [file]);
  // a folder asked for (from a file's path above it): opened, shown and focused
  const revealed = useRef<string | null>(null);
  useEffect(() => {
    if (!reveal) return;
    revealed.current = reveal.path;
    expand([...foldersAbove(reveal.path), reveal.path]);
  }, [reveal?.n]);

  const rows: (Row & { e: FileEntry })[] = [];
  const walk = (path: string, depth: number) => {
    for (const e of dirs[path] ?? []) {
      rows.push({ path: e.path, name: e.name, dir: e.dir, open: open.has(e.path), depth, e });
      if (e.dir && open.has(e.path)) walk(e.path, depth + 1);
    }
  };
  walk('', 0);
  const at = (path: string) => rows.findIndex((r) => r.path === path);
  const rowEl = (i: number) => box.current?.querySelectorAll<HTMLElement>('[role="treeitem"]')[i];

  // once its rows are there: the revealed folder focused, the open file scrolled to
  useEffect(() => {
    if (revealed.current) {
      const i = at(revealed.current);
      if (i >= 0) {
        revealed.current = null;
        setFocus(i);
        setTimeout(() => (rowEl(i)?.focus(), rowEl(i)?.scrollIntoView({ block: 'nearest' })));
      }
    } else if (file) rowEl(at(file))?.scrollIntoView({ block: 'nearest' });
  }, [rows.length, file, reveal?.n]);

  const toggle = (path: string) => (open.has(path) ? setOpen((o) => new Set([...o].filter((x) => x !== path))) : expand([path]));
  const onKey = (ev: KeyboardEvent, i: number) => {
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
    const m = treeKey(rows, i, ev.key);
    if (!m) return;
    ev.preventDefault();
    if ('focus' in m) (setFocus(m.focus), rowEl(m.focus)?.focus());
    else if ('expand' in m) expand([m.expand]);
    else if ('collapse' in m) toggle(m.collapse);
    else onPick(m.pick, true);
  };
  const tab = Math.min(focus, Math.max(rows.length - 1, 0));

  return (
    <div className="fx-tree" role="tree" aria-label="Files" ref={box}>
      {error && <div className="error" style={{ padding: 8 }}>{error}</div>}
      {rows.map((r, i) => {
        const mark = r.dir ? (marks.dirs.has(r.path) ? '•' : null) : (marks.files.get(r.path) ?? null);
        return (
          <div
            key={r.path}
            role="treeitem"
            aria-level={r.depth + 1}
            aria-expanded={r.dir ? r.open : undefined}
            aria-selected={r.path === file}
            tabIndex={i === tab ? 0 : -1}
            className={`fx-row${r.path === file ? ' on' : ''}${r.e.ignored ? ' ignored' : ''}`}
            style={{ paddingLeft: 8 + r.depth * 14 }}
            title={r.path}
            onFocus={() => setFocus(i)}
            onClick={() => (r.dir ? toggle(r.path) : onPick(r.path, false))}
            onDoubleClick={() => !r.dir && onPick(r.path, true)}
            onKeyDown={(ev) => onKey(ev, i)}
          >
            <span className="fx-caret">{r.dir ? r.open ? <ChevronDown size={14} /> : <ChevronRight size={14} /> : null}</span>
            <span className="fx-icon"><Icon e={r.e} open={r.open} /></span>
            <span className={`fx-name${mark && !r.dir ? ` fx-${LETTER_CLASS[mark] ?? 'a'}` : ''}`}>{r.name}</span>
            {mark && <span className={`fx-git fx-${r.dir ? 'a' : (LETTER_CLASS[mark] ?? 'a')}`} title={r.dir ? 'Holds changes' : letterName(mark)}>{mark}</span>}
          </div>
        );
      })}
    </div>
  );
}

/**
 * A file: its path above it (each folder opens in the tree), coloured, with
 * line numbers, `line` marked and scrolled to. When it differs from the last
 * commit (`mark`, git's letter), its changes are a click away.
 */
export function FileView({ id, path, line, mark, onFolder }: { id: string; path: string; line?: number | null; mark?: string | null; onFolder?: (path: string) => void }) {
  const [f, setF] = useState<FileContent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<'file' | 'changes'>(mark === 'D' ? 'changes' : 'file');
  const [diff, setDiff] = useState<string | null>(null);
  const markEl = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (mark === 'D') return;
    api.call('workspaces.readFile', { id, path }).then(setF, (e) => setError(message(e)));
  }, [id, path]);
  // learnt after it opened that the file is deleted: only its changes can be shown
  useEffect(() => {
    if (mark === 'D') (setView('changes'), setError(null));
  }, [mark]);
  useEffect(() => {
    if (view !== 'changes' || !mark) return;
    setDiff(null);
    api.call('workspaces.gitDiff', { id, path, mode: mark === 'U' ? 'untracked' : 'head' }).then((d) => setDiff(d.diff), (e) => setError(message(e)));
  }, [view, mark, id, path]);
  useEffect(() => {
    if (line && f && view === 'file') markEl.current?.scrollIntoView({ block: 'center' });
  }, [line, f, view]);
  const html = useMemo(() => {
    if (f?.text == null) return null;
    const lang = languageOf(path);
    // colouring a very large file would freeze the page
    if (!lang || f.text.length > 300_000) return null;
    try {
      return hljs.highlight(f.text, { language: lang, ignoreIllegals: true }).value;
    } catch {
      return null;
    }
  }, [f, path]);
  const lines = f?.text != null ? f.text.split('\n').length - (f.text.endsWith('\n') ? 1 : 0) : 0;
  const parts = path.split('/');
  return (
    <>
      <header className="fx-head">
        <nav className="fx-path" aria-label="Where the file is">
          {parts.map((p, i) =>
            i < parts.length - 1 && onFolder ? (
              <span key={i}><button type="button" className="fx-crumb" onClick={() => onFolder(parts.slice(0, i + 1).join('/'))} title={`Show ${parts.slice(0, i + 1).join('/')} in the files`}>{p}</button> › </span>
            ) : (
              <span key={i}>{p}{i < parts.length - 1 ? ' › ' : ''}</span>
            ),
          )}
        </nav>
        <span className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
          {mark && (
            <span className="fx-switch" role="group" aria-label="Show">
              <button type="button" aria-pressed={view === 'file'} disabled={mark === 'D'} onClick={() => setView('file')}>File</button>
              <button type="button" aria-pressed={view === 'changes'} onClick={() => setView('changes')} title={mark === 'U' ? 'A new file: all of it is added' : 'What changed since the last commit'}>Changes</button>
            </span>
          )}
          {f && <span className="muted">{lines ? `${lines} lines · ` : ''}{size(f.size)}</span>}
        </span>
      </header>
      {error && <div className="error fx-empty">{error}</div>}
      {view === 'changes' ? (
        <div className="fx-diff">
          {diff == null ? <div className="muted">Loading…</div> : diff.trim() ? <DiffText diff={diff} /> : <div className="muted">No changes since the last commit.</div>}
        </div>
      ) : (
        <>
          {f && f.text == null && <div className="muted fx-empty">{f.tooBig ? `This file is too big to show (${size(f.size)}).` : 'This is a binary file.'}</div>}
          {f?.text != null && (
            <div className="fx-code">
              <div className="fx-lines">
                {line && line <= Math.max(lines, 1) ? <div ref={markEl} className="fx-mark" style={{ top: `calc(10px + ${line - 1} * 1.6em)` }} aria-hidden /> : null}
                <pre className="fx-gutter" aria-hidden>{Array.from({ length: Math.max(lines, 1) }, (_, i) => i + 1).join('\n')}</pre>
                {html != null ? <pre className="fx-src hljs" dangerouslySetInnerHTML={{ __html: html }} /> : <pre className="fx-src">{f.text}</pre>}
              </div>
            </div>
          )}
        </>
      )}
    </>
  );
}
