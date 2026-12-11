// Settings: a panel over the page you were on (Esc, the × or a click outside
// closes it), with its pages in groups named for what they are for, and a
// search over them. Packages add pages of their own (the shell.settings slot);
// they sit under Features. Old addresses (#/settings/packages, …/providers,
// …/inspector) still open the page that took their place.
import { Activity, Blocks, Bot, BookOpen, Cloud, GitBranch, HardDrive, KeyRound, Palette, Search, Shield, Smartphone, Sparkles, Terminal, X, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { View } from '../components/Catalog';
import { PageHead } from '../components/Controls';
import { href } from '../lib/router';
import { inSlot, useUi } from '../lib/ui';
import { AgentProfilesView } from './AgentProfilesView';
import { AppearancePage } from './settings/Appearance';
import { AddonsPage } from './settings/Addons';
import { AiAccountsPage } from './settings/AiAccounts';
import { CodeHostingPage, SavedKeysPage } from './settings/Keys';
import { PhonesPage } from './settings/Phones';
import { SafetyPage } from './settings/Safety';
import { BackgroundPage } from './settings/Background';
import { StoragePage } from './settings/Storage';
import { InspectorView } from './InspectorView';
import { SkillsView } from './SkillsView';

interface Page {
  id: string;
  label: string;
  icon: LucideIcon;
  /** more words it is found by in the search */
  words: string;
  render: () => ReactNode;
}

/** The pages old addresses named. */
const OLD: Record<string, string> = { packages: 'addons', providers: 'ai', library: 'storage', inspector: 'developer' };

/** A package's own page: its title as a head, its view under it. */
const placedPage = (pkg: string, view: any, label: string) => () => (
  <>
    <PageHead title={label} />
    <View pkg={pkg} view={view} />
  </>
);

/** A page that was a whole view of its own: shown as it is, under a head. */
const wrapped = (title: string, hint: string, body: ReactNode) => () => (
  <>
    <PageHead title={title} hint={hint} />
    {body}
  </>
);

export function SettingsOverlay({ section, close }: { section: string | null; close: () => void }) {
  const ui = useUi();
  const [q, setQ] = useState('');
  const main = useRef<HTMLDivElement>(null);
  const credentials = ui.data?.credentials ?? [];
  const placed = inSlot(ui.data, 'shell.settings');

  const groups: { label: string; pages: Page[] }[] = [
    { label: 'General', pages: [{ id: 'appearance', label: 'Appearance', icon: Palette, words: 'theme dark light colour color accent font terminal ansi corners look', render: () => <AppearancePage /> }] },
    {
      label: 'AI',
      pages: [
        { id: 'ai', label: 'AI accounts', icon: Sparkles, words: 'providers models claude codex openai anthropic openrouter api key sign in subscription levels', render: () => <AiAccountsPage /> },
        { id: 'agents', label: 'Agents', icon: Bot, words: 'profiles soul memory learnings team', render: wrapped('Agents', 'The agents on your teams: who they are, what they remember, and how they work.', <AgentProfilesView />) },
        { id: 'skills', label: 'Skills', icon: BookOpen, words: 'skill instructions checks', render: wrapped('Skills', 'Know-how you give agents, each checked before they use it.', <SkillsView />) },
      ],
    },
    {
      label: 'Connections',
      pages: [
        ...(credentials.length ? [{ id: 'code', label: 'Code hosting', icon: GitBranch, words: 'github gitea git token pull requests', render: () => <CodeHostingPage /> }] : []),
        { id: 'keys', label: 'Saved keys', icon: KeyRound, words: 'secrets tokens passwords 1password bitwarden', render: () => <SavedKeysPage /> },
      ],
    },
    {
      label: 'Features',
      pages: [
        { id: 'addons', label: 'Add-ons', icon: Blocks, words: 'packages install enable plugins apps', render: () => <AddonsPage /> },
        ...placed.map((e): Page => {
          const label = e.label === 'Deployment providers' ? 'Deploy targets' : (e.label ?? e.id);
          return { id: `${e.package}.${e.id}`, label, icon: e.package === 'deploy' ? Cloud : Blocks, words: `${e.package} ${e.id}`, render: placedPage(e.package, e.view!, label) };
        }),
      ],
    },
    {
      label: 'Security',
      pages: [
        { id: 'safety', label: 'Safety', icon: Shield, words: 'sandbox safety box command guard', render: () => <SafetyPage /> },
        { id: 'background', label: 'Background work', icon: Activity, words: 'usage tokens pause keeper runs safety check cost plan limits', render: () => <BackgroundPage /> },
        { id: 'remote', label: 'Phones and remote access', icon: Smartphone, words: 'phone pair device tailscale tunnel remote qr', render: () => <PhonesPage /> },
      ],
    },
    { label: 'Your data', pages: [{ id: 'storage', label: 'Storage and backup', icon: HardDrive, words: 'library backup git remote projects folder', render: () => <StoragePage /> }] },
  ];
  const developer: Page = { id: 'developer', label: 'Developer tools', icon: Terminal, words: 'hooks inspector events', render: wrapped('Developer tools', 'What packages hook into, and how each hook has run. For building and fixing packages.', <InspectorView />) };
  const all = [...groups.flatMap((g) => g.pages), developer];
  const wanted = section ? (OLD[section] ?? section) : 'appearance';
  const page = all.find((p) => p.id === wanted) ?? all[0];

  // a search narrows the menu; Enter opens the first page found
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (p: Page) => words.every((w) => `${p.label} ${p.words}`.toLowerCase().includes(w));
  const shown = groups.map((g) => ({ ...g, pages: g.pages.filter(hit) })).filter((g) => g.pages.length);

  // Esc closes (a dialog inside catches its own Esc first); a new page starts at its top
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [close]);
  useEffect(() => void main.current?.scrollTo(0, 0), [page.id]);

  const link = (p: Page) => (
    <a key={p.id} href={href('settings', p.id)} className={p.id === page.id ? 'on' : undefined} aria-current={p.id === page.id ? 'page' : undefined}>
      <p.icon size={16} aria-hidden /> {p.label}
    </a>
  );

  return (
    <div className="set-overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="set-panel" role="dialog" aria-modal="true" aria-label="Settings">
        <nav className="set-nav" aria-label="Settings pages">
          <div className="set-nav-title">Settings</div>
          <label className="set-search">
            <Search size={15} aria-hidden />
            <input placeholder="Search settings" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search settings" onKeyDown={(e) => {
              const first = shown[0]?.pages[0];
              if (e.key === 'Enter' && first) location.hash = href('settings', first.id).slice(1);
            }} />
          </label>
          {shown.map((g) => (
            <div key={g.label} className="set-group">
              <div className="set-group-label">{g.label}</div>
              {g.pages.map(link)}
            </div>
          ))}
          {!shown.length && <div className="set-none">Nothing matches “{q}”.</div>}
          <div className="set-foot">{link(developer)}</div>
        </nav>
        <div className="set-main" ref={main}>
          <button className="icon-btn set-close" aria-label="Close settings" onClick={close}><X size={18} /></button>
          <div className="set-body" key={page.id}>{page.render()}</div>
        </div>
      </div>
    </div>
  );
}
