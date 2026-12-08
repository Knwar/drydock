// Everything Drydock is doing for a workspace that is not a task on its board
// (docs/plain-language-plan.md, R2, "Also running"): agents at other work (the
// PM in its chat, a reviewer), tests running on a change, its Flutter being
// made ready, a run on a device, a request waiting on the user. Each says what
// it is in plain words, with the exact record beside it. Read fresh each time
// from what the daemon already keeps; nothing is stored for it.
import { stepWords, accessWords, type ChecksRun, type Entity, type Process, type TaskLine, type TaskNow, type WorkingNow, type WorkspaceTasks } from '@drydock/sdk';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Agents } from './agents.js';
import type { DeviceRuns } from './devices.js';
import type { Pm } from './pm.js';
import type { Store } from './store.js';
import type { FlutterCopies } from './toolchains.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;

export interface ProcessesDeps {
  store: Store;
  pm: Pm;
  agents: Agents;
  devices: DeviceRuns;
  flutter?: FlutterCopies;
  /** where the Flutter copies live, to tell when one was made */
  toolchains?: string;
}

const recent = (iso: string | null | undefined, within: number, now: number) => !!iso && now - Date.parse(iso) < within;

/** A workspace's processes, the running and the waiting first. */
export async function processesOf(d: ProcessesDeps, wsId: string, now = Date.now()): Promise<Process[]> {
  const w = d.store.index.get('workspaces', wsId);
  if (!w) return [];
  const out: Process[] = [];

  // agents at work that is not a board task: the PM in its chat, reviews, specs
  for (const r of (await d.pm.activity(wsId)).working) {
    if (r.scope.startsWith('cards/')) continue;
    let detail: string | null = null;
    try {
      const t = d.agents.transcript(r.session, 0);
      const last = [...t.entries].reverse().find((e) => e.kind === 'tool');
      detail = (last && stepWords(last)?.detail) ?? null;
    } catch {}
    const waiting = r.status === 'waiting';
    out.push({ id: `agent:${r.session}`, kind: 'agent', title: `${r.agent}: ${r.where === 'Chat' ? 'in the chat' : r.where}`, state: waiting ? 'waiting' : 'running', say: r.doing ?? 'Starting', figure: null, progress: null, detail, since: r.started, href: `agents/${r.session}` });
  }

  // tests on agents' changes: running now, or finished in the last hour
  for (const cs of d.store.index.query('changesets', { workspace: `workspaces/${wsId}` }, 500)) {
    const run = cs.props.checks as ChecksRun | undefined;
    if (!run || (run.status !== 'running' && !recent(run.at, HOUR, now))) continue;
    const title = `Tests on “${titleOf(d.store, cs)}”`;
    if (run.status === 'running') {
      out.push({ id: `checks:${cs.id}`, kind: 'checks', title, state: 'running', say: 'Running the project’s tests on this change before it reaches you.', figure: null, progress: null, detail: null, since: run.at, href: `pr/${cs.id}` });
      continue;
    }
    const passed = run.results.filter((x) => x.ok).length;
    const failed = run.results.filter((x) => !x.ok);
    out.push({
      id: `checks:${cs.id}`,
      kind: 'checks',
      title,
      state: run.status === 'passed' ? 'done' : 'failed',
      say: run.status === 'passed' ? 'Every test passed, so the change is ready for review.' : `${failed.map((x) => x.name).join(', ')} failed, so the change went back to its agent to fix.`,
      figure: `${passed} of ${run.results.length} pass`,
      progress: { done: passed, total: run.results.length },
      detail: run.results.map((x) => `${x.ok ? 'ok  ' : 'FAIL'} ${x.name}: ${x.command} (${Math.round(x.ms / 100) / 10}s)`).join('\n') || null,
      since: run.at,
      href: `pr/${cs.id}`,
    });
  }

  // the workspace's own Flutter, while it is made, when it failed, or made in the last day
  if (d.flutter) {
    const folder = typeof w.props.folder === 'string' ? w.props.folder : null;
    const busy = d.flutter.busy(wsId);
    const st = d.flutter.state(wsId, folder, typeof w.props.flutterVersion === 'string' ? w.props.flutterVersion : null);
    if (busy) {
      out.push({ id: 'toolchain:flutter', kind: 'toolchain', title: `Flutter ${busy.version} for this workspace`, state: 'running', say: busy.download ? 'Downloading it, once: every agent here shares it. Your own Flutter is not touched. It takes a few minutes.' : 'Making this workspace’s own copy of your Flutter; it takes a few seconds.', figure: null, progress: null, detail: `copy: ${d.flutter.dirOf(wsId)}`, since: busy.at, href: null });
    } else if (st.error) {
      out.push({ id: 'toolchain:flutter', kind: 'toolchain', title: 'Flutter for this workspace', state: 'failed', say: 'It could not be made ready, so agents here cannot build the app yet. Check the version in Workspace settings › How work gets done.', figure: null, progress: null, detail: st.error, since: null, href: null });
    } else if (st.copy && d.toolchains) {
      const stamp = join(d.toolchains, wsId, 'flutter.json');
      const at = existsSync(stamp) ? statSync(stamp).mtime.toISOString() : null;
      if (recent(at, DAY, now)) out.push({ id: 'toolchain:flutter', kind: 'toolchain', title: `Flutter ${st.copy} for this workspace`, state: 'done', say: 'Ready: agents here build with it. Your own Flutter is not touched.', figure: null, progress: null, detail: `copy: ${d.flutter.dirOf(wsId)}`, since: at, href: null });
    }
  }

  // a run on a device: running, ended in the last day, or ready when the user is
  try {
    const run = d.devices.status(wsId);
    const { command } = d.devices.settings(wsId);
    if (run.running) out.push({ id: 'device', kind: 'device', title: `Run on ${run.device ?? 'a device'}`, state: 'running', say: 'Putting the app on the device, as you, outside the sandbox.', figure: null, progress: null, detail: run.lines.slice(-20).join('\n') || run.command, since: run.startedAt ? new Date(run.startedAt).toISOString() : null, href: null });
    else if (run.endedAt && now - run.endedAt < DAY) out.push({ id: 'device', kind: 'device', title: `Run on ${run.device ?? 'a device'}`, state: run.exitCode === 0 ? 'done' : 'failed', say: run.exitCode === 0 ? 'It finished.' : 'It failed: see what it printed in Workspace settings › Run on a device.', figure: null, progress: null, detail: run.lines.slice(-20).join('\n') || run.command, since: new Date(run.endedAt).toISOString(), href: null });
    else if (command) out.push({ id: 'device', kind: 'device', title: 'Run on a device', state: 'idle', say: 'Ready when you are. Only you can start it, from Workspace settings or your phone.', figure: null, progress: null, detail: command, since: null, href: null });
  } catch {}

  // what agents asked for and waits on the user
  for (const p of d.store.index.query('posts', { scope: `workspaces/${wsId}` }, 2000)) {
    const c = p.props.card as { kind?: string; data?: { folder: string | null; domain: string | null; why: string; say?: string; status: string } } | undefined;
    if (c?.kind !== 'access' || c.data?.status !== 'asked') continue;
    const words = accessWords({ agent: String(p.props.authorName), folder: c.data.folder, domain: c.data.domain, say: c.data.say ?? null, why: c.data.why });
    out.push({ id: `access:${p.id}`, kind: 'access', title: words.question, state: 'waiting', say: `${words.forWhat} It waits for your answer.`, figure: null, progress: null, detail: c.data.why, since: String(p.props.at), href: `workspaces/${wsId}/chat/${p.id}` });
  }

  const order = { waiting: 0, running: 1, failed: 2, idle: 3, done: 4 } as const;
  return out.sort((a, b) => order[a.state] - order[b.state] || (b.since ?? '').localeCompare(a.since ?? ''));
}

function titleOf(store: Store, cs: Entity): string {
  const scope = String(cs.props.scope ?? '');
  const m = /^cards\/(.+)$/.exec(scope);
  const card = m ? store.index.get('cards', m[1]) : null;
  return String(card?.props.title ?? cs.props.title ?? 'a change');
}

type Criterion = { text: string; done: boolean };
const criteriaOf = (v: unknown): Criterion[] => (Array.isArray(v) ? v.map((c) => (typeof c === 'string' ? { text: c, done: false } : { text: String((c as Criterion).text ?? ''), done: Boolean((c as Criterion).done) })).filter((c) => c.text) : []);
const firstSentence = (v: unknown) => {
  const t = String(v ?? '').replace(/[#*_`>]/g, '').replace(/\s+/g, ' ').trim();
  return t ? (/^[^.!?]+[.!?]/.exec(t)?.[0] ?? t).slice(0, 200) : null;
};

/** The tasks agents are doing in a workspace now, with their checklist and latest update. */
async function tasksNow(d: ProcessesDeps, w: Entity): Promise<TaskNow[]> {
  const project = String(w.props.name ?? w.id);
  const out: TaskNow[] = [];
  for (const r of (await d.pm.activity(w.id)).working) {
    const m = /^cards\/(.+)$/.exec(r.scope);
    const card = m ? d.store.index.get('cards', m[1]) : null;
    const crit = criteriaOf(card?.props.criteria);
    const last = d.store.index
      .query('posts', { scope: r.scope }, 500)
      .filter((p) => String(p.props.author).startsWith('agent:') && p.props.attention !== 'needs-you' && (p.props.kind === 'line' || p.props.kind === 'text'))
      .sort((x, y) => String(x.props.at).localeCompare(String(y.props.at)))
      .at(-1);
    out.push({
      workspace: w.id,
      project,
      session: r.session,
      agent: r.agent,
      title: card ? String(card.props.title) : r.where === 'Chat' ? 'In the chat' : r.where,
      card: card?.id ?? null,
      why: card ? firstSentence(card.props.description) : null,
      doing: r.doing,
      waiting: r.status === 'waiting',
      started: r.started,
      criteria: crit.length ? { done: crit.filter((c) => c.done).length, total: crit.length, next: crit.find((c) => !c.done)?.text ?? null } : null,
      said: last ? { text: String(last.props.text ?? '').split('\n')[0].slice(0, 240), at: String(last.props.at) } : null,
    });
  }
  // what waits on the user first, then the newest
  return out.sort((x, y) => Number(y.waiting) - Number(x.waiting) || String(y.started ?? '').localeCompare(String(x.started ?? '')));
}

/** What is being worked on across every project now, for Home: no history and no queue. */
export async function workingNow(d: ProcessesDeps, now = Date.now()): Promise<WorkingNow> {
  const out: WorkingNow = { tasks: [], others: [] };
  for (const w of d.store.index.list('workspaces', 500, 0)) {
    if (w.props.status === 'archived') continue;
    const project = String(w.props.name ?? w.id);
    out.tasks.push(...(await tasksNow(d, w)));
    // other work: running or waiting, not agents (they are the tasks above) and not what ended or sits ready
    for (const p of await processesOf(d, w.id, now)) if (p.kind !== 'agent' && (p.state === 'running' || p.state === 'waiting')) out.others.push({ ...p, workspace: w.id, project });
  }
  out.tasks.sort((x, y) => Number(y.waiting) - Number(x.waiting) || String(y.started ?? '').localeCompare(String(x.started ?? '')));
  return out;
}

/** A workspace's tasks: now, the queue in order, and what finished, newest first, a page at a time. */
export async function workspaceTasks(d: ProcessesDeps, wsId: string, o: { next: number; done: number; before?: string }, now = Date.now()): Promise<WorkspaceTasks> {
  const w = d.store.index.get('workspaces', wsId);
  if (!w) throw new Error(`there is no workspace ${wsId}`);
  const cards = d.store.index.query('cards', { workspace: wsId }, 5000);
  const sets = d.store.index.query('changesets', { workspace: `workspaces/${wsId}` }, 5000);
  const line = (c: Entity): TaskLine => ({
    card: c.id,
    title: String(c.props.title),
    why: firstSentence(c.props.description),
    size: typeof c.props.size === 'string' ? c.props.size : null,
    criteria: criteriaOf(c.props.criteria),
    finished: c.props.lane === 'done' && typeof c.props.laneSince === 'string' ? c.props.laneSince : null,
    changes: c.props.lane === 'done' ? sets.filter((s) => s.props.scope === `cards/${c.id}`).sort((x, y) => Number(x.props.version ?? 0) - Number(y.props.version ?? 0)).map((s) => ({ id: s.id, version: typeof s.props.version === 'number' ? s.props.version : null, status: String(s.props.status ?? '') })) : [],
  });
  const done = cards.filter((c) => c.props.lane === 'done').sort((x, y) => String(y.props.laneSince ?? '').localeCompare(String(x.props.laneSince ?? '')));
  const page = o.before ? done.filter((c) => String(c.props.laneSince ?? '') < o.before!) : done;
  return {
    now: await tasksNow(d, w),
    next: cards.filter((c) => c.props.lane === 'queued').sort((x, y) => Number(x.props.order ?? 0) - Number(y.props.order ?? 0)).slice(0, o.next).map(line),
    done: page.slice(0, o.done).map(line),
    doneTotal: done.length,
    doneThisWeek: done.filter((c) => now - Date.parse(String(c.props.laneSince ?? '')) < 7 * DAY).length,
  };
}
