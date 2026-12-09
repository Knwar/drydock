// Release (docs/release-plan.md): a workspace's store listing, screenshots and launch images. The words are
// written from the Brief by one model, edited by a second, checked against the store's rules (a fix pass when
// they fail) and wait for the user's approval, which agents can't give. Screens are copied in, a storyline is
// written from the Brief, Chrome (a fake here) renders each image from a page that loads nothing, and the kit
// puts it all in a zip. Everything lives in the workspace's folder. Against the fake agent.
import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Entity } from '@drydock/sdk';
import { Sandbox, until, type Proc } from './helpers.js';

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

/** A small opaque PNG of w × h. */
function png(w: number, h: number): Buffer {
  const out = join(box.dir, `tmp-${w}x${h}.png`);
  execFileSync(process.execPath, [join(import.meta.dirname, 'fixtures', 'fake-chrome.mjs'), `--window-size=${w},${h - 20}`, `--screenshot=${out}`, `file://${join(import.meta.dirname, 'fixtures', 'fake-chrome.mjs')}`]);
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
    assert.ok(t.steps[0].done, 'the store details are whole');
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
