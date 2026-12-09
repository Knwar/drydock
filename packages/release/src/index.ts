// Release (docs/release-plan.md): getting a workspace's project ready for the stores and its launch. Store
// details, the listing's words, the app's screens, screenshots told as a story, launch images, and a kit to paste
// from. Nothing is sent to the stores; every word and image waits for the user's approval.
//
// Writing and rendering take minutes, so a tool only queues them: it saves the record as queued and the
// entity.save.after handler does the work (as Visual brief does), saying how far it got on the record.
import { kindDef, checkCopy, PASSWORD, PASSWORD_MESSAGE, RULES_CHECKED, type CopyKind } from './ported/limits.js';
import { checkStory, type Frame } from './ported/story.js';
import { STORY_DESIGNS, USES_CALLOUT } from './ported/story-designs.js';
import { SHOT_TARGETS } from './ported/sizes.js';
import { imageInfo } from './ported/png.js';
import { COPY, DESIGNS, RELEASES, REVIEWER, SCREENSHOT_TARGETS, SETTINGS, copyContext, gatedOf, isStore, type ReviewerState, defaultTargets, storyWarnings, imageTargets, isCopyKind, isFirst, kindInfo, missingDetails, newRelease, nextStep, parseChecks, parseFrames, steps, wordKinds, type Platform, type ReleaseProps, type StoryFrame } from './release.js';
import { writeWords } from './words.js';
import { writeStoryline } from './storyline.js';
import { blankWarning, chromePath, iconProblems, imageJobs, PLAIN_WARN, plainOf, RenderError, screenshotJobs, type Job } from './render.js';
import { buildKit, kitFields } from './kit.js';
import { buildFastlane } from './export.js';
import { calloutOf, LAUNCH_IMAGES, parseIntro, shotIds, type Intro } from './release.js';
import { HEADLINE_MAX, INTRO_TAG_MAX, headlineMarks } from './ported/story.js';
import { coverage, ideasOf, parsePopularity } from './keywords.js';
import { attachShots, captureBrief, captureTargets, captureView, fitWarnings } from './capture.js';
import { parseShotName } from './ported/story.js';
import { crossChecks, FORMS, formsFacts, formsFiles, formsOf, INVENTORY, inventoryApprove, inventoryOf, inventorySet, inventoryTool, inventoryView, isApproved, ratingSet, ratingTool, scan, writeRating, type Inventory } from './formstep.js';
import { inventoryText, policyFacts } from './inventory.js';
import { existsSync } from 'node:fs';

const STALE_MS = 15 * 60_000;
const now = () => new Date().toISOString();
const fail = (msg: string): never => {
  throw new Error(msg);
};
const PLATFORMS: Platform[] = ['ios', 'android', 'web'];

function workspaceOf(args: any, ctx: any): string {
  const scoped = /^workspaces\/([^/]+)/.exec(String(ctx.caller?.scope ?? ''))?.[1];
  const ws = (typeof args?.workspace === 'string' && args.workspace) || scoped;
  return ws || fail('which workspace? (give its id)');
}

const stale = (at: string | undefined) => !at || Date.now() - Date.parse(at) > STALE_MS;

/** The user themselves, in a call they made (not something running on a standing approval, an agent or a package). */
const byUser = (ctx: any) => ['user', 'local'].includes(ctx.caller?.kind) && !ctx.caller?.standing;

/** The demo sign-in's secret names: set by the user in Release's page, never read by the package. */
export const demoSecret = (ws: string, part: 'user' | 'password') => `release:${ws}.demo-${part}`;

const CONTACT = ['reviewFirstName', 'reviewLastName', 'reviewPhone', 'reviewEmail'] as const;

async function contactOf(ctx: any): Promise<Record<(typeof CONTACT)[number], string | undefined>> {
  const rec = await ctx.host.get(SETTINGS, REVIEWER).catch(() => null);
  return Object.fromEntries(CONTACT.map((k) => [k, rec?.props[k] || undefined])) as any;
}

/** Whether a demo sign-in is saved (never its value) and the review contact is whole. */
async function reviewerState(ctx: any, ws: string): Promise<ReviewerState> {
  const names: { name: string; updatedAt: string }[] = await ctx.host.secrets.names(`release:${ws}.`).catch(() => []);
  const at = (part: 'user' | 'password') => names.find((n) => n.name === demoSecret(ws, part));
  const c = await contactOf(ctx);
  return { demo: { user: !!at('user'), password: !!at('password'), updatedAt: at('password')?.updatedAt ?? at('user')?.updatedAt ?? null }, contact: CONTACT.every((k) => !!c[k]) };
}

async function release(ctx: any, ws: string): Promise<any | null> {
  return ctx.host.get(RELEASES, ws);
}

async function releaseOrFail(ctx: any, ws: string) {
  return (await release(ctx, ws)) ?? fail('this workspace has no release yet: start one first (release.start)');
}

/** Save changes to the release record, over what it holds now. */
async function patch(ctx: any, ws: string, props: Partial<ReleaseProps>) {
  const cur = await releaseOrFail(ctx, ws);
  return ctx.host.save({ collection: RELEASES, id: ws, props: { ...cur.props, ...props }, ifHash: cur.hash });
}

async function files(ctx: any, ws: string, prefix: string): Promise<{ path: string; size: number; modifiedAt: string }[]> {
  return ctx.host.own.list(ws, prefix).catch(() => []);
}

const isImage = (p: string) => /\.(png|jpe?g)$/i.test(p);

async function copyRecords(ctx: any, ws: string) {
  return (await ctx.host.query(COPY, { workspace: ws }, { limit: 200 })) as any[];
}

/** Approved words by kind. */
async function approvedWords(ctx: any, ws: string): Promise<Partial<Record<CopyKind, string>>> {
  const out: Partial<Record<CopyKind, string>> = {};
  for (const c of await copyRecords(ctx, ws)) if (c.props.status === 'approved' && c.props.text && isCopyKind(c.props.kind)) out[c.props.kind as CopyKind] = c.props.text;
  return out;
}

// how plain each screen is, worked out once a file (by its path, time and size)
const plainMemo = new Map<string, number | null>();

/** A screen's size and what to look at on it (a blank-looking screen). */
async function screenInfo(ctx: any, ws: string, f: { path: string; size: number; modifiedAt: string }) {
  const key = `${ws}/${f.path}@${f.modifiedAt}@${f.size}`;
  let plain = plainMemo.get(key);
  let width = 0;
  let height = 0;
  try {
    const buf = Buffer.from(await ctx.host.own.read(ws, f.path));
    ({ width, height } = imageInfo(buf));
    if (plain === undefined) {
      plain = plainOf(buf);
      if (plainMemo.size > 2000) plainMemo.clear();
      plainMemo.set(key, plain);
    }
  } catch {
    plain = null;
  }
  return { width, height, plain: plain ?? null, warnings: plain != null && plain >= PLAIN_WARN ? [blankWarning(plain)] : [] };
}

/** The capture sizes a screen's name says it is for ("iphone-6.9_01-hook.png": the release's phone sizes on that store). */
function fitFor(r: ReleaseProps, path: string, width: number, height: number): string[] {
  const shot = parseShotName(path.split('/').pop()!.replace(/\.jpe?g$/i, '.png'));
  if (!shot) return [];
  const store = /^(iphone|ipad)/.test(path.split('/').pop()!) ? 'apple' : /^android/.test(path.split('/').pop()!) ? 'play' : null;
  return fitWarnings(width, height, captureTargets(r).filter((t) => (!store || t.store === store) && (/ipad|tablet/.test(t.id) ? 'tablet' : 'phone') === shot.device));
}

async function iconOf(ctx: any, ws: string): Promise<Buffer | null> {
  try {
    return Buffer.from(await ctx.host.own.read(ws, 'images/icon.png'));
  } catch {
    return null;
  }
}

/** Everything about a workspace's release: for its page, its Overview summary, and agents. */
/** The Forms files, after a rescan so a changed project shows as stale. */
async function kitForms(ctx: any, ws: string) {
  let inv = inventoryOf(await ctx.host.get(INVENTORY, ws).catch(() => null));
  if (inv) inv = await scan(ctx, ws).catch(() => inv);
  return formsFiles(ctx, ws, inv, await ctx.host.get(FORMS, `${ws}-age-rating`).catch(() => null));
}

/** The approved inventory for a writer and the policy checks; null while it isn't approved. */
function policyOf(inv: Inventory | null, r: ReleaseProps) {
  return inv && isApproved(inv) ? { text: inventoryText(inv.rows, inv.answers, inv.approvedAt!), policy: policyFacts(inv.rows, inv.answers, r.contactEmail), hash: inv.approvedHash! } : null;
}
const POLICY_KINDS = ['privacy-policy', 'page-delete-account'];

/** The keyword ideas' coverage, from the approved name, subtitle and keywords (the drafts when not approved yet). */
function keywordTable(r: ReleaseProps, copy: any[]) {
  const text = (k: CopyKind) => {
    const c = copy.find((x) => x.props.kind === k);
    return c?.props.status === 'approved' ? c.props.text : c?.props.text ?? c?.props.options?.[0];
  };
  let pop: Record<string, number> = {};
  try {
    pop = r.keywordPopularity ? JSON.parse(r.keywordPopularity) : {};
  } catch {
    pop = {};
  }
  return coverage(ideasOf(text('keyword-ideas')), { name: text('asc-name') ?? r.appName, subtitle: text('asc-subtitle'), keywords: text('asc-keywords') }, pop);
}

async function state(ctx: any, ws: string) {
  const rec = await release(ctx, ws);
  const w = await ctx.host.get('workspaces', ws);
  if (!rec) return { workspace: ws, name: w?.props.name ?? ws, release: null, chrome: existsSync(chromePath()) };
  const r = rec.props as ReleaseProps;
  const copy = await copyRecords(ctx, ws);
  const screens = (await files(ctx, ws, 'screens')).filter((f) => isImage(f.path));
  const renders = (await files(ctx, ws, 'renders')).filter((f) => isImage(f.path));
  const images = (await files(ctx, ws, 'images')).filter((f) => isImage(f.path));
  const checks = parseChecks(r.checks);
  const warnings = parseChecks(r.warnings);
  const icon = await iconOf(ctx, ws);
  if (icon) checks['images/icon.png'] = iconProblems(icon);
  const info: Record<string, Awaited<ReturnType<typeof screenInfo>>> = {};
  for (const f of screens) {
    const i = await screenInfo(ctx, ws, f);
    info[f.path] = { ...i, warnings: [...i.warnings, ...fitFor(r, f.path, i.width, i.height)] };
  }
  const frames = parseFrames(r.frames);
  const story = { problems: frames.length ? checkStory(frames as unknown as Frame[]) : [], warnings: storyWarnings(r, frames) };
  const shown = wordKinds(r);
  const fm = isStore(r.platforms) ? await formsFacts(ctx, ws, r) : null;
  const pol = policyOf(fm?.inv ?? null, r);
  // the checks run again on what is shown, so a word the user allowed since stops being a problem
  const subtitle = copy.find((c) => c.props.kind === 'asc-subtitle' && c.props.status === 'approved')?.props.text;
  const cc = { ...copyContext(r), ...(pol ? { policy: pol.policy } : {}), ...(subtitle ? { subtitle } : {}) };
  const wordWarnings = copy.filter((c) => c.props.status === 'approved' && c.props.text && isCopyKind(c.props.kind) && shown.includes(c.props.kind)).filter((c) => checkCopy(c.props.kind, c.props.text, cc).warnings.length).length;
  const count = (prefix: string) => Object.entries(warnings).filter(([p, x]) => p.startsWith(prefix) && x.length).length;
  const lookAt = { words: wordWarnings, screens: Object.values(info).filter((i) => i.warnings.length).length, screenshots: count('renders/') + story.warnings.length, images: count('images/') };
  const reviewer = await reviewerState(ctx, ws);
  const facts = { release: r, copy: copy.map((c) => ({ kind: c.props.kind, status: c.props.status, text: c.props.text })), screens: screens.map((f) => f.path), renders: renders.map((f) => f.path), images: images.map((f) => f.path), checks, lookAt, reviewer, ...(fm ? { forms: fm.facts } : {}) };
  const list = steps(facts);
  const forms = fm ? await formsOf(ctx, ws, fm.inv) : null;
  return {
    workspace: ws,
    name: w?.props.name ?? ws,
    release: { ...r, frames, intro: parseIntro(r.intro), checks: undefined, warnings: undefined },
    hash: rec.hash,
    steps: list,
    next: nextStep(list, facts),
    missing: missingDetails(r, reviewer),
    capture: captureView(r, frames),
    keywords: r.platforms.includes('ios') ? keywordTable(r, copy) : null,
    // the contact is the user's own: shown to them, not to agents or models
    reviewer: { ...reviewer, gated: gatedOf(r), ...(byUser(ctx) ? { contactDetails: await contactOf(ctx) } : {}) },
    words: shown.map((k) => {
      const c = copy.find((x) => x.props.kind === k);
      const options: string[] = c?.props.options ?? [];
      // a page written from an older inventory than the one approved now
      const stalePolicy = POLICY_KINDS.includes(k) && !!c?.props.inventoryHash && c.props.inventoryHash !== (fm?.inv?.approvedHash ?? null);
      return { ...kindInfo(k, r), stale: stalePolicy || (POLICY_KINDS.includes(k) && !!fm?.facts.stale && !!c?.props.text), needsInventory: POLICY_KINDS.includes(k) && !pol, id: c?.id ?? null, status: c?.props.status ?? 'none', text: c?.props.text ?? null, options, checks: options.map((o) => checkCopy(k, o, cc)), textChecks: c?.props.text ? checkCopy(k, c.props.text, cc) : null, note: c?.props.note ?? null, editorNote: c?.props.editorNote ?? null, by: c?.props.by ?? null, error: c?.props.error ?? null, approvedAt: c?.props.approvedAt ?? null, updatedAt: c?.props.startedAt ?? null };
    }),
    screens,
    screenInfo: info,
    renders,
    images,
    checks,
    warnings,
    storyProblems: story.problems,
    storyWarnings: story.warnings,
    rulesChecked: RULES_CHECKED,
    designs: STORY_DESIGNS.map((d) => ({ id: d.id, name: d.name, blurb: d.blurb, callout: USES_CALLOUT.includes(d.id) })),
    targets: SCREENSHOT_TARGETS.map((t) => ({ id: t.id, store: t.store, label: t.label, width: t.width, height: t.height, required: Boolean(t.required), note: t.note ?? null })),
    imageTargets: [...imageTargets(r), ...LAUNCH_IMAGES].map((id) => {
      const t = SHOT_TARGETS.find((x) => x.id === id)!;
      return { id, label: t.label, width: t.width, height: t.height, ...(LAUNCH_IMAGES.includes(id) ? { launch: true } : {}) };
    }),
    kit: kitFields(r, await approvedWords(ctx, ws)),
    chrome: existsSync(chromePath()),
    first: isFirst(r),
    ...(fm
      ? {
          inventory: fm.inv ? inventoryView(fm.inv) : null,
          forms: { applePrivacy: forms?.applePrivacy ?? null, dataSafety: forms?.dataSafety ? { summary: forms.dataSafety.summary, template: forms.dataSafety.summary.template, problems: forms.dataSafety.problems, warnings: forms.dataSafety.warnings } : null, stale: forms?.stale ?? false, ageRating: fm.rating, crossChecks: crossChecks(fm.inv, Object.fromEntries((fm.rating.questions as any[]).map((q) => [q.id, q]))) },
        }
      : {}),
  };
}

function safeJson<T>(s: unknown, d: T): T {
  if (typeof s !== 'string') return d;
  try {
    return JSON.parse(s);
  } catch {
    return d;
  }
}

// ── the queue ──

async function writeCopy(ctx: any, id: string) {
  let rec = await ctx.host.get(COPY, id);
  if (!rec || rec.props.status !== 'queued') return;
  rec = await ctx.host.save({ collection: COPY, id, props: { ...rec.props, status: 'writing', startedAt: now(), error: undefined }, ifHash: rec.hash });
  const { workspace: ws, kind } = rec.props as { workspace: string; kind: CopyKind };
  const save = async (props: Record<string, unknown>) => {
    const cur = await ctx.host.get(COPY, id);
    if (cur) await ctx.host.save({ collection: COPY, id, props: { ...cur.props, ...props }, ifHash: cur.hash });
  };
  try {
    const r = (await releaseOrFail(ctx, ws)).props as ReleaseProps;
    const brief = await ctx.host.brief(ws);
    if (!brief.text.trim()) throw new Error('the Brief is empty: the words are written from it');
    const pol = POLICY_KINDS.includes(kind) ? policyOf(inventoryOf(await ctx.host.get(INVENTORY, ws).catch(() => null)), r) : null;
    if (POLICY_KINDS.includes(kind) && !pol) throw new Error('the data inventory is not approved: approve it in Release › Forms first');
    const d = await writeWords(kind, { release: r, brief, approved: await approvedWords(ctx, ws), note: rec.props.note, ...(pol ? { inventory: { text: pol.text, policy: pol.policy } } : {}) }, (prompt, title, avoid) => ctx.host.ask({ prompt, title, ...(avoid ? { avoid } : {}) }));
    // an approved text stays approved: new options wait beside it
    await save({ status: rec.props.text && rec.props.approvedAt ? 'approved' : 'ready', options: d.options, optionChecks: JSON.stringify(d.checks), editorNote: d.note, by: d.by, writtenAt: now(), ...(pol ? { inventoryHash: pol.hash } : {}) });
    ctx.log('wrote release words', { workspace: ws, kind });
  } catch (e) {
    await save({ status: rec.props.approvedAt ? 'approved' : 'failed', error: String((e as Error)?.message ?? e).slice(0, 500) });
  }
}

async function writeStory(ctx: any, ws: string) {
  const rec = await release(ctx, ws);
  if (!rec || rec.props.storyStatus !== 'queued') return;
  await ctx.host.save({ collection: RELEASES, id: ws, props: { ...rec.props, storyStatus: 'writing', storyStartedAt: now(), storyError: undefined }, ifHash: rec.hash });
  try {
    const r = rec.props as ReleaseProps;
    const brief = await ctx.host.brief(ws);
    if (!brief.text.trim()) throw new Error('the Brief is empty: the storyline is written from it');
    const approved = await approvedWords(ctx, ws);
    const screens = (await files(ctx, ws, 'screens')).filter((f) => isImage(f.path)).map((f) => f.path.replace(/^screens\//, ''));
    const s = await writeStoryline(
      {
        appName: r.appName || brief.name,
        brief: brief.text,
        approved: (['tagline', 'short-description'] as CopyKind[]).filter((k) => approved[k]).map((k) => `${kindDef(k).label} (approved): ${approved[k]}`),
        files: await projectFiles(ctx, ws),
        screens,
        note: r.storyNote,
      },
      (prompt, title, avoid) => ctx.host.ask({ prompt, title, ...(avoid ? { avoid } : {}) }),
    );
    // frames that kept a screen of the last storyline keep it
    const old = parseFrames(r.frames);
    const frames = s.frames.map((f) => ({ ...f, file: f.file ?? old.find((o) => o.screen === f.screen)?.file }));
    await patch(ctx, ws, { frames: JSON.stringify(frames), storyTitle: s.title, storyPremise: s.premise, storyStatus: "ready", storyBy: s.by });
  } catch (e) {
    await patch(ctx, ws, { storyStatus: 'failed', storyError: String((e as Error)?.message ?? e).slice(0, 500) });
  }
}

/** What files the project has, for the storyline (which screens exist): its source folders, two levels down. */
async function projectFiles(ctx: any, ws: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (path: string, depth: number) => {
    if (out.length >= 400) return;
    let entries: { name: string; path: string; dir: boolean; ignored: boolean }[] = [];
    try {
      entries = (await ctx.host.files.list(ws, path)).entries;
    } catch {
      return;
    }
    for (const e of entries) {
      const name = e.name;
      if (!name || name.startsWith('.') || e.ignored || ['node_modules', 'build', 'dist', 'ios', 'android', 'macos', 'windows', 'linux', 'test', 'tests', 'assets'].includes(name)) continue;
      const p = e.path || (path ? `${path}/${name}` : name);
      if (e.dir) {
        // the source folders at the top, and everything under them, a few levels down
        if ((depth === 0 && /^(lib|src|app|pages|screens|views|features|routes|components|ui)$/i.test(name)) || (depth > 0 && depth < 4)) await walk(p, depth + 1);
      } else if (/\.(dart|tsx?|jsx?|swift|kt|vue|svelte)$/i.test(name)) out.push(p);
      if (out.length >= 400) return;
    }
  };
  await walk('', 0);
  return out;
}

async function render(ctx: any, ws: string) {
  const rec = await release(ctx, ws);
  if (!rec || rec.props.renderStatus !== 'queued') return;
  await ctx.host.save({ collection: RELEASES, id: ws, props: { ...rec.props, renderStatus: 'rendering', renderStartedAt: now(), renderDone: 0, renderTotal: 0, renderError: undefined }, ifHash: rec.hash });
  const r = rec.props as ReleaseProps;
  const what = r.renderWhat ?? 'all';
  const checks = parseChecks(r.checks);
  const warnings = parseChecks(r.warnings);
  try {
    const icon = await iconOf(ctx, ws);
    const jobs: Job[] = [];
    if (what !== 'images') {
      // a size no longer picked, or a frame no longer in the storyline: its old images go
      const keep = new Set(r.targets.flatMap((t) => shotIds(r).map((id) => `renders/${t}/${id}.png`)));
      for (const f of await files(ctx, ws, 'renders')) if (!keep.has(f.path)) await ctx.host.own.remove(ws, f.path);
      for (const k of Object.keys(checks)) if (k.startsWith('renders/')) delete checks[k];
      for (const k of Object.keys(warnings)) if (k.startsWith('renders/')) delete warnings[k];
      jobs.push(...(await screenshotJobs(ctx.host, ws, r, icon)));
    }
    if (what !== 'screenshots') {
      const words = await approvedWords(ctx, ws);
      const headline = words.tagline || words['short-description'] || r.appName || '';
      // Product Hunt's gallery shows the storyline's first screen
      const first = parseFrames(r.frames).find((f) => f.file)?.file;
      const screen = first ? Buffer.from(await ctx.host.own.read(ws, first).catch(() => new Uint8Array())) : null;
      jobs.push(...imageJobs(ctx.host, ws, r, [...imageTargets(r), ...LAUNCH_IMAGES], { headline, sub: words.tagline ? words['short-description'] : undefined }, icon, screen?.length ? screen : null));
    }
    await patch(ctx, ws, { renderTotal: jobs.length });
    let done = 0;
    let failed = 0;
    for (const j of jobs) {
      try {
        const out = await j.run();
        checks[j.rel] = out.problems;
        warnings[j.rel] = out.warnings;
      } catch (e) {
        if (e instanceof RenderError && /isn't installed/.test(e.message)) throw e;
        checks[j.rel] = [`Could not render: ${String((e as Error)?.message ?? e).slice(0, 300)}`];
        delete warnings[j.rel];
        failed++;
      }
      done++;
      await patch(ctx, ws, { renderDone: done, checks: JSON.stringify(checks), warnings: JSON.stringify(warnings) });
    }
    await patch(ctx, ws, { renderStatus: failed === jobs.length && jobs.length ? 'failed' : 'done', renderedAt: now(), renderError: failed ? `${failed} of ${jobs.length} could not be rendered` : undefined, checks: JSON.stringify(checks), warnings: JSON.stringify(warnings) });
    ctx.log('rendered release images', { workspace: ws, what, count: jobs.length, failed });
  } catch (e) {
    await patch(ctx, ws, { renderStatus: 'failed', renderError: String((e as Error)?.message ?? e).slice(0, 500), checks: JSON.stringify(checks), warnings: JSON.stringify(warnings) });
  }
}

// ── tools ──

const DETAIL_FIELDS = ['version', 'appName', 'bundleId', 'playPackage', 'appleCategory', 'playCategory', 'supportUrl', 'marketingUrl', 'privacyUrl', 'contactEmail', 'brand', 'voice'] as const;

function checkDetails(d: Record<string, unknown>): string[] {
  const bad: string[] = [];
  for (const k of ['supportUrl', 'marketingUrl', 'privacyUrl'] as const) if (d[k] && !/^https:\/\/[^\s]+$/.test(String(d[k]))) bad.push(`${k} must be an https:// address`);
  if (d.contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(d.contactEmail))) bad.push('contactEmail is not an email address');
  if (d.brand && !/^#[0-9a-f]{6}$/i.test(String(d.brand))) bad.push('brand must be a colour like #1f6feb');
  if (d.bundleId && !/^[A-Za-z0-9.-]+$/.test(String(d.bundleId))) bad.push('bundleId: letters, digits, dots and dashes only');
  if (d.playPackage && !/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/.test(String(d.playPackage))) bad.push('playPackage looks like com.example.app');
  if (d.appName && String(d.appName).length > 30) bad.push('appName: the stores allow 30 characters');
  return bad;
}

export default {
  hooks: {
    async 'entity.save.after'(event: any, ctx: any) {
      const e = event.payload.entity;
      if (e?.collection === COPY && e.props.status === 'queued') await writeCopy(ctx, e.id);
      else if (e?.collection === FORMS && e.props.status === 'queued') await writeRating(ctx, e.id);
      else if (e?.collection === RELEASES) {
        if (e.props.storyStatus === 'queued') await writeStory(ctx, e.id);
        if (e.props.renderStatus === 'queued') await render(ctx, e.id);
      }
    },
  },
  tools: {
    /** Where a workspace's release stands: the steps, what is next, the words, screens and images. */
    async state(args: any, ctx: any) {
      return state(ctx, workspaceOf(args, ctx));
    },

    /** Start a release for a workspace (one at a time): its version and platforms. */
    async start(args: any, ctx: any) {
      const ws = workspaceOf(args, ctx);
      const w = (await ctx.host.get('workspaces', ws)) ?? fail(`no workspace ${ws}`);
      const platforms: Platform[] = Array.isArray(args?.platforms) && args.platforms.length ? args.platforms.filter((p: string) => PLATFORMS.includes(p as Platform)) : ['ios', 'android'];
      const cur = await release(ctx, ws);
      const props = { ...(cur?.props ?? newRelease(ws, String(w.props.name ?? ws), platforms)), platforms, ...(typeof args?.version === 'string' && args.version.trim() ? { version: args.version.trim().slice(0, 20) } : {}) };
      if (cur && JSON.stringify(cur.props.platforms) !== JSON.stringify(platforms)) props.targets = defaultTargets(platforms);
      await ctx.host.save({ collection: RELEASES, id: ws, props, ...(cur ? { ifHash: cur.hash } : {}) });
      // a first look at what the app handles; a project that can't be read yet is fine
      if (isStore(platforms) && !(await ctx.host.get(INVENTORY, ws).catch(() => null))) await scan(ctx, ws).catch((e) => ctx.log('release: no inventory yet', { workspace: ws, error: String(e?.message ?? e) }));
      return state(ctx, ws);
    },

    /** Change the store details (names, IDs, categories, links, brand colour, the voice to write in), the design or the sizes. */
    async details(args: any, ctx: any) {
      const ws = workspaceOf(args, ctx);
      const cur = await releaseOrFail(ctx, ws);
      const next: Record<string, unknown> = {};
      for (const k of DETAIL_FIELDS) if (typeof args?.[k] === 'string') next[k] = args[k].trim().slice(0, k === 'voice' ? 1000 : 300) || undefined;
      if (typeof args?.design === 'string') next.design = DESIGNS.includes(args.design) ? args.design : fail(`no design ${args.design}: ${DESIGNS.join(', ')}`);
      if (Array.isArray(args?.targets)) next.targets = args.targets.filter((t: string) => SCREENSHOT_TARGETS.some((x) => x.id === t));
      if (Array.isArray(args?.platforms)) next.platforms = args.platforms.filter((p: string) => PLATFORMS.includes(p as Platform));
      // for the reviewers: what an agent can read in the code it may set; the contact and the account type only the user knows
      const userOnly = [...CONTACT, 'playAccount'].filter((k) => args?.[k] !== undefined);
      if (userOnly.length && ctx.caller?.kind === 'agent') fail('only the user gives the review contact and the Play account type: ask them to fill these in Release › Store details');
      const pick = <T extends string>(k: string, options: readonly T[]) => {
        if (args?.[k] === undefined) return;
        if (!options.includes(args[k])) fail(`${k} takes ${options.join(', ')}`);
        next[k] = args[k];
      };
      pick('signIn', ['none', 'optional', 'required'] as const);
      pick('hasPurchases', ['none', 'purchases', 'subscription', 'both'] as const);
      pick('playAccount', ['personal-new', 'personal-old', 'organisation'] as const);
      if (Array.isArray(args?.gated)) {
        if (args.gated.length > 12) fail('gated: at most 12');
        const rows = args.gated.map((g: any) => ({ feature: String(g?.feature ?? '').trim().slice(0, 300), how: String(g?.how ?? '').trim().slice(0, 300) })).filter((g: any) => g.feature);
        if (rows.some((g: any) => PASSWORD.test(g.how) || PASSWORD.test(g.feature))) fail(PASSWORD_MESSAGE);
        next.gated = JSON.stringify(rows);
      }
      if (typeof args?.accessNotes === 'string') {
        if (PASSWORD.test(args.accessNotes)) fail(PASSWORD_MESSAGE);
        next.accessNotes = args.accessNotes.trim().slice(0, 1000) || undefined;
      }
      const contact: Record<string, string> = {};
      for (const k of CONTACT) if (typeof args?.[k] === 'string') contact[k] = args[k].trim().slice(0, 200);
      if (contact.reviewPhone && !/^\+\d[\d ()-]{5,}$/.test(contact.reviewPhone)) fail('reviewPhone must start with + and the country code');
      if (contact.reviewEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.reviewEmail)) fail('reviewEmail is not an email address');
      if (Object.keys(contact).length) {
        const cur = await ctx.host.get(SETTINGS, REVIEWER).catch(() => null);
        await ctx.host.save({ collection: SETTINGS, id: REVIEWER, props: { ...(cur?.props ?? {}), ...contact }, ...(cur ? { ifHash: cur.hash } : {}) });
      }
      if (Array.isArray(args?.capsAllow)) {
        const words = [...new Set(args.capsAllow.map((w: unknown) => String(w).trim()).filter(Boolean))] as string[];
        const bad = words.filter((w) => !/^[\p{L}\p{N}]{2,20}$/u.test(w));
        if (bad.length) fail(`capsAllow: single words of 2 to 20 letters (not ${bad.join(', ')})`);
        if (words.length > 20) fail('capsAllow: at most 20 words');
        next.capsAllow = words;
      }
      const bad = checkDetails(next);
      if (bad.length) fail(bad.join('; '));
      await ctx.host.save({ collection: RELEASES, id: ws, props: { ...cur.props, ...next }, ifHash: cur.hash });
      return state(ctx, ws);
    },

    /** Write options for some of the release's words (all the missing ones when none are named), from the Brief. Takes a minute or two each. */
    async draft(args: any, ctx: any) {
      const ws = workspaceOf(args, ctx);
      const r = (await releaseOrFail(ctx, ws)).props as ReleaseProps;
      const brief = await ctx.host.brief(ws);
      if (!brief.text.trim()) fail('the Brief is empty: the words are written from it');
      const shown = wordKinds(r);
      const copy = await copyRecords(ctx, ws);
      const asked: string[] = Array.isArray(args?.kinds) && args.kinds.length ? args.kinds : shown.filter((k) => !copy.some((c) => c.props.kind === k && ['approved', 'ready'].includes(c.props.status)) && !kindInfo(k, r).optional);
      const unknown = asked.filter((k) => !isCopyKind(k));
      if (unknown.length) fail(`not a field: ${unknown.join(', ')} (fields: ${shown.join(', ')})`);
      if (asked.some((k) => POLICY_KINDS.includes(k)) && !policyOf(inventoryOf(await ctx.host.get(INVENTORY, ws).catch(() => null)), r)) fail('the privacy policy and the deletion page are written from the approved data inventory: approve it in Release › Forms first');
      const queued: string[] = [];
      for (const kind of asked as CopyKind[]) {
        const id = `${ws}-${kind}`;
        const cur = await ctx.host.get(COPY, id);
        if (cur && ['queued', 'writing'].includes(cur.props.status) && !stale(cur.props.startedAt)) continue;
        await ctx.host.save({ collection: COPY, id, props: { ...(cur?.props ?? {}), workspace: ws, scope: `workspaces/${ws}`, kind, status: 'queued', startedAt: now(), note: typeof args?.note === 'string' ? args.note.slice(0, 1000) : cur?.props.note, error: undefined }, ...(cur ? { ifHash: cur.hash } : {}) });
        queued.push(kind);
      }
      return { workspace: ws, queued, note: queued.length ? 'Options for each are written from the Brief and checked against the store’s rules; they wait in Release › Words for the user to approve.' : 'Nothing to write: every field has options or is approved.' };
    },

    /** The user approves a text for a field (one of the options, or their own). Agents can't approve. */
    async approve(args: any, ctx: any) {
      if (ctx.caller?.kind === 'agent') fail('only the user approves the release’s words: tell them what is waiting in Release › Words');
      const ws = workspaceOf(args, ctx);
      const r = (await releaseOrFail(ctx, ws)).props as ReleaseProps;
      const kind = isCopyKind(args?.kind) ? (args.kind as CopyKind) : fail('which field?');
      const text = typeof args?.text === 'string' ? args.text.trim() : '';
      const pol = POLICY_KINDS.includes(kind) ? policyOf(inventoryOf(await ctx.host.get(INVENTORY, ws).catch(() => null)), r) : null;
      if (POLICY_KINDS.includes(kind) && isStore(r.platforms) && !pol) fail('approve the data inventory first (Release › Forms): the policy is checked against it');
      const subtitle = kind === 'asc-keywords' ? (await approvedWords(ctx, ws))['asc-subtitle'] : undefined;
      const c = checkCopy(kind, text, { ...copyContext(r), ...(pol ? { policy: pol.policy } : {}), ...(subtitle ? { subtitle } : {}) });
      if (c.problems.length) fail(`it can't be approved yet: ${c.problems.join('; ')}`);
      const id = `${ws}-${kind}`;
      const cur = await ctx.host.get(COPY, id);
      await ctx.host.save({ collection: COPY, id, props: { ...(cur?.props ?? { workspace: ws, scope: `workspaces/${ws}`, kind, options: [] }), status: 'approved', text, approvedAt: now(), error: undefined, ...(pol ? { inventoryHash: pol.hash } : {}) }, ...(cur ? { ifHash: cur.hash } : {}) });
      return { kind, approved: text, warnings: c.warnings };
    },

    /** Write the screenshots' storyline from the Brief (replacing the one there is). Takes a minute or two. */
    async storyline(args: any, ctx: any) {
      const ws = workspaceOf(args, ctx);
      const cur = await releaseOrFail(ctx, ws);
      if (['queued', 'writing'].includes(cur.props.storyStatus) && !stale(cur.props.storyStartedAt)) return { workspace: ws, status: cur.props.storyStatus };
      const brief = await ctx.host.brief(ws);
      if (!brief.text.trim()) fail('the Brief is empty: the storyline is written from it');
      await ctx.host.save({ collection: RELEASES, id: ws, props: { ...cur.props, storyStatus: 'queued', storyStartedAt: now(), storyNote: typeof args?.note === 'string' ? args.note.slice(0, 1000) : undefined }, ifHash: cur.hash });
      return { workspace: ws, status: 'queued', note: 'The storyline shows in Release › Screenshots when it is written.' };
    },

    /** Change the storyline's frames (headlines, the screen each shows, their order). */
    async frames(args: any, ctx: any) {
      const ws = workspaceOf(args, ctx);
      const cur = await releaseOrFail(ctx, ws);
      if (!Array.isArray(args?.frames) && !args?.intro) fail('frames: the whole list (or intro)');
      const list: StoryFrame[] = Array.isArray(args?.frames) ? args.frames : parseFrames(cur.props.frames);
      const shots = new Set((await files(ctx, ws, 'screens')).map((f) => f.path));
      const frames = list.slice(0, 10).map((f, i) => ({
        id: typeof f.id === 'string' && /^\d{2}-[a-z0-9-]+$/.test(f.id) ? f.id : `${String(i + 1).padStart(2, '0')}-frame`,
        role: String(f.role ?? (i ? 'feature' : 'hook')),
        headline: String(f.headline ?? '').slice(0, 80),
        sub: f.sub ? String(f.sub).slice(0, 120) : undefined,
        screen: String(f.screen ?? '').slice(0, 300),
        data: f.data ? String(f.data).slice(0, 500) : undefined,
        note: f.note ? String(f.note).slice(0, 60) : undefined,
        allow: f.allow ? String(f.allow).slice(0, 200) : undefined,
        file: f.file && shots.has(f.file) ? f.file : undefined,
        callout: calloutOf(f.callout) ?? undefined,
      }));
      let intro: Intro | null = parseIntro(cur.props.intro);
      if (args?.intro && typeof args.intro === 'object') {
        const headline = typeof args.intro.headline === 'string' ? args.intro.headline.trim() : intro?.headline ?? '';
        const tags: string[] = Array.isArray(args.intro.tags) ? args.intro.tags.map((t: unknown) => String(t).trim()).filter(Boolean) : intro?.tags ?? [];
        const on = typeof args.intro.on === 'boolean' ? args.intro.on : intro?.on ?? true;
        if (on && !headline) fail('intro: a headline, the app’s promise in one line');
        if (headlineMarks(headline).length > HEADLINE_MAX) fail(`intro: the headline is over ${HEADLINE_MAX} characters`);
        if (tags.length > 3) fail('intro: up to three tags');
        const long = tags.find((t) => t.length > INTRO_TAG_MAX);
        if (long) fail(`intro: “${long}” is over ${INTRO_TAG_MAX} characters`);
        if (on && frames.length >= 10) fail('intro: the App Store takes up to 10 screenshots and the storyline has 10 already: drop a frame first');
        intro = { on, headline, tags };
      }
      const saved = await patch(ctx, ws, { frames: JSON.stringify(frames), storyStatus: 'ready', ...(intro ? { intro: JSON.stringify(intro) } : {}) });
      return { frames, problems: checkStory(frames as unknown as Frame[]), warnings: storyWarnings(saved.props as ReleaseProps, frames) };
    },

    /** Add the app's screens from files in the workspace's folder (PNG or JPEG), e.g. ones a capture test wrote. */
    async screens(args: any, ctx: any) {
      const ws = workspaceOf(args, ctx);
      const paths: string[] = Array.isArray(args?.paths) ? args.paths : fail('paths: the screen files, relative to the workspace’s folder');
      const dir = await ctx.host.own.path(ws);
      await ctx.host.processes.run({ workspace: ws, command: ['mkdir', '-p', `${dir.relative}/screens`] });
      const added: string[] = [];
      const problems: string[] = [];
      const warnings: Record<string, string[]> = {};
      for (const p of paths.slice(0, 40)) {
        const rel = String(p).replace(/^\.?\/+/, '');
        if (!isImage(rel) || rel.split('/').some((s) => s === '..' || s.startsWith('.'))) {
          problems.push(`${p}: a PNG or JPEG inside the workspace’s folder`);
          continue;
        }
        const name = rel.split('/').pop()!.replace(/[^\w.@+-]+/g, '-');
        const out = await ctx.host.processes.run({ workspace: ws, command: ['cp', rel, `${dir.relative}/screens/${name}`] }).catch((e: Error) => ({ code: 1, lines: [{ text: e.message }] }));
        if (out.code !== 0) {
          problems.push(`${p}: ${out.lines.map((l: any) => l.text).join(' ').slice(0, 200) || 'could not be copied'}`);
          continue;
        }
        try {
          const buf = Buffer.from(await ctx.host.own.read(ws, `screens/${name}`));
          imageInfo(buf);
          added.push(`screens/${name}`);
          const plain = plainOf(buf);
          if (plain !== null && plain >= PLAIN_WARN) warnings[`screens/${name}`] = [blankWarning(plain)];
        } catch (e) {
          await ctx.host.own.remove(ws, `screens/${name}`);
          problems.push(`${p}: not a PNG or JPEG (${(e as Error).message})`);
        }
      }
      // files named by frame ("iphone-6.9_01-hook.png", "01-hook.png") attach themselves to their frames
      let attached: Record<string, string> = {};
      const cur = await release(ctx, ws);
      if (cur && args?.attach !== false && added.length) {
        const r = cur.props as ReleaseProps;
        const asked = r.captureStatus === 'asked' || r.captureStatus === 'failed';
        // what a capture that was asked for brings replaces the frames' screens; otherwise only empty frames take one
        const a = attachShots(parseFrames(r.frames), added, typeof args?.replace === 'boolean' ? args.replace : asked);
        attached = a.attached;
        for (const p of added) {
          const i = imageInfo(Buffer.from(await ctx.host.own.read(ws, p)));
          const fit = fitFor(r, p, i.width, i.height);
          if (fit.length) warnings[p] = [...(warnings[p] ?? []), ...fit];
        }
        if (Object.keys(attached).length || asked) await patch(ctx, ws, { ...(Object.keys(attached).length ? { frames: JSON.stringify(a.frames) } : {}), ...(asked ? { captureStatus: 'arrived' as const } : {}) });
      }
      return { added, attached, problems, warnings };
    },

    /**
     * Ask an agent in the workspace to capture the storyline's screens (the brief goes in the workspace's
     * thread and wakes its lead); or, as that agent, say it could not (`failed`).
     */
    async keywords(args: any, ctx: any) {
      const ws = workspaceOf(args, ctx);
      let cur = await releaseOrFail(ctx, ws);
      if (args?.popularity !== undefined) {
        const raw = typeof args.popularity === 'string' ? parsePopularity(args.popularity) : args.popularity && typeof args.popularity === 'object' ? args.popularity : fail('popularity: an object of numbers, or the pasted text');
        const clean = Object.fromEntries(Object.entries(raw).filter(([k, v]) => k.trim() && typeof v === 'number' && Number.isFinite(v)).slice(0, 200).map(([k, v]) => [k.trim().toLowerCase().slice(0, 60), v as number]));
        cur = await patch(ctx, ws, { keywordPopularity: JSON.stringify(clean) });
      }
      return { table: keywordTable(cur.props as ReleaseProps, await copyRecords(ctx, ws)) };
    },

    async capture(args: any, ctx: any) {
      const ws = workspaceOf(args, ctx);
      const cur = await releaseOrFail(ctx, ws);
      const r = cur.props as ReleaseProps;
      if (typeof args?.failed === 'string' && args.failed.trim()) {
        if (r.captureStatus !== 'asked') fail('no capture was asked for');
        await patch(ctx, ws, { captureStatus: 'failed', captureNote: args.failed.trim().slice(0, 1000) });
        return { status: 'failed' };
      }
      const frames = parseFrames(r.frames);
      if (!frames.length) fail('there is no storyline yet: write it first (Release › Screenshots), then ask for its screens');
      const targets = captureTargets(r, Array.isArray(args?.targets) ? args.targets.map(String) : undefined);
      if (!targets.length) fail(`none of those sizes is an App Store or Google Play screenshot size of this release: ${captureTargets(r).map((t) => t.id).join(', ') || 'it has none'}`);
      const note = typeof args?.note === 'string' ? args.note.slice(0, 1000) : '';
      const brief = captureBrief(r, frames, targets, note);
      const posted = await ctx.host.post({ scope: `workspaces/${ws}`, summary: `Release asks for the app's screens: ${frames.length} frame${frames.length === 1 ? '' : 's'} on ${targets.map((t) => t.label).join(', ')}`, text: `Release asks for the app's screens: ${frames.length} frames on ${targets.map((t) => t.label).join(', ')}. The brief is with the team's lead.`, wake: brief.slice(0, 4000) });
      await patch(ctx, ws, { captureStatus: 'asked', captureAskedAt: now(), captureNote: note || undefined });
      return { status: 'asked', post: posted?.post ?? null, targets: targets.map((t) => t.id) };
    },

    /** Render the screenshots (the storyline at each size picked), the other images, or both. Takes a few minutes. */
    async render(args: any, ctx: any) {
      const ws = workspaceOf(args, ctx);
      const cur = await releaseOrFail(ctx, ws);
      const what = ['screenshots', 'images', 'all'].includes(args?.what) ? args.what : 'all';
      if (['queued', 'rendering'].includes(cur.props.renderStatus) && !stale(cur.props.renderStartedAt)) return { workspace: ws, status: cur.props.renderStatus };
      if (!existsSync(chromePath())) fail(`Google Chrome isn't installed (looked for ${chromePath()}): install it from google.com/chrome, then render again`);
      await ctx.host.save({ collection: RELEASES, id: ws, props: { ...cur.props, renderStatus: 'queued', renderWhat: what, renderStartedAt: now() }, ifHash: cur.hash });
      return { workspace: ws, status: 'queued', note: 'Rendering in Chrome on this machine; the images show in Release as they are made.' };
    },

    /** Put the kit together: every approved field and image, by store, in one zip in the package's folder. */
    async inventory(args: any, ctx: any) {
      const ws = workspaceOf(args, ctx);
      await releaseOrFail(ctx, ws);
      return inventoryTool(args, ctx, ws);
    },
    async inventory_set(args: any, ctx: any) {
      const ws = workspaceOf(args, ctx);
      return inventorySet(args, ctx, ws, (await releaseOrFail(ctx, ws)).props);
    },
    async inventory_approve(args: any, ctx: any) {
      const ws = workspaceOf(args, ctx);
      return inventoryApprove(ctx, ws, (await releaseOrFail(ctx, ws)).props);
    },
    async rating(args: any, ctx: any) {
      const ws = workspaceOf(args, ctx);
      await releaseOrFail(ctx, ws);
      return ratingTool(args, ctx, ws);
    },
    async rating_set(args: any, ctx: any) {
      const ws = workspaceOf(args, ctx);
      await releaseOrFail(ctx, ws);
      return ratingSet(args, ctx, ws);
    },

    async export(args: any, ctx: any) {
      const ws = workspaceOf(args, ctx);
      const r = (await releaseOrFail(ctx, ws)).props as ReleaseProps;
      if (!isStore(r.platforms)) fail('fastlane is for the App Store and Google Play: this release is for the web only');
      if (args?.signIn === true && !byUser(ctx)) fail('only the user puts the demo sign-in in the export: they can do it from Release › Kit');
      const rv = await reviewerState(ctx, ws);
      if (args?.signIn === true && !(rv.demo.user && rv.demo.password)) fail('no demo sign-in is saved: add it in Release › Store details');
      return buildFastlane(ctx.host, ws, r, await approvedWords(ctx, ws), { signIn: args?.signIn === true ? { user: demoSecret(ws, 'user'), password: demoSecret(ws, 'password') } : null, contact: await contactOf(ctx), saved: rv.demo.user && rv.demo.password }, await kitForms(ctx, ws));
    },

    async kit(args: any, ctx: any) {
      const ws = workspaceOf(args, ctx);
      const r = (await releaseOrFail(ctx, ws)).props as ReleaseProps;
      if (args?.signIn === true && !byUser(ctx)) fail('only the user puts the demo sign-in in the kit: they can build it from Release › Kit');
      const rv = await reviewerState(ctx, ws);
      if (args?.signIn === true && !(rv.demo.user && rv.demo.password)) fail('no demo sign-in is saved: add it in Release › Store details');
      return buildKit(ctx.host, ws, r, await approvedWords(ctx, ws), parseChecks(r.warnings), {
        signIn: args?.signIn === true ? { user: demoSecret(ws, 'user'), password: demoSecret(ws, 'password') } : null,
        contact: await contactOf(ctx),
        saved: rv.demo.user && rv.demo.password,
      }, isStore(r.platforms) ? await kitForms(ctx, ws) : []);
    },
  },
};

