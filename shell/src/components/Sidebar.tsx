// The shell's navigation, in two columns. The app rail: Drydock's own places
// (Home, Workspaces, Notes), the apps packages add (shell.sidebar), Add, and
// Agents, search, theme and Settings. Beside it, a sidebar for where you are:
// a workspace's places, the notes, or an app's own list. Home, Agents and
// Settings have none.
import { Bot, Home, LayoutGrid, Lightbulb, Moon, NotebookText, Package, Plus, Search, Settings, Sun } from 'lucide-react';
import { api, useQuery } from '../lib/api';
import { AgentWidget } from './AgentWidget';
import { FileTree } from './FileTree';
import { href } from '../lib/router';
import { fill, text } from '../lib/template';
import { clientFor, findPage, inSlot, pageRoute, useUi, type Item, type Ui } from '../lib/ui';
import { runAction } from './Catalog';
import { WorkspaceSidebar, lastWorkspace } from '../views/WorkspacesView';

/** Icons a package may name for its app (its `icon`); others show their first letter. */
const ICONS: Record<string, typeof Package> = { lightbulb: Lightbulb, idea: Lightbulb, package: Package, notebook: NotebookText, grid: LayoutGrid };

/** Where a route belongs: a rail place, or an app (a package's sidebar link). */
export type Place = { kind: 'home' | 'workspaces' | 'notes' | 'agents' | 'settings' } | { kind: 'app'; app: Item };

export function placeOf(route: string[], ui: Ui | undefined): Place {
  const [section, a] = route;
  if (!section || section === 'home') return { kind: 'home' };
  if (section === 'workspaces' || section === 'pr') return { kind: 'workspaces' };
  if (section === 'notes' || section === 'tags' || section === 'graph' || section === 'c') return { kind: 'notes' };
  if (section === 'agents') return { kind: 'agents' };
  if (section === 'settings' || section === 'packages' || section === 'inspector') return { kind: 'settings' };
  if (section === 'p') {
    // a package's page: its app, when the package has one in the rail; else it belongs to the workspace you were in (a spec, a card)
    const app = inSlot(ui, 'shell.sidebar').find((l) => l.package === a);
    if (app) return { kind: 'app', app };
    return { kind: 'workspaces' };
  }
  return { kind: 'home' };
}

const appRoute = (ui: Ui | undefined, link: Item): string[] | null => {
  const page = link.page ? findPage(ui, link.page, link.package) : undefined;
  return page ? pageRoute(page.package, page.id) : null;
};

interface RailProps {
  place: Place;
  theme: string;
  toggleTheme: () => void;
  openPalette: () => void;
}

export function AppRail({ place, theme, toggleTheme, openPalette }: RailProps) {
  const ui = useUi();
  const apps = inSlot(ui.data, 'shell.sidebar');
  const sessions = useQuery(() => api.call('entities.list', { collection: 'sessions', limit: 200 }), [], ['sessions']);
  const working = (sessions.data ?? []).filter((s) => ['starting', 'running'].includes(String(s.props.status))).length;
  const waiting = (sessions.data ?? []).filter((s) => s.props.status === 'waiting').length;
  const last = lastWorkspace();
  const item = (key: string, label: string, to: string, Icon: typeof Package, on: boolean, badge?: number) => (
    <a key={key} href={to} className={`rail-item${on ? ' on' : ''}`} aria-current={on ? 'page' : undefined}>
      <Icon size={18} aria-hidden />
      <span>{label}</span>
      {badge ? <b className="rail-badge">{badge}</b> : null}
    </a>
  );
  return (
    <nav className="rail" aria-label="Drydock">
      <a href="#/" className="rail-brand" aria-label="Drydock home">D</a>
      {item('home', 'Home', '#/', Home, place.kind === 'home')}
      {item('workspaces', 'Workspaces', last ? href('workspaces', last) : href('workspaces'), LayoutGrid, place.kind === 'workspaces')}
      {item('notes', 'Notes', href('notes'), NotebookText, place.kind === 'notes')}
      {apps.length > 0 && <div className="rail-sep" />}
      {apps.map((link) => {
        const to = appRoute(ui.data, link);
        if (!to) return null;
        const Icon = ICONS[link.icon ?? ''] ?? null;
        const on = place.kind === 'app' && place.app.package === link.package && place.app.id === link.id;
        return (
          <a key={`${link.package}:${link.id}`} href={href(...to)} className={`rail-item${on ? ' on' : ''}`} aria-current={on ? 'page' : undefined}>
            {Icon ? <Icon size={18} aria-hidden /> : <span className="rail-letter" aria-hidden>{(link.label ?? link.id).slice(0, 1).toUpperCase()}</span>}
            <span>{link.label ?? link.id}</span>
          </a>
        );
      })}
      {item('add', 'Add', href('settings', 'packages'), Plus, false)}
      <div className="rail-end">
        {item('agents', 'Agents', href('agents'), Bot, place.kind === 'agents', working + waiting || undefined)}
        <button className="rail-item" onClick={openPalette} title="Search or run a command (⌘K)"><Search size={18} aria-hidden /><span>Search</span></button>
        <button className="rail-item" onClick={toggleTheme} title="Switch light and dark">{theme === 'dark' ? <Moon size={18} aria-hidden /> : <Sun size={18} aria-hidden />}<span>Theme</span></button>
        {item('settings', 'Settings', href('settings'), Settings, place.kind === 'settings')}
      </div>
    </nav>
  );
}

/** A package's sidebar link with the items it lists under it (Ideaboard's ideas). */
function AppList({ link, ui, route }: { link: Item; ui: Ui; route: string[] }) {
  const list = link.list;
  const items = useQuery(() => (list ? clientFor(link.package).call(list.data.method as 'entities.list', list.data.params as never) : Promise.resolve([])), [link.package, link.id]);
  const page = findPage(ui, link.page!, link.package);
  if (!page) return null;
  const at = (to: string[]) => to.every((x, i) => route[i] === x) && route.length === to.length;
  const head = pageRoute(page.package, page.id);
  const add = link.action;
  const rows = (Array.isArray(items.data) ? items.data : []) as unknown[];
  return (
    <section>
      <h4>
        <a href={href(...head)} style={{ padding: 0, color: 'inherit' }}>{link.label}</a>
        {add && <button title={`New in ${link.label}`} onClick={() => runAction(add, { pkg: link.package, scope: { params: [], context: {} }, ui }).catch(() => {})}>+</button>}
      </h4>
      <a href={href(...head)} className={at(head) ? 'on' : undefined}>All</a>
      {list && rows.length === 0 && <div className="empty">None yet</div>}
      {list && rows.map((item: any, i) => {
        const scope = { item };
        const target = findPage(ui, text(list.page, scope), link.package);
        if (!target) return null;
        const to = pageRoute(target.package, target.id, list.params.map((p) => String(fill(p, scope) ?? '')));
        return <a key={item?.id ?? i} href={href(...to)} className={at(to) ? 'on' : undefined}>{text(list.label, scope) || item?.id}</a>;
      })}
    </section>
  );
}

/** The notes: the tree, tags, the graph and the user's collections. */
function NotesSidebar({ route }: { route: string[] }) {
  const tags = useQuery(() => api.call('notes.tags'), [], ['notes']);
  const collections = useQuery(() => api.call('collections.list'), []);
  const packages = useQuery(() => api.call('packages.list'), []);
  // a package with its own UI shows its data there; list only the user's collections and schema-only packages'
  const withUi = new Set((packages.data ?? []).filter((p) => p.hasUi).map((p) => p.name));
  const listed = (collections.data ?? []).filter((c) => !c.archived && c.schema?.owner !== 'core' && !(c.schema?.owner && withUi.has(c.schema.owner)));
  const on = (...r: string[]) => (r.every((x, i) => route[i] === x) && route.length === r.length ? 'on' : undefined);
  return (
    <>
      <FileTree current={route[0] === 'notes' && route[1] ? route[1] : null} />
      <a href={href('graph')} className={on('graph')}>Graph</a>
      {listed.length > 0 && (
        <section>
          <h4>Collections</h4>
          {listed.map((c) => <a key={c.name} href={href('c', c.name)} className={on('c', c.name)}>{c.schema?.title ?? c.name}</a>)}
        </section>
      )}
      {!!tags.data?.length && (
        <details className="side-tags" open>
          <summary><h4>Tags</h4></summary>
          {tags.data.slice(0, 40).map((t) => <a key={t.tag} href={href('tags', t.tag)} className={on('tags', t.tag)}>#{t.tag} <span className="muted">{t.count}</span></a>)}
        </details>
      )}
    </>
  );
}

/** The sidebar beside the rail, for where you are; null where there is none. */
export function ContextSidebar({ route, place }: { route: string[]; place: Place }) {
  const ui = useUi();
  let body = null;
  if (place.kind === 'workspaces') body = <WorkspaceSidebar route={route} />;
  else if (place.kind === 'notes') body = <NotesSidebar route={route} />;
  else if (place.kind === 'app' && place.app.list && ui.data) body = <AppList link={place.app} ui={ui.data} route={route} />;
  if (!body) return null;
  return (
    <nav className="side" aria-label={place.kind === 'workspaces' ? 'Workspace' : place.kind === 'notes' ? 'Notes' : 'App'}>
      {body}
      {place.kind !== 'app' && (
        <section style={{ marginTop: 'auto' }}>
          <AgentWidget on={route[0] === 'agents'} />
        </section>
      )}
    </nav>
  );
}
