// A workspace's files, as in an editor: the folder as a tree (folders opened
// as they are needed, what git ignores dimmed) and the chosen file beside it,
// coloured by its language, with line numbers. Read-only: changes to a
// workspace's files are made by agents and go through review.
import type { FileContent, FileEntry } from '@drydock/sdk';
import { ChevronDown, ChevronRight, File, FileCode, FileImage, FileJson, FileText, Folder, FolderOpen } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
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
import { go as navigate } from '../lib/router';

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

export function WorkspaceFiles({ id, file }: { id: string; file?: string }) {
  const [dirs, setDirs] = useState<Record<string, FileEntry[]>>({});
  const [open, setOpen] = useState<Set<string>>(() => new Set(['']));
  const [error, setError] = useState<string | null>(null);

  const load = (path: string) =>
    api.call('workspaces.files', { id, path }).then(
      (r) => setDirs((d) => ({ ...d, [path]: r.entries })),
      (e) => setError(message(e)),
    );
  useEffect(() => {
    void load('');
  }, [id]);
  // the open file's folders open with it
  useEffect(() => {
    if (!file) return;
    const parts = file.split('/').slice(0, -1);
    const above = parts.map((_, i) => parts.slice(0, i + 1).join('/'));
    setOpen((o) => new Set([...o, ...above]));
    for (const p of above) if (!dirs[p]) void load(p);
  }, [file]);

  const toggle = (e: FileEntry) => {
    if (!e.dir) return navigate('workspaces', id, 'files', e.path);
    setOpen((o) => {
      const n = new Set(o);
      if (n.has(e.path)) n.delete(e.path);
      else {
        n.add(e.path);
        if (!dirs[e.path]) void load(e.path);
      }
      return n;
    });
  };

  const rows = (path: string, depth: number): ReactNode[] =>
    (dirs[path] ?? []).flatMap((e) => [
      <button key={e.path} type="button" className={`fx-row${e.path === file ? ' on' : ''}${e.ignored ? ' ignored' : ''}`} style={{ paddingLeft: 8 + depth * 14 }} onClick={() => toggle(e)} title={e.path} aria-expanded={e.dir ? open.has(e.path) : undefined}>
        <span className="fx-caret">{e.dir ? open.has(e.path) ? <ChevronDown size={14} /> : <ChevronRight size={14} /> : null}</span>
        <span className="fx-icon"><Icon e={e} open={open.has(e.path)} /></span>
        <span className="fx-name">{e.name}</span>
      </button>,
      ...(e.dir && open.has(e.path) ? rows(e.path, depth + 1) : []),
    ]);

  return (
    <div className="fx">
      <nav className="fx-tree" aria-label="Files">
        {error && <div className="error" style={{ padding: 8 }}>{error}</div>}
        {rows('', 0)}
      </nav>
      <section className="fx-view" aria-label={file ?? 'No file open'}>
        {file ? <FileView key={file} id={id} path={file} /> : <div className="muted fx-empty">Choose a file to see it. Files are read-only here: agents change them, and you review what they change.</div>}
      </section>
    </div>
  );
}

function FileView({ id, path }: { id: string; path: string }) {
  const [f, setF] = useState<FileContent | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.call('workspaces.readFile', { id, path }).then(setF, (e) => setError(message(e)));
  }, [id, path]);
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
  return (
    <>
      <header className="fx-head">
        <span className="fx-path">{path.split('/').join(' › ')}</span>
        {f && <span className="muted">{lines ? `${lines} lines · ` : ''}{size(f.size)}</span>}
      </header>
      {error && <div className="error fx-empty">{error}</div>}
      {f && f.text == null && <div className="muted fx-empty">{f.tooBig ? `This file is too big to show (${size(f.size)}).` : 'This is a binary file.'}</div>}
      {f?.text != null && (
        <div className="fx-code">
          <pre className="fx-gutter" aria-hidden>{Array.from({ length: Math.max(lines, 1) }, (_, i) => i + 1).join('\n')}</pre>
          {html != null ? <pre className="fx-src hljs" dangerouslySetInnerHTML={{ __html: html }} /> : <pre className="fx-src">{f.text}</pre>}
        </div>
      )}
    </>
  );
}
