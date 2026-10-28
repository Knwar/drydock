// Reading and editing one field of a record, by its schema type. Shared by
// the generic table and the generic form.
import type { CollectionSchema, Entity } from '@drydock/sdk';
import { api, useQuery } from '../lib/api';
import { titleOf } from '../lib/create';
import { href } from '../lib/router';

type Field = CollectionSchema['fields'][string];

export function Show({ value, field }: { value: unknown; field?: Field }) {
  if (value === undefined || value === null || value === '') return <span className="muted">—</span>;
  const list = Array.isArray(value) ? value : [value];
  if (field?.type === 'relation' && field.collection) return <>{list.map((v, i) => <span key={i}>{i > 0 && ', '}<a href={href('c', field.collection!, String(v))} onClick={(e) => e.stopPropagation()}>{String(v)}</a></span>)}</>;
  if (field?.type === 'boolean' || typeof value === 'boolean') return <>{value ? '✓' : '✗'}</>;
  if (field?.type === 'select') return <>{list.map((v, i) => <span key={i} className="pill" style={{ marginRight: 4 }}>{String(v)}</span>)}</>;
  if (typeof value === 'object') return <code>{JSON.stringify(value)}</code>;
  return <>{list.join(', ')}</>;
}

/** The options a relation field can point at. */
function useTargets(field: Field) {
  return useQuery(() => (field.type === 'relation' && field.collection ? api.call('entities.list', { collection: field.collection, limit: 500 }) : Promise.resolve([] as Entity[])), [field.collection], field.collection ? [field.collection] : []);
}

export function Edit({ name, field, value, set }: { name: string; field: Field; value: unknown; set: (v: unknown) => void }) {
  const targets = useTargets(field);
  const id = `f-${name}`;
  if (field.type === 'boolean') return <input id={id} type="checkbox" checked={Boolean(value)} onChange={(e) => set(e.target.checked)} />;
  if (field.type === 'number') return <input id={id} className="input" type="number" value={value === undefined || value === null ? '' : String(value)} onChange={(e) => set(e.target.value === '' ? undefined : Number(e.target.value))} />;
  if (field.type === 'date') return <input id={id} className="input" type="date" value={typeof value === 'string' ? value.slice(0, 10) : ''} onChange={(e) => set(e.target.value || undefined)} />;
  const options = field.type === 'select' ? (field.options ?? []).map((o) => [o, o]) : field.type === 'relation' ? (targets.data ?? []).map((t) => [t.id, titleOf(t)]) : null;
  if (options && field.multiple) {
    const chosen = Array.isArray(value) ? (value as string[]) : [];
    return (
      <select id={id} className="input" multiple value={chosen} onChange={(e) => set([...e.target.selectedOptions].map((o) => o.value))}>
        {options.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
      </select>
    );
  }
  if (options)
    return (
      <select id={id} className="input" value={typeof value === 'string' ? value : ''} onChange={(e) => set(e.target.value || undefined)}>
        <option value="">—</option>
        {options.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
      </select>
    );
  return <input id={id} className="input" value={typeof value === 'string' ? value : value === undefined ? '' : String(value)} onChange={(e) => set(e.target.value)} />;
}
