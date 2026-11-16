// Ideaboard: ideas talked through with an agent on a whiteboard, as in a
// meeting room. An idea is a scope (ideas/<id>): on Home the main agent talks
// it through, in a workspace its PM. The board is an Excalidraw scene kept in
// the idea's record; the agent adds, moves, links and removes what it puts
// there with these tools (the user draws in the page), marks decisions, and
// wraps up into a note. Every agent change is kept and can be undone; the
// user's own items are never changed or removed by an agent. When the idea
// makes sense, the user moves it to a workspace, whose PM turns it into work.
// Every card belongs to a question (`about`), or to the idea as a whole: each
// question is a column on the board with its cards stacked under it, and the
// page's Outline reads the board question by question.

const SIZES = { note: 300, question: 320, source: 300, option: 300, risk: 300, point: 300 } as const;
type Kind = keyof typeof SIZES | 'text' | 'frame';
const KINDS: Kind[] = ['note', 'question', 'source', 'option', 'risk', 'point', 'text', 'frame'];
const LOOK: Record<string, { bg: string; stroke: string; font: number }> = {
  note: { bg: '#fff9db', stroke: '#f08c00', font: 16 },
  question: { bg: '#fff4e6', stroke: '#e8590c', font: 18 },
  source: { bg: '#e7f5ff', stroke: '#1971c2', font: 15 },
  option: { bg: '#ebfbee', stroke: '#2f9e44', font: 16 },
  risk: { bg: '#fff5f5', stroke: '#e03131', font: 16 },
  point: { bg: '#f3f0ff', stroke: '#6741d9', font: 16 },
};
// cards are set in a plain sans (Excalidraw's Helvetica), left-aligned, with crisp edges: read, not sketched
const SANS = 2;
// the board page puts a small label above each card (its kind, who, decided): a tag, not an item
const isTag = (e: El) => e.customData?.part === 'tag';
const DECIDED = '#2f9e44';
const GAP = 40;
// a column's cards: this far apart (room for the label above each), columns this far apart
const ROW = 36;
const COLGAP = 60;
// in a column, a question's cards in this order
const ORDER = ['option', 'risk', 'source', 'point', 'note'];

type El = Record<string, any>;
/** The agent's brief of the idea: what it understands the idea to be, and what will be built, from what was settled. */
interface Brief {
  understood: string;
  build: string[];
  by: string;
  at: string;
}

interface Decision {
  id: string;
  text: string;
  status: 'decided' | 'open';
  /** what was decided, when an open question was settled with words */
  answer?: string;
  item?: string;
  /** the question card it settles */
  question?: string;
  /** the options chosen, when the user picked from a question's options */
  chosen?: string[];
  /** false: the user's answer, not yet sent to the agent (sent in rounds) */
  told?: boolean;
  /** the follow-up questions its picks led to (branches the agent wrote when it asked) */
  led?: string[];
  by: string;
  at: string;
}

const rnd = () => Math.floor(Math.random() * 2 ** 31);
const uid = () => Array.from({ length: 20 }, () => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[Math.floor(Math.random() * 62)]).join('');
const now = () => new Date().toISOString();
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const fail = (msg: string): never => {
  throw new Error(msg);
};

// ── the scene ──

function base(type: string, x: number, y: number, width: number, height: number, extra: El = {}): El {
  return { id: uid(), type, x, y, width, height, angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100, groupIds: [], frameId: null, index: null, roundness: null, seed: rnd(), version: 1, versionNonce: rnd(), isDeleted: false, boundElements: [], updated: Date.now(), link: null, locked: false, ...extra };
}

const bump = (e: El) => Object.assign(e, { version: (e.version ?? 1) + 1, versionNonce: rnd(), updated: Date.now() });

/** How tall a box must be for its text, roughly (the board measures it exactly when it shows it). */
function heightFor(text: string, width: number, font: number): number {
  // a sans runs about 0.55 of its size per character
  const perLine = Math.max(8, Math.floor((width - 24) / (font * 0.55)));
  const lines = text.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / perLine)), 0);
  return Math.round(lines * font * 1.25 + 28);
}

const live = (els: El[]) => els.filter((e) => !e.isDeleted);
const byId = (els: El[], id: string) => els.find((e) => e.id === id && !e.isDeleted);
const textOf = (els: El[], e: El) => (e.type === 'text' ? String(e.originalText ?? e.text ?? '') : String(byId(els, (e.boundElements ?? []).find((b: El) => b.type === 'text')?.id ?? '')?.originalText ?? byId(els, (e.boundElements ?? []).find((b: El) => b.type === 'text')?.id ?? '')?.text ?? ''));
const isAgents = (e: El) => e.customData?.by === 'agent';
/** The things on the board a person would point at: not the text inside a box, nor an arrow's label. */
const items = (els: El[]) => live(els).filter((e) => !(e.type === 'text' && e.containerId) && !isTag(e));
const rect = (e: El) => ({ x: Math.min(e.x, e.x + e.width), y: Math.min(e.y, e.y + e.height), w: Math.abs(e.width), h: Math.abs(e.height) });
const overlaps = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }, m = 32) => a.x < b.x + b.w + m && b.x < a.x + a.w + m && a.y < b.y + b.h + m && b.y < a.y + a.h + m;

/** The cards (notes, questions, sources, options, risks, points), outside frames: what the columns hold. */
const cards = (els: El[]) => items(els).filter((e) => e.type === 'rectangle' && LOOK[e.customData?.kind] && !e.frameId);
const isQuestion = (e: El | undefined) => e?.customData?.kind === 'question';
/** The question a card belongs to: the one it names, or else the only question an arrow joins it to (boards from before). */
function aboutOf(els: El[], e: El): El | undefined {
  if (isQuestion(e)) return undefined;
  const named = e.customData?.about ? byId(els, e.customData.about) : undefined;
  if (named) return isQuestion(named) ? named : undefined;
  if (e.customData?.general) return undefined;
  const joined = new Set<El>();
  for (const a of live(els)) {
    if (a.type !== 'arrow') continue;
    const other = a.startBinding?.elementId === e.id ? a.endBinding?.elementId : a.endBinding?.elementId === e.id ? a.startBinding?.elementId : undefined;
    const q = other ? byId(els, other) : undefined;
    if (isQuestion(q)) joined.add(q!);
  }
  return joined.size === 1 ? [...joined][0] : undefined;
}
/** A question's column, top to bottom: the question, then its cards (options first); `null`: the cards about the idea as a whole. */
function column(els: El[], q: El | null): El[] {
  const mine = cards(els).filter((e) => !isQuestion(e) && (aboutOf(els, e) ?? null) === q);
  mine.sort((a, b) => (ORDER.indexOf(a.customData.kind) + 1 || 9) - (ORDER.indexOf(b.customData.kind) + 1 || 9));
  return q ? [q, ...mine] : mine;
}
/** The questions in board order: each followed by the follow-up questions it led to. */
function questionOrder(els: El[]): El[] {
  const qs = cards(els).filter(isQuestion);
  const ids = new Set(qs.map((q) => q.id));
  const out: El[] = [];
  const walk = (q: El) => {
    if (out.includes(q)) return;
    out.push(q);
    for (const f of qs) if (f.customData?.follows === q.id) walk(f);
  };
  for (const q of qs) if (!ids.has(q.customData?.follows)) walk(q);
  return out;
}

/** Where a new column starts: right of everything on the board, level with the questions. */
function newColumn(els: El[]): { x: number; y: number } {
  const all = items(els).filter((e) => e.type !== 'arrow');
  if (!all.length) return { x: 0, y: 0 };
  const qs = cards(els).filter(isQuestion);
  return { x: Math.max(...all.map((e) => e.x + Math.abs(e.width))) + COLGAP, y: Math.min(...(qs.length ? qs : all).map((e) => e.y)) };
}
/** A new card's spot: at the foot of its question's column, or of the column about the idea as a whole. */
function placeIn(els: El[], q: El | null): { x: number; y: number } {
  const col = column(els, q);
  if (!col.length) return newColumn(els);
  return { x: col[0].x, y: Math.max(...col.map((e) => e.y + e.height)) + ROW };
}

/** A free spot of w×h: near an item, inside a frame (which grows to fit), or around the middle of the board. */
function place(els: El[], w: number, h: number, near?: El, frame?: El): { x: number; y: number } {
  const blocking = items(els).filter((e) => e.type !== 'arrow' && (frame ? e.frameId === frame.id : e.type === 'frame' || !e.frameId));
  const free = (x: number, y: number) => !blocking.some((b) => overlaps({ x, y, w, h }, rect(b)));
  if (frame) {
    for (let y = frame.y + 50; y + h <= frame.y + frame.height - 20; y += 20) for (let x = frame.x + 20; x + w <= frame.x + frame.width - 20; x += 20) if (free(x, y)) return { x, y };
    // full: the frame grows downward
    const bottom = Math.max(frame.y + 50, ...blocking.map((b) => b.y + b.height + 20));
    frame.height = Math.max(frame.height, bottom - frame.y + h + 20);
    frame.width = Math.max(frame.width, w + 40);
    bump(frame);
    return { x: frame.x + 20, y: bottom };
  }
  let start: { x: number; y: number };
  if (near) start = { x: near.x + near.width + GAP, y: near.y };
  else if (!blocking.length) start = { x: 0, y: 0 };
  else {
    const xs = blocking.map((b) => b.x + b.width / 2);
    const ys = blocking.map((b) => b.y + b.height / 2);
    start = { x: Math.round(xs.reduce((a, b) => a + b, 0) / xs.length - w / 2), y: Math.round(ys.reduce((a, b) => a + b, 0) / ys.length - h / 2) };
  }
  if (free(start.x, start.y)) return start;
  // rings of candidate spots, nearest first
  for (let r = 1; r <= 40; r++) {
    for (let i = -r; i <= r; i++) {
      for (const [dx, dy] of [[r, i], [i, r], [-r, i], [i, -r]]) {
        const x = start.x + dx * GAP;
        const y = start.y + dy * GAP;
        if (free(x, y)) return { x, y };
      }
    }
  }
  const right = Math.max(0, ...blocking.map((b) => b.x + b.width));
  return { x: right + GAP, y: start.y };
}

/** A box with its text: a note, question, source, option, risk or point. */
function makeBox(kind: keyof typeof LOOK, text: string, author: string, at: { x: number; y: number }, w: number, extra: { url?: string; source?: string; frameId?: string | null; about?: string; general?: boolean; multiple?: boolean; settles?: boolean; follows?: string; then?: AskSpec } = {}): El[] {
  const look = LOOK[kind];
  const shown = kind === 'source' && extra.source ? `${text}\n— ${extra.source}` : text;
  const h = heightFor(shown, w, look.font);
  const box = base('rectangle', at.x, at.y, w, h, { backgroundColor: look.bg, strokeColor: look.stroke, strokeWidth: 1, roughness: 0, roundness: { type: 3 }, frameId: extra.frameId ?? null, link: extra.url ?? null, customData: { kind, by: 'agent', author, style: 2, ...(extra.source ? { source: extra.source } : {}), ...(extra.about ? { about: extra.about } : {}), ...(extra.general ? { general: true } : {}), ...(extra.multiple ? { multiple: true } : {}), ...(extra.settles ? { settles: true } : {}), ...(extra.follows ? { follows: extra.follows } : {}), ...(extra.then ? { then: extra.then } : {}) } });
  const label = base('text', at.x + 12, at.y + 12, w - 24, h - 24, { text: shown, originalText: shown, fontSize: look.font, fontFamily: SANS, textAlign: 'left', verticalAlign: 'middle', roughness: 0, containerId: box.id, autoResize: true, lineHeight: 1.25, frameId: extra.frameId ?? null });
  box.boundElements = [{ id: label.id, type: 'text' }];
  return [box, label];
}

/** Where a line from a box's middle toward a point leaves the box. */
function edge(e: El, toward: { x: number; y: number }, gap = 6): { x: number; y: number } {
  const c = { x: e.x + e.width / 2, y: e.y + e.height / 2 };
  const d = { x: toward.x - c.x, y: toward.y - c.y };
  if (!d.x && !d.y) return c;
  const s = Math.min(d.x ? e.width / 2 / Math.abs(d.x) : Infinity, d.y ? e.height / 2 / Math.abs(d.y) : Infinity);
  const len = Math.hypot(d.x, d.y);
  return { x: c.x + d.x * s + (d.x / len) * gap, y: c.y + d.y * s + (d.y / len) * gap };
}

/** Lay an arrow between what it is bound to (after either moved); its label sits at its middle. */
function lay(els: El[], arrow: El): void {
  const a = byId(els, arrow.startBinding?.elementId ?? '');
  const b = byId(els, arrow.endBinding?.elementId ?? '');
  if (!a || !b) return;
  const p = edge(a, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
  const q = edge(b, { x: a.x + a.width / 2, y: a.y + a.height / 2 });
  Object.assign(arrow, { x: p.x, y: p.y, points: [[0, 0], [q.x - p.x, q.y - p.y]], width: Math.abs(q.x - p.x), height: Math.abs(q.y - p.y) });
  bump(arrow);
  const label = byId(els, (arrow.boundElements ?? []).find((x: El) => x.type === 'text')?.id ?? '');
  if (label) {
    Object.assign(label, { x: p.x + (q.x - p.x) / 2 - label.width / 2, y: p.y + (q.y - p.y) / 2 - label.height / 2 });
    bump(label);
  }
}

function makeArrow(els: El[], from: El, to: El, author: string, label?: string): El[] {
  const arrow = base('arrow', 0, 0, 0, 0, { strokeColor: '#868e96', strokeWidth: 1.5, roughness: 0, roundness: { type: 2 }, points: [[0, 0], [1, 1]], startBinding: { elementId: from.id, focus: 0, gap: 6 }, endBinding: { elementId: to.id, focus: 0, gap: 6 }, startArrowhead: null, endArrowhead: 'arrow', elbowed: false, lastCommittedPoint: null, customData: { kind: 'link', by: 'agent', author } });
  const out = [arrow];
  if (label) {
    const t = base('text', 0, 0, Math.min(200, label.length * 8 + 10), 20, { text: label, originalText: label, fontSize: 14, fontFamily: SANS, textAlign: 'center', verticalAlign: 'middle', containerId: arrow.id, autoResize: true, lineHeight: 1.25 });
    arrow.boundElements = [{ id: t.id, type: 'text' }];
    out.push(t);
  }
  for (const e of [from, to]) {
    e.boundElements = [...(e.boundElements ?? []), { id: arrow.id, type: 'arrow' }];
    bump(e);
  }
  lay([...els, ...out], arrow);
  return out;
}

/** An item and what goes with it: the text inside, the arrows to and from it, their labels; inside a frame, what is in it. */
function withParts(els: El[], e: El): El[] {
  const parts = new Set<El>([e]);
  for (const b of e.boundElements ?? []) {
    const x = byId(els, b.id);
    if (x) parts.add(x);
  }
  for (const x of live(els)) {
    if (x.containerId === e.id || x.customData?.of === e.id) parts.add(x);
    if (x.type === 'arrow' && (x.startBinding?.elementId === e.id || x.endBinding?.elementId === e.id)) {
      parts.add(x);
      for (const b of x.boundElements ?? []) {
        const t = byId(els, b.id);
        if (t) parts.add(t);
      }
    }
  }
  return [...parts];
}

// ── what the board says, for agents and for notes ──

function describe(els: El[]): { items: Record<string, unknown>[]; links: Record<string, unknown>[]; drawings: number } {
  const frames = new Map(live(els).filter((e) => e.type === 'frame').map((f) => [f.id, String(f.name ?? 'Frame')]));
  const out: Record<string, unknown>[] = [];
  const links: Record<string, unknown>[] = [];
  let drawings = 0;
  for (const e of items(els)) {
    if (e.type === 'freedraw') {
      drawings++;
      continue;
    }
    if (e.type === 'arrow' && e.startBinding && e.endBinding) {
      links.push({ id: e.id, from: e.startBinding.elementId, to: e.endBinding.elementId, ...(textOf(els, e) ? { label: textOf(els, e) } : {}), by: isAgents(e) ? e.customData.author : 'user' });
      continue;
    }
    const kind = e.customData?.kind ?? (e.type === 'frame' ? 'frame' : e.type === 'image' ? 'image' : e.type === 'text' ? 'text' : e.type === 'arrow' ? 'arrow' : 'shape');
    out.push({
      id: e.id,
      kind,
      ...(e.type === 'frame' ? { name: String(e.name ?? 'Frame') } : { text: textOf(els, e) }),
      by: isAgents(e) ? e.customData.author : 'user',
      ...(e.frameId && frames.has(e.frameId) ? { in: frames.get(e.frameId) } : {}),
      ...(e.link ? { url: e.link } : {}),
      ...(e.customData?.decided ? { decided: true } : {}),
      ...(aboutOf(els, e) ? { about: aboutOf(els, e)!.id } : {}),
      ...(e.customData?.multiple ? { multiple: true } : {}),
      ...(e.customData?.follows ? { follows: e.customData.follows } : {}),
      ...(e.customData?.settles ? { settles: true } : {}),
      ...(e.customData?.then ? { then: e.customData.then.question } : {}),
    });
  }
  return { items: out, links, drawings };
}

function board(idea: El): string {
  const els: El[] = idea.props.elements ?? [];
  const d = describe(els);
  const decisions: Decision[] = idea.props.decisions ?? [];
  const line = (i: Record<string, unknown>) => `- [${i.id}] ${i.kind}${i.by === 'user' ? ' (the user’s)' : ''}: ${i.kind === 'frame' ? i.name : cut(String(i.text ?? '').replace(/\s+/g, ' '), 160)}${i.in ? ` · in ${i.in}` : ''}${i.url ? ` · ${i.url}` : ''}${i.decided ? ' · decided' : ''}${i.about ? ` · about [${i.about}]` : ''}${i.multiple ? ' · several answers can apply' : ''}${i.follows ? ` · follows up [${i.follows}]` : ''}${i.settles ? ' · a pick settles it' : ''}${i.then ? ` · picked, it asks “${i.then}”` : ''}`;
  return [
    idea.props.brief ? `Your brief of the idea (keep it current with ideaboard.brief):\n${idea.props.brief.understood}\nWhat will be built:\n${(idea.props.brief.build as string[]).map((b) => `- ${b}`).join('\n')}` : 'No brief of the idea yet (ideaboard.brief)',
    d.items.length ? d.items.map(line).join('\n') : '(the board is empty)',
    d.links.length ? `Links:\n${d.links.map((l) => `- [${l.id}] ${l.from} → ${l.to}${l.label ? ` (${l.label})` : ''}`).join('\n')}` : '',
    d.drawings ? `${d.drawings} freehand drawing${d.drawings === 1 ? '' : 's'} by the user` : '',
    decisions.length ? `Decisions:\n${decisions.map((x) => `- [${x.id}] ${x.status === 'decided' ? 'decided' : 'open'}: ${x.text}${x.answer ? ` → ${x.answer}` : ''}${x.item ? ` (on [${x.item}])` : ''}`).join('\n')}` : 'Decisions: none yet',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Whether a question is answered: marked so, or a decision settles it. */
const answered = (q: El, decisions: Decision[]) => !!q.customData?.decided || decisions.some((d) => d.status === 'decided' && (d.item === q.id || d.question === q.id));
const said = (d: Decision) => (d.answer ? `${d.text}: ${d.answer}` : d.text);

/** What was settled on an idea's board, as Markdown, question by question: for its note, and for the PM it goes to. */
function summaryOf(idea: El, intro?: string): string {
  const els: El[] = idea.props.elements ?? [];
  const decisions: Decision[] = idea.props.decisions ?? [];
  const flat = (s: unknown) => String(s ?? '').replace(/\s*\n+\s*/g, ' ').trim();
  const KIND: Record<string, string> = { option: 'Option', risk: 'Risk', source: 'Source', point: 'Point', note: 'Note' };
  const line = (e: El) => {
    const t = flat(textOf(els, e));
    const shown = e.customData.kind === 'source' && e.link ? `[${t}](${e.link})` : t;
    return `- ${KIND[e.customData.kind]}: ${shown}${e.customData.kind === 'option' && e.customData.decided ? ' (chosen)' : ''}${e.customData.by === 'user' ? ' (you)' : ''}`;
  };
  const qs = cards(els).filter(isQuestion);
  const open = [...qs.filter((q) => !answered(q, decisions)).map((q) => flat(textOf(els, q))), ...decisions.filter((d) => d.status === 'open' && !(d.item && byId(els, d.item))).map((d) => d.text)];
  const section = (title: string, xs: string[]) => (xs.length ? `## ${title}\n${xs.join('\n')}` : '');
  const thread = (q: El) => {
    const settled = decisions.filter((d) => d.status === 'decided' && (d.item === q.id || d.question === q.id)).map((d) => `Decided: ${d.answer ?? d.text}`);
    const parent = q.customData?.follows ? byId(els, q.customData.follows) : undefined;
    return [`### ${flat(textOf(els, q))} (${answered(q, decisions) ? 'answered' : 'open'}${parent ? `; follows up “${flat(textOf(els, parent))}”` : ''})`, ...settled.map((x) => `- ${x}`), ...column(els, q).slice(1).map(line)].join('\n');
  };
  const general = column(els, null);
  // text on the board outside the columns: plain text, cards in frames, the user's own shapes with words
  const inColumns = new Set(cards(els));
  const others = items(els).filter((e) => e.type !== 'arrow' && e.type !== 'frame' && !inColumns.has(e) && textOf(els, e).trim()).map((e) => `- ${flat(textOf(els, e))}${e.customData?.by === 'agent' ? '' : ' (you)'}`);
  return [
    `# ${idea.props.title}`,
    intro?.trim() || str(idea.props.summary),
    idea.props.brief ? `## What it is\n${idea.props.brief.understood}` : '',
    idea.props.brief?.build?.length ? `## What will be built\n${(idea.props.brief.build as string[]).map((b) => `- ${b}`).join('\n')}` : '',
    section('Decisions', decisions.filter((x) => x.status === 'decided').map((x) => `- ${said(x)}`)),
    section('Open questions', open.map((x) => `- ${x}`)),
    qs.length ? `## Question by question\n\n${questionOrder(els).map(thread).join('\n\n')}` : '',
    section('About the idea as a whole', general.map(line)),
    section('Other notes', others),
  ]
    .filter(Boolean)
    .join('\n\n');
}

// ── reading and changing an idea ──

async function ideaFor(args: any, ctx: any): Promise<El> {
  const fromScope = String(ctx.caller?.scope ?? '').startsWith('ideas/') ? String(ctx.caller.scope).slice('ideas/'.length) : undefined;
  const id = str(args?.idea) || fromScope || fail('name the idea (its id): you are not on one');
  return (await ctx.host.get('ideas', id)) ?? fail(`there is no idea ${id}`);
}

const who = (ctx: any) => (ctx.caller?.kind === 'agent' ? String(ctx.caller.name ?? 'An agent') : 'You');
const isAgent = (ctx: any) => ctx.caller?.kind === 'agent';

/**
 * Change an idea's board: `fn` changes the elements (and may say what changed),
 * with what each touched element was before, so the change can be undone. Saved
 * with its hash; tried again when the user's page saved meanwhile.
 */
async function change(ctx: any, args: any, kind: string, fn: (els: El[], idea: El, touch: (e: El) => void) => { summary: string; why?: string; result?: unknown; props?: Record<string, unknown> }) {
  for (let attempt = 0; ; attempt++) {
    const idea = await ideaFor(args, ctx);
    if (idea.props.status === 'planned') fail(`“${idea.props.title}” is planned in its workspace now: its board is kept as it was decided`);
    const els: El[] = JSON.parse(JSON.stringify(idea.props.elements ?? []));
    const before: Record<string, El | null> = {};
    const known = new Set(els.map((e) => e.id));
    const touch = (e: El) => {
      if (e.id in before) return;
      before[e.id] = known.has(e.id) ? JSON.parse(JSON.stringify(e)) : null;
    };
    const out = fn(els, idea, touch);
    // anything new is touched too (it did not exist before)
    for (const e of els) if (!known.has(e.id) && !(e.id in before)) before[e.id] = null;
    try {
      const saved = await ctx.host.save({ collection: 'ideas', id: idea.id, props: { ...idea.props, ...(out.props ?? {}), elements: els }, ifHash: idea.hash });
      const log = await ctx.host.save({ collection: 'idea_changes', props: { idea: idea.id, scope: `ideas/${idea.id}`, at: now(), by: who(ctx), kind, summary: cut(out.summary, 300), ...(out.why ? { why: cut(out.why, 500) } : {}), before } });
      return { idea: saved.id, change: log.id, ...((out.result as object) ?? {}) };
    } catch (e) {
      if (attempt < 4 && /hash|changed|conflict/i.test(String((e as Error).message))) continue;
      throw e;
    }
  }
}

function frameNamed(els: El[], ref: string): El | undefined {
  return byId(els, ref)?.type === 'frame' ? byId(els, ref) : live(els).find((e) => e.type === 'frame' && String(e.name ?? '').toLowerCase() === ref.toLowerCase());
}

/** Add items (and links between them, new or old): each placed where it fits, near what it names or in a frame. */
function addItems(els: El[], specs: any[], links: any[], author: string, touch: (e: El) => void): Record<string, string> {
  const refs: Record<string, string> = {};
  const find = (ref: string) => byId(els, refs[ref] ?? ref);
  for (const spec of specs) {
    const kind = str(spec?.kind) as Kind;
    if (!KINDS.includes(kind)) fail(`kind must be one of ${KINDS.join(', ')}`);
    const text = str(spec.text);
    if (kind === 'frame') {
      const name = text || str(spec.name) || fail('a frame needs a name (text)');
      // a frame grows downward as things go in: it starts to the right of everything, where a column is free
      const all = items(els).filter((e) => e.type !== 'arrow');
      const at = all.length ? { x: Math.max(...all.map((e) => e.x + e.width)) + GAP * 3, y: Math.min(...all.map((e) => e.y)) } : { x: 0, y: 0 };
      // as wide as its name, at least (the name sits above it)
      const width = Math.max(360, Math.min(640, name.length * 9 + 40));
      const f = base('frame', at.x, at.y, width, 420, { name, strokeColor: '#bbb', customData: { kind: 'frame', by: 'agent', author } });
      els.push(f);
      if (spec.ref) refs[String(spec.ref)] = f.id;
      continue;
    }
    if (!text) fail(`each ${kind} needs its text`);
    const frame = spec.in ? (frameNamed(els, refs[String(spec.in)] ?? String(spec.in)) ?? fail(`there is no frame ${spec.in}`)) : undefined;
    if (frame) touch(frame);
    const near = spec.near ? (find(String(spec.near)) ?? fail(`there is no item ${spec.near} to put it near`)) : undefined;
    // the question it belongs to: named, or the one it is put beside (or that one's)
    const about = kind === 'question' || kind === 'text' ? undefined : spec.about ? (find(String(spec.about)) ?? fail(`there is no question ${spec.about}`)) : near ? (isQuestion(near) ? near : aboutOf(els, near)) : undefined;
    if (about && !isQuestion(about)) fail(`${spec.about} is not a question: about names the question a card belongs to`);
    const general = spec.general === true;
    if (kind !== 'question' && kind !== 'text' && !about && !general && !frame && !near && cards(els).some(isQuestion)) fail(`say which question the ${kind} “${cut(text, 40)}” is about (about: the question's id or ref), or general: true when it is about the idea as a whole`);
    if (kind === 'text') {
      const w = Math.min(420, Math.max(120, text.length * 10));
      const h = heightFor(text, w, 18);
      const at = place(els, w, h, near, frame);
      const t = base('text', at.x, at.y, w, h, { text, originalText: text, fontSize: 18, fontFamily: SANS, textAlign: 'left', verticalAlign: 'top', containerId: null, autoResize: true, lineHeight: 1.25, frameId: frame?.id ?? null, customData: { kind: 'text', by: 'agent', author } });
      els.push(t);
      if (spec.ref) refs[String(spec.ref)] = t.id;
      continue;
    }
    const w = SIZES[kind];
    const shown = kind === 'source' && spec.source ? `${text}\n— ${str(spec.source)}` : text;
    // a frame or a spot beside a card that is not in a column: placed as asked; otherwise in its column
    const at = frame || (near && !about) ? place(els, w, heightFor(shown, w, LOOK[kind].font), near, frame) : kind === 'question' ? newColumn(els) : placeIn(els, about ?? null);
    const follows = kind === 'question' && spec.follows ? (find(String(spec.follows)) ?? fail(`there is no question ${spec.follows}`)) : undefined;
    if (follows && !isQuestion(follows)) fail(`${spec.follows} is not a question: follows names the question this one follows up`);
    const made = makeBox(kind, text, author, at, w, { url: str(spec.url) || undefined, source: str(spec.source) || undefined, frameId: frame?.id ?? null, about: about?.id, general, multiple: kind === 'question' && spec.multiple === true, settles: kind === 'question' && spec.settles === true, follows: follows?.id, then: kind === 'option' && spec.then ? spec.then : undefined });
    els.push(...made);
    if (spec.ref) refs[String(spec.ref)] = made[0].id;
  }
  for (const l of links) {
    const a = find(String(l?.from ?? '')) ?? fail(`there is no item ${l?.from} to link from`);
    const b = find(String(l?.to ?? '')) ?? fail(`there is no item ${l?.to} to link to`);
    touch(a);
    touch(b);
    els.push(...makeArrow(els, a, b, author, str(l.label) || undefined));
  }
  return refs;
}

// ── asking, with branches; the user's answers, sent in rounds ──

/** A question as an agent asks it: its options, each of which may carry the follow-up a pick of it leads to. */
interface AskSpec {
  question: string;
  options?: (string | { text: string; then?: AskSpec })[];
  multiple?: boolean;
  settles?: boolean;
}

/** An ask, checked: at most 8 options; branches at most three deep. */
function checkAsk(spec: any, depth = 0): AskSpec {
  const question = str(spec?.question) || fail('give the question (question)');
  if (depth > 3) fail('follow-ups go at most three deep: ask the rest when you get there');
  const options: unknown[] = Array.isArray(spec?.options) ? spec.options : [];
  if (options.length > 8) fail('at most 8 options: the user can always answer in their own words');
  return {
    question: cut(question, 500),
    options: options.map((o: any) => {
      const text = (typeof o === 'string' ? str(o) : str(o?.text)) || fail('each option needs its text');
      return o?.then ? { text, then: checkAsk(o.then, depth + 1) } : text;
    }),
    ...(spec?.multiple === true ? { multiple: true } : {}),
    ...(spec?.settles === true ? { settles: true } : {}),
  };
}

/** A question and its options on the board (each option keeping the follow-up it leads to). */
function askOn(els: El[], spec: AskSpec, follows: string | undefined, author: string, touch: (e: El) => void): { question: string; options: string[] } {
  const options = spec.options ?? [];
  const specs = [
    { kind: 'question', text: spec.question, ref: 'q', multiple: !!spec.multiple, settles: !!spec.settles, ...(follows ? { follows } : {}) },
    ...options.map((o, i) => ({ kind: 'option', text: typeof o === 'string' ? o : o.text, about: 'q', ref: `o${i}`, ...(typeof o !== 'string' && o.then ? { then: o.then } : {}) })),
  ];
  const refs = addItems(els, specs, [], author, touch);
  return { question: refs.q, options: options.map((_, i) => refs[`o${i}`]) };
}

/** Questions still open on the board: question cards not answered, and open decisions with no card. */
function openCount(els: El[], decisions: Decision[]): number {
  return cards(els).filter((q) => isQuestion(q) && !answered(q, decisions)).length + decisions.filter((d) => d.status === 'open' && !(d.item && byId(els, d.item))).length;
}

/**
 * End a round: the user's answers not yet sent go together to the idea's conversation,
 * waking whoever answers there once, to review them as a whole (what they settle, what
 * they raise together) and ask the next round's questions, if any.
 */
async function sendAnswers(ctx: any, ideaId: string): Promise<number> {
  for (let attempt = 0; ; attempt++) {
    const idea = (await ctx.host.get('ideas', ideaId)) ?? fail('there is no such idea');
    const els: El[] = idea.props.elements ?? [];
    const decisions: Decision[] = JSON.parse(JSON.stringify(idea.props.decisions ?? []));
    const unsent = decisions.filter((d) => d.told === false);
    if (!unsent.length) return 0;
    for (const d of unsent) d.told = true;
    try {
      await ctx.host.save({ collection: 'ideas', id: idea.id, props: { ...idea.props, decisions }, ifHash: idea.hash });
    } catch (e) {
      if (attempt < 4 && /hash|changed|conflict/i.test(String((e as Error).message))) continue;
      throw e;
    }
    const lines = unsent
      .map((d) => {
        const q = d.question ? byId(els, d.question) : undefined;
        const led = (d.led ?? []).map((id) => byId(els, id)).filter(Boolean).map((f) => `“${cut(textOf(els, f!), 120)}”`);
        return `- “${cut((q ? textOf(els, q) : d.text).replace(/\s+/g, ' '), 200)}” → ${d.answer ?? d.text}${led.length ? ` (it led to ${led.join(', ')}, asked already)` : q?.customData?.settles ? ' (you said any pick settles it)' : ''}`;
      })
      .join('\n');
    await ctx.host.post({
      scope: `ideas/${idea.id}`,
      text: `You answered on the board:\n${lines}`,
      wake: `the user answered a round of questions on the board of “${idea.props.title}”:\n${lines}\n\nReview these answers together with what was decided before (the board above), not one by one: what each settles, and what they raise in combination, such as answers that pull against each other or a choice that opens a question no one has asked. Ask what is needed next with ideaboard.ask (follows: the question it comes from), each with the answers to pick from when there are sensible ones, and the follow-ups a pick leads to where you can tell (then); they make the next round. Do not ask again what is decided or asked already. Then bring the idea's brief up to date with ideaboard.brief: what you understand the idea to be now, and what will be built. If nothing more is needed, say in a line that the idea is talked through, and suggest wrapping it up or taking it into a workspace. Keep your answer in the chat short.`,
    });
    return unsent.length;
  }
}

// ── tools ──

export default {
  hooks: {
    // an agent talking an idea through is told what is on its board, and how to keep it
    async 'agent.run.before'(payload: any, ctx: any) {
      const session = await ctx.host.get('sessions', payload.session.id);
      const scope = String(session?.props.scope ?? '');
      if (!scope.startsWith('ideas/')) return;
      const idea = await ctx.host.get('ideas', scope.slice('ideas/'.length));
      if (!idea) return;
      const head = `You are talking the idea “${idea.props.title}” through with the user, on its board: a whiteboard like one in a meeting room${idea.props.status === 'planned' ? '. It is planned in its workspace now: the board is kept as it was decided, and cannot change' : ''}.`;
      const how = `Keep the board as the meeting's whiteboard while you talk: put on it what matters, as it comes (ideaboard.add: notes for what the user says, sources with their url for what you research on the web, options, risks, questions, points). The board is organised by question: each question is a column, and every other card belongs to one, so give each option, risk, source, point and note its question (about: the question's id, or the ref of a question added in the same call), or general: true when it is about the idea as a whole. Its column shows where it belongs, so do not link a card to its own question; link only what connects across questions (ideaboard.connect). Move a card to another question, or reword your own cards, with ideaboard.update; take off what no longer holds, saying why (ideaboard.remove). Never change the user's items: add a note beside one instead. Ask the user what you need to know with ideaboard.ask: the question, and the answers to pick from as options when there are sensible ones (multiple: true when several can apply; they can always answer in their own words). Where you can already tell what a pick leads to, give that option its follow-up (then: the question to ask next, with its own options), and say settles: true when any pick settles the question: the follow-up is asked as soon as the user picks, without waiting for you. When a round of answers is done, you get them all together: review them as a whole, and ask the next round's questions (ideaboard.ask with follows: the question's id), or say the idea is talked through. Keep the idea's brief current with ideaboard.brief: what you understand the idea to be, and what will be built from what was settled; the user reads it first. When the user answers in the chat instead, record it with ideaboard.decide: the options chosen (choose), or the question with what was decided (item and text). Keep your answer in the chat short: the board carries the detail. ideaboard.read shows the whole board.`;
      const now = cut(board(idea), 2600);
      return { value: { ...payload, context: [...payload.context, { source: 'ideaboard', text: `${head}\n\nThe board now (each item's id in brackets):\n${now}\n\n${how}` }] } };
    },
  },

  tools: {
    /** Start an idea: on Home, or in the workspace of the agent who starts it. */
    async start(args: any, ctx: any) {
      const title = cut(str(args?.title), 120) || fail('an idea needs a title');
      const ws = isAgent(ctx) ? (ctx.caller?.workspace ?? null) : str(args?.workspace) || null;
      if (ws && !(await ctx.host.get('workspaces', ws))) fail(`there is no workspace ${ws}`);
      const els: El[] = [];
      const question = str(args?.question);
      if (question) els.push(...makeBox('question', question, who(ctx), { x: 0, y: 0 }, SIZES.question));
      // started by the user, the question is theirs
      if (!isAgent(ctx)) for (const e of els) if (e.customData) e.customData = { ...e.customData, by: 'user', author: 'You' };
      const idea = await ctx.host.save({ collection: 'ideas', props: { title, ...(str(args?.summary) ? { summary: cut(str(args.summary), 500) } : {}), level: ws ? 'workspace' : 'home', status: 'open', ...(ws ? { workspace: ws } : {}), elements: els, decisions: [] } });
      // the card that tells the user it is there, with a button to open it: shown by the agent with show_card
      const card = { kind: 'idea', package: 'ideaboard', data: { idea: idea.id }, follows: `ideas/${idea.id}`, summary: `Idea board created: ${title}` };
      return { idea: idea.id, title, where: ws ? 'workspace' : 'home', link: `#/p/ideaboard/idea/${idea.id}`, ...(question ? { question: els[0].id } : {}), card, next: 'Show the user this card with show_card (its kind, package, data, follows and summary as given) instead of a link, and say in a line what to do there.' };
    },

    async read(args: any, ctx: any) {
      const idea = await ideaFor(args, ctx);
      const d = describe(idea.props.elements ?? []);
      return { idea: idea.id, title: idea.props.title, status: idea.props.status, ...d, decisions: idea.props.decisions ?? [] };
    },

    /** The Markdown of what was settled (a new workspace's PM starts from it). */
    async summary(args: any, ctx: any) {
      const idea = await ideaFor(args, ctx);
      return { idea: idea.id, title: idea.props.title, summary: idea.props.summary ?? '', markdown: summaryOf(idea) };
    },

    async add(args: any, ctx: any) {
      const specs = Array.isArray(args?.items) ? args.items : [];
      const links = Array.isArray(args?.links) ? args.links : [];
      if (!specs.length && !links.length) fail('give items to add (and links between them)');
      return change(ctx, args, 'add', (els, _idea, touch) => {
        const refs = addItems(els, specs, links, who(ctx), touch);
        const kinds = specs.map((s: any) => s.kind);
        const count = (k: string) => kinds.filter((x: string) => x === k).length;
        const said = [...new Set(kinds as string[])].map((k) => `${count(k)} ${k}${count(k) === 1 ? '' : 's'}`);
        return { summary: `Added ${[...said, ...(links.length ? [`${links.length} link${links.length === 1 ? '' : 's'}`] : [])].join(', ')}`, result: { added: Object.keys(refs).length ? refs : undefined } };
      });
    },

    /** Reword, recolour (another kind), move near an item or into a frame: the agent's own items only. */
    async update(args: any, ctx: any) {
      const specs = Array.isArray(args?.items) ? args.items : [];
      if (!specs.length) fail('give the items to change');
      return change(ctx, args, 'update', (els, _idea, touch) => {
        for (const spec of specs) {
          const e = byId(els, String(spec?.id ?? '')) ?? fail(`there is no item ${spec?.id}`);
          if (isAgent(ctx) && !isAgents(e)) fail(`${e.id} is the user's: add a note beside it instead of changing it`);
          const parts = withParts(els, e);
          parts.forEach(touch);
          const label = byId(els, (e.boundElements ?? []).find((b: El) => b.type === 'text')?.id ?? '');
          const text = str(spec.text);
          if (text && e.type === 'frame') e.name = text;
          else if (text && label) Object.assign(label, { text, originalText: text });
          else if (text && e.type === 'text') Object.assign(e, { text, originalText: text });
          const kind = str(spec.kind);
          if (kind && LOOK[kind]) {
            Object.assign(e, { backgroundColor: LOOK[kind].bg, strokeColor: e.customData?.decided ? DECIDED : LOOK[kind].stroke, customData: { ...e.customData, kind } });
            if (label) label.fontSize = LOOK[kind].font;
          }
          if (str(spec.url)) e.link = str(spec.url);
          if (text && label) e.height = Math.max(e.height, heightFor(text, e.width, label.fontSize ?? 20));
          const frame = spec.in ? (frameNamed(els, String(spec.in)) ?? fail(`there is no frame ${spec.in}`)) : undefined;
          const near = spec.near ? (byId(els, String(spec.near)) ?? fail(`there is no item ${spec.near}`)) : undefined;
          // another question (or the idea as a whole): it goes to the foot of that column
          const about = spec.about ? (byId(els, String(spec.about)) ?? fail(`there is no question ${spec.about}`)) : undefined;
          if (about && !isQuestion(about)) fail(`${spec.about} is not a question: about names the question a card belongs to`);
          const regroup = !!about || spec.general === true;
          if (regroup && (!LOOK[e.customData?.kind] || isQuestion(e))) fail(`${e.id} is not a card that belongs to a question`);
          if (regroup) e.customData = { ...e.customData, about: about?.id, general: !about || undefined };
          if (frame || near || regroup) {
            if (frame) touch(frame);
            const others = els.filter((x) => x !== e && x.containerId !== e.id);
            const at = frame || near ? place(others, e.width, e.height, near, frame) : placeIn(others, about ?? null);
            const dx = at.x - e.x;
            const dy = at.y - e.y;
            for (const p of [e, ...(label ? [label] : [])]) Object.assign(p, { x: p.x + dx, y: p.y + dy, frameId: frame ? frame.id : near ? (near.frameId ?? null) : p.frameId });
          }
          for (const p of parts) bump(p);
          for (const a of parts.filter((p) => p.type === 'arrow')) lay(els, a);
          if (label) bump(label);
        }
        return { summary: `Changed ${specs.length} item${specs.length === 1 ? '' : 's'}` };
      });
    },

    async connect(args: any, ctx: any) {
      const links = Array.isArray(args?.links) ? args.links : [];
      if (!links.length) fail('give the links: from, to, and a label if it helps');
      return change(ctx, args, 'connect', (els, _idea, touch) => {
        addItems(els, [], links, who(ctx), touch);
        return { summary: `Linked ${links.length} pair${links.length === 1 ? '' : 's'}` };
      });
    },

    async disconnect(args: any, ctx: any) {
      const ids: string[] = Array.isArray(args?.ids) ? args.ids.map(String) : [];
      if (!ids.length) fail('give the links to take off (their ids)');
      return change(ctx, args, 'disconnect', (els, _idea, touch) => {
        for (const id of ids) {
          const a = byId(els, id);
          if (!a || a.type !== 'arrow') fail(`there is no link ${id}`);
          if (isAgent(ctx) && !isAgents(a!)) fail(`${id} is the user's link`);
          for (const p of withParts(els, a!)) {
            touch(p);
            Object.assign(p, { isDeleted: true });
            bump(p);
          }
        }
        return { summary: `Took off ${ids.length} link${ids.length === 1 ? '' : 's'}` };
      });
    },

    /** Take items off, saying why (the board shows it, with Undo). The agent's own items only. */
    async remove(args: any, ctx: any) {
      const ids: string[] = Array.isArray(args?.ids) ? args.ids.map(String) : [];
      const why = str(args?.why);
      if (!ids.length) fail('give the items to take off (their ids)');
      if (isAgent(ctx) && !why) fail('say why it comes off (why)');
      return change(ctx, args, 'remove', (els, _idea, touch) => {
        const names: string[] = [];
        for (const id of ids) {
          const e = byId(els, id) ?? fail(`there is no item ${id}`);
          if (isAgent(ctx) && !isAgents(e)) fail(`${id} is the user's: an agent does not take the user's items off`);
          names.push(cut(textOf(els, e).replace(/\s+/g, ' ') || String(e.name ?? e.type), 60));
          for (const p of withParts(els, e)) {
            touch(p);
            p.isDeleted = true;
            bump(p);
          }
        }
        return { summary: `Removed ${names.map((n) => `“${n}”`).join(', ')}`, why };
      });
    },

    /**
     * Record a decision or an open question, or settle or drop one. A decision on a
     * card marks it (an option: chosen) and answers its question; an open question
     * is a question card on the board (made here when it is new).
     */
    async decide(args: any, ctx: any) {
      // the user's answers wait for the round's review by the agent, sent together (sendAnswers); an agent's are its own
      const told = isAgent(ctx) ? {} : { told: false };
      const out = await change(ctx, args, 'decide', (els, idea, touch) => {
        const decisions: Decision[] = JSON.parse(JSON.stringify(idea.props.decisions ?? []));
        const mark = (e: El | undefined, on: boolean) => {
          if (!e) return;
          touch(e);
          Object.assign(e, on ? { strokeColor: DECIDED, strokeWidth: 2, customData: { ...e.customData, decided: true } } : { strokeColor: LOOK[e.customData?.kind]?.stroke ?? e.strokeColor, strokeWidth: 1, customData: { ...e.customData, decided: false } });
          bump(e);
        };
        const settle = str(args?.settle);
        const drop = str(args?.drop);
        if (drop) {
          const i = decisions.findIndex((d) => d.id === drop);
          if (i < 0) fail(`there is no decision ${drop}`);
          const [gone] = decisions.splice(i, 1);
          // what it marked is no longer decided, unless another decision still says so
          const still = (id?: string) => decisions.some((d) => d.status === 'decided' && (d.item === id || d.question === id));
          if (gone.status === 'decided') for (const id of [gone.item, gone.question, ...(gone.chosen ?? [])]) if (id && !still(id) && !decisions.some((d) => d.chosen?.includes(id))) mark(byId(els, id), false);
          return { summary: `Dropped “${cut(gone.text, 80)}”`, props: { decisions } };
        }
        if (settle) {
          const d = decisions.find((x) => x.id === settle) ?? fail(`there is no decision ${settle}`);
          Object.assign(d, { status: 'decided', ...(str(args?.text) ? { answer: str(args.text) } : {}), by: who(ctx), at: now(), ...told });
          mark(d.item ? byId(els, d.item) : undefined, true);
          return { summary: `Decided: ${cut(said(d), 120)}`, props: { decisions }, result: { decision: d.id } };
        }
        // options picked on a question (one, or several where several can apply), and words of the user's own
        const choose: string[] = Array.isArray(args?.choose) ? args.choose.map(String) : [];
        if (choose.length) {
          const picked = choose.map((id) => byId(els, id) ?? fail(`there is no option ${id}`));
          if (picked.some((o) => o.customData?.kind !== 'option')) fail('choose names options (their ids)');
          const qs = new Set(picked.map((o) => aboutOf(els, o)));
          const q = qs.size === 1 ? [...qs][0] : undefined;
          if (!q) fail('the options chosen must all belong to one question');
          if (str(args?.item) && str(args.item) !== q!.id) fail('the options chosen belong to another question');
          if (picked.length > 1 && !q!.customData?.multiple) fail(`“${cut(textOf(els, q!), 60)}” takes one answer: choose one option`);
          for (const o of picked) mark(o, true);
          mark(q, true);
          const words = str(args?.text);
          const answer = cut([...picked.map((o) => textOf(els, o).replace(/\s+/g, ' ')), ...(words ? [words] : [])].join('; '), 300);
          // the follow-ups the picks lead to, asked now (by whoever wrote them), with no run
          const led = picked.filter((o) => o.customData?.then).map((o) => askOn(els, o.customData.then, q!.id, o.customData.author ?? who(ctx), touch).question);
          // a pick needs no agent when it asked with branches (or said a pick settles it), and the user added no words
          // every answer of the user's waits for the round's review, picks a branch already followed up included
          const fields = { status: 'decided' as const, answer, chosen: picked.map((o) => o.id), item: q!.id, question: q!.id, by: who(ctx), at: now(), ...told, ...(led.length ? { led } : {}) };
          const pending = decisions.find((d) => d.status === 'open' && (d.item === q!.id || d.question === q!.id));
          const d: Decision = pending ? Object.assign(pending, fields) : { id: uid().slice(0, 10), text: cut(textOf(els, q!).replace(/\s+/g, ' '), 300), ...fields };
          if (!pending) decisions.push(d);
          return { summary: `Decided: ${cut(said(d), 120)}`, props: { decisions }, result: { decision: d.id, ...(led.length ? { led } : {}) } };
        }
        let item = str(args?.item) ? (byId(els, str(args.item)) ?? fail(`there is no item ${args.item}`)) : undefined;
        const open = args?.open === true;
        if (open) {
          const text = str(args?.text) || (item ? textOf(els, item).replace(/\s+/g, ' ') : '') || fail('say what the open question is (text)');
          // a new open question goes on the board as a question card, in a column of its own
          if (!item) {
            const refs = addItems(els, [{ kind: 'question', text, ref: 'q' }], [], who(ctx), touch);
            item = byId(els, refs.q)!;
            if (!isAgent(ctx)) for (const e of [item, ...withParts(els, item)]) if (e.customData) e.customData = { ...e.customData, by: 'user', author: 'You' };
          }
          const q = isQuestion(item) ? item : aboutOf(els, item);
          const d: Decision = { id: uid().slice(0, 10), text: cut(text, 300), status: 'open', item: item.id, ...(q ? { question: q.id } : {}), by: who(ctx), at: now() };
          decisions.push(d);
          return { summary: `Open question: ${cut(text, 120)}`, props: { decisions }, result: { decision: d.id, item: item.id } };
        }
        const text = str(args?.text) || (item ? textOf(els, item).replace(/\s+/g, ' ') : '') || fail('say what was decided (text), or name the item');
        // the question it answers: the item, or the question the item belongs to
        const q = item ? (isQuestion(item) ? item : aboutOf(els, item)) : undefined;
        mark(item, true);
        if (q && q !== item) mark(q, true);
        // an open question on it is settled by this
        const pending = q ? decisions.find((d) => d.status === 'open' && (d.item === q.id || d.question === q.id)) : undefined;
        if (pending) {
          Object.assign(pending, { status: 'decided', answer: cut(text, 300), by: who(ctx), at: now(), ...(item && item !== q ? { item: item.id, question: q!.id } : {}), ...told });
          return { summary: `Decided: ${cut(said(pending), 120)}`, props: { decisions }, result: { decision: pending.id } };
        }
        const d: Decision = { id: uid().slice(0, 10), text: cut(text, 300), status: 'decided', ...(item ? { item: item.id } : {}), ...(q ? { question: q.id } : {}), by: who(ctx), at: now(), ...(q ? told : {}) };
        decisions.push(d);
        return { summary: `Decided: ${cut(text, 120)}`, props: { decisions }, result: { decision: d.id } };
      });
      // a round ends when no question is left open: what the user answered goes to the agent then
      if (!isAgent(ctx)) {
        const idea = await ideaFor(args, ctx);
        if (!openCount(idea.props.elements ?? [], idea.props.decisions ?? [])) {
          const sent = await sendAnswers(ctx, idea.id);
          if (sent) return { ...out, sent };
        }
      }
      return out;
    },

    /**
     * Write the idea's brief: what the agent understands it to be, and what will be built
     * as discussed (the Outline shows it, with the decisions, as the idea as a whole).
     */
    async brief(args: any, ctx: any) {
      const understood = cut(str(args?.understood), 2000) || fail('say what you understand the idea to be (understood)');
      const build: string[] = (Array.isArray(args?.build) ? args.build.map(str).filter(Boolean) : []).map((b: string) => cut(b, 300));
      if (build.length > 20) fail('at most 20 things to build: group them');
      for (let attempt = 0; ; attempt++) {
        const idea = await ideaFor(args, ctx);
        if (idea.props.status === 'planned') fail(`“${idea.props.title}” is planned in its workspace now: its board is kept as it was decided`);
        const brief: Brief = { understood, build, by: who(ctx), at: now() };
        try {
          await ctx.host.save({ collection: 'ideas', id: idea.id, props: { ...idea.props, brief }, ifHash: idea.hash });
          return { idea: idea.id, brief };
        } catch (e) {
          if (attempt < 4 && /hash|changed|conflict/i.test(String((e as Error).message))) continue;
          throw e;
        }
      }
    },

    /** The user ends a round: their answers not yet sent go to the agent together, for one review. */
    async send(args: any, ctx: any) {
      if (isAgent(ctx)) fail('the user sends their answers, from the board');
      const idea = await ideaFor(args, ctx);
      return { idea: idea.id, sent: await sendAnswers(ctx, idea.id) };
    },

    /**
     * Ask the user a question on the board: a question card, with the answers to pick
     * from as its options (one, or several with multiple), and, for a follow-up, the
     * question it follows up. The user answers on the Outline, or in their own words.
     */
    async ask(args: any, ctx: any) {
      const spec = checkAsk(args);
      return change(ctx, args, 'add', (els, _idea, touch) => {
        const made = askOn(els, spec, str(args?.follows) || undefined, who(ctx), touch);
        if (!isAgent(ctx)) for (const id of [made.question, ...made.options]) for (const e of withParts(els, byId(els, id)!)) if (e.customData?.by) e.customData = { ...e.customData, by: 'user', author: 'You' };
        return { summary: `Asked: ${cut(spec.question, 120)}`, result: made };
      });
    },

    /**
     * Lay the board out in columns: each question with its cards under it (options
     * first), left to right in the order they were asked, then the cards about the idea
     * as a whole. The user tidies, from the board; it is undone like any change.
     */
    async tidy(args: any, ctx: any) {
      if (isAgent(ctx)) fail('the user tidies the board, from its page');
      return change(ctx, args, 'tidy', (els, _idea, touch) => {
        const all = cards(els);
        if (!all.length) return { summary: 'Nothing to tidy' };
        const cols = [...questionOrder(els).map((q) => column(els, q)), column(els, null)].filter((c) => c.length);
        let x = Math.min(...all.map((e) => e.x));
        const top = Math.min(...all.map((e) => e.y));
        const moved = new Set<El>();
        for (const col of cols) {
          let y = top;
          for (const e of col) {
            const label = byId(els, (e.boundElements ?? []).find((b: El) => b.type === 'text')?.id ?? '');
            const dx = x - e.x;
            const dy = y - e.y;
            for (const p of [e, ...(label ? [label] : [])]) {
              touch(p);
              Object.assign(p, { x: p.x + dx, y: p.y + dy });
              bump(p);
            }
            moved.add(e);
            y += e.height + ROW;
          }
          x += Math.max(...col.map((e) => e.width)) + COLGAP;
        }
        for (const a of live(els).filter((a) => a.type === 'arrow' && (moved.has(byId(els, a.startBinding?.elementId ?? '')!) || moved.has(byId(els, a.endBinding?.elementId ?? '')!)))) {
          touch(a);
          for (const b of a.boundElements ?? []) {
            const t = byId(els, b.id);
            if (t) touch(t);
          }
          lay(els, a);
        }
        return { summary: `Tidied the board into ${cols.length} column${cols.length === 1 ? '' : 's'}` };
      });
    },

    /** Put back what a change did: what it added comes off, what it changed or removed comes back. */
    async undo(args: any, ctx: any) {
      const c = (await ctx.host.get('idea_changes', str(args?.change))) ?? fail('there is no such change');
      if (c.props.undone) fail('that change is undone already');
      if (isAgent(ctx) && c.props.by !== who(ctx)) fail('an agent undoes only its own changes');
      const before: Record<string, El | null> = c.props.before ?? {};
      const out = await change(ctx, { idea: c.props.idea }, 'undo', (els) => {
        for (const [id, prev] of Object.entries(before)) {
          const i = els.findIndex((e) => e.id === id);
          const cur = i >= 0 ? els[i] : null;
          if (prev === null) {
            if (cur && !cur.isDeleted) {
              cur.isDeleted = true;
              bump(cur);
            }
          } else {
            const back = { ...prev, version: Math.max(prev.version ?? 1, cur?.version ?? 1) + 1, versionNonce: rnd(), updated: Date.now() };
            if (i >= 0) els[i] = back;
            else els.push(back);
          }
        }
        return { summary: `Undid: ${c.props.summary}` };
      });
      await ctx.host.save({ collection: 'idea_changes', id: c.id, props: { ...c.props, undone: true } });
      return out;
    },

    /** Write what was settled as a note (Ideas/<title>), linked to the board. */
    async wrap_up(args: any, ctx: any) {
      const idea = await ideaFor(args, ctx);
      const path = `Ideas/${String(idea.props.title).replace(/[\\/:*?"<>|#^[\]]+/g, ' ').trim().slice(0, 80) || idea.id}`;
      const body = `${summaryOf(idea, str(args?.summary))}\n\n[Open the board](#/p/ideaboard/idea/${idea.id})\n`;
      await ctx.host.save({ collection: 'notes', id: path, props: {}, body });
      return { note: path };
    },

    /**
     * The user takes an idea into a workspace: it is planned there (its board kept
     * as decided) and the PM is told to turn it into work. `fresh`: a workspace just
     * started from it, whose PM already starts from the idea.
     */
    async move(args: any, ctx: any) {
      if (isAgent(ctx)) fail('the user moves an idea to a workspace, from its board');
      const idea = (await ctx.host.get('ideas', str(args?.idea))) ?? fail('there is no such idea');
      if (idea.props.status === 'planned') fail(`“${idea.props.title}” is planned already`);
      const ws = (await ctx.host.get('workspaces', str(args?.workspace))) ?? fail('there is no such workspace');
      const from = idea.props.level === 'home' ? 'home' : undefined;
      const moved = await ctx.host.save({ collection: 'ideas', id: idea.id, props: { ...idea.props, workspace: ws.id, level: 'workspace', status: 'planned', plannedAt: now().slice(0, 10), ...(from ? { from } : {}) }, ifHash: idea.hash });
      // its changes and files follow it into the workspace's folder
      for (const c of ['idea_changes', 'idea_files']) for (const r of await ctx.host.query(c, { idea: idea.id }, { limit: 1000 })) await ctx.host.save({ collection: c, id: r.id, props: r.props, ifHash: r.hash });
      if (args?.fresh !== true) {
        const what = summaryOf(moved);
        await ctx.host.post({
          scope: `workspaces/${ws.id}`,
          text: `${from ? `The idea “${idea.props.title}” moved here from Home` : `The idea “${idea.props.title}” is to be done here`}. [Its board](#/p/ideaboard/idea/${idea.id})`,
          wake: `the user took the idea “${idea.props.title}” into this workspace to be done. What was settled on its board:\n\n${cut(what, 3000)}\n\nTake it in: add it to the Brief with write_brief, then post your approach in a few lines (how you would do it, and in what order). When the approach is clear, plan it as new phases with plan.propose (plan.revise while a plan is under way), each card with its acceptance criteria. If the idea is too thin to plan, ask the user first.`,
        });
      }
      return { idea: idea.id, workspace: ws.id, status: 'planned' };
    },
  },
};
