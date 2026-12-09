// The approved content in fastlane's folder layout (docs/release-requirements.md §11.4), for the user's own
// fastlane to upload with the user's own keys: deliver's metadata and screenshots for iOS, supply's for Android.
// Nothing is sent anywhere. Layouts read in fastlane's source on 8 Dec 2026 (deliver's upload_metadata.rb,
// supply.rb).
import { DEMO, type CopyKind } from './ported/limits.js';
import { isFirst, parseFrames, type ReleaseProps } from './release.js';
import type { KitReviewer } from './kit.js';
import type { RenderHost } from './render.js';

const LOCALE = 'en-US';
const APPLE_TEXT: [CopyKind, string][] = [['asc-name', 'name'], ['asc-subtitle', 'subtitle'], ['asc-description', 'description'], ['asc-keywords', 'keywords'], ['asc-promo', 'promotional_text'], ['asc-whats-new', 'release_notes']];
const PLAY_TEXT: [CopyKind, string][] = [['play-title', 'title'], ['play-short', 'short_description'], ['play-full', 'full_description']];
const PLAY_SHOTS: Record<string, string> = { 'play-phone': 'phoneScreenshots', 'play-tablet-7': 'sevenInchScreenshots', 'play-tablet-10': 'tenInchScreenshots' };

type Host = RenderHost & { own: RenderHost['own'] & { list(ws: string, prefix?: string): Promise<{ path: string; size?: number }[]> } };

export async function buildFastlane(host: Host, ws: string, r: ReleaseProps, words: Partial<Record<CopyKind, string>>, rv: KitReviewer, forms: { path: string; text: string }[]) {
  const dir = await host.own.path(ws);
  await host.own.remove(ws, 'fastlane').catch(() => false);
  await host.own.remove(ws, 'fastlane.zip').catch(() => false);
  const files = new Set((await host.own.list(ws, '')).map((f) => f.path));
  const written: string[] = [];
  const missing: string[] = [];
  const text = async (path: string, value: string | undefined, what: string) => {
    if (!value?.trim()) return void missing.push(what);
    await host.own.write(ws, `fastlane/${path}`, Buffer.from(`${value.trim()}\n`, 'utf8'));
    written.push(path);
  };
  const copy = async (src: string, dst: string) => {
    if (!files.has(src)) return false;
    const to = `${dir.relative}/fastlane/${dst}`;
    await host.processes.run({ workspace: ws, command: ['mkdir', '-p', to.slice(0, to.lastIndexOf('/'))] });
    const out = await host.processes.run({ workspace: ws, command: ['cp', `${dir.relative}/${src}`, to] });
    if (out.code === 0) written.push(dst);
    return out.code === 0;
  };
  const frames = parseFrames(r.frames);
  const account = !!r.signIn && r.signIn !== 'none';

  if (r.platforms.includes('ios')) {
    const m = `metadata/${LOCALE}`;
    for (const [k, f] of APPLE_TEXT) if (words[k] || (k !== 'asc-promo' && !(k === 'asc-whats-new' && isFirst(r)))) await text(`${m}/${f}.txt`, words[k], `App Store ${f.replace(/_/g, ' ')}`);
    await text(`${m}/privacy_url.txt`, r.privacyUrl, 'privacy policy URL');
    await text(`${m}/support_url.txt`, r.supportUrl, 'support URL');
    if (r.marketingUrl) await text(`${m}/marketing_url.txt`, r.marketingUrl, 'marketing URL');
    const c = rv.contact;
    await text('metadata/review_information/first_name.txt', c.reviewFirstName, 'review contact');
    await text('metadata/review_information/last_name.txt', c.reviewLastName, 'review contact');
    await text('metadata/review_information/phone_number.txt', c.reviewPhone, 'review contact');
    await text('metadata/review_information/email_address.txt', c.reviewEmail, 'review contact');
    // the notes say where the sign-in goes; the sign-in itself goes in its own files
    if (words['asc-review-notes']) await text('metadata/review_information/notes.txt', words['asc-review-notes'].split(DEMO).join('the demo account'), 'review notes');
    if (account && rv.signIn) {
      const at = `${dir.relative}/fastlane/metadata/review_information`;
      await host.processes.run({ workspace: ws, command: ['mkdir', '-p', at] });
      for (const [file, secret] of [['demo_user.txt', rv.signIn.user], ['demo_password.txt', rv.signIn.password]] as const) {
        const out = await host.processes.run({ workspace: ws, cwd: at, command: ['tee', file], stdin: `{{secret:${secret}}}\n` });
        if (out.code !== 0) throw new Error(`could not write ${file}`);
        written.push(`metadata/review_information/${file}`);
      }
    }
    // deliver tells the display from the pixel size; the name only orders them
    for (const t of r.targets.filter((x) => x.startsWith('apple-'))) for (const [i, f] of frames.entries()) await copy(`renders/${t}/${f.id}.png`, `screenshots/${LOCALE}/${String(i + 1).padStart(2, '0')}_${t}_${f.id}.png`);
    for (const f of forms) {
      if (f.path === 'App Store/app_rating_config.json') await text('app_rating_config.json', f.text, 'age rating');
      if (f.path === 'App Store/app_privacy_details.json') await text('app_privacy_details.json', f.text, 'privacy answers');
    }
  }
  if (r.platforms.includes('android')) {
    const m = `metadata/android/${LOCALE}`;
    for (const [k, f] of PLAY_TEXT) await text(`${m}/${f}.txt`, words[k], `Play ${f.replace(/_/g, ' ')}`);
    if (words['play-notes']) await text(`${m}/changelogs/default.txt`, words['play-notes'], 'release notes');
    if (!(await copy('images/play-icon.png', `${m}/images/icon.png`))) missing.push('Play icon');
    if (!(await copy('images/play-feature.png', `${m}/images/featureGraphic.png`))) missing.push('feature graphic');
    for (const t of r.targets.filter((x) => PLAY_SHOTS[x])) for (const [i, f] of frames.entries()) await copy(`renders/${t}/${f.id}.png`, `${m}/images/${PLAY_SHOTS[t]}/${String(i + 1).padStart(2, '0')}_${LOCALE}.png`);
  }
  const readme = [
    `fastlane metadata for ${r.appName || 'the app'} ${r.version}, from Release's approved content.`,
    '',
    'Copy the metadata and screenshots folders into your project’s fastlane folder, then run your own lanes:',
    r.platforms.includes('ios') ? '  fastlane deliver --skip_binary_upload (App Store; check with --verify_only first if your version has it)' : '',
    r.platforms.includes('ios') && written.includes('app_rating_config.json') ? '  deliver --app_rating_config_path app_rating_config.json' : '',
    r.platforms.includes('ios') && written.includes('app_privacy_details.json') ? '  fastlane run upload_app_privacy_details_to_app_store json_path:app_privacy_details.json (needs an Apple ID sign-in, not an API key)' : '',
    r.platforms.includes('android') ? '  fastlane supply --skip_upload_apk --skip_upload_aab (Google Play; screenshots there replace the listing’s)' : '',
    '',
    account && rv.signIn ? 'metadata/review_information holds the demo user name and password as plain text: remove it when you have submitted.' : account ? 'The demo sign-in is not in here: add demo_user.txt and demo_password.txt yourself, or export with the sign-in from Release › Kit.' : '',
    missing.length ? `Not in here yet: ${[...new Set(missing)].join(', ')}.` : '',
    'Release holds no store keys and uploads nothing.',
    '',
  ].filter((l, i, a) => l !== '' || a[i - 1] !== '');
  await host.own.write(ws, 'fastlane/README.txt', Buffer.from(readme.join('\n'), 'utf8'));
  const zip = await host.processes.run({ workspace: ws, cwd: dir.relative, command: ['zip', '-r', '-X', '-q', 'fastlane.zip', 'fastlane'] });
  if (zip.code !== 0) throw new Error(`zip stopped (exit ${zip.code})`);
  return { path: 'fastlane.zip', folder: `${dir.path}/fastlane`, files: written.length, missing: [...new Set(missing)], signIn: !!(account && rv.signIn) };
}
