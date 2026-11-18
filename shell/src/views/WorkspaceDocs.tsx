// A workspace's documents in one place: the Brief, the tech specs (each with
// where it stands) and other packages' documents (pages whose place is docs),
// and the one picked beside the list, where it is read, approved or sent back.
import type { Entity } from '@drydock/sdk';
import { View } from '../components/Catalog';
import { api, useQuery } from '../lib/api';
import { go, href } from '../lib/router';
import { inSlot, useUi } from '../lib/ui';
import { PackagePage } from './PackagePage';
import { BriefView } from './WorkspacesView';

const SPEC_STATUS: Record<string, [string, string]> = {
  draft: ['Draft', ''], checking: ['Being read', ''], checked: ['Read', ''], in_review: ['In review', ''], changes: ['Changes asked', 'a'],
  awaiting_user: ['To approve', 'a'], approved: ['Approved', 'g'], dropped: ['Dropped', ''],
};

export function WorkspaceDocs({ ws, pick }: { ws: Entity; pick?: string }) {
  const id = ws.id;
  const ui = useUi();
  const state = useQuery(() => api.call('workspaces.state', { id }), [id], ['workspaces']);
  const specs = useQuery(() => api.call('entities.query', { collection: 'specs', where: { workspace: id }, limit: 200 }).catch(() => [] as Entity[]), [id], ['specs']);
  const specTab = inSlot(ui.data, 'workspace.tabs').find((p) => p.package === 'techspec' && p.id === 'specs');
  // other packages' documents: their pages that name Docs as their place
  const others = inSlot(ui.data, 'workspace.tabs').filter((p) => p.place === 'docs' && p !== specTab);
  const list = (specs.data ?? []).filter((s) => s.props.status !== 'dropped').sort((a, b) => b.updatedAt - a.updatedAt);
  const brief = state.data?.brief.trim() ?? '';
  const open = pick ?? 'brief';
  const show = (key: string) => go('workspaces', id, 'docs', key);
  const briefStatus: [string, string] = ws.props.phase === 'active' ? ['Approved', 'g'] : brief ? ['To approve', 'a'] : ['Being written', ''];
  const row = (key: string, title: string, status: [string, string] | null, sub?: string) => (
    <button key={key} className={`ib-item${open === key ? ' on' : ''}`} aria-current={open === key ? 'true' : undefined} onClick={() => show(key)}>
      <span className="ib-text">{title}{sub && <span className="muted">{sub}</span>}</span>
      {status && <span className={`pill ${status[1]}`}>{status[0]}</span>}
    </button>
  );
  return (
    <div className={`ib${pick ? ' has-pick' : ''}`}>
      <section className="ib-list" aria-label="Documents">
        <div className="ib-head"><h2>Docs</h2><span className="muted">What the work follows</span></div>
        {row('brief', 'The Brief', briefStatus, brief ? `${brief.split(/\s+/).length} words · what the workspace is for` : 'The PM writes it from Kickoff')}
        {specTab && (
          <>
            <h3 className="ib-sub">Tech specs</h3>
            {list.length === 0 && <div className="muted ib-empty">None yet. The architect writes one before work is planned.</div>}
            {list.map((s) => row(`spec:${s.id}`, String(s.props.title), SPEC_STATUS[String(s.props.status)] ?? [String(s.props.status), ''], `${s.props.size === 'full' ? 'Full spec' : 'Design note'}${s.props.version ? ` · version ${s.props.version}` : ''}`))}
            {row('specs', 'All tech specs, and starting one', null)}
          </>
        )}
        {others.length > 0 && <h3 className="ib-sub">From packages</h3>}
        {others.map((p) => row(`page:${p.package}.${p.id}`, p.label ?? p.id, null, p.package))}
      </section>
      <section className="ib-detail" aria-label="The document">
        <a className="m-back" href={href('workspaces', id, 'docs')}>‹ Docs</a>
        {open === 'brief' && <div className="ib-pad"><BriefView id={id} /></div>}
        {open.startsWith('spec:') && <PackagePage key={open} pkg="techspec" id="spec" params={[open.slice(5)]} />}
        {open === 'specs' && specTab && <div className="ib-pad"><View pkg={specTab.package} view={specTab.view!} context={{ workspace: id }} /></div>}
        {others.filter((p) => open === `page:${p.package}.${p.id}`).map((p) => <div key={p.id} className="ib-pad"><View pkg={p.package} view={p.view!} context={{ workspace: id }} /></div>)}
      </section>
    </div>
  );
}
