// How Drydock looks, for the whole shell (docs/themes.md): the user's choices
// and the themes, from the daemon, applied to :root as design tokens, with
// data-theme (dark or light) and data-corners. One store, shared by the
// sidebar's light/dark button, the command palette and Settings › Appearance.
// The last look is kept in this browser and put back before the daemon
// answers, so a reload does not flash the default colours.
import { BUILTIN_THEMES, resolveAppearance, type Appearance, type AppearancePatch, type ThemeInfo } from '@drydock/sdk';
import { useSyncExternalStore } from 'react';
import { api, onChange } from './api';

const KEY = 'drydock-look';
const DEFAULT: Appearance = { theme: 'drydock', mode: 'system', accent: null, font: 'theme', corners: 'theme' };

interface State {
  appearance: Appearance;
  themes: ThemeInfo[];
  loaded: boolean;
  error: string | null;
}

let state: State = { appearance: DEFAULT, themes: BUILTIN_THEMES, loaded: false, error: null };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());
const media = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;

/** The tokens as CSS: :root:root outranks the built-in :root rules, so a theme wins without !important. */
const css = (tokens: Record<string, string>) => {
  const decls = Object.entries(tokens).map(([k, v]) => `--${k}: ${v};`);
  return decls.length ? `:root:root { ${decls.join(' ')} }` : '';
};

function paint(scheme: string, corners: string, text: string) {
  const root = document.documentElement;
  root.dataset.theme = scheme;
  root.dataset.corners = corners;
  let el = document.getElementById('theme-tokens') as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement('style');
    el.id = 'theme-tokens';
    document.head.appendChild(el);
  }
  el.textContent = text;
}

function apply() {
  const r = resolveAppearance(state.appearance, state.themes, media?.matches ?? true);
  const text = css(r.tokens);
  paint(r.scheme, r.corners, text);
  try {
    localStorage.setItem(KEY, JSON.stringify({ scheme: r.scheme, corners: r.corners, css: text }));
  } catch {
    /* private mode */
  }
}

// before the first answer: the look this browser showed last
try {
  const last = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { scheme: string; corners: string; css: string } | null;
  if (last) paint(last.scheme, last.corners, last.css);
  else apply();
} catch {
  apply();
}

async function load() {
  try {
    const r = await api.call('appearance.get', {});
    state = { appearance: r.appearance, themes: r.themes, loaded: true, error: null };
  } catch (e) {
    state = { ...state, loaded: true, error: (e as Error).message };
  }
  apply();
  emit();
}

let started = false;
function start() {
  if (started) return;
  started = true;
  void load();
  media?.addEventListener('change', () => (apply(), emit()));
  // another device, or a theme package turned on or off
  onChange((c) => c.collection === '*' && void load());
}

/** Change the look: shown at once, then kept by the daemon (put back if it refuses). */
export async function setAppearance(patch: AppearancePatch): Promise<void> {
  const before = state;
  state = { ...state, appearance: { ...state.appearance, ...patch } };
  apply();
  emit();
  try {
    const r = await api.call('appearance.set', patch);
    state = { ...state, appearance: r.appearance, error: null };
  } catch (e) {
    state = { ...before, error: (e as Error).message };
  }
  apply();
  emit();
}

const subscribe = (fn: () => void) => {
  start();
  listeners.add(fn);
  return () => listeners.delete(fn);
};
const snapshot = () => state;

export function useAppearance() {
  const s = useSyncExternalStore(subscribe, snapshot);
  const resolved = resolveAppearance(s.appearance, s.themes, media?.matches ?? true);
  return { ...s, ...resolved, set: setAppearance };
}

/** The sidebar's and the palette's light/dark switch: the other scheme, when the theme has both. */
export function useSchemeToggle(): { scheme: 'dark' | 'light'; canToggle: boolean; toggle: () => void } {
  const a = useAppearance();
  return {
    scheme: a.scheme,
    canToggle: a.theme.schemes.length > 1,
    toggle: () => void setAppearance({ mode: a.scheme === 'dark' ? 'light' : 'dark' }),
  };
}
