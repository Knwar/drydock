// The shell's one sidebar, everything in one tree: Home; the workspaces, the
// one you are in open with its places; the apps packages add (shell.sidebar,
// with their own lists when you are in one); the notes with the graph,
// collections and tags; then the agents' usage, Agents and Settings.
import { Bot, Home, Lightbulb, LayoutGrid, Moon, NotebookText, Package, Settings, Sun, Rocket } from 'lucide-react';
import { api, useQuery } from '../lib/api';
import { AgentWidget } from './AgentWidget';
import { FileTree } from './FileTree';
import { useSchemeToggle } from '../lib/appearance';
import { href } from '../lib/router';
import { fill, text } from '../lib/template';
import { clientFor, findPage, inSlot, pageRoute, useUi, type Item, type Ui } from '../lib/ui';
import { runAction } from './Catalog';
import { WorkspacesTree } from '../views/WorkspacesView';

/** Icons a package may name for its app (its `icon`); others show their first letter. */
const ICONS: Record<string, typeof Package> = { lightbulb: Lightbulb, idea: Lightbulb, package: Package, notebook: NotebookText, grid: LayoutGrid, rocket: Rocket };
const APP_ICON: Record<string, typeof Package> = { ideaboard: Lightbulb };

interface Props {
  route: string[];
  openPalette: () => void;
}

export function Sidebar({ route, openPalette }: Props) {
  const ui = useUi();
  const look = useSchemeToggle();
  const links = inSlot(ui.data, 'shell.sidebar');
  // apps that sit beside Home (Deployments), and the rest under Apps
  const tops = links.filter((l) => l.place === 'top');
  const apps = links.filter((l) => l.place !== 'top');
  const at = (...r: string[]) => r.every((x, i) => route[i] === x) && route.length === r.length;
  return (
    <nav className="side" aria-label="Drydock">
      <div className="brand">
        <a href="#/" className="brand-mark" aria-label="Drydock home">D</a>
        <a href="#/" style={{ padding: 0, fontWeight: 600, color: 'var(--text)', flex: 1 }}>Drydock</a>
        {look.canToggle && <button className="btn quiet brand-btn" onClick={look.toggle} title="Switch light and dark" aria-label="Switch light and dark">{look.scheme === 'dark' ? <Moon size={14} /> : <Sun size={14} />}</button>}
      </div>
      <button className="search" onClick={openPalette}>Search or run…  <span className="muted" style={{ float: 'right' }}>⌘K</span></button>

      <section className="places">
        <a href="#/" className={!route[0] || route[0] === 'home' ? 'on' : undefined}><Home size={15} aria-hidden /> <span className="place-label">Home</span></a>
        {ui.data && tops.map((link) => <AppNode key={`${link.package}:${link.id}`} link={link} ui={ui.data!} route={route} />)}
      </section>

      <WorkspacesTree route={route} />

      {ui.data && (
        <section className="places">
          <h4>
            Apps
            <a href={href('settings', 'addons')} className="h4-add" title="Add an app" aria-label="Add an app">+</a>
          </h4>
          {apps.map((link) => <AppNode key={`${link.package}:${link.id}`} link={link} ui={ui.data!} route={route} />)}
          {apps.length === 0 && <div className="empty">None yet</div>}
        </section>
      )}

      <FileTree current={route[0] === 'notes' && route[1] ? route[1] : null} />
      <NotesMore route={route} />

      <section className="places side-foot">
        <AgentWidget on={route[0] === 'agents'} />
        <a href={href('agents')} className={route[0] === 'agents' ? 'on' : undefined}><Bot size={15} aria-hidden /> <span className="place-label">Agents</span></a>
        <a href={href('settings')} className={route[0] === 'settings' || at('packages') ? 'on' : undefined}><Settings size={15} aria-hidden /> <span className="place-label">Settings</span></a>
      </section>
    </nav>
  );
}

/** An app a package adds: its page, and, while you are in it, the items it lists (Ideaboard's ideas). */
function AppNode({ link, ui, route }: { link: Item; ui: Ui; route: string[] }) {
  const page = link.page ? findPage(ui, link.page, link.package) : undefined;
  if (!page) return null;
  const to = pageRoute(page.package, page.id);
  const inside = route[0] === 'p' && route[1] === link.package;
  const Icon = ICONS[link.icon ?? ''] ?? APP_ICON[link.package];
  return (
    <>
      <div className="app-node">
        <a href={href(...to)} className={inside && route.length === to.length ? 'on' : undefined}>
          {Icon ? <Icon size={15} aria-hidden /> : <span className="app-letter" aria-hidden>{(link.label ?? link.id).slice(0, 1).toUpperCase()}</span>}
          <span className="place-label">{link.label ?? link.id}</span>
        </a>
        {link.action && <button className="place-add" title={`New in ${link.label}`} aria-label={`New in ${link.label}`} onClick={() => runAction(link.action!, { pkg: link.package, scope: { params: [], context: {} }, ui }).catch(() => {})}>+</button>}
      </div>
      {inside && link.list && <div className="ws-sub"><AppList link={link} ui={ui} route={route} /></div>}
    </>
  );
}

function AppList({ link, ui, route }: { link: Item; ui: Ui; route: string[] }) {
  const list = link.list!;
  const items = useQuery(() => clientFor(link.package).call(list.data.method as 'entities.list', list.data.params as never), [link.package, link.id]);
  const rows = (Array.isArray(items.data) ? items.data : []) as unknown[];
  const at = (to: string[]) => to.every((x, i) => route[i] === x) && route.length === to.length;
  if (items.data && rows.length === 0) return <div className="empty">None yet</div>;
  return (
    <>
      {rows.map((item: any, i) => {
        const scope = { item };
        const target = findPage(ui, text(list.page, scope), link.package);
        if (!target) return null;
        const to = pageRoute(target.package, target.id, list.params.map((p) => String(fill(p, scope) ?? '')));
        return <a key={item?.id ?? i} href={href(...to)} className={at(to) ? 'on' : undefined}><span className="place-label">{text(list.label, scope) || item?.id}</span></a>;
      })}
    </>
  );
}

/** Under the notes: the graph, the user's collections and the tags. */
function NotesMore({ route }: { route: string[] }) {
  const tags = useQuery(() => api.call('notes.tags'), [], ['notes']);
  const collections = useQuery(() => api.call('collections.list'), []);
  const packages = useQuery(() => api.call('packages.list'), []);
  // a package with its own UI shows its data there; list only the user's collections and schema-only packages'
  const withUi = new Set((packages.data ?? []).filter((p) => p.hasUi).map((p) => p.name));
  const listed = (collections.data ?? []).filter((c) => !c.archived && c.schema?.owner !== 'core' && !(c.schema?.owner && withUi.has(c.schema.owner)));
  const on = (...r: string[]) => (r.every((x, i) => route[i] === x) && route.length === r.length ? 'on' : undefined);
  return (
    <>
      <section className="places notes-more"><a href={href('graph')} className={on('graph')}><span className="place-label">Graph</span></a></section>
      {listed.length > 0 && (
        <section>
          <h4>Collections</h4>
          {listed.map((c) => <a key={c.name} href={href('c', c.name)} className={on('c', c.name)}>{c.schema?.title ?? c.name}</a>)}
        </section>
      )}
      {!!tags.data?.length && (
        <details className="side-tags">
          <summary><h4>Tags</h4></summary>
          {tags.data.slice(0, 40).map((t) => <a key={t.tag} href={href('tags', t.tag)} className={on('tags', t.tag)}>#{t.tag} <span className="muted">{t.count}</span></a>)}
        </details>
      )}
    </>
  );
}
