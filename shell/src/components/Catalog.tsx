// Draws a package's catalog view with the shell's own components. Reads run
// with the package's grant (clientFor); actions navigate or call the
// package's tools. No package code runs here.
import type { CatalogAction, CatalogNode, CatalogView, Entity, ViewSpec } from '@drydock/sdk';
import { RpcFault } from '@drydock/sdk';
import { useEffect, useMemo, useState } from 'react';
import { message, onChange } from '../lib/api';
import { go } from '../lib/router';
import { fill, text, type Scope } from '../lib/template';
import { clientFor, findPage, inSlot, pageRoute, useUi, type Ui } from '../lib/ui';
import { CollectionView } from '../views/CollectionView';
import { Edit } from '../views/fields';
import { Frame } from './Frame';
import { ScopeFeed } from './ScopeFeed';

interface Ctx {
  pkg: string;
  scope: Scope;
  ui: Ui | undefined;
}

/** Do what an action says; resolves with the tool's result, if any. */
export async function runAction(action: CatalogAction, ctx: Ctx): Promise<void> {
  let result: unknown;
  if (action.type === 'navigate') {
    const ref = text(action.page, ctx.scope);
    const page = findPage(ctx.ui, ref, ctx.pkg);
    if (!page) throw new Error(`there is no page ${ref}`);
    go(...pageRoute(page.package, page.id, action.params.map((p) => text(p, ctx.scope))));
  } else {
    result = (await clientFor(ctx.pkg).call('tools.call', { tool: action.tool, args: fill(action.args, ctx.scope) })).result;
  }
  if (action.then) await runAction(action.then, { ...ctx, scope: { ...ctx.scope, result } });
}

const problem = (e: unknown) => (e instanceof RpcFault && Array.isArray((e.data as any)?.errors) ? (e.data as any).errors.join('; ') : message(e));

/** Any view a package placed somewhere, given what its slot passes in. */
export function View({ pkg, view, params = [], context = {}, fill }: { pkg: string; view: ViewSpec; params?: string[]; context?: Record<string, unknown>; fill?: boolean }) {
  if (view.kind === 'collection') return <CollectionView collection={view.collection} />;
  if (view.kind === 'iframe') return <Frame pkg={pkg} source={view.source} params={params} context={context} fill={fill} />;
  return <CatalogPage pkg={pkg} source={view.source} params={params} context={context} />;
}

export function CatalogPage({ pkg, source, params, context }: { pkg: string; source: string; params: string[]; context: Record<string, unknown> }) {
  const ui = useUi();
  const [view, setView] = useState<CatalogView | null>(null);
  const [bound, setBound] = useState<Scope>({});
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const key = JSON.stringify([params, context]);

  useEffect(() => {
    clientFor(pkg)
      .call('ui.catalog', { package: pkg, source })
      .then((v) => setView(v as CatalogView), (e) => setError(problem(e)));
  }, [pkg, source]);

  // the bound queries; again whenever anything changes
  useEffect(() => onChange(() => setTick((t) => t + 1)), []);
  useEffect(() => {
    if (!view) return;
    const scope = { params, context };
    Promise.all(Object.entries(view.bind).map(async ([name, q]) => [name, await clientFor(pkg).call(q.method as 'entities.get', fill(q.params, scope) as never)] as const)).then(
      (entries) => {
        setBound(Object.fromEntries(entries));
        setError(null);
      },
      (e) => setError(problem(e)),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, key, tick]);

  if (error) return <div className="error">{error}</div>;
  if (!view) return <div className="muted">Loading…</div>;
  return <Render node={view.root} ctx={{ pkg, scope: { params, context, ...bound }, ui: ui.data }} />;
}

function ActionButton({ label, action, variant, ctx }: { label: string; action: CatalogAction; variant?: string; ctx: Ctx }) {
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    if (action.confirm && !asking) return setAsking(true);
    setAsking(false);
    setBusy(true);
    setError(null);
    try {
      await runAction(action, ctx);
    } catch (e) {
      setError(problem(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="row">
      {asking && <span className="muted">{text(action.confirm!, ctx.scope)}</span>}
      <button className={`btn${variant === 'primary' ? ' primary' : variant === 'danger' ? ' danger' : ''}`} disabled={busy} onClick={run}>
        {asking ? 'Yes' : text(label, ctx.scope)}
      </button>
      {asking && <button className="btn" onClick={() => setAsking(false)}>Cancel</button>}
      {error && <span className="pill r">{error}</span>}
    </span>
  );
}

function Table({ node, ctx }: { node: any; ctx: Ctx }) {
  const [rows, setRows] = useState<unknown[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const params = JSON.stringify(fill(node.data.params, ctx.scope));
  useEffect(() => onChange(() => setTick((t) => t + 1)), []);
  useEffect(() => {
    clientFor(ctx.pkg)
      .call(node.data.method, JSON.parse(params))
      .then((r: unknown) => setRows(Array.isArray(r) ? r : r ? [r] : []), (e: unknown) => setError(problem(e)));
  }, [ctx.pkg, node.data.method, params, tick]);
  if (error) return <div className="error">{error}</div>;
  if (!rows) return <div className="muted">Loading…</div>;
  if (!rows.length) return <p className="muted">{text(node.empty ?? 'Nothing here yet.', ctx.scope)}</p>;
  return (
    <table className="grid">
      <thead>
        <tr>{node.columns.map((c: any) => <th key={c.label}>{c.label}</th>)}</tr>
      </thead>
      <tbody>
        {rows.map((item: any, i) => {
          const scope = { ...ctx.scope, item };
          return (
            <tr key={item?.id ?? i} className={node.rowAction ? 'click' : undefined} onClick={node.rowAction ? () => runAction(node.rowAction, { ...ctx, scope }).catch(() => {}) : undefined}>
              {node.columns.map((c: any) => <td key={c.label}>{text(c.value, scope)}</td>)}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Form({ node, ctx }: { node: any; ctx: Ctx }) {
  const [schema, setSchema] = useState<Record<string, any> | null>(null);
  const initial = useMemo(() => (node.initial ? ((fill(node.initial, ctx.scope) as Entity | undefined)?.props ?? {}) : {}), [node.initial, ctx.scope]);
  const [values, setValues] = useState<Record<string, unknown>>(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setValues(initial), [initial]);
  useEffect(() => {
    clientFor(ctx.pkg)
      .call('collections.list')
      .then((cs) => setSchema(cs.find((c) => c.name === node.collection)?.schema?.fields ?? {}), (e) => setError(problem(e)));
  }, [ctx.pkg, node.collection]);
  if (!schema) return error ? <div className="error">{error}</div> : <div className="muted">Loading…</div>;
  const names: string[] = node.fields ?? Object.keys(schema);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = node.submit.tool
        ? (await clientFor(ctx.pkg).call('tools.call', { tool: node.submit.tool, args: { props: values, context: ctx.scope.context, params: ctx.scope.params } })).result
        : await clientFor(ctx.pkg).call('entities.save', { collection: node.collection, props: values });
      if (node.submit.then) await runAction(node.submit.then, { ...ctx, scope: { ...ctx.scope, result } });
    } catch (e) {
      setError(problem(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="stack">
      {error && <div className="error">{error}</div>}
      <div className="form">
        {names.filter((n) => schema[n]).map((name) => (
          <div key={name} style={{ display: 'contents' }}>
            <label htmlFor={`f-${name}`} className={schema[name].required ? 'req' : undefined} title={schema[name].description}>{schema[name].description ?? name}</label>
            <Edit name={name} field={schema[name]} value={values[name]} set={(v) => setValues((p) => ({ ...p, [name]: v }))} />
          </div>
        ))}
      </div>
      <div className="row">
        <button className="btn primary" disabled={busy} onClick={submit}>{text(node.submit.label, ctx.scope)}</button>
      </div>
    </div>
  );
}

function Tabs({ node, ctx }: { node: any; ctx: Ctx }) {
  const context = fill(node.context, ctx.scope) as Record<string, unknown>;
  const placed = node.slot ? inSlot(ctx.ui, node.slot) : [];
  const tabs = [
    ...node.items.map((t: any) => ({ key: `own:${t.id}`, label: t.label, render: () => <Render node={t.child} ctx={ctx} /> })),
    ...placed.map((p) => ({ key: `${p.package}:${p.id}`, label: p.label ?? p.id, render: () => <View pkg={p.package} view={p.view!} context={context} /> })),
  ];
  const [on, setOn] = useState<string | null>(null);
  const current = tabs.find((t) => t.key === on) ?? tabs[0];
  if (!current) return null;
  return (
    <div>
      <div className="tabs" role="tablist">
        {tabs.map((t) => (
          <button key={t.key} role="tab" aria-selected={t === current} className={t === current ? 'on' : undefined} onClick={() => setOn(t.key)}>
            {text(t.label, ctx.scope)}
          </button>
        ))}
      </div>
      <div className="tab-body">{current.render()}</div>
    </div>
  );
}

export function Render({ node, ctx }: { node: CatalogNode; ctx: Ctx }) {
  const n = node as any;
  const kids = (children: CatalogNode[]) => children.map((c, i) => <Render key={i} node={c} ctx={ctx} />);
  switch (node.type) {
    case 'stack':
      return <div className="stack" style={n.gap ? { gap: n.gap } : undefined}>{kids(n.children)}</div>;
    case 'row':
      return <div className="row">{kids(n.children)}</div>;
    case 'heading': {
      const H = (`h${n.level ?? 1}`) as 'h1' | 'h2' | 'h3';
      return <H style={{ margin: 0 }}>{text(n.text, ctx.scope)}</H>;
    }
    case 'text':
      return <p className={n.muted ? 'muted' : undefined} style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{text(n.text, ctx.scope)}</p>;
    case 'button':
      return <ActionButton label={n.label} action={n.action} variant={n.variant} ctx={ctx} />;
    case 'table':
      return <Table node={n} ctx={ctx} />;
    case 'form':
      return <Form node={n} ctx={ctx} />;
    case 'tabs':
      return <Tabs node={n} ctx={ctx} />;
    case 'slot': {
      const context = fill(n.context, ctx.scope) as Record<string, unknown>;
      return <div className="stack">{inSlot(ctx.ui, n.id).map((p) => <View key={`${p.package}:${p.id}`} pkg={p.package} view={p.view!} context={context} />)}</div>;
    }
    case 'card':
      return (
        <div className="card stack">
          {n.title && <b>{text(n.title, ctx.scope)}</b>}
          {kids(n.children)}
        </div>
      );
    case 'empty':
      return <p className="muted">{text(n.text, ctx.scope)}</p>;
    case 'feed':
      return <ScopeFeed scope={text(n.scope, ctx.scope)} />;
    default:
      return <div className="error">Unknown component “{String(node.type)}”</div>;
  }
}
