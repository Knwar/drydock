// Tech spec's logic. A spec is the technical design of one piece of work in a
// workspace: the PM starts it before planning, the architect (or the PM)
// writes it in its scope (specs/<id>) with its decisions as numbered records,
// submits it; the PM hands it to the team's reviewer, who approves it for the
// user or sends it back; the user approves it. While a spec is in progress
// the plan waits, and a new plan is proposed only from an approved spec. A
// card's agent is told the decisions in force.

const IN_PROGRESS = ['draft', 'in_review', 'changes', 'awaiting_user'];
const STATUS: Record<string, string> = { draft: 'being written', in_review: 'with the reviewer', changes: 'sent back for changes', awaiting_user: 'waiting for the user', approved: 'approved', dropped: 'dropped' };

/** The headings each size needs: one of the names in each group. */
const HEADINGS: Record<'note' | 'full', string[][]> = {
  note: [['Approach', 'Design', 'Change'], ['Risks']],
  full: [['Context', 'Background'], ['Goals'], ['Design', 'Architecture', 'Approach'], ['Alternatives', 'Options'], ['Risks'], ['Testing', 'Test plan', 'Verification'], ['Rollout', 'Release', 'Migration'], ['Open questions']],
};

const fail = (msg: string): never => {
  throw new Error(msg);
};
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const now = () => new Date().toISOString();
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** How much of a review or of the user's comments a wake quotes: a wake is at most 4,000 characters. */
const WAKE_QUOTE = 2500;

/** What a spec's text lacks for its size: the heading groups with no match. */
function missing(text: string, size: 'note' | 'full'): string[] {
  const heads = [...text.matchAll(/^#{1,4}\s+(.+?)\s*#*\s*$/gm)].map((m) => m[1].toLowerCase());
  return HEADINGS[size].filter((group) => !heads.some((h) => group.some((g) => h.startsWith(g.toLowerCase())))).map((group) => group.join(' or '));
}

/** A spec longer than this is read a section at a time: an agent's tool results are capped, and a long one is cut or spilled to a file. */
const WHOLE_TEXT = 12_000;

/** The sections of a spec's text: each heading with where its section starts and ends (up to the next heading as high or higher). */
function sections(text: string) {
  const lines = text.split('\n');
  const heads = lines.flatMap((l, i) => {
    const m = /^(#{1,4})\s+(.+?)\s*#*\s*$/.exec(l);
    return m ? [{ level: m[1].length, heading: m[2], line: i }] : [];
  });
  return heads.map((h, k) => {
    const next = heads.slice(k + 1).find((x) => x.level <= h.level);
    const end = next ? next.line : lines.length;
    return { ...h, end, chars: lines.slice(h.line, end).join('\n').length };
  });
}

/** The section a name means: its heading exactly, else the first that starts with it (case aside). */
function sectionOf(text: string, name: string) {
  const all = sections(text);
  const want = name.replace(/^#+\s*/, '').trim().toLowerCase();
  return all.find((x) => x.heading.toLowerCase() === want) ?? all.find((x) => x.heading.toLowerCase().startsWith(want)) ?? fail(`there is no section "${name}"; the sections are: ${all.map((x) => x.heading).join('; ')}`);
}

const userOnly = (ctx: any) => {
  if (ctx.caller?.kind === 'agent') fail('the user decides this, not an agent');
};

/** Whether new work in a workspace waits for an approved spec (on unless the user turned it off there). */
async function required(ctx: any, workspace: string): Promise<boolean> {
  return (await ctx.host.get('spec_settings', workspace))?.props.required !== false;
}

const specsOf = (ctx: any, workspace: string) => ctx.host.query('specs', { workspace }, { limit: 500 });
const newest = (xs: any[]) => [...xs].sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
const inProgress = async (ctx: any, workspace: string) => newest((await specsOf(ctx, workspace)).filter((s: any) => IN_PROGRESS.includes(s.props.status)));

/** The spec a tool is about: the one named, the one whose scope the agent works in, or its workspace's spec in progress. */
async function specFor(ctx: any, id: unknown): Promise<any> {
  const named = str(id) || (String(ctx.caller?.scope ?? '').startsWith('specs/') ? String(ctx.caller.scope).slice('specs/'.length) : '');
  if (named) return (await ctx.host.get('specs', named)) ?? fail('there is no such spec');
  const ws = ctx.caller?.workspace;
  return (ws && (await inProgress(ctx, ws))) ?? fail('there is no spec in progress here: the PM starts one with techspec.start');
}

/** The spec's author: the architect working in its scope, or a PM, lead or senior of its workspace. */
function authorOnly(ctx: any, spec: any) {
  const c = ctx.caller;
  if (c?.kind !== 'agent') return;
  const ok = c.workspace === spec.props.workspace && (c.scope === `specs/${spec.id}` || c.pm || ['lead', 'senior'].includes(c.role));
  if (!ok) fail('only the spec’s author writes it: the architect working on it, or the workspace’s PM');
}

async function post(ctx: any, workspace: string, summary: string, opts: { card?: string; text?: string; wake?: string } = {}) {
  return ctx.host.post({ scope: `workspaces/${workspace}`, summary, ...(opts.card ? { card: { kind: 'spec', data: { spec: opts.card } } } : { text: opts.text ?? summary }), ...(opts.wake ? { wake: opts.wake } : {}) });
}

/** The agents on a workspace's team (not in its teams), with their role and skill. */
async function teamOf(ctx: any, workspace: string) {
  const out: { profile: string; name: string; role: string; skill: string | null }[] = [];
  for (const a of await ctx.host.query('assignments', { scope: `workspaces/${workspace}` }, { limit: 200 })) {
    const p = await ctx.host.get('agent_profiles', String(a.props.profile));
    if (!p) continue;
    const skill = p.props.skill ? await ctx.host.get('skills', String(p.props.skill)) : null;
    out.push({ profile: p.id, name: String(p.props.name), role: String(a.props.role), skill: skill ? String(skill.props.name) : null });
  }
  return out;
}

const decisionsOf = async (ctx: any, workspace: string) => (await ctx.host.query('spec_decisions', { workspace }, { limit: 1000 })).sort((a: any, b: any) => a.props.number - b.props.number);
const adrLine = (d: any) => `ADR-${d.props.number} ${d.props.title}: ${cut(String(d.props.decision), 200)}`;

/** What the PM is told about specs on each run in its workspace. */
async function pmContext(ctx: any, workspace: string): Promise<string | null> {
  if (!(await required(ctx, workspace))) return null;
  const all = await specsOf(ctx, workspace);
  const open = newest(all.filter((s: any) => IN_PROGRESS.includes(s.props.status)));
  const team = await teamOf(ctx, workspace);
  const architects = team.filter((m) => m.skill === 'architect').map((m) => m.name);
  const reviewers = team.filter((m) => m.role === 'reviewer').map((m) => m.name);
  const lines = ['Tech specs: new work is planned only from an approved tech spec. Before you plan a piece of work (plan.propose, or plan.revise for new work), start its spec with techspec.start (size note: a half-page design note for a small change; full: a new system or a big change).'];
  lines.push(architects.length ? `Your architect: ${architects.join(', ')}. Have them write it: delegate with scope specs/<id>.` : 'Your team has no architect: for software work of any size, propose one with propose_members (role senior, skill architect); until then, write the spec yourself in its scope.');
  lines.push(reviewers.length ? `Your reviewer${reviewers.length > 1 ? 's' : ''} (${reviewers.join(', ')}) review${reviewers.length > 1 ? '' : 's'} it before the user.` : 'With no reviewer on the team, a submitted spec goes straight to the user.');
  if (open) lines.push(`In progress: "${open.props.title}" (specs/${open.id}, ${open.props.size}), ${STATUS[open.props.status]}${open.props.status === 'changes' && (open.props.reviewComments || open.props.comments) ? `: ${cut(String(open.props.comments ?? open.props.reviewComments), 600)}` : ''}. Plans wait for it.`);
  const ready = all.filter((s: any) => s.props.status === 'approved' && !s.props.planned);
  if (ready.length) lines.push(`Approved and not yet planned: ${ready.map((s: any) => `"${s.props.title}" (specs/${s.id})`).join(', ')}. Plan from it: read it with techspec.read; make each unknown it lists a spike card in the first phase; point each card's description at the section it implements; take criteria from its testing section.`);
  return lines.join('\n');
}

/** What the architect (or reviewer) working in a spec's scope is told. */
async function specContext(ctx: any, spec: any, profile: string | null): Promise<string> {
  const ws = await ctx.host.get('workspaces', spec.props.workspace);
  const decisions = (await decisionsOf(ctx, spec.props.workspace)).filter((d: any) => d.props.status === 'accepted');
  const mine = profile && profile === spec.props.author;
  const lines = [`The tech spec: "${spec.props.title}" (${spec.props.size === 'note' ? 'a design note' : 'a full spec'}), ${STATUS[spec.props.status]}${spec.props.version ? `, version ${spec.props.version}` : ''}.`];
  lines.push(`The workspace: ${ws?.props.name ?? spec.props.workspace}. Read its Brief first, with read_brief.${spec.props.idea ? ` It comes from the idea ideas/${spec.props.idea}: read its board with ideaboard.read.` : ''}`);
  if (decisions.length) lines.push('Decisions in force (record new ones with techspec.decide; one may replace an earlier one):', ...decisions.map(adrLine));
  if (['draft', 'changes'].includes(spec.props.status)) {
    if (spec.props.status === 'changes') lines.push(`Sent back: ${spec.props.comments ?? spec.props.reviewComments ?? ''}`);
    lines.push(`Write it with techspec.write (the whole text; ${spec.props.size === 'note' ? 'headings Approach and Risks' : 'headings Context, Goals and non-goals, Design, Alternatives, Risks, Testing, Rollout, Open questions'}), record each real choice with techspec.decide, then submit it with techspec.submit. Follow the architect skill.`);
  } else if (spec.props.status === 'in_review' && !mine) {
    lines.push('You are asked to review it. Read it with techspec.read, check it against the Brief and the code, then give your verdict with techspec.review (approve, or changes with what to change, blocking first). Follow the spec-review skill.');
  }
  const text = String(spec.props.text ?? '');
  if (text.length > WHOLE_TEXT) lines.push(`Its text is long (${text.length.toLocaleString('en')} characters). Its sections: ${sections(text).map((x) => x.heading).join('; ')}. Read and revise it a section at a time (section, in techspec.read and techspec.write).`);
  else if (text) lines.push(`Its text now:\n${text}`);
  return lines.join('\n');
}

/** What an agent on a card is told: the spec it implements and the decisions in force. */
async function cardContext(ctx: any, workspace: string): Promise<string | null> {
  const spec = newest((await specsOf(ctx, workspace)).filter((s: any) => s.props.status === 'approved'));
  if (!spec) return null;
  const decisions = (await decisionsOf(ctx, workspace)).filter((d: any) => d.props.status === 'accepted').slice(-12);
  return [`This work follows the approved tech spec "${spec.props.title}" (read it with techspec.read when your card touches its design; do not depart from it without saying so).`, ...(decisions.length ? ['Decisions in force:', ...decisions.map(adrLine)] : [])].join('\n');
}

export default {
  hooks: {
    async 'agent.run.before'(payload: any, ctx: any) {
      const session = await ctx.host.get('sessions', payload.session.id);
      const scope = String(session?.props.scope ?? '');
      const profile = session?.props.profile ? String(session.props.profile) : null;
      let text: string | null = null;
      if (scope.startsWith('specs/')) {
        const spec = await ctx.host.get('specs', scope.slice('specs/'.length));
        if (spec) text = await specContext(ctx, spec, profile);
      } else if (scope.startsWith('workspaces/')) {
        const ws = scope.slice('workspaces/'.length);
        const p = profile ? await ctx.host.get('agent_profiles', profile) : null;
        if (p?.props.pm === ws) text = await pmContext(ctx, ws);
      } else if (scope.startsWith('cards/')) {
        const card = await ctx.host.get('cards', scope.slice('cards/'.length)).catch(() => null);
        if (card?.props.workspace) text = await cardContext(ctx, String(card.props.workspace));
      }
      if (!text) return;
      return { value: { ...payload, context: [...payload.context, { source: 'techspec', text }] } };
    },

    async 'tool.call.before'(payload: any, ctx: any) {
      if (!['plan.propose', 'plan.revise'].includes(payload.tool) || payload.caller?.kind !== 'agent') return;
      const sid = /^session:(.+)$/.exec(String(payload.caller.id))?.[1];
      const session = sid ? await ctx.host.get('sessions', sid) : null;
      const scope = String(session?.props.scope ?? '');
      if (!scope.startsWith('workspaces/')) return;
      const ws = scope.slice('workspaces/'.length);
      if (!(await required(ctx, ws))) return;
      const all = await specsOf(ctx, ws);
      const open = newest(all.filter((s: any) => IN_PROGRESS.includes(s.props.status)));
      if (open) return { veto: { code: 'spec-in-progress', message: `the tech spec "${open.props.title}" is ${STATUS[open.props.status]}: plan once the user approves it` } };
      if (payload.tool === 'plan.propose' && !all.some((s: any) => s.props.status === 'approved' && !s.props.planned))
        return { veto: { code: 'spec-needed', message: 'plan new work from an approved tech spec: start one with techspec.start (size note for a small change), and propose the plan once the user approves it' } };
    },

    async 'entity.save.after'(event: any, ctx: any) {
      const plan = event.payload.entity;
      if (plan.collection !== 'plans' || plan.props.status !== 'approved' || event.payload.previous?.props.status === 'approved') return;
      for (const s of await specsOf(ctx, String(plan.props.workspace))) if (s.props.status === 'approved' && !s.props.planned) await ctx.host.save({ collection: 'specs', id: s.id, props: { ...s.props, planned: plan.id }, ifHash: s.hash });
    },
  },

  tools: {
    async start(args: any, ctx: any) {
      const c = ctx.caller;
      if (c?.kind !== 'agent' || !c.pm || !c.workspace) fail('only the workspace’s PM starts a tech spec');
      const title = str(args?.title) || fail('give it a title: the piece of work it designs');
      const size = args?.size === 'note' ? 'note' : args?.size === 'full' ? 'full' : fail('size is note (a small change) or full (a new system or a big change)');
      const open = await inProgress(ctx, c.workspace);
      if (open) fail(`"${open.props.title}" (specs/${open.id}) is ${STATUS[open.props.status]}: finish it first, or ask the user to drop it`);
      const spec = await ctx.host.save({ collection: 'specs', props: { workspace: c.workspace, title, size, status: 'draft', version: 0, by: c.name ?? 'PM', ...(str(args?.idea) ? { idea: str(args.idea) } : {}) } });
      await post(ctx, c.workspace, `${c.name ?? 'The PM'} started the tech spec: ${title}`);
      const architects = (await teamOf(ctx, c.workspace)).filter((m) => m.skill === 'architect').map((m) => m.name);
      return { spec: spec.id, scope: `specs/${spec.id}`, architects, next: architects.length ? `delegate to ${architects[0]} with scope specs/${spec.id}` : 'write it yourself with techspec.write, or propose an architect' };
    },

    async write(args: any, ctx: any) {
      const spec = await specFor(ctx, args?.spec);
      authorOnly(ctx, spec);
      if (!['draft', 'changes'].includes(spec.props.status)) fail(`the spec is ${STATUS[spec.props.status]}: it is written while it is a draft or sent back`);
      let text = str(args?.text) || fail(str(args?.section) ? 'give the section’s new text' : 'give the whole spec, in Markdown');
      // one section: its heading stays, its body is replaced
      if (str(args?.section)) {
        const whole = String(spec.props.text ?? '');
        const sec = sectionOf(whole, str(args.section));
        const lines = whole.split('\n');
        const body = text.replace(/^#{1,4}\s+.*\n?/, '').replace(/\n+$/, '');
        text = [...lines.slice(0, sec.line + 1), body, '', ...lines.slice(sec.end)].join('\n').replace(/\n{3,}/g, '\n\n').trim();
      }
      const lacks = missing(text, spec.props.size);
      if (lacks.length) fail(`a ${spec.props.size === 'note' ? 'design note' : 'full spec'} needs these headings: ${lacks.join('; ')}`);
      const saved = await ctx.host.save({ collection: 'specs', id: spec.id, props: { ...spec.props, text, ...(str(args?.summary) ? { summary: str(args.summary) } : {}), ...(ctx.caller?.kind === 'agent' ? { by: ctx.caller.name, author: ctx.caller.profile } : {}) }, ifHash: spec.hash });
      return { spec: saved.id, words: text.split(/\s+/).length, ...(str(args?.section) ? { section: str(args.section) } : {}) };
    },

    async decide(args: any, ctx: any) {
      const spec = await specFor(ctx, args?.spec);
      authorOnly(ctx, spec);
      if (!IN_PROGRESS.includes(spec.props.status)) fail(`the spec is ${STATUS[spec.props.status]}: decisions are made while it is written`);
      const title = str(args?.title) || fail('give the decision a title');
      const context = str(args?.context) || fail('say what forces the decision');
      const decision = str(args?.decision) || fail('say what was chosen, and why');
      const options = Array.isArray(args?.options) ? args.options.map((o: any) => ({ name: str(o?.name), ...(str(o?.pros) ? { pros: str(o.pros) } : {}), ...(str(o?.cons) ? { cons: str(o.cons) } : {}) })).filter((o: any) => o.name) : [];
      const all = await decisionsOf(ctx, spec.props.workspace);
      const number = all.reduce((n: number, d: any) => Math.max(n, Number(d.props.number)), 0) + 1;
      const old = args?.supersedes !== undefined ? all.find((d: any) => d.props.number === Number(args.supersedes)) : null;
      if (args?.supersedes !== undefined && !old) fail(`there is no ADR-${args.supersedes}`);
      const d = await ctx.host.save({ collection: 'spec_decisions', props: { workspace: spec.props.workspace, spec: spec.id, number, title, status: 'accepted', context, decision, options, ...(str(args?.consequences) ? { consequences: str(args.consequences) } : {}), by: ctx.caller?.name ?? 'the user' } });
      if (old) await ctx.host.save({ collection: 'spec_decisions', id: old.id, props: { ...old.props, status: 'superseded', supersededBy: number }, ifHash: old.hash });
      return { decision: d.id, number };
    },

    async submit(args: any, ctx: any) {
      const spec = await specFor(ctx, args?.spec);
      authorOnly(ctx, spec);
      if (!['draft', 'changes'].includes(spec.props.status)) fail(`the spec is ${STATUS[spec.props.status]} already`);
      if (!str(spec.props.text)) fail('write it first, with techspec.write');
      const lacks = missing(String(spec.props.text), spec.props.size);
      if (lacks.length) fail(`it still needs these headings: ${lacks.join('; ')}`);
      const summary = str(args?.summary) || str(spec.props.summary) || fail('say what it decides, in a few sentences');
      const author = ctx.caller?.kind === 'agent' ? ctx.caller.profile : spec.props.author;
      const reviewers = (await teamOf(ctx, spec.props.workspace)).filter((m) => m.role === 'reviewer' && m.profile !== author);
      const status = reviewers.length ? 'in_review' : 'awaiting_user';
      const saved = await ctx.host.save({ collection: 'specs', id: spec.id, props: { ...spec.props, status, summary, version: Number(spec.props.version ?? 0) + 1, verdict: undefined, reviewComments: undefined, comments: undefined }, ifHash: spec.hash });
      const who = ctx.caller?.name ?? spec.props.by;
      if (reviewers.length)
        await post(ctx, spec.props.workspace, `${who} submitted the tech spec "${spec.props.title}" for review`, {
          card: saved.id,
          wake: `The tech spec "${spec.props.title}" (specs/${spec.id}) is ready for review. Hand it to ${reviewers[0].name} with delegate (scope specs/${spec.id}), asking for a review with techspec.review.`,
        });
      else await post(ctx, spec.props.workspace, `${who} submitted the tech spec "${spec.props.title}": it waits for your approval`, { card: saved.id });
      return { spec: saved.id, status, reviewer: reviewers[0]?.name ?? null };
    },

    async review(args: any, ctx: any) {
      const c = ctx.caller;
      const spec = await specFor(ctx, args?.spec ?? (c?.workspace ? (await specsOf(ctx, c.workspace)).find((s: any) => s.props.status === 'in_review')?.id : undefined));
      if (spec.props.status !== 'in_review') fail(`the spec is ${STATUS[spec.props.status]}, not with the reviewer`);
      if (c?.kind === 'agent') {
        if (c.workspace !== spec.props.workspace || !(c.role === 'reviewer' || c.scope === `specs/${spec.id}`)) fail('only the reviewer asked to review this spec gives a verdict');
        if (c.profile && c.profile === spec.props.author) fail('its author does not review their own spec');
      }
      const verdict = args?.verdict === 'approve' ? 'approve' : args?.verdict === 'changes' ? 'changes' : fail('verdict is approve or changes');
      const comments = str(args?.comments) || fail(verdict === 'changes' ? 'say what to change, blocking first' : 'say what the user should know');
      const reviewer = c?.name ?? 'the reviewer';
      const saved = await ctx.host.save({ collection: 'specs', id: spec.id, props: { ...spec.props, status: verdict === 'approve' ? 'awaiting_user' : 'changes', verdict, reviewer, reviewComments: comments }, ifHash: spec.hash });
      if (verdict === 'approve') await post(ctx, spec.props.workspace, `${reviewer} reviewed the tech spec "${spec.props.title}": it waits for your approval`, { card: saved.id });
      else
        await post(ctx, spec.props.workspace, `${reviewer} sent the tech spec "${spec.props.title}" back: ${cut(comments, 300)}`, {
          wake: `${reviewer} sent the tech spec "${spec.props.title}" (specs/${spec.id}) back: ${cut(comments, WAKE_QUOTE)}\nHand it back to its author${spec.props.by ? ` (${spec.props.by})` : ''} with delegate (scope specs/${spec.id}) to revise it and submit it again; the whole review is in techspec.read.`,
        });
      return { spec: saved.id, status: saved.props.status };
    },

    async read(args: any, ctx: any) {
      let spec = str(args?.spec) ? await ctx.host.get('specs', str(args.spec)) : null;
      if (!spec && String(ctx.caller?.scope ?? '').startsWith('specs/')) spec = await ctx.host.get('specs', String(ctx.caller.scope).slice('specs/'.length));
      const ws = spec?.props.workspace ?? (str(args?.workspace) || ctx.caller?.workspace);
      if (!spec && ws) {
        const all = await specsOf(ctx, ws);
        spec = newest(all.filter((s: any) => IN_PROGRESS.includes(s.props.status))) ?? newest(all.filter((s: any) => s.props.status === 'approved'));
      }
      if (!spec) fail('there is no tech spec here yet');
      const text = String(spec.props.text ?? '');
      if (str(args?.section)) {
        const sec = sectionOf(text, str(args.section));
        return { id: spec.id, title: spec.props.title, status: spec.props.status, section: sec.heading, text: text.split('\n').slice(sec.line, sec.end).join('\n').trim() };
      }
      // a long spec comes as its outline; its sections are read one at a time (the spec's page asks for it whole)
      const long = text.length > WHOLE_TEXT && args?.whole !== true;
      const decisions = await decisionsOf(ctx, spec.props.workspace);
      return {
        id: spec.id,
        title: spec.props.title,
        size: spec.props.size,
        status: spec.props.status,
        version: spec.props.version ?? 0,
        by: spec.props.by ?? null,
        summary: spec.props.summary ?? null,
        ...(long
          ? { outline: sections(text).map((x) => ({ heading: `${'#'.repeat(x.level)} ${x.heading}`, chars: x.chars })), note: `The text is ${text.length.toLocaleString('en')} characters: read it a section at a time with section, and revise one with techspec.write and section.` }
          : { text }),
        review: spec.props.verdict ? { by: spec.props.reviewer, verdict: spec.props.verdict, comments: spec.props.reviewComments } : null,
        comments: spec.props.comments ?? null,
        decisions: decisions.map((d: any) => ({ number: d.props.number, title: d.props.title, status: d.props.status, context: d.props.context, options: d.props.options ?? [], decision: d.props.decision, consequences: d.props.consequences ?? null, ...(d.props.supersededBy ? { supersededBy: d.props.supersededBy } : {}), mine: d.props.spec === spec.id })),
      };
    },

    async approve(args: any, ctx: any) {
      userOnly(ctx);
      const spec = (await ctx.host.get('specs', str(args?.spec))) ?? fail('there is no such spec');
      if (!['awaiting_user', 'in_review'].includes(spec.props.status)) fail(`the spec is ${STATUS[spec.props.status]}: it is approved once submitted`);
      await ctx.host.save({ collection: 'specs', id: spec.id, props: { ...spec.props, status: 'approved', approvedAt: now() }, ifHash: spec.hash });
      await post(ctx, spec.props.workspace, `Approved the tech spec "${spec.props.title}"`, {
        wake: `The user approved the tech spec "${spec.props.title}" (specs/${spec.id}). Plan the work from it now: propose phases with plan.propose (or plan.revise while a plan is under way). Make each unknown it lists a spike card in the first phase; point each card's description at the section it implements; take criteria from its testing section.`,
      });
      return { approved: spec.id };
    },

    async send_back(args: any, ctx: any) {
      userOnly(ctx);
      const spec = (await ctx.host.get('specs', str(args?.spec))) ?? fail('there is no such spec');
      if (!['awaiting_user', 'in_review'].includes(spec.props.status)) fail(`the spec is ${STATUS[spec.props.status]}: only a submitted spec is sent back`);
      const comments = str(args?.comments) || fail('say what should change');
      await ctx.host.save({ collection: 'specs', id: spec.id, props: { ...spec.props, status: 'changes', comments }, ifHash: spec.hash });
      await post(ctx, spec.props.workspace, `Sent the tech spec "${spec.props.title}" back: ${cut(comments, 300)}`, {
        wake: `The user sent the tech spec "${spec.props.title}" (specs/${spec.id}) back: ${cut(comments, WAKE_QUOTE)}\nHand it back to its author${spec.props.by ? ` (${spec.props.by})` : ''} with delegate (scope specs/${spec.id}) to revise it and submit it again.`,
      });
      return { sentBack: spec.id };
    },

    async drop(args: any, ctx: any) {
      userOnly(ctx);
      const spec = (await ctx.host.get('specs', str(args?.spec))) ?? fail('there is no such spec');
      if (!IN_PROGRESS.includes(spec.props.status)) fail(`the spec is ${STATUS[spec.props.status]}: only one in progress is dropped`);
      await ctx.host.save({ collection: 'specs', id: spec.id, props: { ...spec.props, status: 'dropped' }, ifHash: spec.hash });
      await post(ctx, spec.props.workspace, `Dropped the tech spec "${spec.props.title}"`);
      return { dropped: spec.id };
    },

    async settings(args: any, ctx: any) {
      const workspace = str(args?.workspace) || ctx.caller?.workspace || fail('which workspace?');
      if (typeof args?.required === 'boolean') {
        userOnly(ctx);
        await ctx.host.save({ collection: 'spec_settings', id: workspace, props: { required: args.required } });
      }
      return { workspace, required: await required(ctx, workspace) };
    },
  },
};
