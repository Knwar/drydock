// Rendering: each image is one HTML page (fonts shipped with the package, screens as data URLs: nothing is
// fetched), written to the package's folder in the workspace; Google Chrome, headless, run through `processes`
// (the command guard checks it), writes the PNG beside it; the package reads it back, crops it to the exact size,
// flattens it (the stores refuse transparency) and checks it against the store's rules. On Play's images a script
// in the page measures how much of it the text covers and logs it, which Chrome prints with its own log.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { frameHtml, type TemplateId } from './ported/frames.js';
import { cropTopLeft, decodePng, encodePng, flattenPng, imageInfo, pngInfo } from './ported/png.js';
import { screenshotTextProblems, type CopyCheck } from './ported/limits.js';
import { plainness } from './ported/story.js';
import { shotTarget, validateShot, type ShotTarget } from './ported/sizes.js';
import { STORY_DESIGNS, storyFrameHtml, type StoryDesign } from './ported/story-designs.js';
import { INTRO_ID, PH_MAX_BYTES, parseFrames, parseIntro, type ReleaseProps } from './release.js';

const FONTS = join(import.meta.dirname, '..', 'fonts');
export const CHROME_MAC = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const chromePath = () => process.env.DRYDOCK_CHROME || CHROME_MAC;

export class RenderError extends Error {}

/** @font-face rules for a design's fonts, the files inlined. */
export function fontCss(design: string): string {
  const d = STORY_DESIGNS.find((x) => x.id === design) ?? STORY_DESIGNS[0];
  const families = d.fonts.map((f) => f.split(':')[0].replace(/\+/g, ' '));
  let faces: { family: string; style: string; weight: number; file: string; unicodeRange: string }[] = [];
  try {
    faces = JSON.parse(readFileSync(join(FONTS, 'fonts.json'), 'utf8'));
  } catch {
    return '';
  }
  return faces
    .filter((f) => families.includes(f.family))
    .map((f) => `@font-face{font-family:'${f.family}';font-style:${f.style};font-weight:${f.weight};font-display:block;src:url(data:font/woff2;base64,${readFileSync(join(FONTS, f.file)).toString('base64')}) format('woff2');unicode-range:${f.unicodeRange}}`)
    .join('');
}

const dataUrl = (buf: Buffer) => `data:image/${imageInfo(buf).format === 'jpeg' ? 'jpeg' : 'png'};base64,${buf.toString('base64')}`;

/** Near white, near black, or a dark grey: what Google asks feature graphics not to use as their background. */
export function dullBackground(hex: string): boolean {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return false;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  const grey = Math.max(r, g, b) - Math.min(r, g, b) < 10;
  const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return Math.min(r, g, b) >= 243 || Math.max(r, g, b) <= 12 || (grey && lum < 0.12);
}

/** Black or white, whichever reads on `hex`. */
function inkOn(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return '#ffffff';
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? '#111111' : '#ffffff';
}

export interface RenderHost {
  own: {
    write(ws: string, path: string, data: Uint8Array | string): Promise<unknown>;
    read(ws: string, path: string): Promise<Uint8Array>;
    list(ws: string, prefix?: string): Promise<{ path: string; size?: number }[]>;
    remove(ws: string, path: string): Promise<boolean>;
    path(ws: string): Promise<{ path: string; relative: string }>;
  };
  processes: { run(input: { workspace?: string; command: string[]; cwd?: string; stdin?: string }): Promise<{ code: number | null; lines: { text: string }[] }> };
}

/** Above this share of one colour a screen looks blank (a starting point: measure real screens before trusting it). */
export const PLAIN_WARN = 0.92;

/** How much of a screen is one colour (0 to 1), or null for a JPEG or one too big to measure quickly. */
export function plainOf(buf: Buffer): number | null {
  try {
    const i = imageInfo(buf);
    if (i.format !== 'png' || i.width * i.height > 12_000_000) return null;
    return plainness(decodePng(buf));
  } catch {
    return null;
  }
}

export const blankWarning = (plain: number) => `Looks blank or nearly empty (${Math.round(plain * 100)}% one colour). The stores want the app in use, with content.`;

/** Play asks for text on 20% or less of a screenshot it recommends (support.google.com/googleplay/android-developer/answer/9866151). */
export const TEXT_SHARE_MAX = 0.2;
const TEXT = '.h,.s,.tags span,.name,.sticky';
// The text's own lines, not their boxes: the reading of Play's "taglines" rule most favourable to the developer.
const MEASURE = `<script>document.fonts.ready.then(()=>{let a=0;const r=document.createRange();for(const e of document.querySelectorAll('${TEXT}')){r.selectNodeContents(e);for(const b of r.getClientRects())a+=b.width*b.height;}console.log('drydock-text-share='+(a/(innerWidth*innerHeight)).toFixed(3));});</script>`;

/** The page with the text-measuring script at its end. */
export const measured = (html: string) => html.replace(/<\/body>/i, `${MEASURE}</body>`);

/** An opaque 32-bit PNG: flattened onto white, then every pixel's alpha 255. */
function opaqueRgba(png: Buffer): Buffer {
  const img = decodePng(flattenPng(png));
  const out = new Uint8Array(img.width * img.height * 4);
  for (let i = 0, j = 0; i < img.width * img.height; i++, j += img.channels) out.set([img.data[j], img.data[j + 1], img.data[j + 2], 255], i * 4);
  return encodePng(out, img.width, img.height, 4);
}

/** Render one HTML page to a PNG of exactly w × h at `rel` in the package's folder; the page is removed after. */
export async function shoot(host: RenderHost, ws: string, html: string, rel: string, w: number, h: number, opts: { rgba?: boolean } = {}): Promise<{ png: Buffer; textShare: number | null }> {
  const chrome = chromePath();
  if (!existsSync(chrome)) throw new RenderError(`Google Chrome isn't installed (looked for ${chrome}). Install it from google.com/chrome, then render again.`);
  const dir = await host.own.path(ws);
  const page = rel.replace(/\.png$/, '.html');
  await host.own.write(ws, page, Buffer.from(html, 'utf8'));
  try {
    const r = await host.processes.run({
      workspace: ws,
      cwd: dir.relative,
      command: [
        chrome,
        '--headless=new',
        '--disable-gpu',
        '--hide-scrollbars',
        '--no-first-run',
        '--no-default-browser-check',
        '--mute-audio',
        '--disable-extensions',
        '--disable-background-networking',
        `--user-data-dir=${join(dir.path, '.chrome-profile')}`,
        '--force-device-scale-factor=1',
        `--window-size=${w},${h}`,
        '--virtual-time-budget=5000',
        // the page's console, where the text share is logged
        '--enable-logging=stderr',
        '--v=0',
        `--screenshot=${join(dir.path, rel)}`,
        `file://${join(dir.path, page)}`,
      ],
    });
    if (r.code !== 0) throw new RenderError(`Chrome stopped (exit ${r.code}): ${r.lines.slice(-3).map((l) => l.text).join(' ').slice(0, 300)}`);
    let png: Buffer = Buffer.from(await host.own.read(ws, rel));
    const info = pngInfo(png);
    if (info.width < w || info.height < h) throw new RenderError(`Chrome made ${info.width}×${info.height}, smaller than ${w}×${h}`);
    if (info.width !== w || info.height !== h) {
      const img = cropTopLeft(decodePng(png), w, h);
      png = encodePng(img.data, w, h, img.channels);
    }
    png = opts.rgba ? opaqueRgba(png) : flattenPng(png);
    await host.own.write(ws, rel, png);
    const share = r.lines.map((l) => /drydock-text-share=([\d.]+)/.exec(l.text)?.[1]).find(Boolean);
    return { png, textShare: share ? Number(share) : null };
  } finally {
    await host.own.remove(ws, page).catch(() => false);
  }
}

export interface Job {
  rel: string;
  label: string;
  run: () => Promise<CopyCheck>;
}

const textShareWarning = (share: number | null) => (share !== null && share > TEXT_SHARE_MAX ? [`Text covers about ${Math.round(share * 100)}% of this image. Play asks for 20% or less on screenshots it recommends: shorten the headline or drop the subline.`] : []);

/** The screenshots of a storyline, one job a frame and size. */
export async function screenshotJobs(host: RenderHost, ws: string, r: ReleaseProps, iconPng: Buffer | null): Promise<Job[]> {
  const frames = parseFrames(r.frames);
  if (!frames.length) throw new RenderError('there is no storyline yet: write one first');
  const missing = frames.filter((f) => !f.file).map((f) => f.id);
  if (missing.length) throw new RenderError(`pick a screen for ${missing.length === 1 ? 'frame' : 'frames'} ${missing.join(', ')}`);
  const css = fontCss(r.design);
  const shots = new Map<string, { url: string; aspect: number; plain: number | null }>();
  for (const f of frames) {
    if (shots.has(f.file!)) continue;
    const buf = Buffer.from(await host.own.read(ws, f.file!));
    const i = imageInfo(buf);
    shots.set(f.file!, { url: dataUrl(buf), aspect: i.width / i.height, plain: plainOf(buf) });
  }
  const icon = iconPng ? dataUrl(iconPng) : undefined;
  const jobs: Job[] = [];
  const intro = parseIntro(r.intro);
  const first = intro?.on ? 1 : 0;
  for (const tid of r.targets) {
    const t = shotTarget(tid);
    if (!t) continue;
    if (intro?.on) {
      const rel = `renders/${tid}/${INTRO_ID}.png`;
      const shot0 = shots.get(frames[0].file!)!;
      jobs.push({
        rel,
        label: `${t.label}: intro`,
        run: async () => {
          const play = t.store === 'play';
          const html = storyFrameHtml({
            design: (r.design || 'edit') as StoryDesign,
            width: t.width,
            height: t.height,
            store: play ? 'play' : 'apple',
            tablet: /ipad|tablet/.test(tid),
            kind: 'intro',
            index: 0,
            storyIndex: 0,
            storyCount: frames.length,
            headline: intro.headline,
            screenshot: shot0.url,
            aspect: shot0.aspect,
            callout: null,
            appName: r.appName || '',
            icon,
            brand: r.brand,
            fontCss: css,
            intro: { tags: intro.tags, screens: frames.slice(0, 3).map((f) => shots.get(f.file!)!.url) },
          });
          const { png, textShare } = await shoot(host, ws, play ? measured(html) : html, rel, t.width, t.height);
          const words = screenshotTextProblems(`${intro.headline} ${intro.tags.join(' ')}`.replace(/\*/g, ''), play ? 'play' : 'apple');
          return { problems: [...validateShot(png, t), ...words.problems], warnings: [...words.warnings, ...(play ? textShareWarning(textShare) : [])] };
        },
      });
    }
    frames.forEach((f, i) => {
      const shot = shots.get(f.file!)!;
      const rel = `renders/${tid}/${f.id}.png`;
      jobs.push({
        rel,
        label: `${t.label}: ${f.id}`,
        run: async () => {
          const play = t.store === 'play';
          const html = storyFrameHtml({
            design: (r.design || 'edit') as StoryDesign,
            width: t.width,
            height: t.height,
            store: t.store === 'play' ? 'play' : 'apple',
            tablet: /ipad|tablet/.test(tid),
            kind: 'story',
            index: i + first,
            storyIndex: i,
            storyCount: frames.length,
            headline: f.headline,
            sub: f.sub,
            note: f.note,
            screenshot: shot.url,
            aspect: shot.aspect,
            callout: f.callout ?? null,
            appName: r.appName || '',
            icon,
            brand: r.brand,
            fontCss: css,
          });
          const { png, textShare } = await shoot(host, ws, play ? measured(html) : html, rel, t.width, t.height);
          const words = screenshotTextProblems(`${f.headline} ${f.sub ?? ''}`.replace(/\*/g, ''), play ? 'play' : 'apple');
          return {
            problems: [...validateShot(png, t), ...words.problems],
            warnings: [...words.warnings, ...(shot.plain !== null && shot.plain >= PLAIN_WARN ? [`Frame ${f.id} shows a screen that looks blank`] : []), ...(play ? textShareWarning(textShare) : [])],
          };
        },
      });
    });
  }
  return jobs;
}

const ICON: ShotTarget = { id: 'icon', store: 'apple', label: 'App icon', width: 1024, height: 1024, noAlpha: true, minCount: 1, maxCount: 1, maxBytes: 8 * 1024 * 1024 };

/** The app icon's checks (it is used as given: the stores want 1024 × 1024 without transparency). */
export function iconProblems(png: Buffer): string[] {
  return validateShot(png, ICON);
}

/** The images besides screenshots: the Play icon (from the app icon), the feature graphic, the social card, the blog header. */
export function imageJobs(host: RenderHost, ws: string, r: ReleaseProps, targets: string[], words: { headline: string; sub?: string }, iconPng: Buffer | null, screen: Buffer | null = null): Job[] {
  const bg = /^#[0-9a-f]{6}$/i.test(r.brand ?? '') ? r.brand! : '#1f2a44';
  const fg = inkOn(bg);
  const icon = iconPng ? dataUrl(iconPng) : undefined;
  const jobs: Job[] = [];
  for (const tid of targets) {
    const t = shotTarget(tid);
    if (!t) continue;
    const rel = `images/${tid}.png`;
    if (tid === 'play-icon') {
      if (!icon) continue;
      // a 32-bit PNG, as Google asks; opaque, as the app icon it comes from is
      jobs.push({ rel, label: t.label, run: async () => ({ problems: validateShot((await shoot(host, ws, `<!doctype html><html><head><style>html,body{margin:0;width:512px;height:512px;overflow:hidden}img{display:block;width:512px;height:512px}</style></head><body><img src="${icon}" alt=""></body></html>`, rel, 512, 512, { rgba: true })).png, t), warnings: [] }) });
      continue;
    }
    const heavy = (png: Buffer) => (png.length > PH_MAX_BYTES ? [`${(png.length / 1024 / 1024).toFixed(1)} MB: Product Hunt takes up to 3 MB`] : []);
    if (tid === 'ph-thumb') {
      if (!icon) continue;
      jobs.push({ rel, label: t.label, run: async () => {
        const { png } = await shoot(host, ws, `<!doctype html><html><head><style>html,body{margin:0;width:240px;height:240px;overflow:hidden}img{display:block;width:240px;height:240px}</style></head><body><img src="${icon}" alt=""></body></html>`, rel, 240, 240);
        return { problems: [...validateShot(png, t), ...heavy(png)], warnings: [] };
      } });
      continue;
    }
    if (tid === 'ph-gallery') {
      if (!screen) continue;
      const shot = dataUrl(screen);
      jobs.push({ rel, label: t.label, run: async () => {
        const html = frameHtml({ template: 'ph-gallery', width: t.width, height: t.height, headline: words.headline, sub: words.sub, screenshot: shot, bg, fg, accent: fg, device: r.platforms.includes('ios') || !r.platforms.includes('android') ? 'iphone' : 'android', appName: r.appName || '', icon });
        const { png } = await shoot(host, ws, html, rel, t.width, t.height);
        return { problems: [...validateShot(png, t), ...heavy(png)], warnings: [] };
      } });
      continue;
    }
    const template: TemplateId = tid === 'play-feature' ? 'feature-graphic' : 'og';
    jobs.push({
      rel,
      label: t.label,
      run: async () => {
        const html = frameHtml({ template, width: t.width, height: t.height, headline: words.headline, sub: words.sub, screenshot: '', bg, fg, accent: fg, device: 'none', appName: r.appName || '', icon });
        const { png } = await shoot(host, ws, html, rel, t.width, t.height);
        const text = t.store === 'play' ? screenshotTextProblems(`${words.headline} ${words.sub ?? ''}`, 'play') : { problems: [], warnings: [] };
        return { problems: [...validateShot(png, t), ...text.problems], warnings: [...text.warnings, ...(tid === 'play-feature' && dullBackground(bg) ? ['Google asks feature graphics to avoid pure white, black or dark grey backgrounds: pick a brand colour in Store details'] : [])] };
      },
    });
  }
  return jobs;
}
