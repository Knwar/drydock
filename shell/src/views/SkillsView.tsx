// Settings › Skills: every agent skill on this machine (Claude Code, Codex,
// Gemini CLI, the shared ~/.agents folder, Drydock's own), where it came from,
// whether it follows the Agent Skills spec, what in it looks dangerous, how
// good it is; and approving, turning off, installing after a check, AI review,
// and improving a skill with an agent.
import type { AiReview, Entity, SkillFinding, StagedSkill } from '@drydock/sdk';
import { useState } from 'react';
import { api, message, useQuery } from '../lib/api';

const AGENTS: Record<string, string> = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI', shared: 'Shared', drydock: 'Drydock' };
const SCOPES: Record<string, string> = { personal: 'your folder', synced: 'claude.ai', plugin: 'plugin', system: 'built in', drydock: 'Drydock', package: 'package' };
const HIDDEN = /[​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;
const visible = (t: string) => t.replace(HIDDEN, (c) => `<U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}>`);
const when = (iso: unknown) => (typeof iso === 'string' ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—');

type Skill = Entity & { props: Record<string, any> };
type Filter = 'all' | 'attention' | 'unreviewed' | 'spec' | 'work' | 'off';

const attention = (s: Skill) => s.props.risk === 'high' || s.props.risk === 'critical' || s.props.review === 'changed' || s.props.aiReview?.verdict === 'dangerous';

/** Run an action with busy and error state. */
function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(what);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError(message(e));
      return false;
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, run };
}

const Risk = ({ r }: { r: string }) => <span className={`pill ${r === 'none' ? 'g' : r === 'low' ? '' : r === 'medium' ? 'a' : 'r'}`} title="The worst thing the danger checks found">{r === 'none' ? 'no risk found' : `${r} risk`}</span>;
const Spec = ({ s }: { s: string }) => <span className={`pill ${s === 'pass' ? 'g' : s === 'warn' ? 'a' : 'r'}`} title="Follows the Agent Skills spec">{s === 'pass' ? 'spec ✓' : s === 'warn' ? 'spec ~' : 'spec ✗'}</span>;
const Quality = ({ score, needsWork }: { score: number; needsWork: boolean }) => (
  <>
    <span className={`pill ${needsWork ? '' : 'g'}`} title="How good it is at teaching an agent its job, by Drydock’s rules (not safety)">quality {score}</span>
    {needsWork && <span className="pill a" title="Its quality is low: open it to see what would make it better">Needs work</span>}
  </>
);
const Review = ({ r }: { r: string }) => (r === 'approved' ? <span className="pill g">approved</span> : r === 'changed' ? <span className="pill r" title="Its files changed after you approved it">changed</span> : <span className="pill">not reviewed</span>);

function Switch({ s, run }: { s: Skill; run: ReturnType<typeof useAction>['run'] }) {
  const on = Boolean(s.props.active);
  const why = s.props.toggleable ? (on ? 'On: its agent loads it. Turn it off (Drydock moves it aside; nothing is deleted).' : 'Off. Turn it back on.') : (s.props.inactiveReason ?? (s.props.scope === 'package' ? `On while the ${s.props.package} package is on: turn it off in Settings › Packages` : `Drydock does not move ${SCOPES[s.props.scope]} skills`));
  return (
    <button
      className="sk-switch"
      role="switch"
      aria-checked={on}
      aria-label={`${on ? 'Turn off' : 'Turn on'} ${s.props.name}`}
      title={why}
      disabled={!s.props.toggleable}
      onClick={(e) => {
        e.stopPropagation();
        void run(`toggle ${s.id}`, () => api.call('skills.setEnabled', { id: s.id, enabled: !on }));
      }}
    />
  );
}

function Finding({ f }: { f: SkillFinding }) {
  return (
    <div className={`sk-finding ${f.severity}`}>
      <div className="row">
        <span className={`pill ${f.severity === 'critical' || f.severity === 'high' ? 'r' : f.severity === 'medium' ? 'a' : ''}`}>{f.severity}</span>
        <span>{f.message}</span>
        <span className="muted mono">{f.file}{f.line ? `:${f.line}` : ''}</span>
        {f.engine === 'cisco' && <span className="pill">Cisco</span>}
      </div>
      {f.excerpt && <code className="sk-excerpt mono">{f.excerpt}</code>}
    </div>
  );
}

// ── staged skills: checked, installed only when the user says ──

type Stage = { stage: string; source: string; skills: StagedSkill[] };

/** done: with what was installed, or null when discarded. */
function Staged({ stage, done, was }: { stage: Stage; done: (msg: string | null) => void; was?: number }) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set(stage.skills.filter((s) => s.risk === 'none' || s.risk === 'low').map((s) => s.dir)));
  const [target, setTarget] = useState<'claude' | 'codex' | 'gemini' | 'shared'>('claude');
  const { busy, error, run } = useAction();
  return (
    <div style={{ marginTop: 12 }}>
      <div className="muted">{stage.skills.length} skill{stage.skills.length === 1 ? '' : 's'} in {stage.source}</div>
      {stage.skills.map((s) => (
        <div key={s.dir} className="sk-staged">
          <label className="row">
            <input type="checkbox" checked={picked.has(s.dir)} onChange={(e) => setPicked((p) => { const n = new Set(p); e.target.checked ? n.add(s.dir) : n.delete(s.dir); return n; })} />
            <b>{s.name}</b>
            <Risk r={s.risk} />
            <Spec s={s.spec} />
            <Quality score={s.quality.score} needsWork={s.quality.needsWork} />
            {was !== undefined && <span className="muted">was {was}</span>}
            <span className="muted mono">{s.dir}</span>
          </label>
          {s.description && <div className="muted" style={{ margin: '2px 0 0 22px' }}>{s.description}</div>}
          <div style={{ marginLeft: 22 }}>{s.findings.slice(0, 6).map((f, i) => <Finding key={i} f={f} />)}</div>
          {s.specIssues.length > 0 && <div className="muted" style={{ marginLeft: 22 }}>Spec: {s.specIssues.join('; ')}</div>}
          {s.quality.findings.length > 0 && <div className="muted" style={{ marginLeft: 22 }}>Quality: {s.quality.findings.join(' ')}</div>}
        </div>
      ))}
      <div className="row" style={{ marginTop: 10 }}>
        <label htmlFor="sk-target">Install for</label>
        <select id="sk-target" className="input" value={target} onChange={(e) => setTarget(e.target.value as typeof target)}>
          <option value="claude">Claude Code</option>
          <option value="codex">Codex</option>
          <option value="gemini">Gemini CLI</option>
          <option value="shared">Shared (~/.agents/skills)</option>
        </select>
        <span className="spacer" />
        <button className="btn" disabled={!!busy} onClick={() => run('discard', async () => { await api.call('skills.discard', { stage: stage.stage }); done(null); })}>Discard</button>
        <button className="btn primary" disabled={!!busy || picked.size === 0} onClick={() => run('install', async () => {
          const r = await api.call('skills.install', { stage: stage.stage, dirs: [...picked], target });
          done(`Installed: ${r.installed.join(', ')}`);
        })}>{busy === 'install' ? 'Installing…' : 'Install selected'}</button>
      </div>
      {error && <div className="error">{error}</div>}
    </div>
  );
}

// ── adding a skill, after a check ──

function AddSkill({ done }: { done: (msg: string) => void }) {
  const [source, setSource] = useState('');
  const [stage, setStage] = useState<Stage | null>(null);
  const { busy, error, run } = useAction();
  const check = () =>
    run('check', async () => {
      if (stage) await api.call('skills.discard', { stage: stage.stage });
      setStage(await api.call('skills.stage', { source: source.trim() }));
    });
  return (
    <div className="card" style={{ marginBottom: 14 }}>
      <div className="muted" style={{ marginBottom: 8 }}>Drydock fetches it into a holding area and checks every skill in it. Nothing is installed until you pick what to install.</div>
      <div className="row">
        <input className="input mono" style={{ flex: 1, minWidth: 220 }} placeholder="owner/repo, a GitHub folder URL, a git URL, or a folder path" value={source} onChange={(e) => setSource(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && source.trim() && check()} aria-label="Where the skill is" />
        <button className="btn primary" disabled={!!busy || !source.trim()} onClick={check}>{busy === 'check' ? 'Checking…' : 'Check'}</button>
      </div>
      {stage && <Staged key={stage.stage} stage={stage} done={(m) => (setStage(null), m && done(m))} />}
      {error && <div className="error">{error}</div>}
    </div>
  );
}

// ── one skill ──

function SkillPage({ s, cisco, back }: { s: Skill; cisco: boolean; back: () => void }) {
  const p = s.props;
  const findings: SkillFinding[] = p.findings ?? [];
  const ai: AiReview | null = p.aiReview ?? null;
  const [file, setFile] = useState<{ path: string; text: string | null; size: number; binary: boolean } | null>(null);
  const [improved, setImproved] = useState<Stage | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const { busy, error, run } = useAction();
  const files = ['SKILL.md', ...new Set(findings.map((f) => f.file).filter((f): f is string => !!f && f !== 'SKILL.md'))];
  const show = (path: string) => run('file', async () => setFile({ path, ...(await api.call('skills.file', { id: s.id, path })) }));
  return (
    <div>
      <button className="sk-link" onClick={back}>← All skills</button>
      <div className="row" style={{ marginTop: 8 }}>
        <h2 style={{ margin: 0 }}>{p.name}</h2>
        <Switch s={s} run={run} />
        <span className="spacer" />
        {p.review !== 'approved' && <button className="btn primary" disabled={!!busy} title="You have looked at it: Drydock remembers these exact files and flags any later change" onClick={() => run('approve', () => api.call('skills.approve', { id: s.id }))}>{p.review === 'changed' ? 'Approve the change' : 'Approve'}</button>}
        <button className="btn" disabled={!!busy} title="Your default agent reads it with no tools and says what it does and the risk" onClick={() => run('review', () => api.call('skills.review', { id: s.id }))}>{busy === 'review' ? 'Reviewing… (up to a minute)' : ai ? 'Review again with AI' : 'Review with AI'}</button>
        {cisco && <button className="btn" disabled={!!busy} onClick={() => run('cisco', () => api.call('skills.deepScan', { id: s.id }))}>{busy === 'cisco' ? 'Scanning…' : 'Scan with Cisco'}</button>}
      </div>
      <div className="row" style={{ marginTop: 6 }}>
        <Risk r={p.risk} />
        <Spec s={p.spec} />
        <Review r={p.review} />
        {p.quality !== undefined && <Quality score={p.quality} needsWork={!!p.needsWork} />}
        {p.active ? <span className="pill g">active</span> : <span className="pill" title={p.inactiveReason}>off{p.inactiveReason ? `: ${p.inactiveReason}` : ''}</span>}
      </div>
      {error && <div className="error">{error}</div>}
      {p.description && <p>{p.description}</p>}

      <h3 className="sk-h">Quality{p.quality !== undefined ? ` (${p.quality} of 100)` : ''}</h3>
      {p.qualityFindings?.length ? <ul style={{ margin: 0, paddingLeft: 18 }}>{p.qualityFindings.map((f: string) => <li key={f}>{f}</li>)}</ul> : <div className="muted">Nothing to improve by Drydock’s rules: it says when to use it, gives steps and examples, and how to check the work.</div>}
      <div className="row" style={{ marginTop: 8 }}>
        <button className={`btn${p.needsWork ? ' primary' : ''}`} disabled={!!busy || !!improved} title="Your default agent writes a new, better version from its files and these findings, with no tools. This skill is not changed: the new one is checked and installed only if you say so." onClick={() => run('improve', async () => (setNote(null), setImproved(await api.call('skills.improve', { id: s.id }))))}>{busy === 'improve' ? 'Writing a better version… (a few minutes)' : 'Improve with AI'}</button>
        <span className="muted">Rules only: free and instant. It says nothing about safety.</span>
      </div>
      {note && <div className="card ok" style={{ marginTop: 8 }}>{note}</div>}
      {improved && <div className="card" style={{ marginTop: 8 }}><b>A new skill, written from this one</b> (this one is unchanged)<Staged stage={improved} was={p.quality} done={(m) => (setImproved(null), setNote(m))} /></div>}

      <dl className="sk-facts">
        <dt>Agent</dt><dd>{AGENTS[p.agent]} ({SCOPES[p.scope]})</dd>
        <dt>Source</dt><dd>{p.source}</dd>
        <dt>Author</dt><dd>{p.author ?? '—'}</dd>
        {p.version && <><dt>Version</dt><dd>{p.version}</dd></>}
        {p.license && <><dt>License</dt><dd>{p.license}</dd></>}
        {p.repository && <><dt>Repository</dt><dd className="mono">{p.repository}</dd></>}
        <dt>Folder</dt><dd className="mono">{p.path}</dd>
        <dt>Size</dt><dd>{p.files} file{p.files === 1 ? '' : 's'}, SKILL.md {p.lines} lines{p.scripts ? ', ships code' : ''}</dd>
        <dt>Changed</dt><dd>{when(p.modifiedAt)}</dd>
        <dt>Approved</dt><dd>{p.approvedAt ? `${when(p.approvedAt)}${p.review === 'changed' ? ' (its files changed since)' : ''}` : 'not yet'}</dd>
        <dt>Fingerprint</dt><dd className="mono">{String(p.hash).slice(0, 16)}</dd>
      </dl>

      <h3 className="sk-h">What the checks found ({findings.length})</h3>
      {findings.length ? findings.map((f, i) => <Finding key={i} f={f} />) : <div className="muted">Nothing. Pattern checks catch the common and the careless; the AI review reads it the way an agent would.</div>}
      {p.cisco && <div className="muted">Cisco skill-scanner ran {when(p.cisco.at)}{p.cisco.current ? '' : ' on an older version of these files'}.</div>}

      <h3 className="sk-h">AI review</h3>
      {ai ? (
        <div className={`sk-review ${ai.verdict}`}>
          <div className="row">
            <b>{ai.verdict === 'safe' ? 'Looks safe' : ai.verdict === 'caution' ? 'Use with care' : 'Looks dangerous'}</b>
            <span className="muted">{ai.by} · {when(ai.at)}</span>
            {ai.hash !== p.hash && <span className="pill a">the skill changed since</span>}
          </div>
          <p style={{ margin: '6px 0' }}>{ai.summary}</p>
          {ai.concerns.length > 0 && <ul style={{ margin: 0, paddingLeft: 18 }}>{ai.concerns.map((c, i) => <li key={i}>{c}</li>)}</ul>}
        </div>
      ) : (
        <div className="muted">Not reviewed. Review with AI runs your default agent on it with no tools, and passes the skill as data, not instructions.</div>
      )}

      <h3 className="sk-h">Agent Skills spec</h3>
      {p.specIssues?.length ? <ul style={{ margin: 0, paddingLeft: 18 }}>{p.specIssues.map((i: string) => <li key={i}>{i}</li>)}</ul> : <div className="muted">Follows it: name, description and layout as agentskills.io/specification asks.</div>}

      <h3 className="sk-h">Files</h3>
      <div className="row">{files.map((f) => <button key={f} className={`sk-chip${file?.path === f ? ' on' : ''}`} onClick={() => show(f)}>{f}</button>)}</div>
      {file && (file.text === null ? <div className="muted">{file.binary ? 'A binary file' : 'Too big to show'} ({file.size} bytes)</div> : <pre className="sk-file mono">{visible(file.text)}</pre>)}
    </div>
  );
}

// ── the list ──

export function SkillsView() {
  const list = useQuery(() => api.call('entities.list', { collection: 'skills', limit: 1000 }) as Promise<Skill[]>, [], ['skills']);
  const status = useQuery(() => api.call('skills.status'), [], ['skills']);
  const [agent, setAgent] = useState('all');
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  const all = list.data ?? [];
  const cisco = status.data?.cisco ?? null;
  const open = all.find((s) => s.id === openId);
  if (open) return <div className="page"><SkillPage s={open} cisco={!!cisco} back={() => setOpenId(null)} /></div>;

  const shown = all
    .filter((s) => agent === 'all' || s.props.agent === agent)
    .filter((s) => filter === 'all' || (filter === 'attention' ? attention(s) : filter === 'off' ? !s.props.active : filter === 'spec' ? s.props.spec === 'fail' : filter === 'work' ? s.props.needsWork : s.props.review !== 'approved'))
    .filter((s) => !q || `${s.props.name} ${s.props.description ?? ''} ${s.props.source}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => Number(attention(b)) - Number(attention(a)) || String(a.props.name).localeCompare(String(b.props.name)));
  const agents = ['all', ...Object.keys(AGENTS).filter((a) => all.some((s) => s.props.agent === a))];
  const stat = (n: number, label: string, f: Filter, warn = false) => (
    <button className={`sk-stat${warn && n ? ' warn' : ''}`} onClick={() => setFilter(f)}><b>{n}</b><span>{label}</span></button>
  );

  return (
    <div className="page">
      <div className="row" style={{ marginBottom: 12 }}>
        <div>
          <b>Agent skills on this machine</b>
          <div className="muted" style={{ fontSize: 12.5 }}>
            Checked {when(status.data?.scannedAt)} ·{' '}
            {cisco ? <span className="pill g" title={cisco.path}>Cisco skill-scanner ready</span> : <span className="pill" title="Drydock’s own checks run either way. For deeper checks: uv tool install cisco-ai-skill-scanner (or pipx install cisco-ai-skill-scanner)">Cisco skill-scanner not installed</span>}
          </div>
        </div>
        <span className="spacer" />
        <button className="btn" disabled={!!busy} onClick={() => run('scan', () => api.call('skills.scan'))}>{busy === 'scan' ? 'Scanning…' : 'Scan now'}</button>
        <button className="btn primary" onClick={() => setAdding(!adding)}>{adding ? 'Close' : 'Add a skill'}</button>
      </div>
      {note && <div className="card ok" style={{ marginBottom: 12 }}>{note}</div>}
      {adding && <AddSkill done={(m) => (setAdding(false), setNote(m))} />}
      {(error || list.error) && <div className="error">{error ?? list.error}</div>}

      <div className="sk-stats">
        {stat(all.length, 'skills', 'all')}
        {stat(all.filter((s) => s.props.active).length, 'active', 'all')}
        {stat(all.filter(attention).length, 'need attention', 'attention', true)}
        {stat(all.filter((s) => s.props.spec === 'fail').length, 'break the spec', 'spec', true)}
        {stat(all.filter((s) => s.props.needsWork).length, 'need work', 'work')}
      </div>
      <div className="row">
        <div className="row" role="tablist" aria-label="Agent" style={{ gap: 4 }}>
          {agents.map((a) => <button key={a} role="tab" aria-selected={agent === a} className={`sk-chip${agent === a ? ' on' : ''}`} onClick={() => setAgent(a)}>{a === 'all' ? 'All' : AGENTS[a]}</button>)}
        </div>
        <span className="spacer" />
        <select className="input" aria-label="Show" value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
          <option value="all">Everything</option>
          <option value="attention">Needs attention</option>
          <option value="unreviewed">Not approved</option>
          <option value="spec">Breaks the spec</option>
          <option value="work">Needs work</option>
          <option value="off">Off</option>
        </select>
      </div>
      <input className="input" style={{ width: '100%', marginTop: 8 }} placeholder="Search skills" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search skills" />
      <div className="sk-list">
        {list.data && shown.length === 0 && <div className="sk-item muted" style={{ cursor: 'default' }}>{all.length ? 'Nothing matches.' : 'No skills found yet. Scan now, or add one.'}</div>}
        {shown.map((s) => (
          <div key={s.id} className={`sk-item${s.props.active ? '' : ' off'}`} role="button" tabIndex={0} onClick={() => setOpenId(s.id)} onKeyDown={(e) => e.key === 'Enter' && setOpenId(s.id)}>
            <div className="sk-name">{s.props.name} <span className="muted">{AGENTS[s.props.agent]} · {SCOPES[s.props.scope]}</span></div>
            <div className="sk-badges"><Risk r={s.props.risk} /><Spec s={s.props.spec} /><Review r={s.props.review} />{s.props.quality !== undefined && <Quality score={s.props.quality} needsWork={!!s.props.needsWork} />}<Switch s={s} run={run} /></div>
            <div className="sk-desc">{s.props.description ?? 'No description'}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
