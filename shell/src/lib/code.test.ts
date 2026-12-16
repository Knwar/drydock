import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { RepoStatus } from '@drydock/sdk';
import { decorations, foldersAbove, fuzzy, keyOf, nextAfterClose, nextStep, parseKey, pending, tabKey, tabsReducer, treeKey, type Row, type Tabs } from './code';

const FILES = ['README.md', 'shell/src/views/WorkspaceCode.tsx', 'shell/src/views/WorkspaceFiles.tsx', 'host/src/workspaces.ts', 'shell/src/lib/code.ts', 'docs/git-plan.md'];

describe('going to a file', () => {
  it('matches letters in order, best first, and nothing that lacks them', () => {
    assert.deepEqual(fuzzy('wscode', FILES).map((f) => f.path), ['shell/src/views/WorkspaceCode.tsx']);
    assert.deepEqual(fuzzy('zzz', FILES), []);
    // the file's own name beats letters spread over the path
    assert.equal(fuzzy('code', FILES)[0].path, 'shell/src/lib/code.ts');
    assert.equal(fuzzy('workspaces', FILES)[0].path, 'host/src/workspaces.ts');
  });

  it('ignores case and spaces, and says where it matched', () => {
    const [f] = fuzzy('READ me', FILES);
    assert.equal(f.path, 'README.md');
    assert.deepEqual(f.hits, [0, 1, 2, 3, 4, 5]);
  });

  it('puts the files opened lately first with nothing typed, and a little ahead after', () => {
    assert.deepEqual(fuzzy('', FILES, ['docs/git-plan.md', 'gone.ts'], 3).map((f) => f.path), ['docs/git-plan.md', 'README.md', 'shell/src/views/WorkspaceCode.tsx']);
    const two = ['a/files.ts', 'b/files.ts'];
    assert.equal(fuzzy('files', two)[0].path, 'a/files.ts');
    assert.equal(fuzzy('files', two, ['b/files.ts'])[0].path, 'b/files.ts');
  });
});

describe('the address of what is open', () => {
  it('reads every kind, with a line for a file, and writes it back', () => {
    for (const key of ['c:x1', 'f:src/a.ts', 'f:src/a.ts:42', 'd:staged:src/a.ts', 'd:untracked:a b.txt', 'k:abc1234', 'p:git.prs', 'branches', 'history', 'folder']) assert.equal(keyOf(parseKey(key)!), key);
    assert.deepEqual(parseKey('f:src/a.ts:42'), { kind: 'file', path: 'src/a.ts', line: 42 });
    assert.deepEqual(parseKey('f:src/a.ts'), { kind: 'file', path: 'src/a.ts', line: null });
    // the addresses other pages already link to keep working
    assert.deepEqual(parseKey('c:01JX'), { kind: 'change', id: '01JX' });
    assert.equal(parseKey('nonsense'), null);
    assert.equal(parseKey('k:not-a-sha'), null);
    assert.equal(parseKey(undefined), null);
  });

  it('is one tab for a file at any line', () => {
    assert.equal(tabKey('f:src/a.ts:42'), 'f:src/a.ts');
    assert.equal(tabKey('c:x'), 'c:x');
  });
});

describe('the tabs', () => {
  const empty: Tabs = { tabs: [], preview: null };
  const open = (s: Tabs, key: string, pin = false) => tabsReducer(s, { type: 'open', key, pin });

  it('a single click opens a preview, which the next single click replaces in place', () => {
    let s = open(empty, 'c:1', true);
    s = open(s, 'f:a.ts');
    assert.deepEqual(s, { tabs: ['c:1', 'f:a.ts'], preview: 'f:a.ts' });
    s = open(s, 'f:b.ts:3');
    assert.deepEqual(s, { tabs: ['c:1', 'f:b.ts'], preview: 'f:b.ts' });
  });

  it('a double click (or opening it kept) keeps the preview; then the next file opens beside it', () => {
    let s = open(empty, 'f:a.ts');
    s = tabsReducer(s, { type: 'pin', key: 'f:a.ts' });
    assert.deepEqual(s, { tabs: ['f:a.ts'], preview: null });
    s = open(s, 'f:b.ts');
    s = open(s, 'f:b.ts', true);
    assert.deepEqual(s, { tabs: ['f:a.ts', 'f:b.ts'], preview: null });
  });

  it('opening a tab already open changes nothing; a kept tab opened beside a preview leaves it a preview', () => {
    let s = open(empty, 'f:a.ts', true);
    s = open(s, 'f:b.ts');
    assert.equal(open(s, 'f:a.ts'), s);
    s = open(s, 'c:9', true);
    assert.deepEqual(s, { tabs: ['f:a.ts', 'f:b.ts', 'c:9'], preview: 'f:b.ts' });
  });

  it('closing shows the next tab, else the one before', () => {
    let s = open(open(open(empty, 'a', true), 'b', true), 'c', true);
    assert.equal(nextAfterClose(s.tabs, 'b'), 'c');
    assert.equal(nextAfterClose(s.tabs, 'c'), 'b');
    s = tabsReducer(s, { type: 'close', key: 'b' });
    assert.deepEqual(s.tabs, ['a', 'c']);
    assert.equal(nextAfterClose(['a'], 'a'), null);
    // closing the preview leaves none
    assert.deepEqual(tabsReducer(open(empty, 'f:x'), { type: 'close', key: 'f:x' }), { tabs: [], preview: null });
  });
});

describe('the file tree, by keyboard', () => {
  const rows: Row[] = [
    { path: 'src', name: 'src', dir: true, open: true, depth: 0 },
    { path: 'src/app.ts', name: 'app.ts', dir: false, open: false, depth: 1 },
    { path: 'src/lib', name: 'lib', dir: true, open: false, depth: 1 },
    { path: 'README.md', name: 'README.md', dir: false, open: false, depth: 0 },
  ];

  it('moves up and down, to the first and last', () => {
    assert.deepEqual(treeKey(rows, 0, 'ArrowDown'), { focus: 1 });
    assert.deepEqual(treeKey(rows, 3, 'ArrowDown'), null);
    assert.deepEqual(treeKey(rows, 1, 'ArrowUp'), { focus: 0 });
    assert.deepEqual(treeKey(rows, 2, 'Home'), { focus: 0 });
    assert.deepEqual(treeKey(rows, 0, 'End'), { focus: 3 });
  });

  it('right opens a folder, then goes into it; left closes it, or goes to the parent', () => {
    assert.deepEqual(treeKey(rows, 2, 'ArrowRight'), { expand: 'src/lib' });
    assert.deepEqual(treeKey(rows, 0, 'ArrowRight'), { focus: 1 });
    assert.deepEqual(treeKey(rows, 1, 'ArrowRight'), null);
    assert.deepEqual(treeKey(rows, 0, 'ArrowLeft'), { collapse: 'src' });
    assert.deepEqual(treeKey(rows, 1, 'ArrowLeft'), { focus: 0 });
    assert.deepEqual(treeKey(rows, 2, 'ArrowLeft'), { focus: 0 });
    assert.deepEqual(treeKey(rows, 3, 'ArrowLeft'), null);
  });

  it('enter and space open a file, or open and close a folder; a letter jumps to the next name with it', () => {
    assert.deepEqual(treeKey(rows, 1, 'Enter'), { pick: 'src/app.ts' });
    assert.deepEqual(treeKey(rows, 1, ' '), { pick: 'src/app.ts' });
    assert.deepEqual(treeKey(rows, 2, 'Enter'), { expand: 'src/lib' });
    assert.deepEqual(treeKey(rows, 0, ' '), { collapse: 'src' });
    assert.deepEqual(treeKey(rows, 0, 'r'), { focus: 3 });
    assert.deepEqual(treeKey(rows, 3, 's'), { focus: 0 });
    assert.deepEqual(treeKey(rows, 0, 'z'), null);
  });

  it('names the folders above a file', () => {
    assert.deepEqual(foldersAbove('a/b/c.ts'), ['a', 'a/b']);
    assert.deepEqual(foldersAbove('c.ts'), []);
  });
});

describe('git’s letters on files', () => {
  const st: RepoStatus = {
    git: true, branch: 'main', head: 'abc', upstream: null, ahead: 0, behind: 0, remote: false, busy: null, branches: ['main'], remoteBranches: [], main: 'main', pushed: false, stashes: 0, truncated: false,
    staged: [{ path: 'src/new.ts', status: 'A' }, { path: 'src/a.ts', status: 'M' }],
    changes: [{ path: 'src/new.ts', status: 'M' }, { path: 'src/lib/b.ts', status: 'D' }],
    untracked: [{ path: 'notes.txt', status: 'U' }],
    conflicted: [{ path: 'x/y.ts', status: '!' }],
  };

  it('marks each file, an added file staying added, and every folder above a change', () => {
    const d = decorations(st);
    assert.deepEqual(Object.fromEntries(d.files), { 'src/new.ts': 'A', 'src/a.ts': 'M', 'src/lib/b.ts': 'D', 'notes.txt': 'U', 'x/y.ts': '!' });
    assert.deepEqual([...d.dirs].sort(), ['src', 'src/lib', 'x']);
    assert.equal(decorations(undefined).files.size, 0);
  });

  it('counts what waits in Source control', () => {
    assert.equal(pending(st, 2), 8);
    assert.equal(pending(undefined, 1), 1);
  });
});

describe('what happens next to a change', () => {
  const c = { status: 'open', version: 0, pr: false, worker: 'Architect', live: true, target: 'main' };
  it('says whether anything is yours to do, for each status', () => {
    assert.equal(nextStep(c), 'Architect is still working on it; nothing for you to do. You will be asked to review it when it submits.');
    assert.match(nextStep({ ...c, live: false }), /^Architect is not working on it right now/);
    assert.match(nextStep({ ...c, status: 'checking', version: 2 }), /checks are running on v2/);
    assert.match(nextStep({ ...c, status: 'in_review', version: 1 }), /reviewer agent is reading v1/);
    assert.match(nextStep({ ...c, status: 'changes_requested', version: 1 }), /Architect is making them/);
    assert.equal(nextStep({ ...c, status: 'ready', version: 3 }), 'Waiting for your decision: approve v3 to land it on main, request changes, or turn it down.');
    assert.match(nextStep({ ...c, status: 'applied', version: 3 }), /^Landed on main/);
    assert.match(nextStep({ ...c, worker: null }), /^Its agent is still working/);
  });
});
