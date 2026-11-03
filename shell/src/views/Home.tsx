import { api, useQuery } from '../lib/api';
import { newNote, titleOf } from '../lib/create';
import { href } from '../lib/router';

export function Home() {
  const status = useQuery(() => api.call('daemon.status'), []);
  const recent = useQuery(() => api.call('entities.list', { collection: 'notes', limit: 8 }), [], ['notes']);
  return (
    <div className="page">
      <h1>Your workspace</h1>
      <p className="sub mono">{status.data?.workspace}</p>
      <div className="row" style={{ marginBottom: 28 }}>
        <button className="btn primary" onClick={() => newNote()}>New note</button>
        <a className="btn" href={href('settings', 'packages')} style={{ textDecoration: 'none' }}>Add a package</a>
      </div>
      <h3>Recent notes</h3>
      {recent.data?.length === 0 && <p className="muted">Nothing yet. Notes are Markdown files in the workspace’s notes folder; edit them here or in any editor.</p>}
      <ul>
        {recent.data?.map((n) => (
          <li key={n.id}><a href={href('notes', n.id)}>{titleOf(n)}</a> <span className="muted">{new Date(n.updatedAt).toLocaleString()}</span></li>
        ))}
      </ul>
    </div>
  );
}
