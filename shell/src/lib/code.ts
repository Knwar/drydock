// Code's logic, kept apart from what draws it: going to a file by a few of its
// letters, the open tabs (with the one in preview), the address of what is
// open, moving through the file tree with the keyboard, the letters git puts
// on files, and what happens next to a change.
import type { RepoStatus } from '@drydock/sdk';

// ── going to a file ──

export interface Found {
  path: string;
  score: number;
  /** where the letters typed matched, to show them */
  hits: number[];
}

const BOUNDARY = '/._- ';

/** How well `q` (lower case, no spaces) matches `path` from `from` on, its letters in order; null when it does not. */
function match(q: string, path: string, from: number): Found | null {
  const lower = path.toLowerCase();
  const name = path.lastIndexOf('/') + 1;
  let qi = 0;
  let score = 0;
  let prev = -2;
  const hits: number[] = [];
  for (let i = from; i < path.length && qi < q.length; i++) {
    if (lower[i] !== q[qi]) continue;
    let b = 1;
    if (i === prev + 1) b += 5;
    if (i === 0 || BOUNDARY.includes(path[i - 1]) || (path[i] !== lower[i] && path[i - 1] === lower[i - 1])) b += 4;
    if (i >= name) b += 2;
    score += b;
    hits.push(i);
    prev = i;
    qi++;
  }
  return qi === q.length ? { path, score, hits } : null;
}

/**
 * The files that match what was typed, best first: letters in order, more for
 * letters together, at the start of a word, and in the file's own name; the
 * files opened lately first when nothing is typed, and a little ahead after.
 */
export function fuzzy(query: string, files: string[], recent: string[] = [], limit = 50): Found[] {
  const q = query.toLowerCase().replace(/\s+/g, '');
  const rank = new Map(recent.map((p, i) => [p, i]));
  if (!q) {
    const have = new Set(files);
    const first = recent.filter((p) => have.has(p));
    const rest = files.filter((p) => !rank.has(p));
    return [...first, ...rest].slice(0, limit).map((path) => ({ path, score: 0, hits: [] }));
  }
  const out: Found[] = [];
  for (const path of files) {
    // the whole path, and the file's name alone (the better of the two)
    const whole = match(q, path, 0);
    if (!whole) continue;
    const name = match(q, path, path.lastIndexOf('/') + 1);
    const best = name && name.score + 10 > whole.score ? { ...name, score: name.score + 10 } : whole;
    best.score -= path.length * 0.01;
    if (rank.has(path)) best.score += 3 - rank.get(path)! * 0.1;
    out.push(best);
  }
  return out.sort((a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path)).slice(0, limit);
}

// ── what is open, and its address ──

/**
 * What is open, as its address says (#/workspaces/<id>/code/<key>): a change
 * (c:<id>), a file (f:<path>, or f:<path>:<line>), a diff in your folder
 * (d:<staged|unstaged|untracked>:<path>), a commit (k:<sha>), a package's panel
 * (p:<package>.<id>), the branches, the history, your folder.
 */
export type Opened =
  | { kind: 'change'; id: string }
  | { kind: 'file'; path: string; line: number | null }
  | { kind: 'diff'; mode: 'staged' | 'unstaged' | 'untracked'; path: string }
  | { kind: 'commit'; sha: string }
  | { kind: 'page'; ref: string }
  | { kind: 'branches' | 'history' | 'folder' };

export function parseKey(key: string | undefined): Opened | null {
  if (!key) return null;
  if (key.startsWith('f:')) {
    const m = /^(.+):(\d+)$/.exec(key.slice(2));
    return m ? { kind: 'file', path: m[1], line: Number(m[2]) } : { kind: 'file', path: key.slice(2), line: null };
  }
  if (key.startsWith('c:')) return { kind: 'change', id: key.slice(2) };
  if (key.startsWith('p:')) return { kind: 'page', ref: key.slice(2) };
  if (key.startsWith('k:') && /^[0-9a-f]{4,64}$/.test(key.slice(2))) return { kind: 'commit', sha: key.slice(2) };
  const d = /^d:(staged|unstaged|untracked):(.+)$/.exec(key);
  if (d) return { kind: 'diff', mode: d[1] as 'staged' | 'unstaged' | 'untracked', path: d[2] };
  return key === 'branches' || key === 'history' || key === 'folder' ? { kind: key } : null;
}

export function keyOf(o: Opened): string {
  if (o.kind === 'file') return `f:${o.path}${o.line ? `:${o.line}` : ''}`;
  if (o.kind === 'change') return `c:${o.id}`;
  if (o.kind === 'page') return `p:${o.ref}`;
  if (o.kind === 'commit') return `k:${o.sha}`;
  if (o.kind === 'diff') return `d:${o.mode}:${o.path}`;
  return o.kind;
}

/** A tab is a file whatever line it was opened at. */
export const tabKey = (key: string) => {
  const o = parseKey(key);
  return o?.kind === 'file' ? keyOf({ ...o, line: null }) : key;
};

// ── the tabs ──

export interface Tabs {
  tabs: string[];
  /** the tab in preview (shown in italics): the next file opened with one click takes its place */
  preview: string | null;
}

export type TabsAction = { type: 'open'; key: string; pin?: boolean } | { type: 'pin'; key: string } | { type: 'close'; key: string } | { type: 'set'; tabs: Tabs };

export function tabsReducer(s: Tabs, a: TabsAction): Tabs {
  if (a.type === 'set') return a.tabs;
  const key = tabKey(a.key);
  if (a.type === 'close') return { tabs: s.tabs.filter((t) => t !== key), preview: s.preview === key ? null : s.preview };
  if (a.type === 'pin') return s.preview === key ? { ...s, preview: null } : s;
  if (s.tabs.includes(key)) return a.pin && s.preview === key ? { ...s, preview: null } : s;
  if (!a.pin && s.preview && s.tabs.includes(s.preview)) return { tabs: s.tabs.map((t) => (t === s.preview ? key : t)), preview: key };
  return { tabs: [...s.tabs, key], preview: a.pin ? s.preview : key };
}

/** What to show when a tab closes: the one after it, else the one before, else nothing. */
export function nextAfterClose(tabs: string[], key: string): string | null {
  const i = tabs.indexOf(tabKey(key));
  const rest = tabs.filter((t) => t !== tabKey(key));
  return rest[Math.min(Math.max(i, 0), rest.length - 1)] ?? null;
}

// ── the file tree, by keyboard ──

export interface Row {
  path: string;
  name: string;
  dir: boolean;
  open: boolean;
  depth: number;
}

export type TreeMove = { focus: number } | { expand: string } | { collapse: string } | { pick: string } | null;

/** What a key does in the tree at row `i`: move, open or close a folder, go to its parent, open a file, or jump to a name. */
export function treeKey(rows: Row[], i: number, key: string): TreeMove {
  const r = rows[i];
  if (!r) return rows.length ? { focus: 0 } : null;
  switch (key) {
    case 'ArrowDown':
      return i + 1 < rows.length ? { focus: i + 1 } : null;
    case 'ArrowUp':
      return i > 0 ? { focus: i - 1 } : null;
    case 'Home':
      return { focus: 0 };
    case 'End':
      return { focus: rows.length - 1 };
    case 'ArrowRight':
      if (!r.dir) return null;
      if (!r.open) return { expand: r.path };
      return rows[i + 1]?.depth > r.depth ? { focus: i + 1 } : null;
    case 'ArrowLeft': {
      if (r.dir && r.open) return { collapse: r.path };
      for (let j = i - 1; j >= 0; j--) if (rows[j].depth < r.depth) return { focus: j };
      return null;
    }
    case 'Enter':
    case ' ':
      return r.dir ? (r.open ? { collapse: r.path } : { expand: r.path }) : { pick: r.path };
  }
  // type a letter: the next row whose name starts with it
  if (key.length === 1 && key !== ' ') {
    const k = key.toLowerCase();
    for (let n = 1; n <= rows.length; n++) {
      const j = (i + n) % rows.length;
      if (rows[j].name.toLowerCase().startsWith(k)) return { focus: j };
    }
  }
  return null;
}

/** The folders above a path, top first: a/b/c.ts → a, a/b. */
export const foldersAbove = (path: string) => {
  const parts = path.split('/').slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
};

// ── git's letters on files ──

/** Each changed file's letter (U untracked, A added, M changed, D deleted, R renamed, ! conflicted), and the folders that hold changes. */
export function decorations(st: RepoStatus | undefined): { files: Map<string, string>; dirs: Set<string> } {
  const files = new Map<string, string>();
  if (st) {
    for (const f of st.staged) files.set(f.path, f.status);
    // a file added and then changed again stays "added"
    for (const f of st.changes) if (files.get(f.path) !== 'A') files.set(f.path, f.status);
    for (const f of st.untracked) files.set(f.path, 'U');
    for (const f of st.conflicted) files.set(f.path, '!');
  }
  const dirs = new Set<string>();
  for (const p of files.keys()) for (const d of foldersAbove(p)) dirs.add(d);
  return { files, dirs };
}

/** How many things wait in Source control: files changed in your folder, and agents' changes waiting for you. */
export const pending = (st: RepoStatus | undefined, waiting: number) => (st ? st.staged.length + st.changes.length + st.untracked.length + st.conflicted.length : 0) + waiting;

// ── a change: what happens next ──

export interface ChangeState {
  status: string;
  version: number;
  pr: boolean;
  worker: string | null;
  /** a run works on it now */
  live: boolean;
  target: string;
}

/** One sentence: what happens next to a change, and whether anything is yours to do. */
export function nextStep(c: ChangeState): string {
  const who = c.worker ?? 'Its agent';
  const v = `v${c.version}`;
  switch (c.status) {
    case 'open':
      if (c.pr) return `Your pull request into ${c.target}: nothing to decide until it has a version.`;
      return c.live
        ? `${who} is still working on it; nothing for you to do. You will be asked to review it when it submits.`
        : `${who} is not working on it right now and has submitted nothing yet; nothing for you to do. You will be asked to review it when it submits.`;
    case 'checking':
      return `The workspace’s checks are running on ${v}; it comes to you when they pass.`;
    case 'in_review':
      return `The reviewer agent is reading ${v}; it comes to you when the reviewer approves it.`;
    case 'changes_requested':
      return c.pr ? `Changes were asked for on ${v}: new commits on the branch make the next version.` : `Changes were asked for on ${v}; ${who} is making them. Nothing for you to do until it submits again.`;
    case 'ready':
      return `Waiting for your decision: approve ${v} to land it on ${c.target}, request changes, or turn it down.`;
    case 'applied':
      return `Landed on ${c.target}. It can be undone.`;
    case 'rejected':
      return 'Turned down: nothing of it landed.';
    case 'reverted':
      return `Undone: a commit on ${c.target} took it back out.`;
  }
  return '';
}
