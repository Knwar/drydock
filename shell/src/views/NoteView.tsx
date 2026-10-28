// A note: its title and Markdown body in the editor, saved as you type
// (only when the file has not changed underneath), and the notes that link here.
import { RpcFault, type Entity } from '@drydock/sdk';
import { EditorContent, useEditor } from '@tiptap/react';
import { useEffect, useRef, useState } from 'react';
import { extensions } from '../editor/extensions';
import { api, message, onChange, useQuery } from '../lib/api';
import { titleOf } from '../lib/create';
import { go, href } from '../lib/router';

const SAVE_AFTER_MS = 600;

/** Open a wiki-link's note, making it when it does not exist yet. */
async function follow(target: string) {
  const exists = await api.call('entities.get', { collection: 'notes', id: target }).catch(() => null);
  if (!exists) await api.call('entities.save', { collection: 'notes', id: target, props: { title: target }, body: '', ifHash: null }).catch(() => {});
  go('notes', target);
}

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
    setTitle(titleOf(n));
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
      const saved = await api.call('entities.save', { collection: 'notes', id, props: { ...note.props, title: titleRef.current }, body: editor.getMarkdown(), ifHash: hash.current });
      hash.current = saved.hash;
      setNote(saved);
      dirty.current = false;
      setState('saved');
    } catch (e) {
      setState(e instanceof RpcFault && e.code === -32006 ? 'conflict' : message(e));
    }
  }

  const titleRef = useRef(title);
  titleRef.current = title;

  if (note === undefined) return <div className="page muted">Loading…</div>;
  if (note === null) return <div className="page"><div className="error">There is no note “{id}”.</div></div>;
  return (
    <div className="page">
      <div className="row" style={{ marginBottom: 8 }}>
        <span className="muted mono">notes/{id}.md</span>
        <span className="spacer" />
        <span className={state === 'saved' ? 'muted' : state === 'saving' ? 'muted' : 'pill r'}>
          {state === 'saved' ? 'Saved' : state === 'saving' ? 'Saving…' : state === 'conflict' ? 'Changed elsewhere: reload to see it' : state}
        </span>
        {state === 'conflict' && <button className="btn" onClick={() => { dirty.current = false; load(); setState('saved'); }}>Reload</button>}
      </div>
      <input className="note-title" value={title} aria-label="Title" onChange={(e) => { setTitle(e.target.value); schedule(); }} />
      <EditorContent editor={editor} />
      {!!backlinks.data?.length && (
        <div className="backlinks">
          <h4 className="muted">Linked from</h4>
          {backlinks.data.map((b) => (
            <div key={`${b.collection}/${b.id}`}>
              <a href={b.collection === 'notes' ? href('notes', b.id) : href('c', b.collection, b.id)}>{b.collection === 'notes' ? b.id : `${b.collection}/${b.id}`}</a>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
