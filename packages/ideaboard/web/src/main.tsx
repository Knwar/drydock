// An idea's board: Excalidraw, kept in the idea's record. What the user draws
// is saved as they go; what the agent puts there arrives as the record changes,
// and the two are merged element by element (Excalidraw's own reconcile, as in
// its live collaboration). Above the board: where the idea is, its History
// (every agent change, with Undo), Wrap up, and taking it into a workspace.
// Two views of it: the Outline (the board read question by question; the
// default) and the Board itself. The conversation is the shell's, next to this page.
import { CaptureUpdateAction, Excalidraw, reconcileElements, restoreElements } from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { call, newWorkspace, onChanged, ready, tool, type Init } from './bridge';
import { cardsOf, columnOf, openCount, Outline, type Decision } from './outline';
import './board.css';

type Entity = { id: string; hash: string; props: Record<string, any> };

const sig = (els: readonly any[]) => els.reduce((n, e) => n + e.version * 31 + (e.isDeleted ? 7 : 1), els.length);
const when = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// The daemon places what an agent adds but cannot measure Excalidraw's hand-drawn font: here, with the real
// font, a box's text is wrapped to the box and the box grows to fit it (once per wording and width).
const PAD = 5;
let ruler: CanvasRenderingContext2D | null = null;
const FAMILY: Record<number, string> = { 1: 'Virgil', 2: 'Helvetica', 3: 'Cascadia', 5: 'Excalifont', 6: 'Nunito', 7: 'Lilita One', 8: 'Comic Shanns', 9: 'Liberation Sans' };
function wrap(text: string, font: string, width: number): string[] {
  ruler ??= document.createElement('canvas').getContext('2d');
  ruler!.font = font;
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (line && ruler!.measureText(next).width > width) {
        out.push(line);
        line = word;
      } else line = next;
    }
    out.push(line);
  }
  return out;
}
/** Boxes that grew to fit their text may now cover the agent's boxes below them: those move down (with their text), and their frame grows to hold them. */
function settle(els: any[]): any[] {
  const out = els.map((e) => ({ ...e }));
  const boxes = out.filter((e) => !e.isDeleted && e.customData?.by === 'agent' && e.type !== 'arrow' && e.type !== 'frame' && !(e.type === 'text' && e.containerId) && e.customData?.part !== 'tag');
  // room for the label above each card
  const hit = (a: any, b: any) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height + 28 && b.y < a.y + a.height + 28;
  const bump = (e: any) => Object.assign(e, { version: e.version + 1, versionNonce: Math.floor(Math.random() * 2 ** 31) });
  for (let round = 0; round < 4; round++) {
    let moved = false;
    boxes.sort((a, b) => a.y - b.y);
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];
        if ((a.frameId ?? null) !== (b.frameId ?? null) || !hit(a, b) || b.y < a.y) continue;
        const dy = a.y + a.height + TAG + 16 - b.y;
        if (dy <= 0) continue;
        for (const p of out) if (p === b || p.containerId === b.id) bump(Object.assign(p, { y: p.y + dy }));
        moved = true;
      }
    }
    if (!moved) break;
  }
  for (const f of out.filter((e) => e.type === 'frame' && !e.isDeleted)) {
    const bottom = Math.max(...out.filter((e) => e.frameId === f.id && !e.isDeleted).map((e) => e.y + e.height), f.y);
    if (bottom + 20 > f.y + f.height) bump(Object.assign(f, { height: bottom + 20 - f.y }));
  }
  return out;
}

function fit(els: readonly any[]): any[] | null {
  const byId = new Map(els.map((e) => [e.id, e]));
  let changed = false;
  const out = els.map((e) => {
    if (e.isDeleted || e.type !== 'text' || !e.containerId) return e;
    const box = byId.get(e.containerId);
    if (!box || box.isDeleted || box.type === 'arrow') return e;
    const key = `${e.originalText}|${Math.round(box.width)}|${e.fontSize}`;
    if (e.customData?.fit === key) return e;
    const font = `${e.fontSize}px ${FAMILY[e.fontFamily] ?? 'Excalifont'}, sans-serif`;
    const lines = wrap(String(e.originalText ?? e.text), font, box.width - PAD * 2 - 8);
    const height = Math.ceil(lines.length * e.fontSize * (e.lineHeight ?? 1.25));
    const width = Math.ceil(Math.max(...lines.map((l) => ruler!.measureText(l).width)));
    if (box.height < height + PAD * 5) {
      byId.set(box.id, { ...box, height: height + PAD * 5, version: box.version + 1, versionNonce: Math.floor(Math.random() * 2 ** 31) });
    }
    const b = byId.get(box.id);
    changed = true;
    const x = e.textAlign === 'left' ? b.x + PAD : e.textAlign === 'right' ? b.x + b.width - PAD - width : b.x + (b.width - width) / 2;
    return { ...e, text: lines.join('\n'), width, height, x, y: b.y + (b.height - height) / 2, version: e.version + 1, versionNonce: Math.floor(Math.random() * 2 ** 31), customData: { ...(e.customData ?? {}), fit: key } };
  });
  if (!changed) return null;
  const fitted = settle(out.map((e) => (e.type === 'text' ? e : (byId.get(e.id) ?? e))));
  // arrows between boxes that grew: their ends back on the boxes' edges, their labels at their middles
  const now = new Map(fitted.map((e) => [e.id, e]));
  const edge = (b: any, t: { x: number; y: number }) => {
    const c = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    const d = { x: t.x - c.x, y: t.y - c.y };
    const k = Math.min(d.x ? b.width / 2 / Math.abs(d.x) : Infinity, d.y ? b.height / 2 / Math.abs(d.y) : Infinity);
    const len = Math.hypot(d.x, d.y) || 1;
    return { x: c.x + d.x * k + (d.x / len) * 6, y: c.y + d.y * k + (d.y / len) * 6 };
  };
  for (const a of fitted) {
    if (a.isDeleted || a.type !== 'arrow' || (a.points?.length ?? 0) !== 2) continue;
    const from = now.get(a.startBinding?.elementId);
    const to = now.get(a.endBinding?.elementId);
    if (!from || !to || from.isDeleted || to.isDeleted) continue;
    const p = edge(from, { x: to.x + to.width / 2, y: to.y + to.height / 2 });
    const q = edge(to, { x: from.x + from.width / 2, y: from.y + from.height / 2 });
    if (Math.abs(a.x - p.x) < 1 && Math.abs(a.y - p.y) < 1 && Math.abs(a.points[1][0] - (q.x - p.x)) < 1 && Math.abs(a.points[1][1] - (q.y - p.y)) < 1) continue;
    const moved = { ...a, x: p.x, y: p.y, points: [[0, 0], [q.x - p.x, q.y - p.y]], width: Math.abs(q.x - p.x), height: Math.abs(q.y - p.y), version: a.version + 1, versionNonce: Math.floor(Math.random() * 2 ** 31) };
    now.set(a.id, moved);
    const label = fitted.find((t) => t.containerId === a.id && !t.isDeleted);
    if (label) now.set(label.id, { ...label, x: p.x + (q.x - p.x) / 2 - label.width / 2, y: p.y + (q.y - p.y) / 2 - label.height / 2, version: label.version + 1, versionNonce: Math.floor(Math.random() * 2 ** 31) });
  }
  return fitted.map((e) => now.get(e.id) ?? e);
}

// Cards are read, not sketched: a plain sans, left-aligned, crisp edges (cards from before are restyled
// once), and above each a small label saying what it is, who put it there, and where it stands.
const TAG = 20;
const KIND: Record<string, string> = { note: 'Note', question: 'Question', source: 'Source', option: 'Option', risk: 'Risk', point: 'Point' };
const FONT: Record<string, number> = { note: 16, question: 18, source: 15, option: 16, risk: 16, point: 16 };
const DECIDED = '#2f9e44';
const host = (url: string | null) => {
  try {
    return url ? new URL(url).hostname.replace(/^www\./, '') : '';
  } catch {
    return '';
  }
};
function tagOf(box: any, decisions: Decision[], els: readonly any[]): string {
  const kind = box.customData.kind;
  // a question is open until answered; any other card, while an open question is recorded on it
  const open = kind === 'question' || decisions.some((d) => d.item === box.id && d.status === 'open');
  const state = box.customData.decided ? (kind === 'question' ? 'Answered' : kind === 'option' ? 'Chosen' : 'Decided') : open ? 'Open' : '';
  const by = box.customData.by === 'user' ? 'You' : box.customData.author;
  // an open question with answers to pick from says how many; a follow-up says so
  const options = kind === 'question' && !box.customData.decided && els.some((e) => !e.isDeleted && e.customData?.kind === 'option' && e.customData.about === box.id);
  const pick = options ? (box.customData.multiple ? 'PICK ANY' : 'PICK ONE') : '';
  return [KIND[kind].toUpperCase(), box.customData.follows ? 'FOLLOW-UP' : '', state && `${state.toUpperCase()} ✓`.replace('OPEN ✓', 'OPEN'), pick, kind === 'source' && !box.customData.source ? host(box.link) : '', by].filter(Boolean).join('  ·  ');
}
function dress(els: readonly any[], decisions: Decision[]): any[] | null {
  const out = [...els];
  const at = new Map(out.map((e, i) => [e.id, i]));
  const bump = (e: any, extra: any) => ({ ...e, ...extra, version: e.version + 1, versionNonce: Math.floor(Math.random() * 2 ** 31), updated: Date.now() });
  const put = (e: any) => (at.has(e.id) ? (out[at.get(e.id)!] = e) : (at.set(e.id, out.length), out.push(e)));
  let changed = false;
  for (const box of els) {
    if (box.type !== 'rectangle' || !KIND[box.customData?.kind]) continue;
    let b = box;
    const label = out.find((t) => t.containerId === b.id && t.type === 'text');
    if (b.customData.style !== 2 && !b.isDeleted) {
      const g = b.groupIds?.length ? b.groupIds : [`${b.id}-g`];
      // its height starts again from its text (the sketch font needed more), fitted below
      b = bump(b, { roughness: 0, strokeWidth: b.customData.decided ? 2 : 1, groupIds: g, height: 40, customData: { ...b.customData, style: 2 } });
      put(b);
      if (label) put(bump(label, { fontFamily: 2, textAlign: 'left', roughness: 0, fontSize: FONT[b.customData.kind], customData: { ...(label.customData ?? {}), fit: null } }));
      changed = true;
    }
    if (!b.groupIds?.length && !b.isDeleted) {
      b = bump(b, { groupIds: [`${b.id}-g`] });
      put(b);
      changed = true;
    }
    // the label: above the card, in its colour, grouped with it so they move together
    const text = tagOf(b, decisions, out);
    ruler ??= document.createElement('canvas').getContext('2d');
    ruler!.font = '12px Helvetica, sans-serif';
    const want = { x: b.x, y: b.y - TAG, width: Math.ceil(ruler!.measureText(text).width) + 2, height: 15, text, originalText: text, strokeColor: b.customData.decided ? DECIDED : b.strokeColor, frameId: b.frameId ?? null, groupIds: b.groupIds, isDeleted: !!b.isDeleted };
    const id = `${b.id}-tag`;
    const cur = at.has(id) ? out[at.get(id)!] : null;
    if (cur && Object.entries(want).every(([k, v]) => JSON.stringify(cur[k]) === JSON.stringify(v))) continue;
    if (cur) put(bump(cur, want));
    else if (!b.isDeleted) {
      const [made] = restoreElements([{ id, type: 'text', angle: 0, backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 1, strokeStyle: 'solid', roughness: 0, opacity: 100, roundness: null, seed: 1, version: 1, versionNonce: 1, boundElements: [], link: null, locked: false, fontSize: 12, fontFamily: 2, textAlign: 'left', verticalAlign: 'top', containerId: null, autoResize: true, lineHeight: 1.25, customData: { part: 'tag', of: b.id }, ...want }] as any, null);
      put(made);
    } else continue;
    changed = true;
  }
  return changed ? out : null;
}

/** The latest question's column: what was talked about last (or, with no questions, everything). */
function latest(els: readonly any[]): any[] {
  const qs = cardsOf(els).filter((e) => e.customData.kind === 'question');
  return qs.length ? columnOf(els, qs[qs.length - 1]) : [];
}
/** These elements in view at a size that reads (never zoomed in past 100%, nor out below 50%). */
function focus(api: any, els: readonly any[], animate: boolean) {
  if (!api) return;
  // clear of Excalidraw's toolbar above and its zoom controls below
  const canvasOffsets = { top: 80, bottom: 60, left: 20, right: 20 };
  if (!els.length) return api.scrollToContent(undefined, { fitToViewport: true, viewportZoomFactor: 0.9, minZoom: 0.5, maxZoom: 1, animate, canvasOffsets });
  api.scrollToContent(els, { fitToViewport: true, viewportZoomFactor: 0.9, minZoom: 0.5, maxZoom: 1, animate, canvasOffsets });
}
/** On opening: the whole board when it reads at 60% or more; else the latest question's column. */
function opening(api: any) {
  const all = api.getSceneElements().filter((e: any) => e.type !== 'arrow');
  if (!all.length) return;
  const { width, height } = api.getAppState();
  const w = Math.max(...all.map((e: any) => e.x + e.width)) - Math.min(...all.map((e: any) => e.x));
  const h = Math.max(...all.map((e: any) => e.y + e.height)) - Math.min(...all.map((e: any) => e.y));
  focus(api, Math.min((width - 40) / w, (height - 140) / h) * 0.9 >= 0.6 ? all : latest(all), false);
}

function Board({ init }: { init: Init }) {
  const ideaId = init.params[0];
  const [idea, setIdea] = useState<Entity | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [api, setApi] = useState<any>(null);
  const [panel, setPanel] = useState<'history' | null>(null);
  // the view: the Outline unless this browser last chose the Board
  const [view, setViewState] = useState<'outline' | 'board'>(() => {
    try {
      return localStorage.getItem('ideaboard.view') === 'board' ? 'board' : 'outline';
    } catch {
      return 'outline';
    }
  });
  const setView = (v: 'outline' | 'board') => {
    setViewState(v);
    try {
      localStorage.setItem('ideaboard.view', v);
    } catch {}
  };
  const [changes, setChanges] = useState<Entity[]>([]);
  const [ws, setWs] = useState<Entity | null>(null);
  const [moving, setMoving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const lastSig = useRef(0);
  const savedFiles = useRef(new Set<string>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ideaRef = useRef<Entity | null>(null);
  ideaRef.current = idea;
  const readOnly = idea?.props.status === 'planned';

  const flash = (msg: string) => {
    setNote(msg);
    setTimeout(() => setNote((n) => (n === msg ? null : n)), 5000);
  };

  // the record, and what changed on it
  const load = useCallback(async () => {
    try {
      const got: Entity | null = await call('entities.get', { collection: 'ideas', id: ideaId });
      if (!got) return setError('There is no such idea.');
      setIdea(got);
      const [cs, w] = await Promise.all([call<Entity[]>('entities.query', { collection: 'idea_changes', where: { idea: ideaId }, limit: 500 }), got.props.workspace ? call<Entity>('entities.get', { collection: 'workspaces', id: got.props.workspace }) : null]);
      setChanges(cs.sort((a, b) => String(b.props.at).localeCompare(String(a.props.at))));
      setWs(w);
      return got;
    } catch (e) {
      setError((e as Error).message);
    }
  }, [ideaId]);

  // the board's scene follows the record: merged with what is on screen
  const merge = useCallback(
    (got: Entity, first: boolean) => {
      if (!api) return;
      const remote = restoreElements(got.props.elements ?? [], null, { refreshDimensions: true, repairBindings: true });
      const local = api.getSceneElementsIncludingDeleted();
      const merged = first ? remote : reconcileElements(local, remote as any, api.getAppState());
      lastSig.current = sig(merged);
      api.updateScene({ elements: merged, captureUpdate: CaptureUpdateAction.NEVER });
      // the agent's new boxes, fitted to their text with the real font (saved back as the user's page saves)
      document.fonts.load('16px Helvetica').then(() => {
        const fitted = fit(api.getSceneElementsIncludingDeleted());
        if (fitted) api.updateScene({ elements: fitted, captureUpdate: CaptureUpdateAction.NEVER });
        // restyled cards are fitted again with their new font
        const dressed = dress(api.getSceneElementsIncludingDeleted(), got.props.decisions ?? []);
        if (dressed) {
          api.updateScene({ elements: dressed, captureUpdate: CaptureUpdateAction.NEVER });
          const refit = fit(api.getSceneElementsIncludingDeleted());
          if (refit) api.updateScene({ elements: dress(refit, got.props.decisions ?? []) ?? refit, captureUpdate: CaptureUpdateAction.NEVER });
        }
        // once the frame has its size: in view at a size that reads
        if (first) setTimeout(() => opening(api), 500);
      });
    },
    [api],
  );

  useEffect(() => {
    if (!api) return;
    (async () => {
      const got = await load();
      if (!got) return;
      merge(got, true);
      const files: Entity[] = await call('entities.query', { collection: 'idea_files', where: { idea: ideaId }, limit: 500 });
      for (const f of files) savedFiles.current.add(f.props.fileId);
      if (files.length) api.addFiles(files.map((f) => ({ id: f.props.fileId, mimeType: f.props.mimeType, dataURL: f.props.dataURL, created: Date.parse(f.updatedAt ?? '') || Date.now() })));
    })();
  }, [api, load, merge, ideaId]);

  useEffect(
    () =>
      onChanged(async (c) => {
        if (c.collection && !['ideas', 'idea_changes', 'idea_files', 'workspaces', '*'].includes(c.collection)) return;
        const got = await load();
        if (got && (c.collection === 'ideas' || c.collection === '*')) merge(got, false);
        if (c.collection === 'idea_files' && api) {
          const files: Entity[] = await call('entities.query', { collection: 'idea_files', where: { idea: ideaId }, limit: 500 });
          const fresh = files.filter((f) => !savedFiles.current.has(f.props.fileId));
          for (const f of fresh) savedFiles.current.add(f.props.fileId);
          if (fresh.length) api.addFiles(fresh.map((f) => ({ id: f.props.fileId, mimeType: f.props.mimeType, dataURL: f.props.dataURL, created: Date.now() })));
        }
      }),
    [load, merge, api, ideaId],
  );

  // what the user draws: saved shortly after, merged with what the agent did meanwhile
  const save = useCallback(async () => {
    if (!api || readOnly) return;
    for (let attempt = 0; attempt < 4; attempt++) {
      const got: Entity | null = await call('entities.get', { collection: 'ideas', id: ideaId });
      if (!got) return;
      const remote = restoreElements(got.props.elements ?? [], null, { repairBindings: true });
      const merged = reconcileElements(api.getSceneElementsIncludingDeleted(), remote as any, api.getAppState());
      try {
        await call('entities.save', { collection: 'ideas', id: ideaId, props: { ...got.props, elements: merged }, ifHash: got.hash });
        lastSig.current = sig(merged);
        return;
      } catch (e) {
        if (!/hash|changed|conflict/i.test((e as Error).message)) return setError((e as Error).message);
      }
    }
  }, [api, ideaId, readOnly]);

  const onChange = useCallback(
    (elements: readonly any[], _state: unknown, files: Record<string, any>) => {
      if (readOnly) return;
      for (const f of Object.values(files ?? {})) {
        if (savedFiles.current.has(f.id)) continue;
        savedFiles.current.add(f.id);
        call('entities.save', { collection: 'idea_files', props: { idea: ideaId, scope: `ideas/${ideaId}`, fileId: f.id, mimeType: f.mimeType, dataURL: f.dataURL } }).catch((e) => setError(`The file was not kept: ${(e as Error).message}`));
      }
      if (sig(elements) === lastSig.current) return;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(save, 700);
    },
    [save, readOnly, ideaId],
  );

  const act = (fn: () => Promise<unknown>) => fn().then(() => setError(null), (e) => setError((e as Error).message));
  const decisions: Decision[] = idea?.props.decisions ?? [];
  const open = openCount(idea?.props.elements ?? [], decisions);
  // from the Outline: the Board, with these cards in view (one: selected)
  const show = (ids: string[]) => {
    const els = api?.getSceneElements().filter((e: any) => ids.includes(e.id)) ?? [];
    if (!els.length) return flash('That is no longer on the board');
    setView('board');
    if (els.length === 1) api.updateScene({ appState: { selectedElementIds: { [els[0].id]: true } }, captureUpdate: CaptureUpdateAction.NEVER });
    setTimeout(() => focus(api, els, true), 30);
  };
  const lastRemoval = useMemo(() => changes.find((c) => c.props.kind === 'remove' && c.props.by !== 'You' && !c.props.undone && Date.now() - Date.parse(c.props.at) < 120_000), [changes]);
  const [title, setTitle] = useState<string | null>(null);

  const wrapUp = () => act(async () => flash(`Written to the note ${(await tool<{ note: string }>('ideaboard.wrap_up', { idea: ideaId })).note}`));

  return (
    <div className="ib">
      <header className="ib-head">
        <label className="sr-only" htmlFor="ib-title">Title</label>
        <input id="ib-title" className="ib-title" value={title ?? idea?.props.title ?? ''} disabled={!idea || readOnly} onChange={(e) => setTitle(e.target.value)} onBlur={() => title !== null && title.trim() && idea && title.trim() !== idea.props.title && act(async () => { await call('entities.save', { collection: 'ideas', id: idea.id, props: { ...idea.props, title: title.trim() }, ifHash: idea.hash }); setTitle(null); })} />
        <span className="ib-pill">{readOnly ? `Planned in ${ws?.props.name ?? 'its workspace'}` : ws ? `In ${ws.props.name}` : 'On Home'}</span>
        <span className="ib-grow" />
        <div className="ib-tabs" role="tablist" aria-label="View">
          <button role="tab" aria-selected={view === 'outline'} className={view === 'outline' ? 'on' : ''} onClick={() => setView('outline')}>Outline{open ? <span className="ib-badge" title={`${open} open`}>{open} open</span> : null}</button>
          <button role="tab" aria-selected={view === 'board'} className={view === 'board' ? 'on' : ''} onClick={() => setView('board')}>Board</button>
        </div>
        {view === 'board' && !readOnly && <button className="ib-btn" title="Lay the board out in columns: each question with its cards under it" onClick={() => act(async () => { await tool('ideaboard.tidy', { idea: ideaId }); flash('Tidied into columns. Undo it in History'); })}>Tidy up</button>}
        <button className={`ib-btn${panel === 'history' ? ' on' : ''}`} onClick={() => setPanel(panel === 'history' ? null : 'history')}>History</button>
        <button className="ib-btn" onClick={wrapUp} disabled={!idea}>Wrap up</button>
        {!readOnly && idea && <button className="ib-btn primary" onClick={() => setMoving(true)}>{idea.props.level === 'workspace' ? 'Plan it' : 'Move to a workspace'}</button>}
      </header>
      {error && <div className="ib-error" role="alert">{error} <button className="ib-link" onClick={() => setError(null)}>Dismiss</button></div>}
      <div className="ib-body">
        <div className="ib-canvas">
          <Excalidraw
            excalidrawAPI={setApi}
            theme={init.scheme}
            viewModeEnabled={readOnly}
            onChange={onChange}
            UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, toggleTheme: false, export: false, saveAsImage: true } }}
          />
          {view === 'outline' && (
            <div className="ib-outline" role="tabpanel" aria-label="Outline">
              <Outline elements={idea?.props.elements ?? []} decisions={decisions} brief={idea?.props.brief} readOnly={readOnly} show={show} decide={(args) => act(async () => { const r = await tool<{ sent?: number }>('ideaboard.decide', { idea: ideaId, ...args }); if (r?.sent) flash(`Nothing left open: your ${r.sent === 1 ? 'answer went' : `${r.sent} answers went`} to Drydock`); })} send={() => act(async () => { const r = await tool<{ sent: number }>('ideaboard.send', { idea: ideaId }); flash(r.sent ? `Sent ${r.sent === 1 ? 'your answer' : `${r.sent} answers`} to Drydock` : 'Nothing to send'); })} />
            </div>
          )}
          {lastRemoval && (
            <div className="ib-toast" role="status">
              <span>{lastRemoval.props.by} {lastRemoval.props.summary.replace(/^Removed/, 'removed')}{lastRemoval.props.why ? `: ${lastRemoval.props.why}` : ''}</span>
              <button className="ib-link" onClick={() => act(() => tool('ideaboard.undo', { change: lastRemoval.id }))}>Undo</button>
            </div>
          )}
          {note && <div className="ib-toast" role="status">{note}</div>}
        </div>
        {panel === 'history' && (
          <aside className="ib-panel" aria-label="History">
            <div className="ib-panel-head"><b>History</b><button className="ib-x" aria-label="Close" onClick={() => setPanel(null)}>×</button></div>
            {!changes.length && <p className="ib-muted">Nothing yet. Every change an agent makes is listed here, and can be undone.</p>}
            {changes.map((c) => (
              <div key={c.id} className={`ib-change${c.props.undone ? ' undone' : ''}`}>
                <div><b>{c.props.by}</b> <span className="ib-muted">{when(c.props.at)}</span></div>
                <div>{c.props.summary}{c.props.why ? <span className="ib-muted"> · {c.props.why}</span> : null}</div>
                {!readOnly && !c.props.undone && c.props.kind !== 'undo' && <button className="ib-link" onClick={() => act(() => tool('ideaboard.undo', { change: c.id }))}>Undo</button>}
                {c.props.undone && <span className="ib-muted">Undone</span>}
              </div>
            ))}
          </aside>
        )}
      </div>
      {moving && idea && <MoveDialog idea={idea} ws={ws} close={() => setMoving(false)} done={(msg) => (setMoving(false), flash(msg), load())} />}
    </div>
  );
}

/** Take the idea into a workspace: one there is, or a new one (the shell's form, filled in from the idea). */
function MoveDialog({ idea, ws, close, done }: { idea: Entity; ws: Entity | null; close: () => void; done: (msg: string) => void }) {
  const [list, setList] = useState<Entity[]>([]);
  const [mode, setMode] = useState<'here' | 'existing' | 'new'>(ws ? 'here' : 'existing');
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    call<Entity[]>('entities.query', { collection: 'workspaces', where: { status: 'active' }, limit: 200 }).then((l) => {
      const others = l.filter((w) => w.id !== ws?.id);
      setList(others);
      setTarget(others[0]?.id ?? '');
      if (!ws && !others.length) setMode('new');
    });
  }, [ws]);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      if (mode === 'new') {
        const s = await tool<{ markdown: string; summary: string }>('ideaboard.summary', { idea: idea.id });
        newWorkspace(
          { name: idea.props.title, description: s.summary || '', context: `This workspace starts from the idea “${idea.props.title}”, talked through on its board. What was settled there:\n\n${s.markdown}\n\nDraft the Brief from it and ask only what it leaves open. Once the Brief is approved, plan its phases with plan.propose, each card with its acceptance criteria.` },
          { tool: 'ideaboard.move', args: { idea: idea.id, fresh: true } },
        );
        return close();
      }
      const to = mode === 'here' ? ws!.id : target;
      await tool('ideaboard.move', { idea: idea.id, workspace: to });
      done(`Taken into ${mode === 'here' ? ws!.props.name : list.find((w) => w.id === to)?.props.name}: its PM is planning it`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="ib-modal" role="dialog" aria-modal="true" aria-labelledby="ib-move-h">
      <div className="ib-dialog">
        <h2 id="ib-move-h">{ws ? 'Plan this idea' : 'Move to a workspace'}</h2>
        <p className="ib-muted">Its PM takes in what was decided here, works out the approach, and plans it as new phases for you to approve. The board stays as it was decided.</p>
        {ws && (
          <label className="ib-choice"><input type="radio" name="to" checked={mode === 'here'} onChange={() => setMode('here')} /> In {ws.props.name}, where it is</label>
        )}
        <label className="ib-choice"><input type="radio" name="to" checked={mode === 'existing'} disabled={!list.length} onChange={() => setMode('existing')} /> {ws ? 'In another workspace' : 'A workspace there is'}</label>
        {mode === 'existing' && (
          <>
            <label className="sr-only" htmlFor="ib-ws">Workspace</label>
            <select id="ib-ws" className="ib-input" value={target} onChange={(e) => setTarget(e.target.value)}>
              {list.map((w) => <option key={w.id} value={w.id}>{w.props.name}</option>)}
            </select>
          </>
        )}
        <label className="ib-choice"><input type="radio" name="to" checked={mode === 'new'} onChange={() => setMode('new')} /> A new workspace</label>
        {mode === 'new' && <p className="ib-muted">The new-workspace form opens, filled in from this idea: you choose its folder there.</p>}
        {error && <div className="ib-error">{error}</div>}
        <div className="ib-row">
          <button className="ib-btn" onClick={close}>Cancel</button>
          <button className="ib-btn primary" disabled={busy || (mode === 'existing' && !target)} onClick={go}>{mode === 'new' ? 'Continue' : busy ? 'Moving…' : 'Plan it there'}</button>
        </div>
      </div>
    </div>
  );
}

ready.then((init) => {
  if (!init.params[0]) {
    document.body.textContent = 'No idea named.';
    return;
  }
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <Board init={init} />
    </StrictMode>,
  );
});
