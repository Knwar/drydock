// Settings › Appearance (docs/themes.md): the theme, light or dark, an accent
// colour, the font and the corners. Each change shows at once and is kept in
// the library, so every device looks the same.
import { ACCENTS, ANSI_COLORS, resolveAppearance, type Appearance, type Scheme, type ThemeInfo } from '@drydock/sdk';
import { Check, Monitor, Moon, Sun } from 'lucide-react';
import { useState } from 'react';
import { PageHead, Section, Segmented, SettingRow, Status, Switch } from '../../components/Controls';
import { useAppearance } from '../../lib/appearance';

/** The built-in look's own colours (styles.css), for drawing a theme that changes few of them. */
const BASE: Record<Scheme, Record<string, string>> = {
  dark: { bg: '#0a0a0a', side: '#121212', surface: '#171717', text: '#fafafa', muted: '#a1a1a1', accent: '#e5e5e5', border: 'rgba(255,255,255,0.1)', 'g-fg': '#4ade80', 'a-fg': '#fbbf24', 'r-fg': '#f87171' },
  light: { bg: '#ffffff', side: '#fafafa', surface: '#ffffff', text: '#0a0a0a', muted: '#737373', accent: '#171717', border: '#e5e5e5', 'g-fg': '#15803d', 'a-fg': '#b45309', 'r-fg': '#dc2626' },
};

/** A small drawing of Drydock in a theme: its sidebar, a page, a button and the status colours. */
function ThemePreview({ t, mode }: { t: ThemeInfo; mode: Appearance['mode'] }) {
  const deviceDark = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)').matches : true;
  const r = resolveAppearance({ theme: t.id, mode, accent: null, font: 'theme', corners: 'theme' }, [t], deviceDark);
  const c = { ...BASE[r.scheme], ...r.tokens };
  const round = r.corners === 'square' ? 0 : undefined;
  return (
    <div className="theme-preview" style={{ background: c.bg, fontFamily: c.font }} aria-hidden>
      <div className="tp-side" style={{ background: c.side, border: `1px solid ${c.border}`, borderRadius: round }}>
        <div className="tp-line" style={{ background: c.text, width: '70%', opacity: 0.9, borderRadius: round }} />
        <div className="tp-line" style={{ background: c.muted, width: '85%', opacity: 0.6, borderRadius: round }} />
        <div className="tp-line" style={{ background: c.muted, width: '60%', opacity: 0.6, borderRadius: round }} />
      </div>
      <div className="tp-main" style={{ background: c.surface, border: `1px solid ${c.border}`, borderRadius: round }}>
        <div className="tp-line" style={{ background: c.text, width: '55%', borderRadius: round }} />
        <div className="tp-line" style={{ background: c.muted, width: '80%', opacity: 0.7, borderRadius: round }} />
        <div style={{ display: 'flex', gap: 5, marginTop: 'auto', alignItems: 'center' }}>
          <span style={{ width: 34, height: 12, borderRadius: round ?? 4, background: c.accent }} />
          {[c['g-fg'], c['a-fg'], c['r-fg']].map((x, i) => <span key={i} style={{ width: 9, height: 9, borderRadius: round ?? 9, background: x }} />)}
        </div>
      </div>
    </div>
  );
}

function ThemeCard({ t, on, mode, pick }: { t: ThemeInfo; on: boolean; mode: Appearance['mode']; pick: () => void }) {
  const only = t.schemes.length === 1 ? (t.schemes[0] === 'dark' ? 'Dark only' : 'Light only') : null;
  return (
    <button type="button" role="radio" aria-checked={on} className={`theme-card${on ? ' on' : ''}`} onClick={pick} disabled={!t.tokens} title={t.error ?? undefined}>
      <ThemePreview t={t} mode={mode} />
      <span className="theme-label">
        <b>{t.name}{on && <Check size={15} aria-hidden />}{t.source === 'package' && <span className="tag">Add-on</span>}{only && <span className="tag">{only}</span>}</b>
        <span>{t.error ? `Can't be used: ${t.error}` : t.description}</span>
      </span>
    </button>
  );
}

export function AppearancePage() {
  const a = useAppearance();
  const { appearance: ap, set } = a;
  const [custom, setCustom] = useState(ap.accent && !ACCENTS.some((x) => x.value === ap.accent) ? ap.accent : '#6366f1');
  const has = (s: Scheme) => a.theme.schemes.includes(s);
  const only = a.theme.schemes.length === 1 ? `${a.theme.name} comes in ${a.theme.schemes[0]} only.` : null;
  const accents = [{ name: `${a.theme.name}’s own`, value: null as string | null }, ...ACCENTS];
  const changed = ap.theme !== 'drydock' || ap.mode !== 'system' || ap.accent || ap.font !== 'theme' || ap.corners !== 'theme';
  return (
    <>
      <PageHead
        title="Appearance"
        hint="How Drydock looks, on this computer and every phone or browser you use it on."
        action={changed ? <button className="btn" onClick={() => void set({ theme: 'drydock', mode: 'system', accent: null, font: 'theme', corners: 'theme' })}>Back to the default look</button> : undefined}
      />
      {a.error && <div className="error">{a.error}</div>}

      <Section title="Theme" hint="The colours everything is drawn in. Add-ons can bring more themes.">
        <div className="theme-grid" role="radiogroup" aria-label="Theme">
          {a.themes.map((t) => <ThemeCard key={t.id} t={t} on={t.id === a.theme.id} mode={ap.mode} pick={() => void set({ theme: t.id })} />)}
        </div>
      </Section>

      <Section title="Light or dark" hint={only ?? 'Match this device follows its own setting, so a phone can be dark at night.'}>
        <div>
          <Segmented
            label="Light or dark"
            value={ap.mode}
            onChange={(mode) => void set({ mode })}
            options={[
              { value: 'system', label: <span className="row" style={{ gap: 6 }}><Monitor size={14} aria-hidden />Match this device</span>, disabled: !!only },
              { value: 'light', label: <span className="row" style={{ gap: 6 }}><Sun size={14} aria-hidden />Light</span>, disabled: !has('light') },
              { value: 'dark', label: <span className="row" style={{ gap: 6 }}><Moon size={14} aria-hidden />Dark</span>, disabled: !has('dark') },
            ]}
          />
        </div>
      </Section>

      <Section title="Accent colour" hint="For buttons, links, switches and the focus ring. Status colours stay as they are: green done, amber waiting, red wrong.">
        <div className="swatches" role="radiogroup" aria-label="Accent colour">
          {accents.map((x) => (
            <button
              key={x.name}
              type="button"
              role="radio"
              aria-checked={ap.accent === x.value}
              aria-label={x.name}
              title={x.name}
              className={`swatch${x.value ? '' : ' theme-own'}`}
              style={x.value ? { background: x.value } : undefined}
              onClick={() => void set({ accent: x.value })}
            />
          ))}
          <label className="row" style={{ gap: 8, marginLeft: 6 }}>
            <input type="color" value={custom} aria-label="Your own colour" onChange={(e) => (setCustom(e.target.value), void set({ accent: e.target.value }))} style={{ width: 34, height: 30, padding: 0, border: 0, background: 'none', cursor: 'pointer' }} />
            <span className="muted" style={{ fontSize: 13 }}>Your own</span>
          </label>
        </div>
      </Section>

      <Section title="Text and shape">
        <div className="list">
          <SettingRow title="Font" hint="Monospace sets everything in a code font, like a terminal.">
            <Segmented label="Font" value={ap.font} onChange={(font) => void set({ font })} options={[{ value: 'theme', label: 'Theme’s' }, { value: 'sans', label: 'System' }, { value: 'mono', label: 'Monospace' }]} />
          </SettingRow>
          <SettingRow title="Corners" hint="Square corners go with the terminal look.">
            <Segmented label="Corners" value={ap.corners} onChange={(corners) => void set({ corners })} options={[{ value: 'theme', label: 'Theme’s' }, { value: 'rounded', label: 'Rounded' }, { value: 'square', label: 'Square' }]} />
          </SettingRow>
        </div>
      </Section>

      <Section title="Preview" hint="A few controls, as they look now.">
        <div className="preview-strip">
          <button className="btn primary lg" type="button">Save</button>
          <button className="btn lg" type="button">Cancel</button>
          <Switch on label="A switch, on" onChange={() => {}} />
          <Switch on={false} label="A switch, off" onChange={() => {}} />
          <Status tone="good">Working</Status>
          <Status tone="warn">Needs you</Status>
          <Status tone="bad">Failed</Status>
          <a href="#/settings/appearance" onClick={(e) => e.preventDefault()}>A link</a>
          <input className="input" placeholder="Type here" aria-label="A text box" style={{ width: 140 }} />
          <code>npm test</code>
        </div>
        {a.theme.id === 'ansi' && (
          <div className="stack" style={{ gap: 6 }}>
            <span className="muted" style={{ fontSize: 12.5 }}>The 16 terminal colours this theme carries:</span>
            <div className="ansi-row">{ANSI_COLORS.slice(0, 8).map((c) => <span key={c} style={{ background: c, border: '1px solid var(--border)' }} />)}</div>
            <div className="ansi-row">{ANSI_COLORS.slice(8).map((c) => <span key={c} style={{ background: c, border: '1px solid var(--border)' }} />)}</div>
          </div>
        )}
      </Section>
    </>
  );
}
