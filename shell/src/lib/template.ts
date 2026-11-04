// {{templates}} in catalog views: {{params.0}}, {{workspace.props.name}}, {{item.id}}.

const ONE = /^\{\{\s*([^}]+?)\s*\}\}$/;
const ANY = /\{\{\s*([^}]+?)\s*\}\}/g;

export type Scope = Record<string, unknown>;

export function lookup(scope: Scope, path: string): unknown {
  let v: unknown = scope;
  for (const key of path.split('.')) {
    if (v === null || v === undefined) return undefined;
    v = (v as Record<string, unknown>)[key];
  }
  return v;
}

/** A string with templates filled in; a string that is one template keeps the value's type. */
export function fill(value: unknown, scope: Scope): unknown {
  if (typeof value === 'string') {
    const one = ONE.exec(value);
    if (one) return lookup(scope, one[1]);
    return value.replace(ANY, (_, p) => {
      const v = lookup(scope, p);
      return v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    });
  }
  if (Array.isArray(value)) return value.map((v) => fill(v, scope));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, scope)]));
  return value;
}

export const text = (value: string, scope: Scope) => String(fill(value, scope) ?? '');
