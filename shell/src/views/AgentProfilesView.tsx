// Settings › Agents: named agents, each with a soul, a skill, an engine, a
// model, an autonomy level and a memory that grows from its mistakes. What an
// agent wants to keep waits here for approval; memory over budget is compacted.
import type { AgentOption, Entity, LevelTable, MemoryLine, ModelLevel, ProfileContext } from '@drydock/sdk';
import { useEffect, useState } from 'react';
import { ModelPicker } from '../components/ModelPicker';
import { api, message, useQuery } from '../lib/api';
import { go, href } from '../lib/router';

const AUTONOMY: Record<string, [string, string]> = {
  'read-only': ['Read-only', 'Looks and advises; every change it asks for is refused.'],
  ask: ['Ask me', 'Every permission it asks for comes to you.'],
  edits: ['Accept edits', 'Edits files by itself; asks you before running commands.'],
};
const SOUL_EXAMPLE = `A pragmatic senior engineer with strong taste.
Style: direct but not cold; pushes back on bad ideas; says when unsure.
Avoid: flattery, hype, over-explaining.
Stance: prefers simple systems; treats edge cases as part of the design.`;

const LEVELS: Record<ModelLevel, string> = { high: 'High', moderate: 'Moderate', light: 'Light' };

type Profile = Entity & { props: Record<string, any> };

/** What an agent runs on: its own provider and model, else the default provider's model for its level. */
function runsOn(p: Record<string, any>, o: { options: AgentOption[]; default: string | null; levels: Record<string, LevelTable> } | undefined): string {
  const level = (p.level ?? 'moderate') as ModelLevel;
  const engine = p.engine ? (o?.options.find((x) => x.id === p.engine)?.label ?? p.engine) : null;
  if (engine || p.model) return `${engine ?? 'the default provider'}, ${p.model ?? `its ${level} model`}`;
  const def = o?.options.find((x) => x.id === o.default);
  return `Default (${LEVELS[level].toLowerCase()} level): ${def ? `${def.label}, ${o!.levels[def.id]?.[level] ?? 'its default model'}` : 'no provider yet'}`;
}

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

/** How full its memory is against its budget. */
function Meter({ c }: { c: ProfileContext }) {
  const pct = Math.min(100, Math.round((c.remembered / c.budget) * 100));
  return (
    <div title={`Memory and learnings: ${c.remembered} of ${c.budget} tokens. Everything it is told: ${c.total} tokens per session.`}>
      <div className="row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
        <span className="muted">Memory {c.remembered} / {c.budget} tokens</span>
        <span className="muted">{c.total} tokens per session</span>
      </div>
      <div className="aw-bar"><div className={`aw-fill ${pct >= 100 ? 'r' : pct >= 80 ? 'a' : 'g'}`} style={{ width: `${pct}%` }} /></div>
    </div>
  );
}

// ── the form ──

function ProfileForm({ initial, soul, done, cancel }: { initial?: Profile; soul?: string; done: (id: string) => void; cancel: () => void }) {
  const p = initial?.props ?? {};
  const [f, setF] = useState({ name: p.name ?? '', soul: soul ?? '', engine: p.engine ?? '', model: p.model ?? '', level: (p.level ?? 'moderate') as ModelLevel, autonomy: p.autonomy ?? 'ask', skill: p.skill ?? '', folder: p.folder ?? '', budget: p.budget ?? 1500, approval: p.approval ?? 'approve' });
  // Default (by level), or a provider and model of its own
  const [own, setOwn] = useState(Boolean(p.engine || p.model));
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: k === 'budget' ? Number(e.target.value) : e.target.value });
  const options = useQuery(() => api.call('agents.options'), []);
  const skills = useQuery(() => api.call('entities.list', { collection: 'skills', limit: 1000 }), []);
  const [models, setModels] = useState<{ value: string; name: string }[] | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  useEffect(() => {
    setModels(null);
    setModelsError(null);
    if (own) api.call('profiles.models', { engine: f.engine || null }).then((r) => setModels(r.models), (e) => setModelsError(message(e)));
  }, [f.engine, own]);

  const save = () =>
    run('save', async () => {
      const saved = await api.call('profiles.save', { ...(initial ? { id: initial.id } : {}), name: f.name.trim(), soul: f.soul, engine: own ? f.engine || null : null, model: own ? f.model || null : null, level: f.level, autonomy: f.autonomy as 'ask', skill: f.skill || null, folder: f.folder.trim() || null, budget: f.budget, approval: f.approval as 'approve' });
      done(saved.id);
    });
  const available = options.data?.options.filter((o) => o.available) ?? [];
  const activeSkills = (skills.data ?? []).filter((s) => s.props.active).sort((a, b) => String(a.props.name).localeCompare(String(b.props.name)));

  return (
    <div className="card">
      <h2 style={{ marginTop: 0 }}>{initial ? `Edit ${p.name}` : 'New agent'}</h2>
      <div className="form" style={{ maxWidth: 'none' }}>
        <label htmlFor="pf-name">Name</label>
        <input id="pf-name" className="input" value={f.name} onChange={set('name')} placeholder="e.g. Reviewer" disabled={!!initial} title={initial ? 'Its notes folder keeps its first name' : undefined} />
        <label htmlFor="pf-soul" style={{ alignSelf: 'start', paddingTop: 6 }}>Soul</label>
        <div>
          <textarea id="pf-soul" className="input" style={{ width: '100%', minHeight: 120, resize: 'vertical' }} value={f.soul} onChange={set('soul')} placeholder={SOUL_EXAMPLE} />
          <div className="muted" style={{ fontSize: 12 }}>Who it is and how it works, in a few short lines. It follows the agent into every session. Saved as {f.name ? `Agents/${initial ? p.notes.slice(7) : f.name}/SOUL.md` : 'SOUL.md'} in your notes.</div>
        </div>
        <label htmlFor="pf-level">Level</label>
        <div className="row">
          <select id="pf-level" className="input" value={f.level} onChange={set('level')}>
            {Object.entries(LEVELS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
          <span className="muted">how strong a model it needs; each provider’s model for it is in Settings › AI accounts</span>
        </div>
        <span>Runs on</span>
        <div className="stack" style={{ gap: 4 }}>
          <label className="row" style={{ gap: 6 }}><input type="radio" name="pf-runs" checked={!own} onChange={() => setOwn(false)} /><b>Default (by level)</b><span className="muted">{runsOn({ level: f.level }, options.data)}</span></label>
          <label className="row" style={{ gap: 6 }}><input type="radio" name="pf-runs" checked={own} onChange={() => setOwn(true)} /><b>A provider and model of its own</b></label>
          {own && (
            <div className="row" style={{ paddingLeft: 22 }}>
              <select id="pf-engine" className="input" aria-label="Provider" value={f.engine} onChange={(e) => setF({ ...f, engine: e.target.value, model: '' })}>
                <option value="">The default provider</option>
                {available.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </select>
              <span style={{ flex: 1, display: 'flex' }}><ModelPicker models={models} value={f.model} onPick={(m) => setF({ ...f, model: m })} label="Model" placeholder={models ? 'Its model for the level (type to search)' : modelsError ? 'Its model for the level' : 'Asking for its models…'} /></span>
            </div>
          )}
          {own && modelsError && <div className="muted" style={{ fontSize: 12 }}>{modelsError}</div>}
        </div>
        <span>Autonomy</span>
        <div className="stack" style={{ gap: 4 }}>
          {Object.entries(AUTONOMY).map(([k, [label, desc]]) => (
            <label key={k} className="row" style={{ gap: 6 }}><input type="radio" name="pf-autonomy" checked={f.autonomy === k} onChange={() => setF({ ...f, autonomy: k })} /><b>{label}</b><span className="muted">{desc}</span></label>
          ))}
        </div>
        <label htmlFor="pf-skill">Skill</label>
        <select id="pf-skill" className="input" value={f.skill} onChange={set('skill')}>
          <option value="">None</option>
          {activeSkills.map((s) => <option key={s.id} value={s.id}>{String(s.props.name)} ({String(s.props.agent)})</option>)}
        </select>
        <label htmlFor="pf-folder">Works in</label>
        <input id="pf-folder" className="input mono" value={f.folder} onChange={set('folder')} placeholder="The library (or a folder, e.g. /Users/you/code/app)" />
        <label htmlFor="pf-budget">Memory budget</label>
        <div className="row"><input id="pf-budget" className="input" type="number" min={200} max={20000} step={100} value={f.budget} onChange={set('budget')} style={{ width: 110 }} /><span className="muted">tokens; over it, memory and learnings are compacted</span></div>
        <span>What it learns</span>
        <div className="stack" style={{ gap: 4 }}>
          <label className="row" style={{ gap: 6 }}><input type="radio" name="pf-approval" checked={f.approval === 'approve'} onChange={() => setF({ ...f, approval: 'approve' })} /><b>I approve each one</b><span className="muted">recommended</span></label>
          <label className="row" style={{ gap: 6 }}><input type="radio" name="pf-approval" checked={f.approval === 'auto'} onChange={() => setF({ ...f, approval: 'auto' })} /><b>Keep it straight away</b><span className="muted">unless the danger checks flag it</span></label>
        </div>
      </div>
      {error && <div className="error">{error}</div>}
      <div className="row" style={{ marginTop: 12, justifyContent: 'flex-end' }}>
        <button className="btn" onClick={cancel}>Cancel</button>
        <button className="btn primary" disabled={!!busy || !f.name.trim()} onClick={save}>{busy ? 'Saving…' : initial ? 'Save' : 'Create agent'}</button>
      </div>
    </div>
  );
}

// ── one agent ──

function Lines({ lines, pin, forget }: { lines: MemoryLine[]; pin?: (l: MemoryLine) => void; forget?: (l: MemoryLine) => void }) {
  if (!lines.length) return <div className="muted">Nothing yet.</div>;
  return (
    <ul style={{ margin: 0, paddingLeft: 18 }}>
      {lines.map((l) => (
        <li key={l.text} style={{ margin: '3px 0' }}>
          {l.text}{' '}
          {pin && <button className="sk-chip" style={{ padding: '0 7px' }} title={l.pinned ? 'Pinned: kept as it is when compacting' : 'Pin it: keep it as it is when compacting'} onClick={() => pin(l)}>{l.pinned ? '📌 pinned' : 'pin'}</button>}
          {forget && <button className="sk-chip" style={{ padding: '0 7px' }} title="Remove it: the agent no longer keeps it" onClick={() => forget(l)}>remove</button>}
        </li>
      ))}
    </ul>
  );
}

function ProfilePage({ id, back }: { id: string; back: () => void }) {
  const data = useQuery(() => api.call('profiles.get', { id }), [id], ['agent_profiles', 'notes', 'skills', 'assignments']);
  const proposals = useQuery(() => api.call('entities.query', { collection: 'agent_proposals', where: { profile: id, status: 'proposed' }, limit: 100 }), [id], ['agent_proposals']);
  const learned = useQuery(() => api.call('profiles.learned', { id }), [id], ['agent_proposals', 'notes']);
  const sessions = useQuery(() => api.call('entities.query', { collection: 'sessions', where: { profile: id }, limit: 20 }), [id], ['sessions']);
  const options = useQuery(() => api.call('agents.options'), []);
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [reword, setReword] = useState<Record<string, string>>({});
  const { busy, error, run } = useAction();
  const d = data.data;
  if (data.error) return <div className="error">{data.error}</div>;
  if (!d) return null;
  const p = d.profile.props as Record<string, any>;
  if (editing) return <ProfileForm initial={d.profile as Profile} soul={d.soul} done={() => (setEditing(false), data.reload())} cancel={() => setEditing(false)} />;
  const notes = String(p.notes);

  return (
    <div>
      <button className="sk-link" onClick={back}>← All agents</button>
      <div className="row" style={{ marginTop: 8 }}>
        <h2 style={{ margin: 0 }}>{p.name}</h2>
        <span className="pill">{AUTONOMY[p.autonomy]?.[0]}</span>
        <span className="spacer" />
        <button className="btn primary" onClick={() => go('agents', 'with', id)}>Start a session</button>
        <button className="btn" onClick={() => setEditing(true)}>Edit</button>
        {!confirm ? <button className="btn danger" onClick={() => setConfirm(true)}>Remove</button> : <><button className="btn danger" onClick={() => run('delete', async () => { await api.call('profiles.delete', { id }); back(); })}>Remove; keep its notes</button><button className="btn" onClick={() => setConfirm(false)}>Cancel</button></>}
      </div>
      <div className="muted" style={{ marginTop: 4 }}>Runs on {runsOn(p, options.data)}{p.folder ? `, in ${p.folder}` : ''}. Notes in <a href={href('notes', `${notes}/SOUL`)}>{notes}</a>.</div>
      {error && <div className="error">{error}</div>}

      <h3 className="sk-h">Learned by itself</h3>
      <div className="muted" style={{ fontSize: 12.5, marginBottom: 6 }}>What it proposes to keep is scored every half hour: the important is kept, the basic dropped. Remove anything you do not want it to keep.</div>
      {(() => {
        const kept = (learned.data ?? []).filter((x) => x.status === 'kept' && x.kept);
        const held = (learned.data ?? []).filter((x) => x.status === 'held').length;
        const dropped = (learned.data ?? []).filter((x) => x.status === 'dropped').length;
        return (
          <>
            {kept.length ? (
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {kept.map((x) => (
                  <li key={x.proposal} style={{ margin: '3px 0' }}>
                    {x.text} <span className="muted" style={{ fontSize: 12 }}>· {new Date(x.at).toLocaleDateString()}{x.score !== null ? ` · scored ${x.score}` : ''}{x.session ? <> · <a href={href('agents', x.session)}>from this session</a></> : null}</span>{' '}
                    <button className="sk-chip" style={{ padding: '0 7px' }} disabled={!!busy} onClick={() => run('forget', () => api.call('profiles.forget', { id, kind: x.kind, text: x.text, workspace: x.workspace }))}>remove</button>
                  </li>
                ))}
              </ul>
            ) : <div className="muted">Nothing kept by itself yet.</div>}
            {held + dropped > 0 && <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>{held ? `${held} held, kept if it comes up again` : ''}{held && dropped ? ' · ' : ''}{dropped ? `${dropped} dropped as too basic` : ''}</div>}
          </>
        );
      })()}

      {(proposals.data?.filter((x) => typeof x.props.score !== 'number').length ?? 0) > 0 && (
        <details style={{ marginTop: 10 }}>
          <summary className="muted">Not scored yet ({proposals.data!.filter((x) => typeof x.props.score !== 'number').length}): keep or turn down any now, if you like</summary>
          {proposals.data!.filter((x) => typeof x.props.score !== 'number').map((x) => (
            <div key={x.id} className="card" style={{ marginBottom: 8 }}>
              <div className="row">
                <span className="pill">{x.props.kind === 'memory' ? 'remember' : 'learning'}</span>
                {x.props.workspace ? <span className="pill" title="Told to it only on this workspace">{d.workspaces.find((w) => w.id === x.props.workspace)?.name ?? 'a workspace'}</span> : null}
                {x.props.risk !== 'none' && <span className={`pill ${x.props.risk === 'low' ? '' : 'r'}`} title={(x.props.findings as string[] | undefined)?.join('; ')}>{String(x.props.risk)} risk</span>}
                <input className="input" style={{ flex: 1 }} value={reword[x.id] ?? String(x.props.text)} onChange={(e) => setReword({ ...reword, [x.id]: e.target.value })} aria-label="What it wants to keep" />
                <button className="btn primary" disabled={!!busy} onClick={() => run('decide', () => api.call('profiles.decide', { proposal: x.id, approve: true, ...(reword[x.id] && reword[x.id] !== x.props.text ? { text: reword[x.id] } : {}) }))}>Keep</button>
                <button className="btn" disabled={!!busy} onClick={() => run('decide', () => api.call('profiles.decide', { proposal: x.id, approve: false }))}>Turn down</button>
              </div>
              {x.props.why ? <div className="muted" style={{ marginTop: 4 }}>Why: {String(x.props.why)}</div> : null}
              {(x.props.findings as string[] | undefined)?.length ? <div className="error" style={{ marginTop: 4 }}>Flagged: {(x.props.findings as string[]).join('; ')}</div> : null}
              {x.props.session ? <div className="muted" style={{ fontSize: 12 }}>From <a href={href('agents', String(x.props.session))}>this session</a></div> : null}
            </div>
          ))}
        </details>
      )}

      <h3 className="sk-h">Soul</h3>
      <div className="card" style={{ whiteSpace: 'pre-wrap' }}>{d.soul || <span className="muted">Not written yet.</span>}</div>

      <h3 className="sk-h">Learnings ({d.learnings.length})</h3>
      <Lines lines={d.learnings} pin={(l) => run('pin', () => api.call('profiles.pin', { id, text: l.text, pinned: !l.pinned }))} forget={(l) => run('forget', () => api.call('profiles.forget', { id, kind: 'learning', text: l.text }))} />
      <h3 className="sk-h">Memory ({d.memory.length})</h3>
      <Lines lines={d.memory} forget={(l) => run('forget', () => api.call('profiles.forget', { id, kind: 'memory', text: l.text }))} />

      <h3 className="sk-h">Workspaces ({d.workspaces.length})</h3>
      {d.workspaces.length ? (
        d.workspaces.map((w) => (
          <div key={w.id} style={{ marginBottom: 8 }}>
            <a href={href('workspaces', w.id)}>{w.name}</a> <span className="muted">{w.roles.join(', ')}</span>
            {w.memory.length ? <Lines lines={w.memory} forget={(l) => run('forget', () => api.call('profiles.forget', { id, kind: 'memory', text: l.text, workspace: w.id }))} /> : <div className="muted" style={{ fontSize: 12 }}>Nothing remembered about it yet; what it keeps there is told to it only there.</div>}
          </div>
        ))
      ) : (
        <div className="muted">On no workspace’s team.</div>
      )}

      <h3 className="sk-h">What it is told in every session</h3>
      <Meter c={d.context} />
      <div className="row" style={{ marginTop: 6, gap: 10, fontSize: 12 }}>
        {d.context.parts.map((x) => <span key={x.part} className="muted">{x.part} {x.tokens}</span>)}
      </div>
      <div className="row" style={{ marginTop: 8 }}>
        <span className="muted">{p.lastCompacted ? `Last compacted ${new Date(p.lastCompacted).toLocaleString()}.` : 'Never compacted.'} Compaction runs by itself when memory goes over budget.</span>
        <span className="spacer" />
        {p.lastCompacted && <button className="btn" disabled={!!busy} onClick={() => run('undo', () => api.call('profiles.undoCompact', { id }))}>Undo the last compaction</button>}
        <button className="btn" disabled={!!busy} onClick={() => run('compact', () => api.call('profiles.compact', { id }))}>{busy === 'compact' ? 'Compacting…' : 'Compact now'}</button>
      </div>

      <h3 className="sk-h">Sessions</h3>
      {sessions.data?.length ? sessions.data.map((s) => <div key={s.id}><a href={href('agents', s.id)}>{String(s.props.title)}</a> <span className="muted">{String(s.props.status)} · {new Date(s.updatedAt).toLocaleString()}</span></div>) : <div className="muted">None yet.</div>}
    </div>
  );
}

// ── the list ──

function ProfileCard({ p, open, options }: { p: Profile; open: () => void; options: { options: AgentOption[]; default: string | null; levels: Record<string, LevelTable> } | undefined }) {
  const ctx = useQuery(() => api.call('profiles.get', { id: p.id }).then((r) => r.context), [p.id], ['notes', 'agent_profiles']);
  return (
    <div className="card" role="button" tabIndex={0} style={{ cursor: 'pointer' }} onClick={open} onKeyDown={(e) => e.key === 'Enter' && open()}>
      <div className="row">
        <b style={{ fontSize: 15 }}>{p.props.name}</b>
        <span className="spacer" />
        <span className="pill">{AUTONOMY[p.props.autonomy]?.[0]}</span>
      </div>
      <div className="muted" style={{ fontSize: 12.5, margin: '4px 0 8px' }}>{runsOn(p.props, options)}</div>
      {ctx.data && <Meter c={ctx.data} />}
    </div>
  );
}

export function AgentProfilesView() {
  const list = useQuery(() => api.call('entities.list', { collection: 'agent_profiles', limit: 200 }) as Promise<Profile[]>, [], ['agent_profiles']);
  const options = useQuery(() => api.call('agents.options'), []);
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  if (open) return <div className="page"><ProfilePage id={open} back={() => setOpen(null)} /></div>;
  if (creating) return <div className="page"><ProfileForm done={(id) => (setCreating(false), setOpen(id))} cancel={() => setCreating(false)} /></div>;
  const all = (list.data ?? []).sort((a, b) => String(a.props.name).localeCompare(String(b.props.name)));
  return (
    <div className="page">
      <div className="row" style={{ marginBottom: 12 }}>
        <p className="sub" style={{ margin: 0, flex: 1 }}>Agents with their own soul, skill, level and autonomy. Each keeps a memory that grows from its mistakes: what it wants to keep waits for your approval, and it is compacted when it outgrows its budget.</p>
        <button className="btn primary" onClick={() => setCreating(true)}>New agent</button>
      </div>
      {list.error && <div className="error">{list.error}</div>}
      {list.data && !all.length && <p className="muted">No agents yet. Make one: give it a name, a soul and a skill.</p>}
      <div className="aw-grid">{all.map((p) => <ProfileCard key={p.id} p={p} open={() => setOpen(p.id)} options={options.data} />)}</div>
    </div>
  );
}
