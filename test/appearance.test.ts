// How Drydock looks (docs/themes.md): built-in themes and theme packages to pick
// from, the user's choices kept in the library, and what a client shows for them.
import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { BUILTIN_THEMES, luminance, resolveAppearance, type Appearance } from '@drydock/sdk';
import { Sandbox, type Proc } from './helpers.js';

const box = new Sandbox();
let d: Proc;
const DEFAULT: Appearance = { theme: 'drydock', mode: 'system', accent: null, font: 'theme', corners: 'theme' };

describe('appearance', () => {
  before(async () => {
    d = await box.start();
  });
  after(async () => {
    await d?.kill();
    box.cleanup();
  });

  it('starts on the default look, with the built-in themes to pick from', async () => {
    const r = await d.client.call('appearance.get', {});
    assert.deepEqual(r.appearance, DEFAULT);
    assert.deepEqual(r.themes.map((t) => t.id), ['drydock', 'midnight', 'terminal', 'ansi', 'paper', 'contrast']);
    for (const t of r.themes) assert.ok(t.tokens && t.swatch.length >= 4 && t.description, t.id);
  });

  it('keeps the choices in the library, a change at a time, and refuses a theme that is not there', async () => {
    await d.client.call('appearance.set', { theme: 'terminal' });
    const r = await d.client.call('appearance.set', { accent: '#f97316', corners: 'rounded' });
    assert.deepEqual(r.appearance, { ...DEFAULT, theme: 'terminal', accent: '#f97316', corners: 'rounded' });
    assert.deepEqual((await d.client.call('appearance.get', {})).appearance, r.appearance);
    await assert.rejects(d.client.call('appearance.set', { theme: 'nope' }), /there is no theme nope/);
    await assert.rejects(d.client.call('appearance.set', { accent: 'red; }' }), /accent/);
    await d.client.call('appearance.set', { theme: 'drydock', accent: null, corners: 'theme' });
  });

  it('a theme package is one more to pick, and themes.use and appearance agree', async () => {
    await d.client.call('packages.install', { source: join(import.meta.dirname, '..', 'test-packages', 'sepia') });
    await d.client.call('packages.enable', { name: 'sepia' });
    const sepia = (await d.client.call('appearance.get', {})).themes.find((t) => t.id === 'sepia')!;
    assert.deepEqual([sepia.source, sepia.schemes, sepia.tokens?.light.bg], ['package', ['dark', 'light'], '#f4ecd8']);
    await d.client.call('appearance.set', { theme: 'sepia' });
    assert.equal((await d.client.call('themes.list')).active, 'sepia');
    await d.client.call('themes.use', { package: null });
    assert.equal((await d.client.call('appearance.get', {})).appearance.theme, 'drydock');
  });

  it('what a device shows: a dark-only theme stays dark, an accent brings readable ink, square corners set no radius', () => {
    const term = resolveAppearance({ ...DEFAULT, theme: 'terminal', mode: 'light' }, BUILTIN_THEMES, false);
    assert.deepEqual([term.scheme, term.corners, term.tokens.radius, term.tokens.bg], ['dark', 'square', '0px', '#000000']);
    assert.match(term.tokens.font, /monospace/);
    const light = resolveAppearance({ ...DEFAULT, mode: 'system', accent: '#f59e0b' }, BUILTIN_THEMES, false);
    assert.deepEqual([light.scheme, light.tokens.accent, light.tokens['accent-ink'], light.tokens['switch-on']], ['light', '#f59e0b', '#0a0a0a', '#f59e0b']);
    assert.equal(resolveAppearance({ ...DEFAULT, accent: '#3b82f6' }, BUILTIN_THEMES, true).tokens['accent-ink'], '#ffffff');
    assert.equal(resolveAppearance({ ...DEFAULT, theme: 'terminal', corners: 'rounded' }, BUILTIN_THEMES, true).tokens.radius, '8px');
    // every built-in theme's text is readable on its background (WCAG AA, 4.5:1)
    for (const t of BUILTIN_THEMES.filter((x) => x.id !== 'drydock')) for (const s of t.schemes) {
      const k = { ...t.tokens!.all, ...t.tokens![s] };
      for (const fg of ['text', 'muted']) {
        const [a, b] = [luminance(k[fg]), luminance(k.bg)];
        assert.ok((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 4.5, `${t.id} ${s} ${fg}`);
      }
    }
  });
});
