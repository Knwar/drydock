// A theme package's tokens, applied over the built-in ones. The daemon has
// already checked every name and value (no way to escape the declaration).
import type { ThemeTokens } from '@drydock/sdk';
import { useEffect } from 'react';
import { api, useQuery } from './api';

const block = (selector: string, tokens: Record<string, string>) => {
  const decls = Object.entries(tokens).map(([k, v]) => `--${k}: ${v};`);
  return decls.length ? `${selector} { ${decls.join(' ')} }` : '';
};

/** :root:root outranks the built-in :root rules, so a theme wins without !important. */
export function css(t: ThemeTokens): string {
  return [block(':root:root', t.all), block(":root:root[data-theme='light']", t.light), block(":root:root[data-theme='dark']", t.dark)].filter(Boolean).join('\n');
}

export function useThemeTokens(): void {
  const themes = useQuery(() => api.call('themes.list'), []);
  const active = themes.data?.themes.find((t) => t.package === themes.data?.active)?.tokens ?? null;
  useEffect(() => {
    let el = document.getElementById('theme-tokens') as HTMLStyleElement | null;
    if (!el) {
      el = document.createElement('style');
      el.id = 'theme-tokens';
      document.head.appendChild(el);
    }
    el.textContent = active ? css(active) : '';
  }, [active]);
}
