// A note: its name (the file's name: editing it renames the file and the
// links to it), its Markdown body in the editor, saved as you type (only when
// the file has not changed underneath), its tags, and the notes that link here.
import { RpcFault, type Entity } from '@drydock/sdk';
import { EditorContent, useEditor } from '@tiptap/react';
import { useEffect, useRef, useState } from 'react';
import { extensions } from '../editor/extensions';
import { api, message, onChange, useQuery } from '../lib/api';
import { baseName, folderOf, follow, join } from '../lib/notes';
import { go, href } from '../lib/router';

const SAVE_AFTER_MS = 600;

export function NoteView({ id }: { id: string }) {
  const [note, setNote] = useState<Entity | null | undefined>(undefined);
  const [title, setTitle] = useState('');
  const [state, setState] = useState<'saved' | 'saving' | 'conflict' | string>('saved');
  const hash = useRef<string | null>(null);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const backlinks = useQuery(() => api.call('entities.backlinks', { collection: 'notes', id }), [id], ['notes']);

  const editor = useEditor({
    extensions: extensions(),
    content: '',
    editorProps: {
      attributes: { 'aria-label': 'Note' },
      handleClickOn: (_view, _pos, node) => {
        if (node.type.name !== 'wikiLink') return false;
        follow(node.attrs.target);
        return true;
      },
    },
    onUpdate: () => schedule(),
  });

  const load = async () => {
    const n = await api.call('entities.get', { collection: 'notes', id });
    setNote(n);
    if (!n) return;
    hash.current = n.hash;
    setTitle(baseName(n.id));
    editor?.commands.setContent(n.body ?? '', { contentType: 'markdown', emitUpdate: false });
  };

  useEffect(() => {
    if (editor) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, id]);

  // a change made elsewhere (another window, an agent, a text editor) reloads the note when nothing here is unsaved
  useEffect(
    () =>
      onChange((c) => {
        if (c.collection === 'notes' && c.id === id && c.hash !== hash.current && !dirty.current) load();
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [editor, id],
  );

  function schedule() {
    dirty.current = true;
    setState('saving');
    clearTimeout(timer.current);
    timer.current = setTimeout(save, SAVE_AFTER_MS);
  }

  async function save() {
    if (!editor || !note) return;
    try {
      const saved = await api.call('entities.save', { collection: 'notes', id, props: note.props, body: editor.getMarkdown(), ifHash: hash.current });
      hash.current = saved.hash;
      setNote(saved);
      dirty.current = false;
      setState('saved');
    } catch (e) {
      setState(e instanceof RpcFault && e.code === -32006 ? 'conflict' : message(e));
    }
  }

  /** The name is the file's name: a new one renames the note (and the links to it). */
  async function rename() {
    const name = title.trim();
    if (!note || !name || name === baseName(id)) return setTitle(baseName(id));
    try {
      clearTimeout(timer.current);
      if (dirty.current) await save();
      const to = join(folderOf(id), name);
      const r = await api.call('notes.move', { from: id, to });
      setState(r.linksUpdated ? `Renamed; links in ${r.linksUpdated} note${r.linksUpdated > 1 ? 's' : ''} updated` : 'saved');
      go('notes', to);
    } catch (e) {
      setTitle(baseName(id));
      setState(message(e));
    }
  }

  const tags = (note?.links ?? []).filter((l) => l.kind === 'tag').map((l) => l.target.slice('tags/'.length));

  if (note === undefined) return <div className="page muted">Loading…</div>;
  if (note === null) return <div className="page"><div className="error">There is no note “{id}”.</div></div>;
  return (
    <div className="page">
      <div className="row" style={{ marginBottom: 8 }}>
        <span className="muted mono">{folderOf(id) ? `${folderOf(id)} / ` : ''}{baseName(id)}.md</span>
        <span className="spacer" />
        <span className={state === 'saved' ? 'muted' : state === 'saving' ? 'muted' : 'pill r'}>
          {state === 'saved' ? 'Saved' : state === 'saving' ? 'Saving…' : state === 'conflict' ? 'Changed elsewhere: reload to see it' : state}
        </span>
        {state === 'conflict' && <button className="btn" onClick={() => { dirty.current = false; load(); setState('saved'); }}>Reload</button>}
      </div>
      <input className="note-title" value={title} aria-label="Name" onChange={(e) => setTitle(e.target.value)} onBlur={rename} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLInputElement).blur(); } if (e.key === 'Escape') setTitle(baseName(id)); }} />
      {tags.length > 0 && <div className="row" style={{ marginBottom: 10 }}>{tags.map((t) => <a key={t} className="pill" href={href('tags', t)} style={{ textDecoration: 'none' }}>#{t}</a>)}</div>}
      <EditorContent editor={editor} />
      {!!backlinks.data?.length && (
        <div className="backlinks">
          <h4 className="muted">Linked from</h4>
          {backlinks.data.map((b) => (
            <div key={`${b.collection}/${b.id}`}>
              <a href={b.collection === 'notes' ? href('notes', b.id) : href('c', b.collection, b.id)}>{b.collection === 'notes' ? baseName(b.id) : `${b.collection}/${b.id}`}</a> {b.collection === 'notes' && folderOf(b.id) && <span className="muted">in {folderOf(b.id)}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
