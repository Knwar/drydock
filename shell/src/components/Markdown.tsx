// A small Markdown renderer for agents' messages: headings, paragraphs, lists,
// tables, code blocks, bold, italics, inline code and links. It builds React elements
// from text and never injects HTML, so an agent's words cannot become markup.
import { Fragment, type ReactNode } from 'react';

const INLINE = /(`[^`]+`|\*\*[^*]+\*\*|__[^_]+__|\*[^*\s][^*]*\*|_[^_\s][^_]*_|\[[^\]]+\]\((?:https?:\/\/|#)[^)\s]+\))/g;

function inline(text: string): ReactNode[] {
  return text.split(INLINE).map((part, i) => {
    if (!part) return null;
    if (part.startsWith('`') && part.endsWith('`')) return <code key={i} className="mono md-code">{part.slice(1, -1)}</code>;
    if (/^(\*\*|__).+(\*\*|__)$/.test(part)) return <b key={i}>{part.slice(2, -2)}</b>;
    if (/^[*_].+[*_]$/.test(part)) return <i key={i}>{part.slice(1, -1)}</i>;
    const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
    if (link) return <a key={i} href={link[2]} target={link[2].startsWith('#') ? undefined : '_blank'} rel="noreferrer">{link[1]}</a>;
    return <Fragment key={i}>{part}</Fragment>;
  });
}

export function Markdown({ text }: { text: string }) {
  const out: ReactNode[] = [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('```')) {
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i].startsWith('```'); i++) code.push(lines[i]);
      out.push(<pre key={i} className="mono md-pre">{code.join('\n')}</pre>);
      continue;
    }
    // a table: a row of cells, then a |---|---| line under it
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? '')) {
      const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const head = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i++) rows.push(cells(lines[i]));
      i--;
      out.push(
        <div key={i} className="md-table">
          <table>
            <thead><tr>{head.map((c, j) => <th key={j}>{inline(c)}</th>)}</tr></thead>
            <tbody>{rows.map((r, k) => <tr key={k}>{head.map((_, j) => <td key={j}>{inline(r[j] ?? '')}</td>)}</tr>)}</tbody>
          </table>
        </div>,
      );
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      out.push(<div key={i} className={`md-h md-h${h[1].length}`}>{inline(h[2])}</div>);
      continue;
    }
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: string[] = [];
      for (; i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i]); i++) items.push(lines[i].replace(/^\s*([-*]|\d+\.)\s+/, ''));
      i--;
      const List = ordered ? 'ol' : 'ul';
      out.push(<List key={i} className="md-list">{items.map((it, j) => <li key={j}>{inline(it)}</li>)}</List>);
      continue;
    }
    if (!line.trim()) continue;
    const para: string[] = [line];
    for (; i + 1 < lines.length && lines[i + 1].trim() && !/^(```|#{1,4}\s|\s*([-*]|\d+\.)\s+|\s*\|)/.test(lines[i + 1]); i++) para.push(lines[i + 1]);
    out.push(<p key={i} className="md-p">{para.flatMap((p, j) => (j ? [<br key={`b${j}`} />, ...inline(p)] : inline(p)))}</p>);
  }
  return <div className="md">{out}</div>;
}
