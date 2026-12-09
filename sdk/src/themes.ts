// How Drydock looks (docs/themes.md): a theme (built in, or a theme package's
// tokens) and the user's own choices over it: light or dark, an accent colour,
// the font and the corners. Kept in the library, so every device shows the
// same; "system" follows each device's own light or dark setting. Themes are
// design tokens only: CSS custom property names to values, which any client
// can apply (the shell sets them on :root).
import { z } from 'zod';

/** A theme's design tokens: CSS custom property names (without the leading --) to values, for both schemes or per scheme. */
const TokenMap = z.record(z.string().regex(/^[a-z][a-z0-9-]{0,63}$/), z.string().max(200).regex(/^[^;{}<>\\]*$/, 'no ; { } < > or backslashes'));
export const ThemeTokens = z.object({ all: TokenMap.default({}), light: TokenMap.default({}), dark: TokenMap.default({}) });
export type ThemeTokens = z.infer<typeof ThemeTokens>;

export const HEX = /^#[0-9a-fA-F]{6}$/;

export const Appearance = z.object({
  /** a built-in theme's id, or the name of an enabled theme package */
  theme: z.string().min(1).max(100).default('drydock'),
  /** light or dark; system follows the device */
  mode: z.enum(['system', 'dark', 'light']).default('system'),
  /** an accent colour of the user's over the theme's (buttons, links, switches, focus): #rrggbb */
  accent: z.string().regex(HEX).nullable().default(null),
  /** the theme's font, or the system's, or monospace everywhere */
  font: z.enum(['theme', 'sans', 'mono']).default('theme'),
  /** the theme's corners, or rounded, or square */
  corners: z.enum(['theme', 'rounded', 'square']).default('theme'),
});
export type Appearance = z.infer<typeof Appearance>;
/** A change: only the choices named (no defaults filled in, so the rest stay as they are). */
export const AppearancePatch = z
  .object({ theme: z.string().min(1).max(100), mode: z.enum(['system', 'dark', 'light']), accent: z.string().regex(HEX).nullable(), font: z.enum(['theme', 'sans', 'mono']), corners: z.enum(['theme', 'rounded', 'square']) })
  .partial();
export type AppearancePatch = z.infer<typeof AppearancePatch>;

export type Scheme = 'dark' | 'light';

/** A theme as a client lists it: built in, or from a package (whose tokens may not have parsed). */
export const ThemeInfo = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  source: z.enum(['built-in', 'package']),
  /** the schemes it has: a dark-only theme is shown dark whatever the mode */
  schemes: z.array(z.enum(['dark', 'light'])),
  corners: z.enum(['rounded', 'square']),
  tokens: ThemeTokens.nullable(),
  error: z.string().nullable(),
  /** for a picker: background, surface, text, accent, then a few of its colours */
  swatch: z.array(z.string()),
});
export type ThemeInfo = z.infer<typeof ThemeInfo>;

const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
const SANS = "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";

/** The classic 16 terminal colours (black, red, green, yellow, blue, magenta, cyan, white; then bright), as tokens ansi-0 … ansi-15. */
export const ANSI_COLORS = ['#000000', '#cd3131', '#0dbc79', '#e5e510', '#2472c8', '#bc3fbc', '#11a8cd', '#e5e5e5', '#666666', '#f14c4c', '#23d18b', '#f5f543', '#3b8eea', '#d670d6', '#29b8db', '#ffffff'];
const ansiTokens = Object.fromEntries(ANSI_COLORS.map((c, i) => [`ansi-${i}`, c]));

const theme = (id: string, name: string, description: string, schemes: Scheme[], tokens: Partial<ThemeTokens>, swatch: string[], corners: 'rounded' | 'square' = 'rounded'): ThemeInfo => ({
  id, name, description, source: 'built-in', schemes, corners, error: null, swatch,
  tokens: { all: tokens.all ?? {}, light: tokens.light ?? {}, dark: tokens.dark ?? {} },
});

export const BUILTIN_THEMES: ThemeInfo[] = [
  theme('drydock', 'Drydock', 'Quiet greys, light or dark. Colour only where it means something.', ['dark', 'light'], {}, ['#0a0a0a', '#171717', '#fafafa', '#e5e5e5', '#4ade80', '#fbbf24']),
  theme('midnight', 'Midnight', 'Deep blue night colours with a soft blue accent.', ['dark'], {
    dark: {
      bg: '#0b1020', side: '#0e1429', surface: '#131a33', border: 'rgba(148, 163, 255, 0.14)', border2: 'rgba(148, 163, 255, 0.22)',
      text: '#e6e9f5', text2: '#c3c9e0', muted: '#959ec0', accent: '#7c9cff', 'accent-ink': '#0b1020', hover: '#1b2446',
      ring: 'rgba(124, 156, 255, 0.45)', link: '#9db4ff', 'switch-on': '#7c9cff',
      'g-fg': '#5eead4', 'g-bg': 'rgba(94, 234, 212, 0.1)', 'a-fg': '#fcd34d', 'a-bg': 'rgba(252, 211, 77, 0.1)', 'r-fg': '#fb7185', 'r-bg': 'rgba(251, 113, 133, 0.12)',
      scroll: 'rgba(148, 163, 255, 0.18)', 'scroll-hover': 'rgba(148, 163, 255, 0.34)',
    },
  }, ['#0b1020', '#131a33', '#e6e9f5', '#7c9cff', '#5eead4', '#fb7185']),
  theme('terminal', 'Terminal', 'Green on black, monospace everywhere, square corners: an old terminal.', ['dark'], {
    all: { font: MONO, radius: '0px' },
    dark: {
      bg: '#000000', side: '#030703', surface: '#060d07', border: 'rgba(51, 255, 102, 0.2)', border2: 'rgba(51, 255, 102, 0.32)',
      text: '#33ff66', text2: '#2ee35c', muted: '#22a84a', accent: '#33ff66', 'accent-ink': '#000000', hover: '#0c1f10',
      ring: 'rgba(51, 255, 102, 0.45)', link: '#7dffa0', 'switch-on': '#33ff66',
      'g-fg': '#33ff66', 'g-bg': 'rgba(51, 255, 102, 0.1)', 'a-fg': '#ffcc00', 'a-bg': 'rgba(255, 204, 0, 0.1)', 'r-fg': '#ff5555', 'r-bg': 'rgba(255, 85, 85, 0.12)',
      scroll: 'rgba(51, 255, 102, 0.22)', 'scroll-hover': 'rgba(51, 255, 102, 0.4)', shadow: 'none',
    },
  }, ['#000000', '#060d07', '#33ff66', '#33ff66', '#ffcc00', '#ff5555'], 'square'),
  theme('ansi', 'ANSI', 'A dark editor with the 16 classic terminal colours: cyan accent, bright status colours.', ['dark'], {
    all: ansiTokens,
    dark: {
      bg: '#1e1e1e', side: '#181818', surface: '#252526', border: 'rgba(255, 255, 255, 0.1)', border2: 'rgba(255, 255, 255, 0.16)',
      text: '#e5e5e5', text2: '#cccccc', muted: '#a0a0a0', accent: '#29b8db', 'accent-ink': '#000000', hover: '#2d2d30',
      ring: 'rgba(41, 184, 219, 0.45)', link: '#3b8eea', 'switch-on': '#23d18b',
      'g-fg': '#23d18b', 'g-bg': 'rgba(35, 209, 139, 0.12)', 'a-fg': '#f5f543', 'a-bg': 'rgba(245, 245, 67, 0.1)', 'r-fg': '#f14c4c', 'r-bg': 'rgba(241, 76, 76, 0.12)',
    },
  }, ['#1e1e1e', '#252526', '#e5e5e5', '#29b8db', '#23d18b', '#f5f543', '#f14c4c', '#d670d6', '#3b8eea']),
  theme('paper', 'Paper', 'Warm paper and ink, for daylight.', ['light'], {
    light: {
      bg: '#f7f3ea', side: '#efe9dc', surface: '#fffdf8', border: '#e2d9c6', border2: '#d6cbb4',
      text: '#2b2620', text2: '#4a4238', muted: '#6f6455', accent: '#2b2620', 'accent-ink': '#f7f3ea', hover: '#ece4d4',
      ring: 'rgba(138, 75, 31, 0.35)', link: '#8a4b1f', 'switch-on': '#4d7c0f',
      'g-fg': '#3f6212', 'g-bg': '#ecf3dc', 'a-fg': '#92400e', 'a-bg': '#fbefd9', 'r-fg': '#b42318', 'r-bg': '#fbe4df',
    },
  }, ['#f7f3ea', '#fffdf8', '#2b2620', '#8a4b1f', '#4d7c0f', '#b42318']),
  theme('contrast', 'High contrast', 'Strong edges and the clearest text, light or dark.', ['dark', 'light'], {
    dark: {
      bg: '#000000', side: '#000000', surface: '#0a0a0a', border: 'rgba(255, 255, 255, 0.55)', border2: 'rgba(255, 255, 255, 0.75)',
      text: '#ffffff', text2: '#ffffff', muted: '#d9d9d9', accent: '#ffd400', 'accent-ink': '#000000', hover: '#1f1f1f',
      ring: '#ffd400', link: '#ffd400', 'switch-on': '#ffd400', 'g-fg': '#5cff8a', 'a-fg': '#ffd400', 'r-fg': '#ff7070',
    },
    light: {
      bg: '#ffffff', side: '#ffffff', surface: '#ffffff', border: '#000000', border2: '#000000',
      text: '#000000', text2: '#000000', muted: '#262626', accent: '#0033cc', 'accent-ink': '#ffffff', hover: '#e8e8e8',
      ring: '#0033cc', link: '#0033cc', 'switch-on': '#0033cc', 'g-fg': '#005a1c', 'a-fg': '#7a3d00', 'r-fg': '#a30000',
    },
  }, ['#000000', '#0a0a0a', '#ffffff', '#ffd400', '#5cff8a', '#ff7070']),
];

/** Accent colours offered beside the theme's own; any #rrggbb also works. */
export const ACCENTS: { name: string; value: string }[] = [
  { name: 'Blue', value: '#3b82f6' },
  { name: 'Violet', value: '#8b5cf6' },
  { name: 'Pink', value: '#ec4899' },
  { name: 'Red', value: '#ef4444' },
  { name: 'Orange', value: '#f97316' },
  { name: 'Amber', value: '#f59e0b' },
  { name: 'Green', value: '#22c55e' },
  { name: 'Teal', value: '#14b8a6' },
  { name: 'Cyan', value: '#06b6d4' },
];

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** Relative luminance (WCAG), 0 black to 1 white. */
export function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The tokens an accent sets: the colour, readable ink on it, its focus ring, and switches. */
export function accentTokens(hex: string): Record<string, string> {
  const [r, g, b] = rgb(hex);
  return {
    accent: hex,
    'accent-ink': luminance(hex) > 0.35 ? '#0a0a0a' : '#ffffff',
    ring: `rgba(${r}, ${g}, ${b}, 0.45)`,
    'switch-on': hex,
  };
}

/** What a device shows: the scheme, the tokens to set (theme, then the user's choices), and the corners. */
export function resolveAppearance(a: Appearance, themes: ThemeInfo[], deviceDark: boolean): { theme: ThemeInfo; scheme: Scheme; tokens: Record<string, string>; corners: 'rounded' | 'square' } {
  const t = themes.find((x) => x.id === a.theme && x.tokens) ?? BUILTIN_THEMES[0];
  const wanted: Scheme = a.mode === 'system' ? (deviceDark ? 'dark' : 'light') : a.mode;
  const scheme = t.schemes.includes(wanted) ? wanted : t.schemes[0];
  const tokens = { ...(t.tokens?.all ?? {}), ...(t.tokens?.[scheme] ?? {}) };
  if (a.accent) Object.assign(tokens, accentTokens(a.accent), scheme === 'dark' || luminance(a.accent) < 0.4 ? { link: a.accent } : {});
  if (a.font === 'mono') tokens.font = MONO;
  if (a.font === 'sans') tokens.font = SANS;
  const corners = a.corners === 'theme' ? t.corners : a.corners;
  if (a.corners === 'rounded' && t.corners === 'square') tokens.radius = '8px';
  if (corners === 'square') tokens.radius = '0px';
  return { theme: t, scheme, tokens, corners };
}

/** A theme package's tokens as a theme to pick: both schemes unless it sets only one. */
export function packageTheme(name: string, description: string, tokens: ThemeTokens | null, error: string | null): ThemeInfo {
  const has = (s: Scheme) => !!tokens && Object.keys(tokens[s]).length > 0;
  const schemes: Scheme[] = has('dark') && !has('light') ? ['dark'] : has('light') && !has('dark') ? ['light'] : ['dark', 'light'];
  const pick = { ...(tokens?.all ?? {}), ...(tokens?.[schemes[0]] ?? {}) };
  const swatch = [pick.bg, pick.surface, pick.text, pick.accent].filter((x): x is string => typeof x === 'string');
  return { id: name, name, description, source: 'package', schemes, corners: pick.radius === '0px' ? 'square' : 'rounded', tokens, error, swatch };
}
