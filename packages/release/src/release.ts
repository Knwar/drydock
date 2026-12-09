// What Release knows about one workspace's release: its record, the words each store needs, the images it makes,
// and the six steps with what is ready (docs/release-plan.md §3). Pure but for reading records and files.
import { COPY_KINDS, kindDef, type CopyKind, type ReviewerFacts } from './ported/limits.js';
import { SHOT_TARGETS } from './ported/sizes.js';
import { STORY_DESIGN_IDS, DEFAULT_DESIGN } from './ported/story-designs.js';

export const RELEASES = 'releases';
export const COPY = 'release_copy';
/** Release's own settings, in the library: Apple's review contact, once for every project. */
export const SETTINGS = 'release_settings';
export const REVIEWER = 'reviewer';

export type Platform = 'ios' | 'android' | 'web';
export const isStore = (p: Platform[]) => p.includes('ios') || p.includes('android');

/** The words a release needs, by platform, in the order the Words tab shows them. */
const WORDS: { platform: Platform | 'all'; kinds: CopyKind[] }[] = [
  { platform: 'all', kinds: ['tagline', 'short-description', 'description'] },
  { platform: 'ios', kinds: ['asc-name', 'asc-subtitle', 'asc-keywords', 'keyword-ideas', 'asc-promo', 'asc-description', 'asc-whats-new', 'asc-review-notes'] },
  { platform: 'android', kinds: ['play-title', 'play-short', 'play-full', 'play-notes', 'play-app-access'] },
];
/** Drafted when asked, never needed to be ready: optional fields and pages. */
const OPTIONAL: CopyKind[] = ['asc-promo', 'asc-review-notes', 'keyword-ideas'];
const PAGES: CopyKind[] = ['privacy-policy', 'page-support'];
/** Launch posts, for every release (web too); all optional. */
const LAUNCH: CopyKind[] = ['ph-tagline', 'ph-description', 'ph-comment', 'hn-title', 'hn-comment', 'social-x', 'social-bluesky', 'social-mastodon', 'social-threads', 'social-linkedin', 'press-kit', 'directory-blurb'];

/** The words this release shows, in order (What's New only after a first version). */
export function wordKinds(r: ReleaseProps): CopyKind[] {
  const out: CopyKind[] = [];
  for (const w of WORDS) if (w.platform === 'all' || r.platforms.includes(w.platform)) out.push(...w.kinds);
  if (isStore(r.platforms)) out.push(...PAGES, ...(r.signIn && r.signIn !== 'none' ? (['page-delete-account'] as CopyKind[]) : []));
  // Play's sign-in instructions only when something is restricted: otherwise the kit says all of it is open
  out.push(...LAUNCH);
  return out.filter((k) => !(k === 'asc-whats-new' && isFirst(r)) && !(k === 'play-app-access' && !needsAppAccess(r)));
}

/** The JSON list of what is behind sign-in, payment or hardware. */
export function gatedOf(r: ReleaseProps): { feature: string; how: string }[] {
  try {
    const v = JSON.parse(r.gated ?? '[]');
    return Array.isArray(v) ? v.filter((g) => g && typeof g.feature === 'string' && typeof g.how === 'string') : [];
  } catch {
    return [];
  }
}
const restricted = (r: ReleaseProps) => (!!r.signIn && r.signIn !== 'none') || gatedOf(r).length > 0;
/** Apple's reviewer needs notes when it can't reach everything unaided (App Review Guidelines 2.1). */
export const needsReviewNotes = (r: ReleaseProps) => r.platforms.includes('ios') && (restricted(r) || (!!r.hasPurchases && r.hasPurchases !== 'none'));
/** Play's "App access" needs instructions when anything is restricted. */
export const needsAppAccess = (r: ReleaseProps) => r.platforms.includes('android') && restricted(r);
const neededNow = (r: ReleaseProps, k: CopyKind) => (k === 'asc-review-notes' && needsReviewNotes(r)) || (k === 'play-app-access' && needsAppAccess(r)) || (k === 'page-delete-account' && r.platforms.includes('android') && !!r.signIn && r.signIn !== 'none');
const optionalFor = (r: ReleaseProps, k: CopyKind) => (OPTIONAL.includes(k) || PAGES.includes(k) || LAUNCH.includes(k) || k === 'page-delete-account') && !neededNow(r, k);
export const requiredKinds = (r: ReleaseProps) => wordKinds(r).filter((k) => !optionalFor(r, k));
/** Why a field that is usually optional is needed now. */
export function neededBecause(r: ReleaseProps, k: CopyKind): string | null {
  if (!neededNow(r, k)) return null;
  if (k === 'page-delete-account') return 'Needed: Google Play asks apps with accounts for a deletion page';
  if (r.signIn && r.signIn !== 'none') return 'Needed: the app has sign-in';
  if (k === 'asc-review-notes' && r.hasPurchases && r.hasPurchases !== 'none' && !gatedOf(r).length) return 'Needed: the app has paid features';
  return 'Needed: the app has features a reviewer can’t reach unaided';
}
export const isFirst = (r: ReleaseProps) => /^(?:v)?(?:0\.|1\.0(?:\.0)?$)/.test(r.version.trim());
/** What the word checks need to know about the release. */
export const copyContext = (r: ReleaseProps) => ({ appName: r.appName, isFirstVersion: isFirst(r), capsAllow: r.capsAllow ?? [], reviewer: reviewerFacts(r) });
export const reviewerFacts = (r: ReleaseProps): ReviewerFacts => ({ signIn: r.signIn, hasPurchases: r.hasPurchases, gated: gatedOf(r) });
export const isCopyKind = (k: unknown): k is CopyKind => typeof k === 'string' && Object.hasOwn(COPY_KINDS, k);

/** What the UI and agents need to know about a word kind. */
export function kindInfo(k: CopyKind, r?: ReleaseProps) {
  const d = kindDef(k);
  return { kind: k, label: d.label, group: PAGES.includes(k) || k === 'page-delete-account' ? 'Pages' : LAUNCH.includes(k) ? 'Launch' : d.group, max: d.max ?? null, unit: d.unit ?? 'chars', guide: d.guide, optional: r ? optionalFor(r, k) : OPTIONAL.includes(k) || PAGES.includes(k) || LAUNCH.includes(k), needed: r ? neededBecause(r, k) : null, long: Boolean(d.long) };
}

export interface ReleaseProps {
  workspace: string;
  scope: string;
  version: string;
  platforms: Platform[];
  appName?: string;
  bundleId?: string;
  playPackage?: string;
  appleCategory?: string;
  playCategory?: string;
  supportUrl?: string;
  marketingUrl?: string;
  privacyUrl?: string;
  contactEmail?: string;
  brand?: string;
  voice?: string;
  design: string;
  targets: string[];
  /** the storyline: a JSON list of frames (story.ts's Frame, plus `screen file`) */
  frames?: string;
  storyTitle?: string;
  storyPremise?: string;
  storyStatus?: 'none' | 'queued' | 'writing' | 'ready' | 'failed';
  storyError?: string;
  storyStartedAt?: string;
  storyNote?: string;
  storyBy?: string;
  renderStatus?: 'idle' | 'queued' | 'rendering' | 'done' | 'failed';
  renderWhat?: 'screenshots' | 'images' | 'all';
  renderDone?: number;
  renderTotal?: number;
  renderError?: string;
  renderStartedAt?: string;
  renderedAt?: string;
  /** what each rendered image's checks found: a JSON object, file path → problems */
  checks?: string;
  /** what to look at on each rendered image, not blocking it: a JSON object, file path → warnings */
  warnings?: string;
  /** words meant to be in capitals (a brand, an acronym), so the all-capitals checks leave them */
  capsAllow?: string[];
  /** for the stores' reviewers: whether using the app needs an account */
  signIn?: 'none' | 'optional' | 'required';
  hasPurchases?: 'none' | 'purchases' | 'subscription' | 'both';
  /** JSON: [{ feature, how }], what is behind sign-in, payment or hardware */
  gated?: string;
  /** anything else a reviewer needs to get in (never a password) */
  accessNotes?: string;
  /** decides the closed-test notice: new personal Play accounts need 12 testers for 14 days */
  playAccount?: 'personal-new' | 'personal-old' | 'organisation';
  captureStatus?: 'none' | 'asked' | 'arrived' | 'failed';
  captureAskedAt?: string;
  captureNote?: string;
  /** pasted keyword popularity (JSON: idea → number, from the user's own keyword tool) */
  keywordPopularity?: string;
  /** the intro image (JSON: on, headline, tags) */
  intro?: string;
}

/** A new workspace's release: its name from the workspace, the store sizes its platforms need. */
export function newRelease(workspace: string, name: string, platforms: Platform[] = ['ios', 'android']): ReleaseProps {
  return { workspace, scope: `workspaces/${workspace}`, version: '1.0', platforms, appName: name.slice(0, 30), design: DEFAULT_DESIGN, targets: defaultTargets(platforms), storyStatus: 'none', renderStatus: 'idle' };
}

export function defaultTargets(platforms: Platform[]): string[] {
  return [...(platforms.includes('ios') ? ['apple-iphone-69'] : []), ...(platforms.includes('android') ? ['play-phone'] : [])];
}

/** The store sizes screenshots can be rendered at (no Play icon or feature graphic: those are Images). */
export const SCREENSHOT_TARGETS = SHOT_TARGETS.filter((t) => (t.store === 'apple' || t.store === 'play') && !['play-feature', 'play-icon'].includes(t.id));
export const DESIGNS = STORY_DESIGN_IDS;

/** Product Hunt's gallery image and thumbnail: made for every release, optional (no step waits on them). */
export const LAUNCH_IMAGES = ['ph-gallery', 'ph-thumb'];
/** Product Hunt takes images up to 3 MB (UNVERIFIED in this pass: from the gap research). */
export const PH_MAX_BYTES = 3 * 1024 * 1024;

/** The images a release makes besides screenshots, by platform. */
export function imageTargets(r: ReleaseProps): string[] {
  return [...(r.platforms.includes('android') ? ['play-feature', 'play-icon'] : []), 'web-og', 'web-blog'];
}

/** What the reviewer's details hold: whether a demo sign-in is saved, and whether the review contact is whole. */
export interface ReviewerState {
  demo: { user: boolean; password: boolean; updatedAt: string | null };
  contact: boolean;
}

/** The store details each platform needs before the kit is whole. */
export function missingDetails(r: ReleaseProps, rv?: ReviewerState): string[] {
  const need: [keyof ReleaseProps, string, boolean][] = [
    ['appName', 'App name', true],
    ['bundleId', 'Bundle ID', r.platforms.includes('ios')],
    ['appleCategory', 'App Store category', r.platforms.includes('ios')],
    ['supportUrl', 'Support URL', r.platforms.includes('ios')],
    ['playPackage', 'Play package name', r.platforms.includes('android')],
    ['playCategory', 'Play category', r.platforms.includes('android')],
    ['contactEmail', 'Contact email', r.platforms.includes('android')],
    ['privacyUrl', 'Privacy policy URL', isStore(r.platforms)],
  ];
  const out = need.filter(([k, , on]) => on && !String(r[k] ?? '').trim()).map(([, label]) => label);
  if (isStore(r.platforms) && !r.signIn) out.push('Whether the app needs sign-in');
  if (rv && r.platforms.includes('ios') && !rv.contact) out.push('Review contact');
  if (rv && r.signIn && r.signIn !== 'none' && isStore(r.platforms) && !(rv.demo.user && rv.demo.password)) out.push('Demo sign-in');
  if (r.platforms.includes('android') && !r.playAccount) out.push('Play account type');
  return out;
}

export type Tone = 'g' | 'a' | 'b' | 'm';
export interface Step {
  id: 'details' | 'words' | 'screens' | 'screenshots' | 'images' | 'forms' | 'kit';
  name: string;
  what: string;
  done: boolean;
  status: string;
  tone: Tone;
  detail: string;
}

export interface Facts {
  release: ReleaseProps;
  copy: { kind: string; status: string; text?: string }[];
  screens: string[];
  renders: string[];
  images: string[];
  checks: Record<string, string[]>;
  /** how many things to look at (warnings, which don't block) in each step */
  lookAt?: Partial<Record<Step['id'], number>>;
  reviewer?: ReviewerState;
  forms?: FormsFacts;
}

/** Where the Forms step stands: the data inventory and the age rating. */
export interface FormsFacts {
  inventory: 'none' | 'proposed' | 'approved';
  stale: boolean;
  /** rows still to keep or remove, cells and questions still open */
  toSettle: number;
  rating: 'none' | 'queued' | 'writing' | 'suggested' | 'confirmed' | 'failed';
  toConfirm: number;
}

/** Play shows an app in its recommendations only with 4 or more screenshots (support.google.com/googleplay/android-developer/answer/9866151). */
export const PLAY_RECOMMENDED_SHOTS = 4;

/** What to look at in a storyline (it can still render). */
export function storyWarnings(r: ReleaseProps, frames: unknown[]): string[] {
  const out = r.platforms.includes('android') && frames.length && frames.length < PLAY_RECOMMENDED_SHOTS ? [`Google Play needs at least 4 screenshots to show an app in its recommendations; this storyline has ${frames.length}`] : [];
  for (const f of frames as StoryFrame[]) {
    const c = f?.callout;
    if (!c) continue;
    const area = c.w * c.h;
    if (area < 0.03) out.push(`Frame ${f.id}: the part pointed at is under 3% of the screen, too small to read once enlarged`);
    else if (area > 0.6) out.push(`Frame ${f.id}: the part pointed at is over 60% of the screen, so enlarging it shows little more`);
  }
  return out;
}

/** The six steps, each with whether it is ready and a line on where it stands. */
export function steps(f: Facts): Step[] {
  const r = f.release;
  const store = isStore(r.platforms);
  const missing = missingDetails(r, f.reviewer);
  const need = requiredKinds(r);
  const approved = need.filter((k) => f.copy.some((c) => c.kind === k && c.status === 'approved'));
  const waiting = f.copy.filter((c) => c.status === 'ready').length;
  const writing = f.copy.filter((c) => c.status === 'queued' || c.status === 'writing').length;
  const frames = parseFrames(r.frames);
  const busy = r.renderStatus === 'queued' || r.renderStatus === 'rendering';
  const ids = shotIds(r);
  const shotsWanted = ids.length * r.targets.length;
  const shotsMade = ids.length ? r.targets.reduce((n, t) => n + ids.filter((id) => f.renders.includes(`renders/${t}/${id}.png`)).length, 0) : 0;
  const shotProblems = Object.entries(f.checks).filter(([p, x]) => p.startsWith('renders/') && x.length).length;
  const imgs = imageTargets(r);
  const imgsMade = imgs.filter((t) => f.images.includes(`images/${t}.png`)).length;
  const icon = f.images.includes('images/icon.png');
  const iconProblems = (f.checks['images/icon.png'] ?? []).length;
  const imgProblems = Object.entries(f.checks).filter(([p, x]) => p.startsWith('images/') && x.length).length;
  const list: Step[] = [
    {
      id: 'details',
      name: 'Store details',
      what: 'Names, IDs, categories, links',
      done: missing.length === 0,
      status: missing.length ? `${missing.length} to fill` : 'Ready',
      tone: missing.length ? 'a' : 'g',
      detail: missing.length ? `Missing: ${missing.join(', ')}` : `${r.appName} · ${r.version}`,
    },
    {
      id: 'words',
      name: 'Words',
      what: store ? 'Listing text for the stores, from the Brief' : 'The project’s tagline and descriptions, from the Brief',
      done: approved.length === need.length,
      status: writing ? `Writing ${writing}` : waiting ? `${waiting} to approve` : approved.length === need.length ? 'Ready' : 'Not started',
      tone: writing ? 'b' : waiting ? 'a' : approved.length === need.length ? 'g' : 'm',
      detail: `${approved.length} of ${need.length} approved`,
    },
  ];
  if (store)
    list.push(
      {
        id: 'screens',
        name: 'The app’s screens',
        what: 'Real screens, from a simulator or the app',
        done: f.screens.length >= 3,
        status: f.screens.length >= 3 ? 'Ready' : f.screens.length ? `${f.screens.length} of at least 3` : 'None yet',
        tone: f.screens.length >= 3 ? 'g' : f.screens.length ? 'a' : 'm',
        detail: f.screens.length ? `${f.screens.length} screen${f.screens.length === 1 ? '' : 's'}` : 'Add them, or ask an agent to capture them',
      },
      {
        id: 'screenshots',
        name: 'Screenshots',
        what: 'A storyline, set in one design, at every store size',
        done: frames.length > 0 && shotsWanted > 0 && shotsMade === shotsWanted && !shotProblems,
        status: busy && r.renderWhat !== 'images' ? `Rendering ${r.renderDone ?? 0} of ${r.renderTotal ?? '…'}` : r.storyStatus === 'writing' || r.storyStatus === 'queued' ? 'Writing the storyline' : shotsWanted && shotsMade === shotsWanted ? (shotProblems ? `${shotProblems} to fix` : 'Ready') : frames.length ? `${shotsMade} of ${shotsWanted} made` : 'Not started',
        tone: busy || r.storyStatus === 'writing' ? 'b' : shotsWanted && shotsMade === shotsWanted && !shotProblems ? 'g' : frames.length ? 'a' : 'm',
        detail: frames.length ? `${frames.length} frames · ${r.targets.length} size${r.targets.length === 1 ? '' : 's'}` : 'Write a storyline from the Brief first',
      },
    );
  list.push(
    {
      id: 'images',
      name: 'Images',
      what: store ? 'Icon checks, Play feature graphic, social and blog images' : 'A social card and a blog header',
      done: imgsMade === imgs.length && (!store || (icon && !iconProblems)) && !imgProblems,
      status: busy && r.renderWhat !== 'screenshots' ? 'Rendering' : imgsMade === imgs.length && !imgProblems && (!store || icon) ? 'Ready' : imgsMade || icon ? `${imgsMade + (icon ? 1 : 0)} of ${imgs.length + (store ? 1 : 0)}` : 'Not started',
      tone: busy ? 'b' : imgsMade === imgs.length && !imgProblems && (!store || icon) ? 'g' : imgsMade || icon ? 'a' : 'm',
      detail: store && !icon ? 'Add the app icon (1024 × 1024)' : imgProblems ? `${imgProblems} to fix` : `${imgsMade} of ${imgs.length} made`,
    },
  );
  if (store) {
    const fm = f.forms ?? { inventory: 'none', stale: false, toSettle: 0, rating: 'none', toConfirm: 0 };
    const invOk = fm.inventory === 'approved' && !fm.stale;
    const rateOk = fm.rating === 'confirmed' && fm.toConfirm === 0;
    const rating = fm.rating === 'queued' || fm.rating === 'writing';
    list.push({
      id: 'forms',
      name: 'Forms',
      what: 'The privacy answers for both stores and the age rating',
      done: invOk && rateOk,
      status: fm.stale ? 'Check again: the project changed' : fm.inventory === 'none' ? 'Not started' : fm.inventory === 'proposed' ? 'Inventory to approve' : rating ? 'Suggesting age rating answers' : fm.rating === 'none' ? 'Age rating to answer' : !rateOk ? `${fm.toConfirm} answer${fm.toConfirm === 1 ? '' : 's'} to confirm` : 'Ready',
      tone: invOk && rateOk ? 'g' : rating ? 'b' : fm.inventory === 'none' ? 'm' : 'a',
      detail: fm.inventory === 'none' ? 'Scan the project for what data it handles' : fm.inventory === 'proposed' ? `${fm.toSettle} to settle` : invOk ? 'Inventory approved' : 'Inventory changed since approval',
    });
  }
  for (const s of list) {
    const n = f.lookAt?.[s.id] ?? 0;
    if (n) s.status += ` · ${n} ${n === 1 ? 'thing' : 'things'} to look at`;
  }
  const ready = list.every((s) => s.done);
  list.push({ id: 'kit', name: 'Kit', what: store ? 'Everything to paste into App Store Connect and Play Console' : 'Everything in one place, and as a zip', done: ready, status: ready ? 'Ready' : 'Waits for the rest', tone: ready ? 'g' : 'm', detail: ready ? 'Download it, or copy field by field' : 'You can open it any time' });
  return list;
}

/** The first step that isn't ready, said as what to do next. */
export function nextStep(list: Step[], f: Facts): { step: Step['id']; title: string; line: string } | null {
  const s = list.find((x) => !x.done);
  if (!s) return null;
  const waiting = f.copy.filter((c) => c.status === 'ready').map((c) => (isCopyKind(c.kind) ? kindDef(c.kind).label : c.kind));
  if (s.id === 'words' && waiting.length) return { step: 'words', title: `Approve ${waiting.slice(0, 2).join(' and ')}${waiting.length > 2 ? ` and ${waiting.length - 2} more` : ''}`, line: 'Options were written from the Brief and checked against the store’s rules.' };
  const lines: Record<Step['id'], [string, string]> = {
    details: ['Fill in the store details', s.detail],
    words: ['Write the listing', 'Options for each field, from the Brief, checked against each store’s rules.'],
    screens: ['Add the app’s screens', 'PNGs from a simulator, an emulator or a browser; or ask an agent to capture them.'],
    screenshots: ['Make the screenshots', f.release.frames ? 'Render the storyline at each store size.' : 'Write a storyline from the Brief, then render it.'],
    images: ['Make the images', s.detail],
    forms: [f.forms?.inventory === 'approved' && !f.forms.stale ? 'Answer the age rating' : 'Approve the data inventory', 'What the app collects, from its own files: the privacy forms are made from it.'],
    kit: ['Open the kit', ''],
  };
  return { step: s.id, title: lines[s.id][0], line: lines[s.id][1] };
}

export interface StoryFrame {
  id: string;
  role: string;
  headline: string;
  sub?: string;
  screen: string;
  data?: string;
  note?: string;
  allow?: string;
  /** the screen file (screens/…) the frame shows */
  file?: string;
  /** the part of the screen the design zooms in on, as fractions of the screen (designs in USES_CALLOUT) */
  callout?: Callout;
}

export interface Callout { x: number; y: number; w: number; h: number }

/** A callout as given, clamped to the screen; null when it isn't one. */
export function calloutOf(v: unknown): Callout | null {
  const c = v as Partial<Callout> | null;
  if (!c || ![c.x, c.y, c.w, c.h].every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  const x = Math.min(Math.max(c.x!, 0), 1), y = Math.min(Math.max(c.y!, 0), 1);
  const w = Math.min(Math.max(c.w!, 0), 1 - x), h = Math.min(Math.max(c.h!, 0), 1 - y);
  const r = (n: number) => Math.round(n * 10000) / 10000;
  return w > 0 && h > 0 ? { x: r(x), y: r(y), w: r(w), h: r(h) } : null;
}

/** The optional opening image: the app's promise in one line and up to three short tags; off by default. */
export interface Intro { on: boolean; headline: string; tags: string[] }
export const INTRO_ID = '00-intro';

export function parseIntro(json: string | undefined): Intro | null {
  if (!json) return null;
  try {
    const v = JSON.parse(json);
    return v && typeof v.headline === 'string' ? { on: v.on === true, headline: v.headline, tags: Array.isArray(v.tags) ? v.tags.map(String) : [] } : null;
  } catch {
    return null;
  }
}

/** The images of the screenshot set, in order: the intro first when it is on, then the storyline's frames. */
export function shotIds(r: ReleaseProps): string[] {
  const frames = parseFrames(r.frames);
  if (!frames.length) return [];
  return [...(parseIntro(r.intro)?.on ? [INTRO_ID] : []), ...frames.map((f) => f.id)];
}

export function parseFrames(json: string | undefined): StoryFrame[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((f) => f && typeof f.id === 'string' && typeof f.headline === 'string') : [];
  } catch {
    return [];
  }
}

export function parseChecks(json: string | undefined): Record<string, string[]> {
  if (!json) return {};
  try {
    const v = JSON.parse(json);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}
