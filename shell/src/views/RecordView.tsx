// One record, as a form generated from its collection's schema. Without a
// schema, its JSON is edited directly.
import { RpcFault } from '@drydock/sdk';
import { useEffect, useState } from 'react';
import { api, message, useQuery } from '../lib/api';
import { go, href } from '../lib/router';
import { Edit } from './fields';

export function RecordView({ collection, id }: { collection: string; id: string }) {
  const isNew = id === 'new';
  const meta = useQuery(async () => (await api.call('collections.list')).find((c) => c.name === collection) ?? null, [collection]);
  const record = useQuery(() => (isNew ? Promise.resolve(null) : api.call('entities.get', { collection, id })), [collection, id]);
  const backlinks = useQuery(() => (isNew ? Promise.resolve([]) : api.call('entities.backlinks', { collection, id })), [collection, id]);
  const [props, setProps] = useState<Record<string, unknown>>({});
  const [json, setJson] = useState('{}');
  const [errors, setErrors] = useState<string[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const schema = meta.data?.schema ?? null;

  useEffect(() => {
    if (record.data) {
      setProps(record.data.props);
      setJson(JSON.stringify(record.data.props, null, 2));
    }
  }, [record.data]);

  const save = async () => {
    try {
      const body = schema ? props : JSON.parse(json);
      const saved = await api.call('entities.save', { collection, ...(isNew ? { ifHash: null } : { id, ifHash: record.data?.hash }), props: body });
      setErrors([]);
      if (isNew) go('c', collection, saved.id);
      else record.reload();
    } catch (e) {
      setErrors(e instanceof RpcFault && Array.isArray((e.data as any)?.errors) ? (e.data as any).errors : [message(e)]);
    }
  };

  const remove = async () => {
    try {
      await api.call('entities.delete', { collection, id });
      go('c', collection);
    } catch (e) {
      setErrors([message(e)]);
    }
  };

  if (!isNew && record.data === null) return <div className="page"><div className="error">There is no {collection}/{id}.</div></div>;
  return (
    <div className="page">
      <p className="sub"><a href={href('c', collection)}>{schema?.title ?? collection}</a> / <span className="mono">{isNew ? 'new' : id}</span></p>
      <h1 style={{ marginBottom: 18 }}>{isNew ? 'New record' : typeof props.title === 'string' ? props.title : id}</h1>
      {errors.map((e) => <div key={e} className="error">{e}</div>)}
      {schema ? (
        <div className="form">
          {Object.entries(schema.fields).map(([name, field]) => (
            <div key={name} style={{ display: 'contents' }}>
              <label htmlFor={`f-${name}`} className={field.required ? 'req' : undefined} title={field.description}>{name}</label>
              <Edit name={name} field={field} value={props[name]} set={(v) => setProps((p) => ({ ...p, [name]: v }))} />
            </div>
          ))}
        </div>
      ) : (
        <textarea className="input mono" style={{ width: '100%', minHeight: 240 }} value={json} onChange={(e) => setJson(e.target.value)} aria-label="Record JSON" />
      )}
      <div className="row" style={{ marginTop: 20 }}>
        <button className="btn primary" onClick={save}>{isNew ? 'Create' : 'Save'}</button>
        <span className="spacer" />
        {!isNew && !confirmDelete && <button className="btn danger" onClick={() => setConfirmDelete(true)}>Delete</button>}
        {confirmDelete && <><span className="muted">Delete this record?</span><button className="btn danger" onClick={remove}>Yes, delete</button><button className="btn" onClick={() => setConfirmDelete(false)}>Keep</button></>}
      </div>
      {!!backlinks.data?.length && (
        <div className="backlinks">
          <h4 className="muted">Linked from</h4>
          {backlinks.data.map((b) => <div key={`${b.collection}/${b.id}`}><a href={b.collection === 'notes' ? href('notes', b.id) : href('c', b.collection, b.id)}>{b.collection}/{b.id}</a> <span className="muted">{b.field ?? ''}</span></div>)}
        </div>
      )}
    </div>
  );
}
