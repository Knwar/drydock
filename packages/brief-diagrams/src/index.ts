// Visual brief: a diagram at the top of each workspace's Brief, drawn with
// Drydock's copy of the Diagram Design skill (docs/visual-brief.md).
//
// When: once, when the PM first submits the Brief for approval (the end of
// Kickoff or Discovery), or when it is approved with none drawn yet. After
// that only on request: the Redraw button, or an agent asked by the user
// (brief-diagrams.draw). A Brief that changed since its diagram was drawn is
// marked on the diagram, never redrawn on its own.
//
// How: one record per diagram (brief_diagrams, kept in the workspace's
// folder). A trigger saves it as queued; the entity.save.after handler draws
// it: one question to a model with no tools (the skill, the type guide, the
// template, an example and the Brief), the reply made safe (clean.ts), its
// layout checked (layout.ts) and, if the check finds problems, one more
// question to fix them. A failed redraw keeps the last good drawing.
import { clean, DrawingError, extractHtml } from './clean.js';
import { checkLayout } from './layout.js';
import { drawPrompt, fixPrompt, KINDS, kindsFor, template, type Kind } from './prompt.js';

const COLLECTION = 'brief_diagrams';
/** A drawing that has not finished in this long is taken as given up (the question is capped at 4 minutes, two of them). */
const STALE_MS = 12 * 60_000;

const fail = (msg: string): never => {
  throw new Error(msg);
};
const now = () => new Date().toISOString();
const idOf = (workspace: string, kind: Kind) => `${workspace}-${kind}`;
const isKind = (k: unknown): k is Kind => typeof k === 'string' && Object.hasOwn(KINDS, k);

/** Queue a drawing: the record says so at once (the page shows "Drawing…"), and the save starts it. */
async function queue(ctx: any, workspace: string, kind: Kind, by: string): Promise<{ id: string; status: string }> {
  const id = idOf(workspace, kind);
  const cur = await ctx.host.get(COLLECTION, id);
  const busy = cur && ['queued', 'drawing'].includes(cur.props.status) && Date.now() - Date.parse(cur.props.startedAt ?? 0) < STALE_MS;
  if (busy) return { id, status: cur.props.status };
  await ctx.host.save({
    collection: COLLECTION,
    id,
    props: { ...(cur?.props ?? {}), workspace, scope: `workspaces/${workspace}`, kind, title: cur?.props.title ?? KINDS[kind].title, status: 'queued', startedAt: now(), requestedBy: by, error: undefined },
    ...(cur ? { ifHash: cur.hash } : {}),
  });
  return { id, status: 'queued' };
}

async function draw(ctx: any, id: string): Promise<void> {
  let rec = await ctx.host.get(COLLECTION, id);
  if (!rec || rec.props.status !== 'queued') return; // drawn already, or a second delivery of the same event
  rec = await ctx.host.save({ collection: COLLECTION, id, props: { ...rec.props, status: 'drawing', startedAt: now() }, ifHash: rec.hash });
  const { workspace, kind } = rec.props as { workspace: string; kind: Kind };
  const save = async (props: Record<string, unknown>) => {
    const cur = await ctx.host.get(COLLECTION, id);
    if (!cur) return;
    await ctx.host.save({ collection: COLLECTION, id, props: { ...cur.props, ...props }, ifHash: cur.hash });
  };
  try {
    const brief = await ctx.host.brief(workspace);
    if (!brief.text.trim()) throw new DrawingError('the Brief is empty');
    const ask = async (prompt: string, title: string) => ctx.host.ask({ prompt, title });
    let r = await ask(drawPrompt(kind, brief, `${kind}-${workspace}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-')), `Draw the Brief of ${brief.name}: ${KINDS[kind].title.toLowerCase()}`);
    let html = clean(extractHtml(r.text, template())).html;
    let findings = checkLayout(html);
    if (findings.length) {
      // one round of fixes; what is left is shown with the diagram
      const fixed = await ask(fixPrompt(kind, html, findings.map((f) => f.message)), `Fix the layout of the Brief diagram of ${brief.name}`).catch(() => null);
      if (fixed) {
        try {
          const again = clean(extractHtml(fixed.text, template())).html;
          const left = checkLayout(again);
          if (left.length <= findings.length) {
            html = again;
            findings = left;
            r = fixed;
          }
        } catch {
          // a fix that came back broken: keep the first drawing
        }
      }
    }
    const title = /<title[^>]*>([^<]{1,120})<\/title>/i.exec(html)?.[1]?.trim();
    await save({ status: 'ready', html, title: title || KINDS[kind].title, briefHash: brief.hash, drawnAt: now(), drawnBy: r.label, findings: findings.map((f) => f.message), error: undefined });
    ctx.log('drew a Brief diagram', { workspace, kind, findings: findings.length });
  } catch (e) {
    const message = e instanceof DrawingError ? e.message : String((e as Error)?.message ?? e);
    // a failed redraw keeps the last good drawing; the page says it failed and why
    await save({ status: 'failed', error: message.slice(0, 500) });
    ctx.log('could not draw a Brief diagram', { workspace, kind, error: message });
  }
}

export default {
  hooks: {
    /** The first time a Brief is submitted (or approved with nothing drawn): draw it. Later changes only mark the drawing as older than the Brief. */
    async 'workspace.brief.after'(event: any, ctx: any) {
      const { workspace, change } = event.payload;
      if (change === 'written') return;
      const drawn = await ctx.host.query(COLLECTION, { workspace }, { limit: 5 });
      if (drawn.length) return;
      const brief = await ctx.host.brief(workspace);
      if (!brief.text.trim()) return;
      for (const kind of kindsFor(brief.phase)) await queue(ctx, workspace, kind, change === 'submitted' ? 'the Brief was submitted' : 'the Brief was approved');
    },
    async 'entity.save.after'(event: any, ctx: any) {
      const e = event.payload.entity;
      if (e?.collection === COLLECTION && e.props.status === 'queued') await draw(ctx, e.id);
    },
  },
  tools: {
    /** Draw a workspace's Brief again (or for the first time): the user from the Redraw button, or an agent the user asked. */
    async draw(args: any, ctx: any) {
      const workspace = (typeof args?.workspace === 'string' && args.workspace) || ctx.caller?.workspace || fail('which workspace? (give its id)');
      const brief = await ctx.host.brief(workspace);
      if (!brief.text.trim()) fail('the Brief is empty: there is nothing to draw yet');
      const drawn = (await ctx.host.query(COLLECTION, { workspace }, { limit: 5 })).map((d: any) => d.props.kind).filter(isKind);
      const kinds: Kind[] = isKind(args?.kind) ? [args.kind] : drawn.length ? drawn : kindsFor(brief.phase);
      const by = ctx.caller?.kind === 'agent' ? `${ctx.caller.name ?? 'an agent'}, asked by the user` : 'you';
      const queued = [];
      for (const kind of kinds) queued.push(await queue(ctx, workspace, kind, by));
      return { workspace, queued, note: 'Drawing takes a minute or two; the diagram shows at the top of the Brief when it is done.' };
    },
  },
};
