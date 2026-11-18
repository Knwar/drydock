// A small YAML reader and writer: block maps and lists, plain and quoted
// scalars, flow lists ([a, b]) and comments. Enough for compose files and
// drydock.deploy.yaml; a package carries no npm dependencies.

type Value = string | number | boolean | null | Value[] | { [k: string]: Value };

interface Line {
  indent: number;
  text: string;
}

const scalar = (raw: string): Value => {
  const s = raw.trim();
  if (s === '' || s === '~' || s === 'null') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    const inner = s.slice(1, -1);
    return s.startsWith('"') ? inner.replace(/\\"/g, '"').replace(/\\n/g, '\n').replace(/\\\\/g, '\\') : inner.replace(/''/g, "'");
  }
  if (s.startsWith('[') && s.endsWith(']')) {
    const body = s.slice(1, -1).trim();
    return body ? splitFlow(body).map(scalar) : [];
  }
  if (s.startsWith('{') && s.endsWith('}')) {
    const out: Record<string, Value> = {};
    for (const part of splitFlow(s.slice(1, -1))) {
      const i = part.indexOf(':');
      if (i > 0) out[part.slice(0, i).trim()] = scalar(part.slice(i + 1));
    }
    return out;
  }
  return s;
};

/** Split a flow collection's body on commas outside quotes and brackets. */
function splitFlow(body: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let q: string | null = null;
  let cur = '';
  for (const ch of body) {
    if (q) {
      cur += ch;
      if (ch === q) q = null;
    } else if (ch === '"' || ch === "'") {
      q = ch;
      cur += ch;
    } else if (ch === '[' || ch === '{') {
      depth++;
      cur += ch;
    } else if (ch === ']' || ch === '}') {
      depth--;
      cur += ch;
    } else if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** A line without its comment (a # outside quotes, after a space or at the start). */
function uncomment(text: string): string {
  let q: string | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === q) q = null;
    } else if (ch === '"' || ch === "'") q = ch;
    else if (ch === '#' && (i === 0 || /\s/.test(text[i - 1]))) return text.slice(0, i).trimEnd();
  }
  return text.trimEnd();
}

/** The key of a `key: value` line, when it is one. */
function keyOf(text: string): { key: string; rest: string } | null {
  const m = /^("[^"]*"|'[^']*'|[^\s:'"][^:]*?)\s*:(\s+|$)(.*)$/.exec(text);
  if (!m) return null;
  return { key: String(scalar(m[1])), rest: m[3] };
}

export function parse(src: string): any {
  const lines: Line[] = [];
  for (const raw of src.replace(/\t/g, '  ').split(/\r?\n/)) {
    if (/^\s*(---|\.\.\.)\s*$/.test(raw)) continue;
    const text = uncomment(raw);
    if (!text.trim()) continue;
    lines.push({ indent: text.length - text.trimStart().length, text: text.trim() });
  }
  let i = 0;
  const block = (indent: number): Value => {
    if (i >= lines.length) return null;
    if (lines[i].text.startsWith('- ') || lines[i].text === '-') {
      const list: Value[] = [];
      while (i < lines.length && lines[i].indent === indent && (lines[i].text.startsWith('- ') || lines[i].text === '-')) {
        const item = lines[i].text.slice(1).trim();
        const inner = indent + 2;
        if (!item) {
          i++;
          list.push(i < lines.length && lines[i].indent > indent ? block(lines[i].indent) : null);
        } else if (keyOf(item) && !item.startsWith('"') && !item.startsWith("'")) {
          // "- key: value" starts a map, the rest of it indented under
          lines[i] = { indent: inner, text: item };
          list.push(block(inner));
        } else {
          i++;
          list.push(scalar(item));
        }
      }
      return list;
    }
    const map: Record<string, Value> = {};
    while (i < lines.length && lines[i].indent === indent) {
      const kv = keyOf(lines[i].text);
      if (!kv) {
        i++;
        continue;
      }
      i++;
      if (kv.rest === '|' || kv.rest === '>' || kv.rest === '|-' || kv.rest === '>-') {
        const parts: string[] = [];
        while (i < lines.length && lines[i].indent > indent) parts.push(lines[i++].text);
        map[kv.key] = kv.rest.startsWith('|') ? parts.join('\n') : parts.join(' ');
      } else if (kv.rest !== '') map[kv.key] = scalar(kv.rest);
      else if (i < lines.length && (lines[i].indent > indent || (lines[i].indent === indent && lines[i].text.startsWith('- ')))) map[kv.key] = block(lines[i].indent);
      else map[kv.key] = null;
    }
    return map;
  };
  return lines.length ? block(lines[0].indent) : null;
}

const plain = (s: string) => /^[A-Za-z0-9_./$@%+-][A-Za-z0-9_ ./$@%+=,()-]*$/.test(s) && !/^(true|false|null|~|-?\d+(\.\d+)?)$/.test(s) && !s.endsWith(' ');

const emitScalar = (v: Value): string => {
  if (v === null) return 'null';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  const s = String(v);
  return plain(s) ? s : JSON.stringify(s);
};

export function stringify(v: any, indent = 0): string {
  const pad = ' '.repeat(indent);
  if (Array.isArray(v)) {
    if (!v.length) return `${pad}[]\n`;
    return v
      .map((x) => {
        if (x && typeof x === 'object' && !Array.isArray(x)) {
          const inner = stringify(x, indent + 2);
          return `${pad}- ${inner.trimStart()}`;
        }
        return `${pad}- ${emitScalar(x)}\n`;
      })
      .join('');
  }
  if (v && typeof v === 'object') {
    return Object.entries(v)
      .filter(([, x]) => x !== undefined)
      .map(([k, x]) => {
        const key = plain(k) ? k : JSON.stringify(k);
        if (Array.isArray(x)) return x.length ? `${pad}${key}:\n${stringify(x, indent + 2)}` : `${pad}${key}: []\n`;
        if (x && typeof x === 'object') return Object.keys(x).length ? `${pad}${key}:\n${stringify(x, indent + 2)}` : `${pad}${key}: {}\n`;
        return `${pad}${key}: ${emitScalar(x as Value)}\n`;
      })
      .join('');
  }
  return `${pad}${emitScalar(v)}\n`;
}
