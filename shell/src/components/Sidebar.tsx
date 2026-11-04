import { api, useQuery } from '../lib/api';
import { AgentWidget } from './AgentWidget';
import { FileTree } from './FileTree';
import { href } from '../lib/router';
import { fill, text } from '../lib/template';
import { clientFor, findPage, inSlot, pageRoute, useUi, type Item, type Ui } from '../lib/ui';
import { runAction } from './Catalog';
import { WorkspacesSection } from '../views/WorkspacesView';

/** A package's sidebar link, with the items it lists under it (e.g. Board's). */
function PackageSection({ link, ui, route }: { link: Item; ui: Ui; route: string[] }) {
  const list = link.list;
  const items = useQuery(() => (list ? clientFor(link.package).call(list.data.method as 'entities.list', list.data.params as never) : Promise.resolve([])), [link.package, link.id]);
  const page = findPage(ui, link.page!, link.package);
  if (!page) return null;
  const at = (to: string[]) => to.every((x, i) => route[i] === x) && route.length === to.length;
  const head = pageRoute(page.package, page.id);
  const add = link.action;
  if (!list) return <a href={href(...head)} className={at(head) ? 'on' : undefined}>{link.label}</a>;
  const rows = (Array.isArray(items.data) ? items.data : []) as unknown[];
  return (
    <section>
      <h4>
        <a href={href(...head)} style={{ padding: 0, color: 'inherit' }}>{link.label}</a>
        {add && <button title={`New in ${link.label}`} onClick={() => runAction(add, { pkg: link.package, scope: { params: [], context: {} }, ui }).catch(() => {})}>+</button>}
      </h4>
      {rows.length === 0 && <div className="empty">None yet</div>}
      {rows.map((item: any, i) => {
        const scope = { item };
        const target = findPage(ui, text(list.page, scope), link.package);
        if (!target) return null;
        const to = pageRoute(target.package, target.id, list.params.map((p) => String(fill(p, scope) ?? '')));
        return <a key={item?.id ?? i} href={href(...to)} className={at(to) ? 'on' : undefined}>{text(list.label, scope) || item?.id}</a>;
      })}
    </section>
  );
}

interface Props {
  route: string[];
  theme: string;
  toggleTheme: () => void;
  openPalette: () => void;
}

export function Sidebar({ route, theme, toggleTheme, openPalette }: Props) {
  const tags = useQuery(() => api.call('notes.tags'), [], ['notes']);
  const ui = useUi();
  const collections = useQuery(() => api.call('collections.list'), []);
  const packages = useQuery(() => api.call('packages.list'), []);
  // a package with its own UI shows its data there; list only the user's collections and schema-only packages'
  const withUi = new Set((packages.data ?? []).filter((p) => p.hasUi).map((p) => p.name));
  const listed = (collections.data ?? []).filter((c) => !c.archived && c.schema?.owner !== 'core' && !(c.schema?.owner && withUi.has(c.schema.owner)));
  const on = (...r: string[]) => (r.every((x, i) => route[i] === x) && route.length === r.length ? 'on' : undefined);

  return (
    <nav className="side">
      <div className="brand">
        <a href="#/" style={{ padding: 0, fontWeight: 600, color: 'var(--text)' }}>Drydock</a>
        <button className="btn" style={{ padding: '1px 8px' }} onClick={toggleTheme} title="Switch light and dark">{theme === 'dark' ? '☾' : '☀'}</button>
      </div>
      <button className="search" onClick={openPalette}>Search or run…  <span className="muted" style={{ float: 'right' }}>⌘K</span></button>

      <FileTree current={route[0] === 'notes' && route[1] ? route[1] : null} />

      <WorkspacesSection route={route} />

      {/* what packages placed in the sidebar */}
      {ui.data && inSlot(ui.data, 'shell.sidebar').map((link) => <PackageSection key={`${link.package}:${link.id}`} link={link} ui={ui.data!} route={route} />)}

      {listed.length > 0 && <section>
        <h4>Collections</h4>
        {listed.map((c) => <a key={c.name} href={href('c', c.name)} className={on('c', c.name)}>{c.schema?.title ?? c.name}</a>)}
      </section>}

      {!!tags.data?.length && (
        <details className="side-tags" open>
          <summary><h4>Tags</h4></summary>
          {tags.data.slice(0, 40).map((t) => <a key={t.tag} href={href('tags', t.tag)} className={on('tags', t.tag)}>#{t.tag} <span className="muted">{t.count}</span></a>)}
        </details>
      )}

      <section style={{ marginTop: 'auto' }}>
        <AgentWidget on={route[0] === 'agents'} />
        <a href={href('settings')} className={route[0] === 'settings' ? 'on' : undefined}>Settings</a>
      </section>
    </nav>
  );
}
