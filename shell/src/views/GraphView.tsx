// The notes as a graph, as in Obsidian: one dot per note, a line per
// [[link]]. A small force layout (no library): notes push apart, links pull
// together. Scroll to zoom, drag the background to pan, hover to see a note's
// neighbours, click to open it. Notes linked but not made yet are faded.
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, useQuery } from '../lib/api';
import { baseName, follow } from '../lib/notes';
import { go } from '../lib/router';

interface P {
  id: string;
  missing: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  degree: number;
}

const STEPS = 400;

function layout(nodes: P[], edges: [number, number][], step: number): void {
  const cool = 1 - step / STEPS;
  for (let i = 0; i < nodes.length; i++)
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i];
      const b = nodes[j];
      let dx = a.x - b.x;
      let dy = a.y - b.y;
      const d2 = dx * dx + dy * dy || 0.01;
      const f = 500 / d2;
      dx *= f;
      dy *= f;
      a.vx += dx;
      a.vy += dy;
      b.vx -= dx;
      b.vy -= dy;
    }
  for (const [i, j] of edges) {
    const a = nodes[i];
    const b = nodes[j];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const d = Math.sqrt(dx * dx + dy * dy) || 1;
    const f = (d - 60) * 0.03;
    a.vx += (dx / d) * f;
    a.vy += (dy / d) * f;
    b.vx -= (dx / d) * f;
    b.vy -= (dy / d) * f;
  }
  for (const n of nodes) {
    n.vx -= n.x * 0.02; // a pull to the middle keeps islands in view
    n.vy -= n.y * 0.02;
    n.x += Math.max(-20, Math.min(20, n.vx)) * cool;
    n.y += Math.max(-20, Math.min(20, n.vy)) * cool;
    n.vx *= 0.5;
    n.vy *= 0.5;
  }
}

export function GraphView() {
  const graph = useQuery(() => api.call('notes.graph'), [], ['notes']);
  const [frame, setFrame] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const svg = useRef<SVGSVGElement>(null);
  const pan = useRef<{ x: number; y: number } | null>(null);

  const { nodes, edges } = useMemo(() => {
    const g = graph.data ?? { nodes: [], edges: [] };
    const index = new Map(g.nodes.map((n, i) => [n.id, i]));
    const nodes: P[] = g.nodes.map((n, i) => {
      const a = (i / Math.max(1, g.nodes.length)) * Math.PI * 2;
      const r = 40 + 8 * Math.sqrt(g.nodes.length);
      return { ...n, x: Math.cos(a) * r, y: Math.sin(a) * r, vx: 0, vy: 0, degree: 0 };
    });
    const edges = g.edges.map((e) => [index.get(e.from)!, index.get(e.to)!] as [number, number]).filter(([a, b]) => a !== undefined && b !== undefined);
    for (const [a, b] of edges) {
      nodes[a].degree++;
      nodes[b].degree++;
    }
    return { nodes, edges };
  }, [graph.data]);

  /** Scale and centre the view so every note is on screen. */
  const fit = () => {
    if (!nodes.length || !svg.current) return;
    const xs = nodes.map((n) => n.x);
    const ys = nodes.map((n) => n.y);
    const w = Math.max(...xs) - Math.min(...xs) + 120;
    const h = Math.max(...ys) - Math.min(...ys) + 80;
    const k = Math.max(0.2, Math.min(2.5, Math.min(svg.current.clientWidth / w, svg.current.clientHeight / h)));
    const cx = (Math.max(...xs) + Math.min(...xs)) / 2;
    const cy = (Math.max(...ys) + Math.min(...ys)) / 2;
    setView({ x: -cx * k, y: -cy * k, k });
  };

  // run the layout for a few hundred frames, drawing as it settles, then fit it to the screen
  useEffect(() => {
    let step = 0;
    let raf = 0;
    const tick = () => {
      for (let i = 0; i < 3 && step < STEPS; i++, step++) layout(nodes, edges, step);
      setFrame((f) => f + 1);
      if (step < STEPS) raf = requestAnimationFrame(tick);
      else fit();
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [nodes, edges]);

  const near = useMemo(() => {
    if (hover === null) return null;
    const s = new Set([hover]);
    for (const [a, b] of edges) if (a === hover) s.add(b);
    else if (b === hover) s.add(a);
    return s;
  }, [hover, edges]);

  const labels = nodes.length <= 80 || view.k > 1.4;
  void frame;

  return (
    <div className="graph">
      <div className="graph-bar">
        <b>Graph</b>
        <span className="muted">{nodes.length} notes · {edges.length} links</span>
        <span className="spacer" />
        <button className="btn" onClick={fit}>Fit</button>
      </div>
      {graph.data && nodes.length === 0 && <p className="muted" style={{ padding: 20 }}>No notes yet. Link notes with [[Name]] and they appear here.</p>}
      <svg
        ref={svg}
        role="img"
        aria-label={`Graph of ${nodes.length} notes and ${edges.length} links`}
        onWheel={(e) => {
          const k = Math.max(0.2, Math.min(5, view.k * (e.deltaY < 0 ? 1.1 : 0.9)));
          setView((v) => ({ ...v, k }));
        }}
        onPointerDown={(e) => {
          if ((e.target as Element).tagName === 'svg') pan.current = { x: e.clientX - view.x, y: e.clientY - view.y };
        }}
        onPointerMove={(e) => pan.current && setView((v) => ({ ...v, x: e.clientX - pan.current!.x, y: e.clientY - pan.current!.y }))}
        onPointerUp={() => (pan.current = null)}
        onPointerLeave={() => (pan.current = null)}
      >
        <g transform={`translate(${(svg.current?.clientWidth ?? 800) / 2 + view.x} ${(svg.current?.clientHeight ?? 600) / 2 + view.y}) scale(${view.k})`}>
          {/* labels keep their size as you zoom */}
          {edges.map(([a, b], i) => (
            <line key={i} x1={nodes[a].x} y1={nodes[a].y} x2={nodes[b].x} y2={nodes[b].y} className={near && near.has(a) && near.has(b) ? 'edge on' : near ? 'edge dim' : 'edge'} />
          ))}
          {nodes.map((n, i) => (
            <g
              key={n.id}
              transform={`translate(${n.x} ${n.y})`}
              className={`node${n.missing ? ' missing' : ''}${near && !near.has(i) ? ' dim' : ''}${hover === i ? ' on' : ''}`}
              onPointerEnter={() => setHover(i)}
              onPointerLeave={() => setHover(null)}
              onClick={() => (n.missing ? follow(n.id) : go('notes', n.id))}
              tabIndex={0}
              role="link"
              aria-label={baseName(n.id)}
              onKeyDown={(e) => e.key === 'Enter' && (n.missing ? follow(n.id) : go('notes', n.id))}
            >
              <circle r={(4 + Math.sqrt(n.degree) * 2) / Math.sqrt(view.k)} />
              {(labels || hover === i || near?.has(i)) && <text y={-10 - Math.sqrt(n.degree) * 2} style={{ fontSize: 11 / view.k }}>{baseName(n.id)}</text>}
            </g>
          ))}
        </g>
      </svg>
    </div>
  );
}
