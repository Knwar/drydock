// Any collection, as a table generated from its schema (or from the fields
// its records have, when it has none). A schema-only package is usable here
// without a line of package code.
import { api, useQuery } from '../lib/api';
import { go, href } from '../lib/router';
import { Show } from './fields';

export function CollectionView({ collection }: { collection: string }) {
  const meta = useQuery(async () => (await api.call('collections.list')).find((c) => c.name === collection) ?? null, [collection], [collection]);
  const rows = useQuery(() => api.call('entities.list', { collection, limit: 500 }), [collection], [collection]);
  const schema = meta.data?.schema ?? null;
  const columns = schema ? Object.keys(schema.fields) : [...new Set((rows.data ?? []).flatMap((r) => Object.keys(r.props)))].slice(0, 8);

  return (
    <div className="page wide">
      <div className="row">
        <h1>{schema?.title ?? collection}</h1>
        <span className="spacer" />
        {!meta.data?.archived && <a className="btn primary" href={href('c', collection, 'new')} style={{ textDecoration: 'none' }}>New record</a>}
      </div>
      <p className="sub">
        {schema?.owner ? <>From the <b>{schema.owner}</b> package · </> : schema ? 'Your collection · ' : 'No schema: fields are whatever the records have · '}
        <span className="mono">collections/{collection}/</span>
        {meta.data?.archived && <span className="pill a" style={{ marginLeft: 8 }}>archived</span>}
      </p>
      {rows.error && <div className="error">{rows.error}</div>}
      {rows.data?.length === 0 ? (
        <p className="muted">No records yet.</p>
      ) : (
        <table className="grid">
          <thead>
            <tr>
              <th>id</th>
              {columns.map((c) => <th key={c}>{c}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.data?.map((r) => (
              <tr key={r.id} className="click" onClick={() => go('c', collection, r.id)}>
                <td className="mono">{r.id}</td>
                {columns.map((c) => <td key={c}><Show value={r.props[c]} field={schema?.fields[c]} /></td>)}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
