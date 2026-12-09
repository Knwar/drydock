// Release (docs/release-plan.md): a workspace's store listing, screenshots and launch images. The words are
// written from the Brief by one model, edited by a second, checked against the store's rules (a fix pass when
// they fail) and wait for the user's approval, which agents can't give. Screens are copied in, a storyline is
// written from the Brief, Chrome (a fake here) renders each image from a page that loads nothing, and the kit
// puts it all in a zip. Everything lives in the workspace's folder. Against the fake agent.
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { createClient } from '@drydock/sdk';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Entity } from '@drydock/sdk';
import { Sandbox, TOKEN, until, type Proc } from './helpers.js';
// pure code ported as it was, read directly
import { decodePng, encodePng } from '../packages/release/src/ported/png.js';
import { shotTarget, validateShot } from '../packages/release/src/ported/sizes.js';
import { dullBackground } from '../packages/release/src/render.js';

const box = new Sandbox();
const TSX = createRequire(import.meta.url).resolve('tsx');
let d: Proc;
let ws: string;
let folder: string;

const tool = async (name: string, args: Record<string, unknown> = {}) => (await d.client.call('tools.call', { tool: `release.${name}`, args: { workspace: ws, ...args } })).result as any;
const words = async () => (await d.client.call('entities.query', { collection: 'release_copy', where: { workspace: ws }, limit: 50 })) as Entity[];
const idle = () => until(async () => ((await d.client.call('entities.list', { collection: 'sessions', limit: 500 })).every((s) => ['closed', 'failed', 'ready'].includes(String(s.props.status))) ? true : null), 30_000, 'agents idle');
const own = (...p: string[]) => join(folder, '.drydock', 'files', 'release', ...p);
const size = (file: string) => {
  const b = readFileSync(file);
  return [b.readUInt32BE(16), b.readUInt32BE(20), b[25]];
};

/** A small PNG of w × h: one flat colour, or (noise) pixels that vary, so it doesn't look blank. */
function png(w: number, h: number, pattern: 'flat' | 'noise' = 'flat'): Buffer {
  const out = join(box.dir, `tmp-${w}x${h}-${pattern}.png`);
  execFileSync(process.execPath, [join(import.meta.dirname, 'fixtures', 'fake-chrome.mjs'), `--window-size=${w},${h - 20}`, `--pattern=${pattern}`, `--screenshot=${out}`, `file://${join(import.meta.dirname, 'fixtures', 'fake-chrome.mjs')}`]);
  return readFileSync(out);
}

before(async () => {
  const bin = join(box.dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.314 (Claude Code)";; auth) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}';; esac\n`, { mode: 0o755 });
  const chrome = join(bin, 'chrome');
  writeFileSync(chrome, `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dirname, 'fixtures', 'fake-chrome.mjs')}" "$@"\n`, { mode: 0o755 });
  Object.assign(box.env, { DRYDOCK_CHROME: chrome, DRYDOCK_WAKE_MS: '300', DRYDOCK_ACP_AGENT: JSON.stringify({ command: process.execPath, args: ['--import', TSX, join(import.meta.dirname, 'fixtures', 'fake-agent.ts')] }) });
  d = await box.start();
  await d.client.call('providers.scan');
});
after(async () => {
  await d?.kill();
  box.cleanup();
});

describe('Release', () => {
  it('comes with Drydock, off, and asks to keep its own files in each project’s folder', async () => {
    const installed = await d.client.call('packages.install', { source: 'bundled:release' });
    assert.equal(installed!.enabled, false, 'it starts off');
    assert.equal(installed!.needsApproval, true);
    assert.equal((installed as any).manifest?.capabilities?.files ?? true, true);
    await d.client.call('packages.enable', { name: 'release' });
    folder = join(box.dir, 'tripsy');
    const w = await d.client.call('workspaces.create', { name: 'Tripsy', description: 'Group trip planner', folder: { mode: 'new', path: folder } });
    ws = w.id;
    await idle();
  });

  it('only a package with the files capability has a folder of its own, and only by plain paths', async () => {
    await assert.rejects(d.client.call('packageFiles.list', { workspace: ws, prefix: '' }), /files capability|not allowed|package/i, 'the user’s own client is not a package');
  });

  it('starts a release for the platforms picked, and refuses store details that are wrong', async () => {
    const s = await tool('start', { platforms: ['ios', 'android'], version: '1.0' });
    assert.equal(s.release.appName, 'Tripsy');
    assert.deepEqual(s.release.targets, ['apple-iphone-69', 'play-phone']);
    assert.deepEqual(s.steps.map((x: any) => x.id), ['details', 'words', 'screens', 'screenshots', 'images', 'kit']);
    assert.equal(s.next.step, 'details');
    assert.ok(existsSync(join(folder, '.drydock', 'collections', 'releases', `${ws}.json`)), 'kept in the workspace’s folder');
    await assert.rejects(tool('details', { supportUrl: 'http://tripsy.example' }), /https/);
    await assert.rejects(tool('details', { appName: 'x'.repeat(31) }), /30 characters/);
    const t = await tool('details', { bundleId: 'com.tripsy.app', playPackage: 'com.tripsy.app', appleCategory: 'Travel', playCategory: 'Travel & Local', supportUrl: 'https://tripsy.example/help', privacyUrl: 'https://tripsy.example/privacy', contactEmail: 'help@tripsy.example', brand: '#1f6feb' });
    assert.deepEqual(t.missing, ['Whether the app needs sign-in', 'Review contact', 'Play account type'], 'the reviewers’ facts are store details too');
    const u = await tool('details', { signIn: 'none', playAccount: 'organisation', reviewFirstName: 'Ana', reviewLastName: 'Lima', reviewPhone: '+44 20 7946 0000', reviewEmail: 'demo@tripsy.example' });
    assert.ok(u.steps[0].done, 'the store details are whole');
    const web = await d.client.call('workspaces.create', { name: 'Site', folder: { mode: 'new', path: join(box.dir, 'site') } });
    const ws2 = await d.client.call('tools.call', { tool: 'release.start', args: { workspace: web.id, platforms: ['web'] } });
    assert.deepEqual((ws2.result as any).steps.map((x: any) => x.id), ['details', 'words', 'images', 'kit'], 'a web project gets no store steps');
    await idle();
  });

  it('writes each field from the Brief: three options, edited, checked, fixed once; the user approves', async () => {
    await assert.rejects(tool('draft', { kinds: ['tagline'] }), /Brief is empty/);
    await d.client.call('workspaces.setBrief', { id: ws, text: '# Brief\n\n## Goal\nPlan group trips with friends, offline.\n' });
    await assert.rejects(tool('draft', { kinds: ['nope'] }), /not a field/);
    const q = await tool('draft', { kinds: ['tagline', 'asc-subtitle'] });
    assert.deepEqual(q.queued, ['tagline', 'asc-subtitle']);
    const ready = await until(async () => {
      const w = await words();
      return w.length === 2 && w.every((x) => x.props.status === 'ready') ? w : null;
    }, 40_000, 'the words written');
    const sub = ready.find((x) => x.props.kind === 'asc-subtitle')!.props as any;
    assert.equal(sub.options.length, 3);
    assert.ok(sub.options.every((o: string) => [...o].length <= 30), 'the fix pass shortened the one too long');
    assert.ok(JSON.parse(sub.optionChecks).every((c: any) => c.problems.length === 0));
    assert.equal(sub.editorNote, 'Shortened the third.');
    await assert.rejects(tool('approve', { kind: 'asc-subtitle', text: 'Plan every group trip with friends who are offline' }), /Too long/);
    const a = await tool('approve', { kind: 'asc-subtitle', text: sub.options[0] });
    assert.equal(a.approved, 'Plan trips with friends');
    await tool('approve', { kind: 'tagline', text: 'Plan trips with friends' });
    const s = await tool('state');
    assert.equal(s.words.find((w: any) => w.kind === 'asc-subtitle').status, 'approved');
    assert.equal(s.kit.find((k: any) => k.store === 'apple').fields.find((f: any) => f.label === 'Subtitle').value, 'Plan trips with friends');
    await idle();
  });

  it('copies the app’s screens in, and writes a storyline on them', async () => {
    mkdirSync(join(folder, 'shots'), { recursive: true });
    writeFileSync(join(folder, 'shots', 'home.png'), png(1290, 2796));
    writeFileSync(join(folder, 'shots', 'notes.txt'), 'not an image');
    const r = await tool('screens', { paths: ['shots/home.png', 'shots/notes.txt', '../outside.png'] });
    assert.deepEqual(r.added, ['screens/home.png']);
    assert.equal(r.problems.length, 2);
    assert.ok(existsSync(own('screens', 'home.png')));
    await tool('storyline');
    const s = await until(async () => {
      const x = await tool('state');
      return x.release.storyStatus === 'ready' ? x : x.release.storyStatus === 'failed' ? assert.fail(x.release.storyError) : null;
    }, 40_000, 'the storyline');
    assert.equal(s.release.storyTitle, 'Lisbon weekend (edited)');
    assert.equal(s.release.frames.length, 5);
    assert.ok(s.release.frames.every((f: any) => f.file === 'screens/home.png'), 'each frame shows a screen that was captured');
    assert.deepEqual(s.storyProblems, []);
    await idle();
  });

  it('renders every frame at each size with Chrome, from pages that load nothing, cropped, flattened and checked', async () => {
    await tool('render', { what: 'screenshots' });
    const s = await until(async () => {
      const x = await tool('state');
      return x.release.renderStatus === 'done' ? x : x.release.renderStatus === 'failed' ? assert.fail(x.release.renderError) : null;
    }, 60_000, 'the screenshots');
    assert.equal(s.release.renderTotal, 10, 'five frames, two sizes');
    assert.deepEqual(size(own('renders', 'apple-iphone-69', '01-hook.png')), [1320, 2868, 2], 'the exact size, with no transparency');
    assert.deepEqual(size(own('renders', 'play-phone', '05-trust.png')).slice(0, 2), [1080, 1920]);
    assert.ok(!existsSync(own('renders', 'play-phone', '05-trust.html')), 'the page is removed after');
    assert.deepEqual(Object.entries(s.checks).filter(([, p]: any) => p.length), [], 'every image meets the stores’ rules');
    assert.ok(s.steps.find((x: any) => x.id === 'screenshots').done);
  });

  it('makes the launch images from the icon and the tagline, and puts the kit together in a zip', async () => {
    mkdirSync(own('images'), { recursive: true });
    writeFileSync(own('images', 'icon.png'), png(1024, 1024));
    let s = await tool('state');
    assert.ok(s.checks['images/icon.png'].some((p: string) => /transparen|alpha/i.test(p)), 'an icon with transparency is flagged');
    await tool('render', { what: 'images' });
    s = await until(async () => {
      const x = await tool('state');
      return x.release.renderStatus === 'done' && x.release.renderWhat === 'images' ? x : x.release.renderStatus === 'failed' ? assert.fail(x.release.renderError) : null;
    }, 60_000, 'the images');
    assert.deepEqual(size(own('images', 'play-feature.png')).slice(0, 2), [1024, 500]);
    assert.deepEqual(size(own('images', 'play-icon.png')).slice(0, 2), [512, 512]);
    assert.deepEqual(size(own('images', 'web-og.png')).slice(0, 2), [1200, 630]);
    assert.deepEqual(size(own('images', 'web-blog.png')).slice(0, 2), [1600, 900]);
    const k = await tool('kit');
    assert.match(k.path, /^kit\/tripsy-1-0-kit\.zip$/);
    assert.ok(k.size > 1000 && k.images >= 14, `${k.images} images`);
    const listed = execFileSync('unzip', ['-l', own(k.path)], { encoding: 'utf8' });
    assert.match(listed, /App Store\/App Store subtitle|App Store\/Subtitle\.txt/);
    assert.match(listed, /Google Play\/Play feature graphic 1024x500\/Play feature graphic\.png/);
    assert.match(listed, /App Store\/iPhone 6\.9in 1320x2868\/01\.png/);
    assert.match(listed, /Your site and the launch\/Social card 1200x630/);
    assert.match(readFileSync(own('kit', 'tripsy-1-0-kit', 'README.txt'), 'utf8'), /\[NOT APPROVED YET\]/, 'what is missing says so');
  });
});

describe('Release: the stores’ rules, checked (round 1)', () => {
  const renderDone = (what: string) =>
    until(async () => {
      const x = await tool('state');
      return x.release.renderStatus === 'done' && x.release.renderWhat === what ? x : x.release.renderStatus === 'failed' ? assert.fail(x.release.renderError) : null;
    }, 60_000, `the ${what}`);

  it('Play’s words: no award or ranking words, no capitals for attention unless allowed, testimonials flagged', async () => {
    await tool('details', { platforms: ['ios', 'android'] });
    await assert.rejects(tool('approve', { kind: 'play-title', text: 'Tripsy: Award-Winning Trips' }), /store performance/);
    await assert.rejects(tool('approve', { kind: 'play-short', text: 'PLAN trips with friends' }), /All capitals: "PLAN"/);
    await tool('details', { capsAllow: ['PLAN'] });
    await tool('approve', { kind: 'play-short', text: 'PLAN trips with friends' });
    await tool('approve', { kind: 'play-short', text: 'Plan trips with GPS and AI' });
    await assert.rejects(tool('details', { capsAllow: ['two words'] }), /single words/);
    await tool('details', { appName: 'TRIPSY' });
    await tool('approve', { kind: 'play-title', text: 'TRIPSY' });
    await tool('details', { appName: 'Tripsy' });
    const full = await tool('approve', { kind: 'play-full', text: 'Tripsy keeps a group trip in one shared plan that works offline. "Great for our trips every summer" - a happy user. Add places, vote on them and see the day.' });
    assert.ok(full.warnings.some((w: string) => /testimonial/.test(w)), full.warnings.join('; '));
  });

  it('the App Store’s name and subtitle carry no prices or terms', async () => {
    await assert.rejects(tool('approve', { kind: 'asc-subtitle', text: 'Free trip planner' }), /pricing words/);
    await tool('approve', { kind: 'asc-subtitle', text: 'Ad-free trip planner' });
  });

  it('keyword ideas are written for the user, kept apart from the store', async () => {
    const q = await tool('draft', { kinds: ['keyword-ideas'] });
    assert.deepEqual(q.queued, ['keyword-ideas']);
    const s = await tool('state');
    const w = s.words.find((x: any) => x.kind === 'keyword-ideas');
    assert.ok(w && w.optional, 'shown, optional');
    assert.ok(!s.kit.some((k: any) => k.fields.some((f: any) => f.kind === 'keyword-ideas')), 'not in the kit');
    await until(async () => ((await words()).find((x) => x.props.kind === 'keyword-ideas')?.props.status === 'ready' ? true : null), 40_000, 'the ideas');
    await idle();
  });

  it('a screen that looks blank is pointed out; one with content is not', async () => {
    let s = await tool('state');
    assert.match(s.screenInfo['screens/home.png'].warnings.join(' '), /blank/);
    assert.ok(s.steps.find((x: any) => x.id === 'screens').status.includes('to look at'));
    writeFileSync(join(folder, 'shots', 'trip.png'), png(1290, 2796, 'noise'));
    const r = await tool('screens', { paths: ['shots/trip.png'] });
    assert.deepEqual(r.warnings, {});
    s = await tool('state');
    assert.deepEqual(s.screenInfo['screens/trip.png'].warnings, []);
  });

  it('a storyline of three on Android is warned about, and still renders', async () => {
    const frames = [
      { id: '01-hook', role: 'hook', headline: 'TEXT-HEAVY *plans*', screen: 'The trip', file: 'screens/trip.png' },
      { id: '02-how', role: 'how', headline: 'Everyone *adds ideas*', screen: 'Ideas', file: 'screens/home.png' },
      { id: '03-trust', role: 'trust', headline: 'Plans stay *private*', screen: 'The private trip page', file: 'screens/trip.png' },
    ];
    const f = await tool('frames', { frames });
    assert.deepEqual(f.problems, []);
    assert.match(f.warnings.join(' '), /at least 4/);
    assert.match((await tool('state')).storyWarnings.join(' '), /at least 4/);
  });

  it('renders with what to look at beside what blocks: text over 20% on Play, a blank screen', async () => {
    await tool('render', { what: 'screenshots' });
    const s = await renderDone('screenshots');
    assert.match(s.warnings['renders/play-phone/01-hook.png'].join(' '), /about 27%/);
    assert.ok(!s.warnings['renders/apple-iphone-69/01-hook.png'].some((w: string) => /covers/.test(w)), 'measured on Play only');
    assert.ok(!s.warnings['renders/play-phone/03-trust.png'].some((w: string) => /covers/.test(w)), '12% is fine');
    assert.match(s.warnings['renders/play-phone/02-how.png'].join(' '), /looks blank/);
    assert.deepEqual(Object.entries(s.checks).filter(([p, x]: any) => p.startsWith('renders/') && x.length), [], 'warnings never block');
    assert.ok(s.steps.find((x: any) => x.id === 'screenshots').done);
  });

  it('the Play icon is an opaque 32-bit PNG', async () => {
    await tool('render', { what: 'images' });
    const s = await renderDone('images');
    assert.deepEqual(size(own('images', 'play-icon.png')), [512, 512, 6]);
    const img = decodePng(readFileSync(own('images', 'play-icon.png')));
    assert.equal(img.channels, 4);
    for (let i = 3; i < img.data.length; i += 4) if (img.data[i] !== 255) assert.fail(`pixel ${(i - 3) / 4} is not opaque`);
    assert.deepEqual(s.checks['images/play-icon.png'], []);
  });

  it('Play takes screenshots of any size within its limits, up to 8 MB and without transparency', () => {
    const phone = shotTarget('play-phone')!;
    const flat = (w: number, h: number) => encodePng(new Uint8Array(w * h * 3).fill(90), w, h, 3);
    assert.deepEqual(validateShot(flat(1080, 2400), phone), []);
    assert.match(validateShot(flat(1080, 2500), phone).join(' '), /2\.3 times/);
    const big = new Uint8Array(1800 * 1800 * 3);
    for (let i = 0; i < big.length; i++) big[i] = (Math.random() * 256) | 0;
    assert.match(validateShot(encodePng(big, 1800, 1800, 3), phone).join(' '), /over 8192 KB/);
    assert.match(validateShot(encodePng(new Uint8Array(1080 * 1920 * 4).fill(200), 1080, 1920, 4), phone).join(' '), /alpha/);
    assert.equal(dullBackground('#ffffff'), true);
    assert.equal(dullBackground('#1f6feb'), false);
  });

  it('the kit says when the rules were checked, and what to look at', async () => {
    const k = await tool('kit');
    const readme = readFileSync(join(own('kit', k.name.replace(/\.zip$/, '')), 'README.txt'), 'utf8');
    assert.match(readme, /Store rules last checked 8 Dec 2026/);
    assert.match(readme, /Things to look at:\n- [^\n]*(testimonial|covers about 27%)/);
  });
});

describe('Release: for the stores’ reviewers (round 2)', () => {
  const feed = async () => (await d.client.call('home.feed', { scope: `workspaces/${ws}`, limit: 300 })) as any[];
  /** An agent (the workspace's PM, the fake) calls a Release tool: what it was told back. */
  async function asAgent(tool: string, args: Record<string, unknown>): Promise<string> {
    const before = (await feed()).length;
    await d.client.call('workspaces.send', { id: ws, text: `call-tool: ${tool} ${JSON.stringify({ workspace: ws, ...args })}` });
    const said = await until(async () => (await feed()).slice(before).map((p) => /Called: (.+)/.exec(p.text ?? '')?.[1]).find(Boolean) ?? null, 30_000, `the agent's call of ${tool}`);
    await idle();
    return said;
  }
  const view = () => createClient(d.url, TOKEN, { asPackage: 'release' });

  it('a release with sign-in needs the reviewer’s notes on both stores, and its details say so', async () => {
    const s = await tool('details', { signIn: 'required', hasPurchases: 'subscription', gated: [{ feature: 'Export to PDF', how: 'Trip › Share › PDF' }] });
    const notes = s.words.find((w: any) => w.kind === 'asc-review-notes');
    assert.equal(notes.optional, false);
    assert.equal(notes.needed, 'Needed: the app has sign-in');
    assert.ok(s.words.some((w: any) => w.kind === 'play-app-access' && !w.optional));
    assert.ok(s.missing.includes('Demo sign-in'));
    assert.ok(!s.steps.find((x: any) => x.id === 'words').done);
    await assert.rejects(tool('details', { accessNotes: 'Use the test server; password: swordfish9' }), /Take the password out/);
  });

  it('the demo sign-in is kept as a secret only the user sets; the package sees only that it is there', async () => {
    await assert.rejects(d.client.call('secrets.names', { prefix: `release:${ws}.` }), /secret space|package/i);
    await view().call('secrets.put', { name: `release:${ws}.demo-user`, value: 'demo@tripsy.example' });
    await view().call('secrets.put', { name: `release:${ws}.demo-password`, value: 'hunter22' });
    const s = await tool('state');
    assert.deepEqual([s.reviewer.demo.user, s.reviewer.demo.password], [true, true]);
    assert.ok(!JSON.stringify(s).includes('hunter22'));
    assert.ok(!s.missing.includes('Demo sign-in'));
  });

  it('the reviewer’s notes: written around [DEMO ACCOUNT] from facts with no secret, and checked', async () => {
    await tool('draft', { kinds: ['asc-review-notes', 'play-app-access'] });
    const w = await until(async () => {
      const all = (await words()).filter((x) => ['asc-review-notes', 'play-app-access'].includes(String(x.props.kind)));
      return all.length === 2 && all.every((x) => ['ready', 'failed'].includes(String(x.props.status))) ? all : null;
    }, 40_000, 'the reviewer’s notes');
    for (const x of w) {
      assert.equal(x.props.status, 'ready', String(x.props.error));
      assert.match(String(x.props.editorNote), /leaked: nothing/, 'no password and no contact in any prompt');
      assert.match((x.props.options as string[])[0], /\[DEMO ACCOUNT\]/);
    }
    await idle();
    await assert.rejects(tool('approve', { kind: 'asc-review-notes', text: '1. Open the app.\n2. Everything is on the first screen, and the export is under Share.' }), /keep \[DEMO ACCOUNT\]/);
    await assert.rejects(tool('approve', { kind: 'asc-review-notes', text: '1. Sign in with [DEMO ACCOUNT]\n2. Password: swordfish9' }), /Take the password out/);
    const a = await tool('approve', { kind: 'asc-review-notes', text: '1. Open Tripsy and tap Sign in.\n2. Sign in with [DEMO ACCOUNT].\n3. Open a trip and look around; every screen is reachable from the trip list.\n4. The subscription is under Settings and uses the sandbox.' });
    assert.ok(a.warnings.some((x: string) => /Doesn't say how to reach: Export to PDF/.test(x)), a.warnings.join('; '));
    await tool('approve', { kind: 'asc-review-notes', text: (w.find((x) => x.props.kind === 'asc-review-notes')!.props.options as string[])[0] });
    await tool('approve', { kind: 'play-app-access', text: (w.find((x) => x.props.kind === 'play-app-access')!.props.options as string[])[0] });
    await assert.rejects(tool('approve', { kind: 'tagline', text: 'Plan trips from [CITY]' }), /gap to fill: \[CITY\]/);
    await assert.rejects(tool('approve', { kind: 'play-app-access', text: '1. Sign in with [DEMO ACCOUNT] {{secret:release:x.demo-password}}' }), /secret/);
    await assert.rejects(tool('approve', { kind: 'tagline', text: 'Sign in with [DEMO ACCOUNT] to plan trips' }), /only belongs in the reviewer/);
  });

  it('an agent can say what is behind sign-in, but not who the review contact is', async () => {
    assert.match(await asAgent('release.details', { reviewPhone: '+15550100' }), /only the user/);
    assert.match(await asAgent('release.details', { accessNotes: 'Pick the EU server on the first screen.' }), /"accessNotes":"Pick the EU server on the first screen\."/);
  });

  it('the kit holds the demo sign-in only when the user asks; an agent’s kit leaves [DEMO ACCOUNT]', async () => {
    let k = await tool('kit');
    const file = (store: string, name: string) => readFileSync(join(k.folder, store, name), 'utf8');
    assert.equal(k.signIn, false);
    assert.match(file('App Store', 'Review information.txt'), /User name: \[DEMO ACCOUNT/);
    assert.match(file('App Store', 'Review information.txt'), /Contact phone: \+44 20 7946 0000/);
    assert.match(file('Google Play', 'Sign-in details.txt'), /All or some functionality is restricted/);
    assert.ok(!file('App Store', 'Review information.txt').includes('hunter22'));
    k = await tool('kit', { signIn: true });
    assert.equal(k.signIn, true);
    assert.match(file('App Store', 'Review information.txt'), /User name: demo@tripsy\.example\nPassword: hunter22/);
    assert.match(file('Google Play', 'Sign-in details.txt'), /Password: hunter22/);
    assert.match(execFileSync('unzip', ['-l', own(k.path)], { encoding: 'utf8' }), /Review information\.txt/);
    assert.match(await asAgent('release.kit', { signIn: true }), /only the user puts the demo sign-in/);
    assert.match(await asAgent('release.kit', {}), /"signIn":false/);
    assert.ok(!file('App Store', 'Review information.txt').includes('hunter22'), 'an agent’s rebuild takes it out');
    const zip = execFileSync('unzip', ['-p', own(k.path)], { encoding: 'latin1', maxBuffer: 64 * 1024 * 1024 });
    assert.ok(!zip.includes('hunter22'), 'nor is it in the zip');
  });

  it('the password is nowhere else: no record, no transcript, no log', () => {
    // grep exits 1 when nothing matches; the secrets store keeps it encrypted, so a plain search finds nothing anywhere
    const g = spawnSync('grep', ['-rl', 'hunter22', box.dir], { encoding: 'utf8' });
    assert.ok(g.status === 0 || g.status === 1, g.stderr);
    assert.deepEqual(g.stdout.split('\n').filter(Boolean), [], 'the last kit was an agent’s, without it');
  });
});
