// The permission tray: one small panel in a corner of the frame, on every page,
// with every permission any agent waits on the user for (agents.waiting), one
// at a time, oldest first. It stays until each is answered, collapses to a pill
// that says how many wait, and puts the count in the tab's title. Home, the
// Overview, the chat and a run's page send the user here (`show`) instead of
// answering in place. lib/permissions.ts decides what it says.
import type { StatusItem, WaitingPermission } from '@drydock/sdk';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ShieldAlert } from 'lucide-react';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, message, useQuery } from '../lib/api';
import { clip, explained, fullNameOf, fullOf, isDangerous, ordered, optionLabel, pillOf, requestFor, riskOf, shownWhole, titleWith, whatOf, whereOf } from '../lib/permissions';
import { href } from '../lib/router';
import { ago } from '../lib/when';

interface Tray {
  /** what waits, oldest first */
  list: WaitingPermission[];
  /** open the tray on a request (the oldest when none is named) and move the keyboard there: only ever on the user's own action */
  show: (request?: string) => void;
}

const Ctx = createContext<Tray>({ list: [], show: () => {} });

/** What waits on the user's permission, and a way to open the tray on one. */
export const usePermissions = () => useContext(Ctx);

const narrow = () => window.matchMedia('(max-width: 820px)').matches;

/** The tray and what it reads, around the whole frame. */
export function PermissionTray({ children }: { children: ReactNode }) {
  // posts change when a request is asked and when it is answered; sessions when a run starts or stops waiting
  const q = useQuery(() => api.call('agents.waiting', {}), [], ['sessions', 'posts']);
  const list = ordered(q.data ?? []);
  // open (the panel) or collapsed (the pill): a phone starts collapsed, so the message box stays free
  const [open, setOpen] = useState(() => !narrow());
  const [at, setAt] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  const head = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLButtonElement>(null);
  const was = useRef<string[]>([]);
  const index = useRef(0);

  // a new request is said (never focused); once none wait, the next one opens as the first did
  useEffect(() => {
    const ids = list.map((p) => p.id);
    const fresh = list.filter((p) => !was.current.includes(p.id));
    if (fresh.length) setAnnounce(`${fresh.at(-1)!.agent} asks your permission. ${pillOf(ids.length)}.`);
    if (!ids.length && was.current.length) setOpen(!narrow());
    was.current = ids;
  }, [list.map((p) => p.id).join(',')]);

  // the tab's title says how many wait
  useEffect(() => {
    document.title = titleWith(list.length, document.title);
  }, [list.length]);

  const show = (request?: string) => {
    setOpen(true);
    if (request) setAt(request);
    setTimeout(() => head.current?.focus(), 0);
  };

  const shownAt = list.findIndex((p) => p.id === at);
  // the one shown: the one picked, else the one at the same place (the next, once one is answered)
  const i = shownAt >= 0 ? shownAt : Math.min(index.current, list.length - 1);
  index.current = Math.max(0, i);
  const p = list[i];
  const go = (d: number) => setAt(list[(i + d + list.length) % list.length].id);
  const collapse = () => {
    setOpen(false);
    setTimeout(() => pill.current?.focus(), 0);
  };

  return (
    <Ctx.Provider value={{ list, show }}>
      {children}
      <div className="sr-only" aria-live="polite">{announce}</div>
      {p && !open && (
        <button ref={pill} className="pt-pill" aria-label={`${pillOf(list.length)}: open`} onClick={() => show()}>
          <span className="pt-dot" aria-hidden />
          {pillOf(list.length)}
        </button>
      )}
      {p && open && (
        <section className={`pt${isDangerous(p) ? ' danger' : ''}`} role="region" aria-labelledby="pt-head" onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), collapse())}>
          <div className="pt-head">
            <div ref={head} id="pt-head" tabIndex={-1} className="pt-title">
              {list.length > 1 ? `Permission ${i + 1} of ${list.length}` : 'Permission'}
            </div>
            {list.length > 1 && (
              <>
                <button className="pt-icon" aria-label="Previous permission" onClick={() => go(-1)}><ChevronLeft size={16} aria-hidden /></button>
                <button className="pt-icon" aria-label="Next permission" onClick={() => go(1)}><ChevronRight size={16} aria-hidden /></button>
              </>
            )}
            <button className="pt-icon" aria-label="Collapse the permissions" title="Collapse (Esc)" onClick={collapse}><ChevronDown size={16} aria-hidden /></button>
          </div>
          <Request key={p.id} p={p} />
        </section>
      )}
    </Ctx.Provider>
  );
}

/** One request: who asks, where, since when, what exactly, and its options. */
function Request({ p }: { p: WaitingPermission }) {
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const full = fullOf(p);
  const whole = shownWhole(p, expanded);
  const permit = (optionId: string) => {
    setBusy(true);
    api.call('agents.permit', { session: p.session, request: p.id, optionId }).then(() => setError(null), (e) => (setError(message(e)), setBusy(false)));
  };
  return (
    <div className="pt-body">
      <div className="pt-who"><b>{p.agent}</b> wants to {whatOf(p)}</div>
      <div className="muted pt-where">{whereOf(p)} · waiting {ago(p.at)} · <a href={href('agents', p.session)}>see what it is doing</a></div>
      {riskOf(p) && (
        <div className={isDangerous(p) ? 'guard-note' : 'muted pt-risk'}>
          {isDangerous(p) && <ShieldAlert size={13} aria-hidden />} <b>What could go wrong:</b> {riskOf(p)}{isDangerous(p) ? ' Drydock always asks you about this.' : ''}
        </div>
      )}
      {isDangerous(p) && !riskOf(p) && <div className="guard-note"><ShieldAlert size={13} aria-hidden /> <b>Drydock’s safety check:</b> {p.guard}. It always asks you about this, even when agents here don’t ask first. Read the whole {fullNameOf(p)} before you allow it.</div>}
      {(isDangerous(p) && !explained(p)) || expanded ? (
        <div className={`mono hm-cmd pt-cmd${whole ? '' : ' cut'}`}>{whole ? full : clip(full, 160)}</div>
      ) : null}
      {(!isDangerous(p) || explained(p)) && (
        <button className="pt-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? <ChevronUp size={13} aria-hidden /> : <ChevronDown size={13} aria-hidden />}{expanded ? `Hide the exact ${fullNameOf(p)}` : `Show the exact ${fullNameOf(p)}`}
        </button>
      )}
      <div className="muted pt-refuse">If you refuse, the agent is told and can try another way.</div>
      <div className="pt-opts">
        {[...p.options].reverse().map((o) => (
          <button key={o.optionId} title={o.name} className={`btn ${o.kind === 'allow_once' ? 'primary' : ''}`} disabled={busy} onClick={() => permit(o.optionId)}>{optionLabel(o)}</button>
        ))}
      </div>
      {error && <div className="error">{error}</div>}
    </div>
  );
}

/** Where a Home or Overview item that is a permission would open: it opens the tray on its request instead. */
export function PermissionPointer({ item }: { item: StatusItem }) {
  const { list, show } = usePermissions();
  const p = requestFor(item, list);
  const asked = useRef<string | null>(null);
  // opened by the user (a desk button, a link): the tray opens on its request, once
  useEffect(() => {
    if (p && asked.current !== p.id) (asked.current = p.id), show(p.id);
  }, [p?.id]);
  return (
    <div className="ib-pad pt-pointer">
      {p ? (
        <>
          <p><b>{p.agent}</b> asks to {whatOf(p)}: <span className="mono">{clip(fullOf(p), 80)}</span></p>
          <p className="muted">Answer it in the permissions panel, in the corner of the window.</p>
          <button className="btn primary" onClick={() => show(p.id)}>Show it there</button>
        </>
      ) : (
        <p className="muted">{item.text ? `${item.text}. ` : ''}It no longer waits for you.</p>
      )}
    </div>
  );
}
