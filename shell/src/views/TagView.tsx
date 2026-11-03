// Every note with a tag (nested tags included).
import { api, useQuery } from '../lib/api';
import { baseName, folderOf } from '../lib/notes';
import { href } from '../lib/router';

export function TagView({ tag }: { tag: string }) {
  const notes = useQuery(() => api.call('notes.tagged', { tag }), [tag], ['notes']);
  return (
    <div className="page">
      <h1>#{tag}</h1>
      <p className="sub">{notes.data ? `${notes.data.length} note${notes.data.length === 1 ? '' : 's'}` : '…'}</p>
      <ul>
        {notes.data?.map((id) => (
          <li key={id}>
            <a href={href('notes', id)}>{baseName(id)}</a> {folderOf(id) && <span className="muted">in {folderOf(id)}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
