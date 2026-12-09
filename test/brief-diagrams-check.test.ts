// Visual brief's own checks on a drawing (no daemon): what is removed before a
// diagram is kept, and what the layout check reports. The check is a port of
// part of diagram-design's verify_geometry.py: it must stay quiet on the
// skill's own examples, which pass the original.
import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { clean, extractHtml } from '../packages/brief-diagrams/src/clean.js';
import { checkLayout } from '../packages/brief-diagrams/src/layout.js';

const ASSETS = join(import.meta.dirname, '..', 'packages', 'brief-diagrams', 'skills', 'diagram-design', 'assets');
const svg = (body: string, vb = '0 0 400 200') => `<!DOCTYPE html><html><head></head><body><svg viewBox="${vb}" xmlns="http://www.w3.org/2000/svg">${body}</svg></body></html>`;
const node = (x: number, y: number, label: string, w = 100, h = 60) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#f5f5f5" stroke="#2d3142"/><text x="${x + w / 2}" y="${y + h / 2}" text-anchor="middle">${label}</text>`;

describe('making a drawing safe', () => {
  it('removes scripts, frames, handlers, remote links, fonts and CSS imports, and keeps the drawing', () => {
    const dirty = `<!DOCTYPE html><html><head><link rel="stylesheet" href="https://fonts.googleapis.com/x"><meta http-equiv="refresh" content="0;url=https://x"><style>@import url(https://evil/x.css); .a{background:url(https://evil/p.png)} .b{fill:url(#grad)}</style></head><body>
      <script>fetch('https://x')</script><iframe src="https://x"></iframe><foreignObject><div>hi</div></foreignObject>
      <svg viewBox="0 0 10 10" onload="alert(1)"><a href="javascript:alert(1)"><rect width="5" height="5" style="fill:url(https://evil/q)" marker-end="url(#arrow)"/></a><use xlink:href="https://evil/s.svg#x"/><use href="#local"/></svg>
      <form action="https://x"><input name="a"></form></body></html>`;
    const { html, removed } = clean(dirty);
    assert.doesNotMatch(html, /<script|<iframe|<link|<meta|<form|<input|foreignObject|onload|javascript:|https?:\/\/|@import/i);
    assert.match(html, /url\(#grad\)/, 'local references stay');
    assert.match(html, /marker-end="url\(#arrow\)"/);
    assert.match(html, /href="#local"/);
    assert.ok(removed.includes('script') && removed.includes('event handlers') && removed.includes('outside links'));
  });

  it('finds the document in a reply: fenced, whole, or a bare svg put in the template', () => {
    const tpl = '<!DOCTYPE html><html><head></head><body><svg viewBox="0 0 1 1"></svg></body></html>';
    assert.match(extractHtml('Here:\n```html\n<!DOCTYPE html><html><body><svg viewBox="0 0 9 9"></svg></body></html>\n```', tpl), /0 0 9 9/);
    assert.match(extractHtml('<svg viewBox="0 0 7 7"><rect/></svg>', tpl), /<html>[\s\S]*0 0 7 7/);
    assert.throws(() => extractHtml('Sorry, I cannot.', tpl), /did not return a diagram/);
  });

  it('refuses a drawing too big to keep', () => {
    assert.throws(() => clean(`<svg>${'x'.repeat(700_000)}</svg>`), /over the 600 KB/);
  });
});

describe('the layout check', () => {
  it('is quiet on every example the skill ships', () => {
    const files = readdirSync(ASSETS).filter((f) => f.startsWith('example-'));
    assert.ok(files.length > 70);
    for (const f of files) assert.deepEqual(checkLayout(readFileSync(join(ASSETS, f), 'utf8')).map((x) => x.message), [], f);
  });

  it('two boxes partly overlapping, named by their labels, with how far to move', () => {
    const [f] = checkLayout(svg(node(20, 20, 'API') + node(100, 40, 'Cache')));
    assert.equal(f.rule, 'overlap');
    assert.match(f.message, /'API' \(line \d+\) and 'Cache' \(line \d+\) overlap by 20x40px: move 'Cache' right 36px \(to x=136\)/);
    assert.deepEqual(checkLayout(svg(node(10, 10, 'Zone', 300, 150) + node(40, 50, 'Inside'))), [], 'a box inside another is nested, not overlapping');
  });

  it('a label mask under a box drawn after it', () => {
    const fs = checkLayout(svg(`<rect x="90" y="40" width="60" height="12" fill="#f5f5f5"/><text x="120" y="49" text-anchor="middle">calls</text>${node(130, 20, 'DB')}`));
    assert.deepEqual(fs.map((f) => f.rule), ['mask']);
    assert.match(fs[0].message, /the label 'calls' .* under 'DB'/);
  });

  it('a slanted connector, and one running through a box it does not attach to', () => {
    const marker = 'marker-end="url(#arrow)"';
    const fs = checkLayout(svg(`${node(150, 60, 'Middle')}<path d="M 20 90 L 380 90" ${marker}/><line x1="10" y1="10" x2="90" y2="50" ${marker}/>`));
    assert.deepEqual(fs.map((f) => f.rule).sort(), ['slant', 'through']);
    assert.match(fs.find((f) => f.rule === 'through')!.message, /runs through 'Middle'/);
    assert.deepEqual(checkLayout(svg(`${node(20, 60, 'A')}${node(260, 60, 'B')}<path d="M 120 90 H 252" ${marker}/>`)), [], 'a straight arrow between two boxes');
  });

  it('text outside the viewBox, after translate() offsets', () => {
    const fs = checkLayout(svg('<g transform="translate(300 0)"><text x="80" y="100">far away label</text></g>'));
    assert.deepEqual(fs.map((f) => f.rule), ['outside']);
    assert.deepEqual(checkLayout(svg('<g transform="rotate(30)"><text x="900" y="100">skipped</text></g>')), [], 'another transform is not guessed at');
  });
});
