// The kit: what to paste into App Store Connect and Play Console, field by field, and every image by size, in one
// folder and one zip in the package's folder (kit/). Nothing is sent to the stores. Ported in spirit from
// personal's kit.ts (the Store kit), without the live-listing comparison or tracked links.
import { checkCopy, DEMO, kindDef, RULES_CHECKED, type CopyKind } from './ported/limits.js';
import { SHOT_TARGETS } from './ported/sizes.js';
import { copyContext, gatedOf, needsAppAccess, parseFrames, isFirst, type ReleaseProps } from './release.js';
import type { RenderHost } from './render.js';

export interface KitField {
  label: string;
  value: string | null;
  /** the word it comes from (approved in Words), or a store detail */
  kind?: CopyKind;
  detail?: keyof ReleaseProps;
  max?: number | null;
}

export interface KitStore {
  store: 'apple' | 'play' | 'web';
  title: string;
  console: string | null;
  fields: KitField[];
  /** screenshot sizes and images that belong to this store */
  targets: string[];
}

const LAUNCH_KIT: CopyKind[] = ['ph-tagline', 'ph-description', 'ph-comment', 'hn-title', 'hn-comment', 'social-x', 'social-bluesky', 'social-mastodon', 'social-threads', 'social-linkedin', 'press-kit', 'directory-blurb'];

export function kitFields(r: ReleaseProps, words: Partial<Record<CopyKind, string>>): KitStore[] {
  const word = (label: string, kind: CopyKind): KitField => ({ label, value: words[kind] ?? null, kind, max: kindDef(kind).max ?? null });
  const detail = (label: string, d: keyof ReleaseProps): KitField => ({ label, value: (r[d] as string | undefined)?.trim() || null, detail: d });
  const out: KitStore[] = [];
  if (r.platforms.includes('ios'))
    out.push({
      store: 'apple',
      title: 'App Store',
      console: 'https://appstoreconnect.apple.com/apps',
      fields: [
        word('Name', 'asc-name'),
        word('Subtitle', 'asc-subtitle'),
        word('Promotional text', 'asc-promo'),
        word('Description', 'asc-description'),
        word('Keywords', 'asc-keywords'),
        ...(isFirst(r) ? [] : [word('What’s New', 'asc-whats-new')]),
        detail('Support URL', 'supportUrl'),
        detail('Marketing URL', 'marketingUrl'),
        detail('Privacy policy URL', 'privacyUrl'),
        detail('Bundle ID', 'bundleId'),
        detail('Category', 'appleCategory'),
        word('App Review notes', 'asc-review-notes'),
      ],
      targets: r.targets.filter((t) => t.startsWith('apple-')),
    });
  if (r.platforms.includes('android'))
    out.push({
      store: 'play',
      title: 'Google Play',
      console: 'https://play.google.com/console',
      fields: [word('App name', 'play-title'), word('Short description', 'play-short'), word('Full description', 'play-full'), word('Release notes', 'play-notes'), detail('Package name', 'playPackage'), detail('Category', 'playCategory'), detail('Contact email', 'contactEmail'), detail('Privacy policy', 'privacyUrl')],
      targets: [...r.targets.filter((t) => t.startsWith('play-')), 'play-feature', 'play-icon'],
    });
  out.push({
    store: 'web',
    title: 'Your site and the launch',
    console: null,
    fields: [
      word('Tagline', 'tagline'),
      word('Short description', 'short-description'),
      word('Description', 'description'),
      ...(r.platforms.some((p) => p !== 'web') ? [word('Privacy policy', 'privacy-policy'), word('Support page', 'page-support')] : []),
      ...(r.signIn && r.signIn !== 'none' ? [word('Account deletion page', 'page-delete-account')] : []),
      // launch posts: only the ones written and approved
      ...LAUNCH_KIT.filter((k) => words[k]).map((k) => word(kindDef(k).label, k)),
    ],
    targets: ['web-og', 'web-blog'],
  });
  return out;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'app';
const fileName = (s: string) => s.replace(/"/g, 'in').replace(/[’']/g, '').replace(/[^\w .@+-]+/g, '-').trim();

/** Write the kit's folder and zip it. Returns the zip's path in the package's folder. */
export interface KitReviewer {
  /** the demo sign-in's secret names, when the user asked for it in the kit; null leaves [DEMO ACCOUNT] */
  signIn: { user: string; password: string } | null;
  contact: Partial<Record<'reviewFirstName' | 'reviewLastName' | 'reviewPhone' | 'reviewEmail', string>>;
  /** whether a demo sign-in is saved at all */
  saved: boolean;
}

const bytes = (t: string) => Buffer.byteLength(t, 'utf8');
/** Text from the user or a model can't pull a secret into a file: a second lock after the approval check. */
const inert = (t: string) => t.replace(/\{\{/g, '{ {');

/** The reviewer files' text: the secrets as {{secret:…}} only when the user asked for them. */
function reviewerFiles(r: ReleaseProps, words: Partial<Record<CopyKind, string>>, rv: KitReviewer): { apple: string | null; play: string | null; warnings: string[] } {
  const warnings: string[] = [];
  const account = !!r.signIn && r.signIn !== 'none';
  const user = rv.signIn ? `{{secret:${rv.signIn.user}}}` : `${DEMO.slice(0, -1)}: type it in the store's console]`;
  const password = rv.signIn ? `{{secret:${rv.signIn.password}}}` : `${DEMO.slice(0, -1)}: type it in the store's console]`;
  const notesOf = (k: CopyKind) => (words[k] ? inert(words[k]!).split(DEMO).join('the user name and password above') : '[NOT APPROVED YET]');
  let apple: string | null = null;
  if (r.platforms.includes('ios')) {
    const notes = notesOf('asc-review-notes');
    if (bytes(notes) > 4000) warnings.push(`App Review notes are ${bytes(notes)} bytes with the sign-in in place, over Apple's 4000`);
    const c = rv.contact;
    apple = [
      `Sign-in required: ${account ? 'Yes' : 'No'}`,
      ...(account ? [`User name: ${user}`, `Password: ${password}`] : []),
      '',
      `Contact first name: ${c.reviewFirstName ?? '[NOT FILLED IN]'}`,
      `Contact last name: ${c.reviewLastName ?? '[NOT FILLED IN]'}`,
      `Contact phone: ${c.reviewPhone ?? '[NOT FILLED IN]'}`,
      `Contact email: ${c.reviewEmail ?? '[NOT FILLED IN]'}`,
      '',
      'Notes (up to 4000 bytes):',
      words['asc-review-notes'] || account || gatedOf(r).length ? notes : '',
      '',
    ].join('\n');
  }
  let play: string | null = null;
  if (r.platforms.includes('android')) {
    play = needsAppAccess(r)
      ? ['All or some functionality is restricted.', '', 'Instruction name: Demo account', ...(account ? [`User name: ${user}`, `Password: ${password}`] : []), 'Any other information:', notesOf('play-app-access'), ''].join('\n')
      : 'All functionality is available without special access.\n';
  }
  return { apple, play, warnings };
}

/** 8 Dec 2026, as people read it. */
const dayOf = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

export async function buildKit(host: RenderHost & { own: { list(ws: string, prefix?: string): Promise<{ path: string; size?: number }[]> } }, ws: string, r: ReleaseProps, words: Partial<Record<CopyKind, string>>, warnings: Record<string, string[]> = {}, rv: KitReviewer = { signIn: null, contact: {}, saved: false }, forms: { path: string; text: string }[] = []) {
  const name = `${slug(r.appName || 'app')}-${slug(r.version)}-kit`;
  const dir = await host.own.path(ws);
  await host.own.remove(ws, `kit/${name}`).catch(() => false);
  await host.own.remove(ws, `kit/${name}.zip`).catch(() => false);
  const stores = kitFields(r, words);
  const readme: string[] = [`${r.appName || 'App'} ${r.version}: the release kit`, '', 'Drydock never sends anything to the stores. Paste each field into the store’s console, and upload the images from the folders here.', `Store rules last checked ${dayOf(RULES_CHECKED)}.`, ''];
  const cc = copyContext(r);
  const files = new Set((await host.own.list(ws, '')).map((f) => f.path));
  const frames = parseFrames(r.frames);
  let images = 0;
  for (const s of stores) {
    readme.push(`== ${s.title}${s.console ? ` (${s.console})` : ''} ==`, '');
    // what the checks say to look at, though nothing blocks it
    const look = [
      ...s.fields.filter((f) => f.kind && f.value).flatMap((f) => checkCopy(f.kind!, f.value!, cc).warnings.map((w) => `${f.label}: ${w}`)),
      ...Object.entries(warnings).filter(([p, w]) => w.length && s.targets.some((t) => p.startsWith(`renders/${t}/`) || p === `images/${t}.png`)).flatMap(([p, w]) => w.map((x) => `${p.replace(/^(renders|images)\//, '')}: ${x}`)),
    ];
    if (look.length) readme.push('Things to look at:', ...look.map((l) => `- ${l}`), '');
    for (const f of s.fields) {
      readme.push(`${f.label}${f.max ? ` (up to ${f.max})` : ''}:`, f.value ?? '[NOT APPROVED YET]', '');
      if (f.value) await host.own.write(ws, `kit/${name}/${s.title}/${fileName(f.label)}.txt`, Buffer.from(f.value + '\n', 'utf8'));
    }
    for (const t of s.targets) {
      const target = SHOT_TARGETS.find((x) => x.id === t);
      if (!target) continue;
      const shots = t.startsWith('apple-iphone') || t.startsWith('apple-ipad') || ['play-phone', 'play-tablet-7', 'play-tablet-10'].includes(t) ? frames.map((f, i) => [`renders/${t}/${f.id}.png`, `${String(i + 1).padStart(2, '0')}.png`]) : [[`images/${t}.png`, `${fileName(target.label)}.png`]];
      const have = shots.filter(([src]) => files.has(src));
      if (!have.length) continue;
      const to = `${dir.relative}/kit/${name}/${s.title}/${fileName(target.label)} ${target.width}x${target.height}`;
      await host.processes.run({ workspace: ws, command: ['mkdir', '-p', to] });
      for (const [src, dst] of have) {
        const out = await host.processes.run({ workspace: ws, command: ['cp', `${dir.relative}/${src}`, `${to}/${dst}`] });
        if (out.code === 0) images++;
      }
      readme.push(`Images: ${target.label}, ${target.width} × ${target.height}: ${have.length} in "${s.title}/${fileName(target.label)} ${target.width}x${target.height}"`, '');
    }
  }
  // for the reviewers: the sign-in goes in through a command's stdin, so the package never holds it
  const review = reviewerFiles(r, words, rv);
  const account = !!r.signIn && r.signIn !== 'none';
  if (account && !rv.saved) review.warnings.push('No demo sign-in saved: both stores reject an app they can’t get into');
  for (const [store, file, text] of [['App Store', 'Review information.txt', review.apple], ['Google Play', 'Sign-in details.txt', review.play]] as const) {
    if (text === null) continue;
    if (rv.signIn && account) {
      const at = `${dir.relative}/kit/${name}/${store}`;
      await host.processes.run({ workspace: ws, command: ['mkdir', '-p', at] });
      const out = await host.processes.run({ workspace: ws, cwd: at, command: ['tee', file], stdin: text });
      if (out.code !== 0) throw new Error(`could not write ${store}/${file}: ${out.lines.slice(-2).map((l) => l.text).join(' ')}`);
    } else await host.own.write(ws, `kit/${name}/${store}/${file}`, Buffer.from(text, 'utf8'));
  }
  if (review.apple || review.play) readme.push('== For the reviewers ==', '', `${[review.apple ? 'App Store/Review information.txt' : '', review.play ? 'Google Play/Sign-in details.txt' : ''].filter(Boolean).join(' and ')}: what to fill in on the store's review and app access pages.`, rv.signIn && account ? 'These files hold the demo user name and password as plain text. Remove the kit (or build it again without the sign-in) when you have submitted.' : account ? 'The demo sign-in is not in this kit: type it from where you keep it, or build the kit with it from Release › Kit.' : '', ...review.warnings.map((w) => `- ${w}`), '');
  // the privacy forms and the age rating, made from the approved inventory
  for (const f of forms) await host.own.write(ws, `kit/${name}/${f.path}`, Buffer.from(f.text, 'utf8'));
  if (forms.length) readme.push('== Forms ==', '', ...forms.map((f) => `- ${f.path}`), 'App Store Connect has no import for App Privacy: type it in from App privacy answers.txt. Play Console imports Data safety.csv (App content › Data safety › Import from CSV), which replaces every answer there.', '');
  if (files.has('images/icon.png')) {
    await host.processes.run({ workspace: ws, command: ['cp', `${dir.relative}/images/icon.png`, `${dir.relative}/kit/${name}/App icon 1024x1024.png`] });
    images++;
  }
  await host.own.write(ws, `kit/${name}/README.txt`, Buffer.from(readme.join('\n'), 'utf8'));
  const zip = await host.processes.run({ workspace: ws, cwd: `${dir.relative}/kit`, command: ['zip', '-r', '-X', '-q', `${name}.zip`, name] });
  if (zip.code !== 0) throw new Error(`zip stopped (exit ${zip.code}): ${zip.lines.slice(-2).map((l) => l.text).join(' ')}`);
  const listed = await host.own.list(ws, `kit/${name}.zip`);
  return { path: `kit/${name}.zip`, name: `${name}.zip`, size: listed[0]?.size ?? 0, folder: `${dir.path}/kit/${name}`, images, fields: stores.flatMap((s) => s.fields).filter((f) => f.value).length, signIn: !!(rv.signIn && account), warnings: review.warnings };
}
