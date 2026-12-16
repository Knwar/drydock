// Tech spec's logic. A spec is the technical design of one piece of work in a
// workspace: the PM starts it before planning, the architect (or the PM)
// writes it in its scope (specs/<id>) with its decisions as numbered records,
// submits it; the PM hands it to the team's reviewer, who approves it for the
// user or sends it back; the user approves it. While a spec is in progress
// the plan waits, and a new plan is proposed only from an approved spec. A
// card's agent is told the decisions in force.
//
// From Google's Elephant-Goldfish Model: the architect is the elephant, who
// holds the context; a goldfish remembers nothing. On submit, a fresh reader
// (a model with no tools, on another provider when there is one) reads the
// spec alone and says what it would build, and the author compares that with
// what it meant. Reviews are findings with IDs that settle, in a capped number
// of rounds, by a reviewer handed the spec fresh (without its memory). When a
// phase is done, a fresh reviewer lists where the code drifted from the spec.

const IN_PROGRESS = ['draft', 'checking', 'checked', 'reader_failed', 'in_review', 'changes', 'awaiting_user'];
const STATUS: Record<string, string> = { draft: 'being written', checking: 'with a fresh reader', checked: 'back with its author after a fresh reading', reader_failed: 'waiting for the user: its fresh reader could not run', in_review: 'with the reviewer', changes: 'sent back for changes', awaiting_user: 'waiting for the user', approved: 'approved', dropped: 'dropped' };
/** Review rounds before a spec goes to the user with its open findings, unless the workspace sets another number. */
const ROUNDS = 3;
/**
 * Fresh readings: one a round (the author compares it once, and what it submits next goes on), and at most this many
 * in a spec's life. A reader always guesses something, and more readings stop helping: before this cap, one spec was
 * read 18 times, each reading a PM run and an author run besides.
 */
const READINGS = 3;
/** A check that has not come back in this long is given up: the ask is capped at 4 minutes. */
const CHECK_STALE_MS = 6 * 60_000;
const BLOCKING = ['blocker', 'major'];
const DRIFT_KINDS = ['missing', 'incomplete', 'shortcut', 'diverged'];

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

/** The section a name means: its heading exactly, else the first that starts with it (case aside), else its number ("§6", "6"), else the one heading that contains it. */
function sectionOf(text: string, name: string) {
  const all = sections(text);
  const want = name.replace(/^#+\s*/, '').trim().toLowerCase();
  const num = /^§?\s*(\d+(?:\.\d+)*)\.?$/.exec(want)?.[1];
  const has = all.filter((x) => x.heading.toLowerCase().includes(want));
  return (
    all.find((x) => x.heading.toLowerCase() === want) ??
    all.find((x) => x.heading.toLowerCase().startsWith(want)) ??
    (num ? all.find((x) => x.heading.startsWith(`${num}.`) || x.heading.startsWith(`${num} `)) : undefined) ??
    (has.length === 1 ? has[0] : undefined) ??
    fail(`there is no section "${name}"; the sections are: ${all.map((x) => x.heading).join('; ')}`)
  );
}

/** A spec's text with one section's body replaced (its heading stays). */
function withSection(whole: string, name: string, text: string): string {
  const sec = sectionOf(whole, name);
  const lines = whole.split('\n');
  const body = text.replace(/^#{1,4}\s+.*\n?/, '').replace(/\n+$/, '');
  return [...lines.slice(0, sec.line + 1), body, '', ...lines.slice(sec.end)].join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** A short fingerprint of a text: a reading counts for the text it read, not one edited since. */
function hashOf(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return `${text.length}-${h.toString(16)}`;
}

/** What the fresh reader is asked: the spec alone, said back in its own words, with what it had to guess. */
function readerPrompt(spec: any): string {
  return `You are reading a technical design you have never seen, with nothing else: no conversation, no code, no other documents. Read only the text between BEGIN SPEC and END SPEC.

Then answer with one JSON object and nothing else: {"paraphrase": "...", "guesses": ["..."]}
- paraphrase: in your own words, what this builds: its parts, its data, and its main flow, in at most 300 words. Say only what the text says.
- guesses: each point where you had to guess or assume because the text does not say (an interface, a data shape, the order of steps, an error case, a term it never defines). An empty list when there are none.

BEGIN SPEC
# ${spec.props.title}

${spec.props.text}
END SPEC`;
}

/** The reader's answer: its JSON, else its whole text as the paraphrase. */
function parseReading(text: string): { paraphrase: string; guesses: string[] } {
  try {
    const j = JSON.parse(/\{[\s\S]*\}/.exec(text)?.[0] ?? '');
    if (typeof j.paraphrase === 'string' && j.paraphrase.trim()) return { paraphrase: j.paraphrase.trim(), guesses: Array.isArray(j.guesses) ? j.guesses.map(String).map((g: string) => g.trim()).filter(Boolean) : [] };
  } catch {
    // not JSON: kept as it came
  }
  if (!text.trim()) fail('the reader answered nothing');
  return { paraphrase: text.trim(), guesses: [] };
}

const findingLine = (f: any) => `${f.id} (${f.severity}) ${f.what}${f.where ? ` [${f.where}]` : ''}`;
const openBlocking = (spec: any) => (spec.props.findings ?? []).filter((f: any) => f.status === 'open' && BLOCKING.includes(f.severity));

const userOnly = (ctx: any) => {
  if (ctx.caller?.kind === 'agent') fail('the user decides this, not an agent: ask the user to do it themselves on the spec, and say what you suggest');
};

/** Whether new work in a workspace waits for an approved spec (on unless the user turned it off there). */
async function required(ctx: any, workspace: string): Promise<boolean> {
  return (await ctx.host.get('spec_settings', workspace))?.props.required !== false;
}

/** How many review rounds a spec gets in a workspace before it goes to the user with what is still open. */
async function roundsOf(ctx: any, workspace: string): Promise<number> {
  const n = Number((await ctx.host.get('spec_settings', workspace))?.props.rounds);
  return Number.isInteger(n) && n > 0 ? n : ROUNDS;
}

const ordinal = (n: number) => ['first', 'second', 'third', 'fourth', 'fifth'][n - 1] ?? `${n}th`;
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
  const lines = ['Tech specs: work sized L (several features, a new area) is planned only from an approved tech spec. Before you plan it (plan.propose, or plan.revise for new work), start its spec with techspec.start (full). Work sized M gets a design note (size note) only when it has a real design question. XS and S work needs no spec and no architect: hand it straight to a developer.'];
  lines.push(architects.length ? `Your architect: ${architects.join(', ')}. Have them write a spec: delegate with scope specs/<id>.` : 'Your team has no architect: when work sized L comes, propose one with propose_members (role senior, skill architect); until then, write the spec yourself in its scope.');
  lines.push(reviewers.length ? `Your reviewer${reviewers.length > 1 ? 's' : ''} (${reviewers.join(', ')}) review${reviewers.length > 1 ? '' : 's'} it before the user.` : 'With no reviewer on the team, a submitted spec goes straight to the user.');
  if (open) lines.push(`In progress: "${open.props.title}" (specs/${open.id}, ${open.props.size}), ${STATUS[open.props.status]}${open.props.status === 'checked' ? ` (its ${ordinal(Number(open.props.readings ?? 1))} reading, of its current text: it waits until its author${open.props.by ? `, ${open.props.by},` : ''} compares it; hand it over with delegate unless they are at it now)` : ''}${open.props.status === 'changes' && (open.props.reviewComments || open.props.comments) ? `: ${cut(String(open.props.comments ?? open.props.reviewComments), 600)}` : ''}${open.props.status === 'reader_failed' ? ` (${cut(String(open.props.comprehension?.failed ?? ''), 600)}). Do not hand it on: nothing changes until the user fixes the reader's provider; when they tell you it is fixed, have its author submit it again` : ''}. Plans wait for it.`);
  const ready = all.filter((s: any) => s.props.status === 'approved' && !s.props.planned);
  if (all.some((s: any) => s.props.status === 'approved')) lines.push('When the user settles something an approved spec should say (a decision, a changed requirement), have its author reopen it with techspec.revise and write it in; it goes to the user for approval again. Do not ask the user to send it back.');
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
  const findings: any[] = spec.props.findings ?? [];
  const reading = spec.props.comprehension;
  if (['draft', 'changes', 'checked', 'reader_failed'].includes(spec.props.status)) {
    if (spec.props.status === 'changes') {
      if (spec.props.comments) lines.push(`The user sent it back: ${spec.props.comments}`);
      else if (spec.props.reviewComments) lines.push(`Sent back by the reviewer: ${cut(String(spec.props.reviewComments), 1500)}`);
      const open = findings.filter((f) => f.status === 'open');
      if (open.length) lines.push('Open findings: answer each when you submit again (answers: fixed, or contested with why; a contested finding is settled):', ...open.map(findingLine));
    }
    if (spec.props.status === 'checked' && reading && !reading.failed) {
      lines.push(`A fresh reader (${reading.by}), given the spec alone, read it as:\n${reading.paraphrase}`);
      if (reading.guesses.length) lines.push('It had to guess:', ...reading.guesses.map((g: string) => `- ${g}`));
      lines.push('Compare that with what you meant. Where it differs or had to guess, the spec does not say enough: revise it (techspec.write), then submit it again, and it is read again. If the reading matches, submit it with checked: true.');
    } else {
      lines.push(`Write it with techspec.write (the whole text; ${spec.props.size === 'note' ? 'headings Approach and Risks' : 'headings Context, Goals and non-goals, Design, Alternatives, Risks, Testing, Rollout, Open questions'}), record each real choice with techspec.decide, then submit it with techspec.submit: a fresh reader reads it first, and you compare its reading with what you meant. Follow the architect skill.`);
    }
  } else if (spec.props.status === 'in_review' && !mine) {
    const round = Number(spec.props.round ?? 0) + 1;
    lines.push(`You are asked to review it (round ${round} of ${spec.props.rounds ?? ROUNDS}). Read it with techspec.read, check it against the Brief and the code, then give your verdict with techspec.review: findings, each with its severity (blocker, major or nit), what and where. Send it back (changes) only for a blocker or major; nits are suggestions. Follow the spec-review skill.`);
    if (reading?.failed) lines.push(`It was not read by a fresh reader first (${reading.failed}).`);
    else if (reading?.guesses?.length) lines.push('A fresh reader, given the spec alone, had to guess:', ...reading.guesses.map((g: string) => `- ${g}`));
    const fixed = findings.filter((f) => f.status === 'fixed');
    const settled = findings.filter((f) => f.status === 'contested');
    if (fixed.length) lines.push('Its author says these earlier findings are fixed. Check each; one that is not goes in still, with why:', ...fixed.map((f) => `${findingLine(f)}. Author: ${f.answer?.why ?? 'fixed'}`));
    if (settled.length) lines.push('Settled: its author contested these, and they are not raised again (the user may reopen one):', ...settled.map((f) => `${findingLine(f)}. Author: ${f.answer?.why ?? ''}`));
  } else if (spec.props.status === 'approved' && !mine && spec.props.driftDue) {
    const due = spec.props.driftDue;
    const commits: string[] = due.commits ?? [];
    const where = commits.length ? ` Its commits on ${due.target ?? 'the target'}, one per card as they landed: ${commits.join(', ')} (\`git show <commit>\` for each, or \`git diff ${commits[0]}^..${commits.at(-1)}\` for them all when nothing else landed between).` : '';
    lines.push(`You are asked for a drift check: the phase "${due.name}" is done. Read the spec and its decisions, then the code that phase changed (its cards: ${(due.cards ?? []).join('; ') || 'see the board'}).${where} Record only where the code differs from the spec, with techspec.drift: missing (described, not built), incomplete (a data shape missing fields), shortcut (hard-coded where the spec asks for logic), diverged (another pattern or library than the spec chose). An empty list when nothing differs. Do not change the code or the spec.`);
  }
  const text = String(spec.props.text ?? '');
  if (text.length > WHOLE_TEXT) lines.push(`Its text is long (${text.length.toLocaleString('en')} characters). Its sections: ${sections(text).map((x) => x.heading).join('; ')}. Read the sections you need in one call, and revise them in one call (sections, in techspec.read and techspec.write).`);
  else if (text) lines.push(`Its text now:\n${text}`);
  return lines.join('\n');
}

/** What an agent on a card is told: the spec it implements and the decisions in force. */
async function cardContext(ctx: any, card: any, role: string | null): Promise<string | null> {
  const spec = newest((await specsOf(ctx, String(card.props.workspace))).filter((s: any) => s.props.status === 'approved'));
  if (!spec) return null;
  // the sections the card points at (§6 in its description), by their exact headings: read those, not the outline and then the whole
  const heads = sections(String(spec.props.text ?? ''));
  const refs = [...new Set([...String(card.props.description ?? '').matchAll(/§\s*(\d+)/g)].map((m) => m[1]))];
  const named = refs.flatMap((n) => heads.filter((h) => h.heading.startsWith(`${n}.`) || h.heading.startsWith(`${n} `)).slice(0, 1));
  const point = named.length ? [`Your card points at: ${named.map((h) => `"${h.heading}" (techspec.read with section: "${h.heading}", spec: "${spec.id}")`).join('; ')}. Read only these, once.`] : [];
  const decisions = (await decisionsOf(ctx, String(card.props.workspace))).filter((d: any) => d.props.status === 'accepted').slice(-12);
  // the card's reviewer (or senior, who reviews when there is no reviewer) checks the change against the spec
  const review = ['reviewer', 'senior'].includes(String(role)) ? ['When you review a change on this card: read the spec section its description points at (techspec.read with section; the outline when it names none), and check the change against it and the decisions below. Send it back for a departure it does not explain.'] : [];
  return [`This work follows the approved tech spec "${spec.props.title}" (when your card touches its design, read the section your card points at with techspec.read and section, once: it stays in your conversation; the whole spec only when no section fits. Do not depart from it without saying so).`, ...point, ...review, ...(decisions.length ? ['Decisions in force:', ...decisions.map(adrLine)] : [])].join('\n');
}

/** Send a submitted spec on: to the team's reviewer (the PM hands it over, fresh), else to the user. */
async function forward(ctx: any, spec: any, props: Record<string, unknown>, who: string): Promise<any> {
  const reviewers = (await teamOf(ctx, spec.props.workspace)).filter((m) => m.role === 'reviewer' && m.profile !== spec.props.author);
  const status = reviewers.length ? 'in_review' : 'awaiting_user';
  const saved = await ctx.host.save({ collection: 'specs', id: spec.id, props: { ...spec.props, ...props, status, version: Number(spec.props.version ?? 0) + 1, verdict: undefined, reviewComments: undefined, comments: undefined, checkingSince: undefined, roundReadings: 0 }, ifHash: spec.hash });
  const unread = saved.props.comprehension?.failed ? ' (not read by a fresh reader first)' : '';
  if (reviewers.length)
    await post(ctx, spec.props.workspace, `${who} submitted the tech spec "${spec.props.title}" for review${unread}`, {
      card: saved.id,
      wake: `The tech spec "${spec.props.title}" (specs/${spec.id}) is ready for review. Hand it to ${reviewers[0].name} with delegate (scope specs/${spec.id}, fresh: true), with the task "Review the tech spec" and nothing more: the reviewer judges the spec itself, not a summary of it, and gives findings with techspec.review.`,
    });
  else await post(ctx, spec.props.workspace, `${who} submitted the tech spec "${spec.props.title}": it waits for your approval${unread}`, { card: saved.id });
  return { spec: saved.id, status, reviewer: reviewers[0]?.name ?? null, ...(unread ? { read: false } : {}) };
}

/** The fresh reading, after submit returns (a tool call may take 30 s; a reading takes minutes). Back to its author, or on unread when no reader could run. */
async function check(ctx: any, id: string, avoid: string | undefined, who: string): Promise<void> {
  const spec = await ctx.host.get('specs', id);
  if (spec?.props.status !== 'checking') return;
  const hash = hashOf(String(spec.props.text));
  const failed = (e: unknown) => ({ failed: e instanceof Error ? e.message : String(e), hash, at: now() });
  let r: any = null;
  let comprehension: Record<string, unknown>;
  try {
    r = await ctx.host.ask({ prompt: readerPrompt(spec), title: `A fresh reading of "${spec.props.title}"`, ...(avoid ? { avoid } : {}) });
    comprehension = { ...parseReading(r.text), by: r.label, hash, at: now() };
  } catch (e) {
    comprehension = failed(e);
  }
  const cur = await ctx.host.get('specs', id);
  if (cur?.props.status !== 'checking') return; // dropped, or submitted again, meanwhile
  // the reader could not run at all (a model or sign-in its provider refuses, no provider): the same would fail again, so it stops and waits for the user, said once
  if (!r) {
    await ctx.host.save({ collection: 'specs', id, props: { ...cur.props, status: 'reader_failed', comprehension, checkingSince: undefined }, ifHash: cur.hash });
    await post(ctx, cur.props.workspace, `A fresh reader could not read the tech spec "${cur.props.title}": ${cut(String(comprehension.failed), 600)} It waits for you: fix the reader's provider (Settings › AI accounts), then tell the PM to have it submitted again.`);
    return;
  }
  if (comprehension.failed) {
    await forward(ctx, cur, { comprehension }, who);
    return;
  }
  const guesses = (comprehension.guesses as string[]).length;
  const readings = Number(cur.props.readings ?? 0) + 1;
  const inRow = Number(cur.props.roundReadings ?? 0) + 1;
  const nth = ordinal(readings);
  const saved = await ctx.host.save({ collection: 'specs', id, props: { ...cur.props, status: 'checked', comprehension, readings, roundReadings: inRow, checkingSince: undefined }, ifHash: cur.hash });
  // nothing guessed: it says enough on its own, and goes on without a round back to its author
  if (!guesses) {
    await forward(ctx, saved, {}, who);
    return;
  }
  // its last reading: it goes on as it is, with what the reader still guessed (shown on the spec), rather than round again
  if (readings >= READINGS) {
    await post(ctx, cur.props.workspace, `A fresh reader read the tech spec "${cur.props.title}" (its ${nth} reading) and still had to guess ${guesses} point${guesses === 1 ? '' : 's'}. It goes on as it is, with those guesses listed on it: approve it, or send it back saying which to settle.`);
    await forward(ctx, saved, {}, who);
    return;
  }
  await post(ctx, cur.props.workspace, `A fresh reader read the tech spec "${cur.props.title}" (its ${nth} reading)${guesses ? `, and had to guess ${guesses} point${guesses === 1 ? '' : 's'}` : ''}: back to its author to compare`, {
    wake: `The ${nth} fresh reading of the tech spec "${cur.props.title}" (specs/${id}) is back, of the text as it is now${guesses ? `; the reader had to guess ${guesses} point${guesses === 1 ? '' : 's'}` : ''}. This is a new reading: nothing has been done with it yet, and the spec waits until its author acts. Hand it back to its author${cur.props.by ? ` (${cur.props.by})` : ''} with delegate (scope specs/${id}) to compare the reading with what it meant: fix only guesses that would make a builder build the wrong thing, and submit again; or, when the rest would not change the build, submit with checked: true. It is not read again this round: what the author submits next goes on. If you wrote it yourself, do that now.`,
  });
}

/** A phase is done: have a fresh reviewer list where the code drifted from the spec it was planned from. */
async function driftDue(ctx: any, phase: any): Promise<void> {
  const ws = String(phase.props.workspace);
  if (!(await required(ctx, ws))) return;
  const planned = (await specsOf(ctx, ws)).filter((s: any) => s.props.status === 'approved' && s.props.planned);
  const spec = planned.find((s: any) => s.props.planned === phase.props.plan) ?? newest(planned);
  if (!spec) return;
  const cards = (await ctx.host.query('cards', { phase: phase.id }, { limit: 200 })).map((c: any) => String(c.props.title));
  // the phase's own commits, as they landed on the target: the checker reads exactly those, not a search
  const landed = (await ctx.host.query('changesets', { phase: phase.id }, { limit: 200 }))
    .filter((c: any) => c.props.status === 'applied' && c.props.undo?.merge)
    .sort((a: any, b: any) => String(a.props.appliedAt ?? '').localeCompare(String(b.props.appliedAt ?? '')));
  const commits = landed.map((c: any) => String(c.props.undo.merge).slice(0, 12));
  const target = landed[0]?.props.target ? String(landed[0].props.target) : null;
  const saved = await ctx.host.save({ collection: 'specs', id: spec.id, props: { ...spec.props, driftDue: { phase: phase.id, name: phase.props.name, cards, ...(commits.length ? { commits, target } : {}) } }, ifHash: spec.hash });
  const reviewer = (await teamOf(ctx, ws)).find((m) => m.role === 'reviewer' && m.profile !== spec.props.author);
  await post(ctx, ws, `${phase.props.name} is done: its code is checked against the tech spec "${spec.props.title}"`, {
    wake: `${phase.props.name} is done. Have the code it changed checked against the tech spec "${spec.props.title}" (specs/${saved.id}): ${reviewer ? `delegate to ${reviewer.name}` : 'delegate to an agent of the team who did not write the spec'} (scope specs/${saved.id}, fresh: true) with the task "Drift check for ${phase.props.name}". It records what differs with techspec.drift.`,
  });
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
        if (card?.props.workspace) text = await cardContext(ctx, card, session?.props.role ? String(session.props.role) : null);
      }
      if (!text) return;
      return { value: { ...payload, context: [...payload.context, { source: 'techspec', text }] } };
    },

    async 'workspace.status'(payload: any, ctx: any) {
      const ws = String(payload.workspace);
      const items: any[] = [];
      const pm = (await ctx.host.query('agent_profiles', { pm: ws }, { limit: 1 }))[0];
      const pmName = pm ? String(pm.props.name) : 'The PM';
      const team = await teamOf(ctx, ws);
      const reviewer = team.find((m) => m.role === 'reviewer')?.name ?? 'The reviewer';
      for (const s of await specsOf(ctx, ws)) {
        const p = s.props;
        const t = `the tech spec “${p.title}”`;
        const at = { href: `p/techspec/spec/${s.id}`, since: new Date(s.updatedAt).toISOString(), source: 'techspec' };
        const author = String(p.by ?? pmName);
        if (p.status === 'draft') items.push({ text: `${author} writes ${t}`, waiting: 'agent', agent: author, scope: `specs/${s.id}`, ...at });
        else if (p.status === 'checking') items.push({ text: `A fresh reader reads ${t}, to see whether it says enough on its own`, waiting: 'agent', agent: 'A fresh reader', ...at });
        else if (p.status === 'checked') items.push({ text: `${t[0].toUpperCase()}${t.slice(1)} is back with ${author}, to compare its ${ordinal(Number(p.readings ?? 1))} fresh reading with what was meant`, waiting: 'agent', agent: author, scope: `specs/${s.id}`, ...at });
        else if (p.status === 'reader_failed') items.push({ text: `A fresh reader could not read ${t}: ${cut(String(p.comprehension?.failed ?? ''), 300)} Fix the reader's provider, then tell ${pmName} to have it submitted again`, waiting: 'you', kind: 'spec', subject: s.id, ...at });
        else if (p.status === 'in_review') items.push({ text: `${reviewer} reviews ${t}`, waiting: 'agent', agent: reviewer, scope: `specs/${s.id}`, ...at });
        else if (p.status === 'changes') items.push({ text: `${author} revises ${t}: changes were asked for`, waiting: 'agent', agent: author, scope: `specs/${s.id}`, ...at });
        else if (p.status === 'awaiting_user') items.push({ text: `${t[0].toUpperCase()}${t.slice(1)} waits for your approval; plans start from it`, waiting: 'you', kind: 'spec', subject: s.id, ...at });
        else if (p.status === 'approved' && !p.planned) items.push({ text: `${pmName} plans the work from ${t}`, waiting: 'agent', agent: pmName, scope: `workspaces/${ws}`, ...at, href: `workspaces/${ws}` });
      }
      if (!items.length) return;
      return { value: { ...payload, items: [...payload.items, ...items.map((i) => ({ ...i, text: cut(i.text, 400) }))] } };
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
      const e = event.payload.entity;
      const was = event.payload.previous?.props.status;
      // an approved plan uses up the spec it was made from
      if (e.collection === 'plans' && e.props.status === 'approved' && was !== 'approved') {
        for (const s of await specsOf(ctx, String(e.props.workspace))) if (s.props.status === 'approved' && !s.props.planned) await ctx.host.save({ collection: 'specs', id: s.id, props: { ...s.props, planned: e.id }, ifHash: s.hash });
      }
      // a phase done: a fresh reviewer checks the code against the spec it was planned from
      if (e.collection === 'phases' && e.props.status === 'done' && was !== 'done') await driftDue(ctx, e);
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
      if (spec.props.status === 'approved') fail('the spec is approved: to write in what was settled since, reopen it first with techspec.revise (say why); it then goes to the user for approval again');
      if (!['draft', 'changes', 'checked', 'reader_failed'].includes(spec.props.status)) fail(`the spec is ${STATUS[spec.props.status]}: it is written while it is a draft or sent back${spec.props.status === 'awaiting_user' ? '. Only the user sends it back (Send back on the spec): tell them what should change, and wait' : spec.props.status === 'in_review' ? '. Wait for the reviewer, or for the user to send it back' : ''}`);
      // the whole text; or one section (section, text), or several at once (sections): each keeps its heading, its body is replaced
      const parts: { section: string; text: string }[] = Array.isArray(args?.sections) && args.sections.length ? args.sections.map((x: any) => ({ section: str(x?.section) || fail('each of sections names its section'), text: str(x?.text) || fail(`give the new text of "${str(x?.section)}"`) })) : str(args?.section) ? [{ section: str(args.section), text: str(args?.text) || fail('give the section’s new text') }] : [];
      let text = parts.length ? String(spec.props.text ?? '') : str(args?.text) || fail('give the whole spec, in Markdown');
      for (const x of parts) text = withSection(text, x.section, x.text);
      const lacks = missing(text, spec.props.size);
      if (lacks.length) fail(`a ${spec.props.size === 'note' ? 'design note' : 'full spec'} needs these headings: ${lacks.join('; ')}`);
      // revised after a fresh reading: a draft again, read again on its next submit
      const saved = await ctx.host.save({ collection: 'specs', id: spec.id, props: { ...spec.props, text, ...(spec.props.status === 'checked' ? { status: 'draft' } : {}), ...(str(args?.summary) ? { summary: str(args.summary) } : {}), ...(ctx.caller?.kind === 'agent' ? { by: ctx.caller.name, author: ctx.caller.profile } : {}) }, ifHash: spec.hash });
      return { spec: saved.id, words: text.split(/\s+/).length, ...(parts.length === 1 ? { section: parts[0].section } : parts.length ? { sections: parts.map((x) => x.section) } : {}) };
    },

    async decide(args: any, ctx: any) {
      const spec = await specFor(ctx, args?.spec);
      authorOnly(ctx, spec);
      if (!IN_PROGRESS.includes(spec.props.status)) fail(`the spec is ${STATUS[spec.props.status]}: decisions are made while it is written${spec.props.status === 'approved' ? '. To change it, reopen it with techspec.revise (say why)' : ''}`);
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
      const stale = spec.props.status === 'checking' && Date.now() - Date.parse(String(spec.props.checkingSince ?? 0)) > CHECK_STALE_MS;
      if (!['draft', 'changes', 'checked', 'reader_failed'].includes(spec.props.status) && !stale) fail(`the spec is ${STATUS[spec.props.status]} already`);
      if (!str(spec.props.text)) fail('write it first, with techspec.write');
      const lacks = missing(String(spec.props.text), spec.props.size);
      if (lacks.length) fail(`it still needs these headings: ${lacks.join('; ')}`);
      const summary = str(args?.summary) || str(spec.props.summary) || fail('say what it decides, in a few sentences');
      // the author answers each open finding: fixed, or contested with why (a contested one is settled)
      const findings: any[] = (spec.props.findings ?? []).map((f: any) => ({ ...f }));
      for (const a of Array.isArray(args?.answers) ? args.answers : []) {
        const f = findings.find((x) => x.id === str(a?.id)) ?? fail(`there is no finding ${str(a?.id)}: the open ones are ${findings.filter((x) => x.status === 'open').map((x) => x.id).join(', ') || 'none'}`);
        if (f.status !== 'open') fail(`${f.id} is not open (it is ${f.status})`);
        const outcome = a?.outcome === 'fixed' ? 'fixed' : a?.outcome === 'contested' ? 'contested' : fail(`answer ${f.id} with outcome fixed or contested`);
        const why = str(a?.why) || (outcome === 'contested' ? fail(`say why you contest ${f.id}`) : 'fixed');
        Object.assign(f, { status: outcome, answer: { outcome, why } });
      }
      const unanswered = findings.filter((f) => f.status === 'open' && BLOCKING.includes(f.severity));
      if (unanswered.length) fail(`answer each open finding first, with answers (fixed, or contested with why): ${unanswered.map(findingLine).join('; ')}`);
      const author = ctx.caller?.kind === 'agent' ? ctx.caller.profile : spec.props.author;
      const who = ctx.caller?.name ?? spec.props.by;
      const props = { summary, findings, ...(author ? { author } : {}) };
      // read by a fresh reader for this very text: the author has compared, and it goes on
      const reading = spec.props.comprehension;
      const read = reading && !reading.failed && reading.hash === hashOf(String(spec.props.text));
      // read once this round already (the author compared it and revised), or read enough in its life: it goes on unread again
      const enough = Number(spec.props.roundReadings ?? 0) >= 1 || Number(spec.props.readings ?? 0) >= READINGS;
      if (enough && !read) return forward(ctx, { ...spec, props: { ...spec.props, ...props } }, {}, who);
      if (read) {
        if (spec.props.status === 'checked' && args?.checked !== true) fail(`a fresh reader read it as: ${cut(reading.paraphrase, 600)}${reading.guesses.length ? ` It had to guess: ${reading.guesses.join('; ')}` : ''} Compare that with what you meant: revise it, or submit with checked: true.`);
        return forward(ctx, { ...spec, props: { ...spec.props, ...props } }, {}, who);
      }
      const saved = await ctx.host.save({ collection: 'specs', id: spec.id, props: { ...spec.props, ...props, status: 'checking', checkingSince: now() }, ifHash: spec.hash });
      // the reading runs after this call returns; another provider than the author's reads it, when there is one
      void check(ctx, saved.id, ctx.caller?.option, who).catch((e) => ctx.log('the fresh reading failed', { error: String(e) }));
      return { spec: saved.id, status: 'checking', next: 'A fresh reader, given the spec alone, reads it now. Its reading comes back to you (the PM hands it over) to compare with what you meant.' };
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
      const reviewer = c?.name ?? 'the reviewer';
      const round = Number(spec.props.round ?? 0) + 1;
      // earlier findings: one the author fixed closes, unless the reviewer says it still stands; a contested one is settled
      const findings: any[] = (spec.props.findings ?? []).map((f: any) => ({ ...f }));
      const still = new Map<string, string>();
      for (const s of Array.isArray(args?.still) ? args.still : []) {
        const f = findings.find((x) => x.id === str(s?.id)) ?? fail(`there is no finding ${str(s?.id)}`);
        if (f.status === 'contested') fail(`${f.id} is settled: its author contested it (${f.answer?.why ?? ''}); only the user reopens it`);
        if (f.status !== 'fixed') fail(`${f.id} is ${f.status}, not one its author says is fixed`);
        still.set(f.id, str(s?.why) || fail(`say why ${f.id} still stands`));
      }
      for (const f of findings.filter((x) => x.status === 'fixed')) {
        if (still.has(f.id)) Object.assign(f, { status: 'open', still: still.get(f.id), round });
        else f.status = 'closed';
      }
      let n = findings.reduce((m, f) => Math.max(m, Number(String(f.id).slice(1)) || 0), 0);
      for (const x of Array.isArray(args?.findings) ? args.findings : []) {
        const severity = ['blocker', 'major', 'nit'].includes(x?.severity) ? x.severity : fail('each finding has a severity: blocker, major or nit');
        const what = str(x?.what) || fail('say what each finding is');
        findings.push({ id: `F${++n}`, severity, what, ...(str(x?.where) ? { where: str(x.where) } : {}), status: severity === 'nit' ? 'nit' : 'open', round, by: reviewer });
      }
      const blocking = findings.filter((f) => f.status === 'open' && BLOCKING.includes(f.severity));
      if (verdict === 'changes' && !blocking.length) fail('send it back only for a blocker or major finding: nits alone are suggestions, so approve it with them');
      if (verdict === 'approve' && blocking.length) fail(`a blocker or major finding is open (${blocking.map((f) => f.id).join(', ')}): send it back (changes)`);
      const comments = str(args?.comments) || (verdict === 'changes' ? blocking.map(findingLine).join('; ') : fail('say what the user should know: the main decisions, the risks left, what you would watch'));
      // at the cap, the user decides with what is still open
      const rounds = Number(spec.props.rounds ?? (await roundsOf(ctx, spec.props.workspace)));
      const capped = verdict === 'changes' && round >= rounds;
      const status = verdict === 'approve' || capped ? 'awaiting_user' : 'changes';
      const saved = await ctx.host.save({ collection: 'specs', id: spec.id, props: { ...spec.props, status, verdict, reviewer, reviewComments: comments, findings, round, rounds, capped: capped || undefined }, ifHash: spec.hash });
      if (verdict === 'approve') await post(ctx, spec.props.workspace, `${reviewer} reviewed the tech spec "${spec.props.title}": it waits for your approval`, { card: saved.id });
      else if (capped) await post(ctx, spec.props.workspace, `${reviewer} still has ${blocking.length} open finding${blocking.length === 1 ? '' : 's'} on the tech spec "${spec.props.title}" after ${round} rounds: it waits for you to approve it as it is, or send it back for another round`, { card: saved.id });
      else
        await post(ctx, spec.props.workspace, `${reviewer} sent the tech spec "${spec.props.title}" back: ${cut(blocking.map(findingLine).join('; '), 300)}`, {
          wake: `${reviewer} sent the tech spec "${spec.props.title}" (specs/${spec.id}) back, round ${round} of ${rounds}: ${cut(blocking.map(findingLine).join('\n'), WAKE_QUOTE)}\nHand it back to its author${spec.props.by ? ` (${spec.props.by})` : ''} with delegate (scope specs/${spec.id}) to revise it, answer each finding, and submit it again; the whole review is in techspec.read.`,
        });
      return { spec: saved.id, status: saved.props.status, round, open: blocking.map((f) => f.id), ...(capped ? { capped: true } : {}) };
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
      // several sections in one call; one that is not there is named, the others still come
      if (Array.isArray(args?.sections) && args.sections.length) {
        const got: { section: string; text: string }[] = [];
        const none: string[] = [];
        for (const name of args.sections.map(String)) {
          try {
            const sec = sectionOf(text, name);
            if (!got.some((g) => g.section === sec.heading)) got.push({ section: sec.heading, text: text.split('\n').slice(sec.line, sec.end).join('\n').trim() });
          } catch {
            none.push(name);
          }
        }
        return { id: spec.id, title: spec.props.title, status: spec.props.status, sections: got, ...(none.length ? { notFound: none, headings: sections(text).map((x) => x.heading) } : {}) };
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
          ? { outline: sections(text).map((x) => ({ heading: `${'#'.repeat(x.level)} ${x.heading}`, chars: x.chars })), note: `The text is ${text.length.toLocaleString('en')} characters: read the sections you need in one call (sections: [...]), and revise them in one techspec.write (sections: [{ section, text }]).` }
          : { text }),
        review: spec.props.verdict ? { by: spec.props.reviewer, verdict: spec.props.verdict, comments: spec.props.reviewComments } : null,
        comments: spec.props.comments ?? null,
        reading: spec.props.comprehension ? { ...spec.props.comprehension, current: spec.props.comprehension.hash === hashOf(text) } : null,
        findings: spec.props.findings ?? [],
        round: Number(spec.props.round ?? 0),
        rounds: Number(spec.props.rounds ?? (await roundsOf(ctx, spec.props.workspace))),
        capped: Boolean(spec.props.capped),
        drift: spec.props.drift ?? [],
        decisions: decisions.map((d: any) => ({ number: d.props.number, title: d.props.title, status: d.props.status, context: d.props.context, options: d.props.options ?? [], decision: d.props.decision, consequences: d.props.consequences ?? null, ...(d.props.supersededBy ? { supersededBy: d.props.supersededBy } : {}), mine: d.props.spec === spec.id })),
      };
    },

    async approve(args: any, ctx: any) {
      userOnly(ctx);
      const spec = (await ctx.host.get('specs', str(args?.spec))) ?? fail('there is no such spec');
      if (!['awaiting_user', 'in_review'].includes(spec.props.status)) fail(`the spec is ${STATUS[spec.props.status]}: it is approved once submitted`);
      await ctx.host.save({ collection: 'specs', id: spec.id, props: { ...spec.props, status: 'approved', approvedAt: now() }, ifHash: spec.hash });
      await post(ctx, spec.props.workspace, `Approved the tech spec "${spec.props.title}"`, {
        wake: spec.props.planned
          ? `The user approved the revised tech spec "${spec.props.title}" (specs/${spec.id}). Its plan was made from the version before: read what changed (techspec.read), and where it touches the plan, revise the plan with plan.revise; tell the cards' agents what changed. If nothing in the plan is touched, say so in a line.`
          : `The user approved the tech spec "${spec.props.title}" (specs/${spec.id}). Plan the work from it now: propose phases with plan.propose (or plan.revise while a plan is under way). Make each unknown it lists a spike card in the first phase; point each card's description at the section it implements; take criteria from its testing section.`,
      });
      return { approved: spec.id };
    },

    /** An approved spec is reopened by its author or the PM, to write in what was settled since: it is a draft again, read and approved again. */
    async revise(args: any, ctx: any) {
      const inScope = String(ctx.caller?.scope ?? '').startsWith('specs/');
      const spec = str(args?.spec) || inScope ? await specFor(ctx, args?.spec) : (newest((await specsOf(ctx, String(ctx.caller?.workspace ?? ''))).filter((s: any) => s.props.status === 'approved')) ?? fail('there is no approved spec here'));
      authorOnly(ctx, spec);
      if (spec.props.status !== 'approved') fail(`the spec is ${STATUS[spec.props.status]}: revise it with techspec.write; techspec.revise reopens an approved one`);
      const why = str(args?.why) || fail('say what changed, that the spec should now say (a decision the user made, a finding from the work)');
      const who = ctx.caller?.name ?? 'Its author';
      await ctx.host.save({ collection: 'specs', id: spec.id, props: { ...spec.props, status: 'draft', approvedAt: undefined, roundReadings: 0, revising: why }, ifHash: spec.hash });
      const pm = ctx.caller?.pm && spec.props.by && spec.props.by !== ctx.caller?.name;
      await post(ctx, spec.props.workspace, `${who} reopened the approved tech spec "${spec.props.title}" to write in: ${cut(why, 300)}. It comes back to you for approval${spec.props.planned ? '; the plan made from it stays, and is revised where the change touches it' : ''}.`, {
        ...(pm ? { wake: `You reopened the tech spec "${spec.props.title}" (specs/${spec.id}) to write in: ${cut(why, WAKE_QUOTE)}\nHand it to its author (${spec.props.by}) with delegate (scope specs/${spec.id}) to revise it (techspec.write) and submit it again.` } : {}),
      });
      return { spec: spec.id, status: 'draft', next: 'Write the change in with techspec.write, then techspec.submit: a fresh reader reads it, then it goes to the user for approval again.' };
    },

    async send_back(args: any, ctx: any) {
      userOnly(ctx);
      const spec = (await ctx.host.get('specs', str(args?.spec))) ?? fail('there is no such spec');
      if (!['awaiting_user', 'in_review'].includes(spec.props.status)) fail(`the spec is ${STATUS[spec.props.status]}: only a submitted spec is sent back`);
      const comments = str(args?.comments) || fail('say what should change');
      // sent back by the user, it gets another review round, even past the cap
      const round = Number(spec.props.round ?? 0);
      const rounds = Math.max(Number(spec.props.rounds ?? (await roundsOf(ctx, spec.props.workspace))), round + 1);
      await ctx.host.save({ collection: 'specs', id: spec.id, props: { ...spec.props, status: 'changes', comments, rounds, capped: undefined }, ifHash: spec.hash });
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

    async reopen(args: any, ctx: any) {
      userOnly(ctx);
      const spec = (await ctx.host.get('specs', str(args?.spec))) ?? fail('there is no such spec');
      if (!IN_PROGRESS.includes(spec.props.status)) fail(`the spec is ${STATUS[spec.props.status]}: findings are reopened while it is in progress`);
      const findings: any[] = (spec.props.findings ?? []).map((f: any) => ({ ...f }));
      const f = findings.find((x) => x.id === str(args?.finding)) ?? fail(`there is no finding ${str(args?.finding)}`);
      if (f.status !== 'contested') fail(`${f.id} is ${f.status}: only a contested finding is reopened`);
      Object.assign(f, { status: 'open', reopened: true });
      await ctx.host.save({ collection: 'specs', id: spec.id, props: { ...spec.props, findings }, ifHash: spec.hash });
      return { reopened: f.id };
    },

    async drift(args: any, ctx: any) {
      const c = ctx.caller;
      const spec = await specFor(ctx, args?.spec);
      if (spec.props.status !== 'approved') fail(`the spec is ${STATUS[spec.props.status]}: drift is checked on an approved spec`);
      if (c?.kind === 'agent') {
        if (c.workspace !== spec.props.workspace || !(c.scope === `specs/${spec.id}` || c.role === 'reviewer')) fail('only the agent asked for a drift check records it');
        if (c.profile && c.profile === spec.props.author) fail('its author does not check its own spec');
      }
      const due = spec.props.driftDue;
      // the phase asked about; else the one its workspace finished last
      const lastDone = async () => newest((await ctx.host.query('phases', { workspace: spec.props.workspace }, { limit: 200 })).filter((p: any) => p.props.status === 'done'))?.id;
      const phase = str(args?.phase) || due?.phase || (await lastDone()) || fail('which phase was checked?');
      const name = due?.phase === phase ? due.name : ((await ctx.host.get('phases', phase))?.props.name ?? phase);
      if (!Array.isArray(args?.differences)) fail('give differences: a list, empty when the code matches the spec');
      const differences = args.differences.map((x: any) => ({
        kind: DRIFT_KINDS.includes(x?.kind) ? x.kind : fail(`each difference has a kind: ${DRIFT_KINDS.join(', ')}`),
        what: str(x?.what) || fail('say what differs'),
        ...(str(x?.where) ? { where: str(x.where) } : {}),
      }));
      const by = c?.name ?? 'the user';
      const report = { phase, name, by, at: now(), differences };
      const drift = [...(spec.props.drift ?? []).filter((r: any) => r.phase !== phase), report];
      await ctx.host.save({ collection: 'specs', id: spec.id, props: { ...spec.props, drift, driftDue: due?.phase === phase ? undefined : due }, ifHash: spec.hash });
      if (differences.length)
        await post(ctx, spec.props.workspace, `${by} checked ${name} against the tech spec "${spec.props.title}": ${differences.length} difference${differences.length === 1 ? '' : 's'}`, {
          card: spec.id,
          wake: `${by} found where ${name}'s code differs from the tech spec "${spec.props.title}" (specs/${spec.id}):\n${cut(differences.map((d: any) => `- ${d.kind}: ${d.what}${d.where ? ` [${d.where}]` : ''}`).join('\n'), WAKE_QUOTE)}\nFor each: propose a card to fix the code, or, if the code is right, a decision that replaces the spec's (with the user's approval, as usual).`,
        });
      else await post(ctx, spec.props.workspace, `${by} checked ${name} against the tech spec "${spec.props.title}": no drift`);
      return { spec: spec.id, phase, differences: differences.length };
    },

    async settings(args: any, ctx: any) {
      const workspace = str(args?.workspace) || ctx.caller?.workspace || fail('which workspace?');
      const rec = (await ctx.host.get('spec_settings', workspace))?.props ?? {};
      if (typeof args?.required === 'boolean' || args?.rounds !== undefined) {
        userOnly(ctx);
        const rounds = args?.rounds === undefined ? rec.rounds : Number.isInteger(args.rounds) && args.rounds >= 1 && args.rounds <= 10 ? args.rounds : fail('rounds is a whole number from 1 to 10');
        await ctx.host.save({ collection: 'spec_settings', id: workspace, props: { required: typeof args?.required === 'boolean' ? args.required : rec.required !== false, ...(rounds ? { rounds } : {}) } });
      }
      return { workspace, required: await required(ctx, workspace), rounds: await roundsOf(ctx, workspace) };
    },
  },
};
