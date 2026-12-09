// Controls for settings-style pages (docs/themes.md, Settings): a switch for
// on/off, a dialog window for a flow, a page's head with its main action, a
// list whose rows carry a status and a menu, and a segmented choice. Each is
// a real form control (keyboard and screen readers), styled by theme tokens.
import { MoreHorizontal, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { message } from '../lib/api';

/** On or off, as a switch: role="switch", Space or Enter flips it. */
export function Switch({ on, onChange, label, disabled, size }: { on: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean; size?: 'sm' }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className={`switch${size === 'sm' ? ' sm' : ''}`} onClick={() => onChange(!on)}>
      <span className="switch-knob" />
    </button>
  );
}

/** A setting on one row: its name and what it does, and the control on the right. */
export function SettingRow({ title, hint, children }: { title: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-row-text">
        <div className="set-row-title">{title}</div>
        {hint && <div className="set-row-hint">{hint}</div>}
      </div>
      <div className="set-row-control">{children}</div>
    </div>
  );
}

/** A page's head: its title, a line on what it is for, and its main action. */
export function PageHead({ title, hint, action }: { title: string; hint?: ReactNode; action?: ReactNode }) {
  return (
    <header className="set-head">
      <div className="set-head-text">
        <h1>{title}</h1>
        {hint && <p>{hint}</p>}
      </div>
      {action}
    </header>
  );
}

/** A section within a page. */
export function Section({ title, hint, action, children }: { title: string; hint?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="set-section">
      <div className="set-section-head">
        <div>
          <h2>{title}</h2>
          {hint && <p>{hint}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

export type Tone = 'good' | 'warn' | 'bad' | 'plain';
/** A short state with a dot: Working, Needs sign-in, Did not hold. */
export function Status({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className={`status ${tone}`}><span className="status-dot" aria-hidden />{children}</span>;
}

/** A list row: a mark, a name and a line under it, then status and actions. */
export function ListRow({ mark, title, sub, children }: { mark?: ReactNode; title: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="list-row">
      {mark && <span className="list-mark" aria-hidden>{mark}</span>}
      <div className="list-text">
        <div className="list-title">{title}</div>
        {sub && <div className="list-sub">{sub}</div>}
      </div>
      {children && <div className="list-actions">{children}</div>}
    </div>
  );
}

/** A coloured letter, for a list row's mark. */
export function Mark({ text, hue }: { text: string; hue?: number }) {
  const h = hue ?? [...text].reduce((n, c) => n + c.charCodeAt(0) * 37, 0) % 360;
  return <span className="mark" style={{ background: `hsl(${h} 30% 50% / 0.16)`, color: `hsl(${h} 55% 70%)` }}>{text.slice(0, 1).toUpperCase()}</span>;
}

/** The ⋯ menu on a row: a few actions, one of them perhaps dangerous. */
export function RowMenu({ label, items }: { label: string; items: { label: string; run: () => void; danger?: boolean; disabled?: boolean }[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && (e.stopPropagation(), setOpen(false));
    document.addEventListener('mousedown', off);
    window.addEventListener('keydown', esc, true);
    return () => (document.removeEventListener('mousedown', off), window.removeEventListener('keydown', esc, true));
  }, [open]);
  return (
    <div className="row-menu" ref={ref}>
      <button type="button" className="icon-btn" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><MoreHorizontal size={17} /></button>
      {open && (
        <div role="menu" className="menu">
          {items.map((i) => (
            <button key={i.label} type="button" role="menuitem" className={i.danger ? 'danger' : undefined} disabled={i.disabled} onClick={() => (setOpen(false), i.run())}>{i.label}</button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * A window over the page for one flow (add, sign in, pair): a title, the body,
 * and its buttons. Esc or the × closes it (not a click outside: a half-filled
 * form is not lost by a stray click). Focus goes in, and back when it closes.
 */
export function Dialog({ title, onClose, children, footer, width, steps, step }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; width?: number; steps?: string[]; step?: number }) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>('input, select, textarea, button:not(.dlg-x)');
    (first ?? ref.current)?.focus();
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      close.current();
    };
    window.addEventListener('keydown', esc, true);
    return () => (window.removeEventListener('keydown', esc, true), before?.focus());
  }, []);
  return (
    <div className="dlg-scrim">
      <div className="dlg" role="dialog" aria-modal="true" aria-labelledby={id} ref={ref} tabIndex={-1} style={width ? { width: `min(${width}px, 100%)` } : undefined}>
        <div className="dlg-head">
          <h2 id={id}>{title}</h2>
          <button type="button" className="icon-btn dlg-x" aria-label="Close" onClick={onClose}><X size={18} /></button>
        </div>
        {steps && (
          <ol className="dlg-steps" aria-label="Steps">
            {steps.map((s, i) => (
              <li key={s} className={i === step ? 'now' : i < (step ?? 0) ? 'past' : undefined} aria-current={i === step ? 'step' : undefined}><span>{i < (step ?? 0) ? '✓' : i + 1}</span>{s}</li>
            ))}
          </ol>
        )}
        <div className="dlg-body">{children}</div>
        {footer && <div className="dlg-foot">{footer}</div>}
      </div>
    </div>
  );
}

/** One of a few choices, as a segmented control (a radio group). */
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: ReactNode; disabled?: boolean }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} disabled={o.disabled} className={o.value === value ? 'on' : undefined} onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  );
}

/** A big choice: a radio card with a title and a line, for the first step of a flow. */
export function ChoiceCard({ on, onPick, title, hint, tag }: { on: boolean; onPick: () => void; title: string; hint: string; tag?: string }) {
  return (
    <button type="button" role="radio" aria-checked={on} className={`choice${on ? ' on' : ''}`} onClick={onPick}>
      <span className="choice-radio" aria-hidden />
      <span className="choice-text">
        <span className="choice-title">{title}{tag && <span className="choice-tag">{tag}</span>}</span>
        <span className="choice-hint">{hint}</span>
      </span>
    </button>
  );
}

/** A labelled field, its hint under it. */
export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

/** Run an action with busy and error state. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError(message(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, setError };
}
