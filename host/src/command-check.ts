// Which shell commands an agent may run without asking: ones that only read,
// anywhere; and, in a worktree Drydock made for its work, ones that stay in it.
// A command is split on ; && || and | and every part must start with a
// reading program used in a reading way. Anything that could write, delete,
// install or run something hidden (redirection to a file, backticks, sed -i,
// find -exec, awk, xargs) is not read-only, and the user is asked. $(...) and
// loops are read-only when everything in them is.
import { posix } from 'node:path';

const READERS = new Set(['read', 'cd', 'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'egrep', 'fgrep', 'rg', 'sort', 'uniq', 'cut', 'tr', 'echo', 'printf', 'pwd', 'file', 'stat', 'tree', 'jq', 'diff', 'basename', 'dirname', 'realpath', 'which', 'du', 'nl', 'column', 'true', 'test', '[']);
const GIT_READERS = new Set(['status', 'log', 'show', 'diff', 'rev-parse', 'ls-files', 'ls-tree', 'grep', 'fetch', 'blame', 'describe', 'shortlog', 'merge-base', 'cat-file', 'rev-list', 'reflog']);
/** git subcommands that only read when they list, and write when given a name */
const GIT_LISTERS: Record<string, RegExp> = { branch: /^(-[arvl]+|--(all|remotes|list|verbose|contains|merged|no-merged|show-current)(=\S+)?|--format=\S+)$/, remote: /^(-v|--verbose|show|get-url)$/, tag: /^(-l|--list|--contains|--sort=\S+)$/, stash: /^(list|show)$/, worktree: /^list$/, config: /^(--get|--get-all|--list|-l)$/ };

/** A command split on ; & && || | and newlines, outside quotes (the & of 2>&1 is a redirection, not a split). */
export function partsOf(c: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q: string | null = null;
  for (let i = 0; i < c.length; i++) {
    const ch = c[i];
    if (q) {
      if (ch === '\\' && q === '"') cur += ch + (c[++i] ?? '');
      else (ch === q && (q = null), (cur += ch));
      continue;
    }
    if (ch === "'" || ch === '"') (q = ch), (cur += ch);
    else if (ch === '\\') cur += ch + (c[++i] ?? '');
    else if (ch === ';' || ch === '\n' || ch === '|' || (ch === '&' && c[i - 1] !== '>')) {
      if ((ch === '&' && c[i + 1] === '&') || (ch === '|' && c[i + 1] === '|')) i++;
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out.filter(Boolean);
}

/** The text outside quotes, for checks that quoted patterns must not trip. */
export const unquoted = (c: string) => c.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, '""');

/** The words of a command part, quotes kept together (enough to see the program and its flags). */
export function words(part: string): string[] {
  return part.match(/'[^']*'|"(?:[^"\\]|\\.)*"|\S+/g) ?? [];
}

/** The $(...) of a command (outside single quotes), each replaced by a plain word, and the commands they held; null when one is not closed. */
export function substitutions(c: string): { outer: string; inner: string[] } | null {
  let outer = '';
  const inner: string[] = [];
  let q: string | null = null;
  for (let i = 0; i < c.length; i++) {
    const ch = c[i];
    if (q === "'") {
      if (ch === "'") q = null;
      outer += ch;
      continue;
    }
    if (ch === '\\') {
      outer += ch + (c[++i] ?? '');
      continue;
    }
    if (ch === '"') q = q ? null : '"';
    else if (ch === "'" && !q) q = "'";
    if (ch === '$' && c[i + 1] === '(' && c[i + 2] !== '(') {
      let depth = 1;
      let j = i + 2;
      let iq: string | null = null;
      for (; j < c.length && depth; j++) {
        const x = c[j];
        if (iq) {
          if (x === '\\' && iq === '"') j++;
          else if (x === iq) iq = null;
        } else if (x === "'" || x === '"') iq = x;
        else if (x === '\\') j++;
        else if (x === '(') depth++;
        else if (x === ')') depth--;
      }
      if (depth) return null;
      inner.push(c.slice(i + 2, j - 1));
      outer += 'X';
      i = j - 1;
      continue;
    }
    outer += ch;
  }
  return { outer, inner };
}

/** The words of a part with a loop's or condition's keywords and leading assignments taken off: what it runs. null when it runs nothing (done, fi, for x in …, n=…). */
export function program(part: string): string[] | null {
  let w = words(part.replace(/^[({\s]+|[)}\s]+$/g, ''));
  while (['do', 'then', 'else', 'elif', 'if', 'while', 'until', '!'].includes(w[0])) w = w.slice(1);
  if (w.length === 1 && ['done', 'fi', 'do', 'then', 'else'].includes(w[0])) return null;
  // the words of a for loop are data; their $(...) were checked already
  if (w[0] === 'for' && /^[A-Za-z_]\w*$/.test(w[1] ?? '') && (w.length === 2 || w[2] === 'in')) return null;
  const at = w.findIndex((x) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(x));
  return at === -1 ? null : w.slice(at);
}

export function readOnlyCommand(command: string): boolean {
  const c0 = command.trim();
  if (!c0 || c0.length > 4000) return false;
  const s = substitutions(c0);
  if (!s || !s.inner.every(readOnlyCommand)) return false;
  const c = s.outer;
  // anything that runs a hidden command, or writes through redirection (2>&1 and 2>/dev/null are fine)
  if (/`|\$\(|<\(|>\(/.test(c)) return false;
  const bare = unquoted(c);
  if (/(^|[^0-9&])>{1,2}(?!&)/.test(bare.replace(/\b2>&1\b/g, '').replace(/\b[12]?>\s*\/dev\/null\b/g, ''))) return false;
  // a script hidden in a string, or one run with more rights
  if (/(^|[;&|\s])(case|function|eval|exec|source|sudo)\b/.test(bare)) return false;
  const parts = partsOf(c);
  return parts.every((part) => {
    const w = program(part);
    if (!w) return true;
    const [prog, ...args] = w;
    if (!prog) return false;
    if (prog === 'git') {
      const rest = args.filter((a, i) => !(a === '-C' || args[i - 1] === '-C' || a === '--no-pager'));
      const sub = rest[0];
      if (!sub) return false;
      if (GIT_READERS.has(sub)) return !rest.some((a) => /^--(output|ext-diff)/.test(a));
      const lister = GIT_LISTERS[sub];
      return !!lister && rest.slice(1).every((a) => lister.test(a) || (sub === 'remote' && rest[1] === 'get-url') || (sub === 'stash' && rest[1] === 'show') || (sub === 'config' && !a.startsWith('-') && rest[1]?.startsWith('--get')));
    }
    if (prog === 'sed') return args.some((a) => /^-[a-zA-Z]*n/.test(a)) && !args.some((a) => /^-[a-zA-Z]*i|^--in-place/.test(a)) && !/\bw\s|[;}]\s*w\b|\/w\s/.test(part);
    if (prog === 'find') return !args.some((a) => /^-(exec|execdir|ok|okdir|delete|fprint|fprintf|fls)$/.test(a));
    if (prog === 'sort') return !args.some((a) => /^-o|^--output/.test(a));
    return READERS.has(prog);
  });
}

/** Programs that reach past a folder however they are called: other machines, more rights, other processes, the desktop. */
const REACHES_OUT = new Set(['sudo', 'su', 'doas', 'ssh', 'scp', 'rsync', 'osascript', 'open', 'launchctl', 'crontab', 'security', 'defaults', 'kill', 'killall', 'pkill', 'shutdown', 'reboot', 'dd', 'mkfs', 'diskutil', 'eval', 'source', '.']);
/** git that changes what every checkout of the repo shares (a worktree shares refs, remotes and config with the user's checkout). */
const GIT_SHARED: Record<string, (args: string[]) => boolean> = {
  push: () => true,
  'update-ref': () => true,
  'symbolic-ref': () => true,
  'filter-branch': () => true,
  replace: () => true,
  gc: () => true,
  prune: () => true,
  branch: (a) => a.some((x) => /^-[a-zA-Z]*[dDfmMcC]|^--(delete|force|move|copy|set-upstream-to|unset-upstream)/.test(x)),
  checkout: (a) => a.some((x) => /^-[a-zA-Z]*B/.test(x)),
  switch: (a) => a.some((x) => /^-[a-zA-Z]*C|^--force-create/.test(x)),
  tag: (a) => a.length > 0 && !a.every((x) => GIT_LISTERS.tag.test(x)),
  remote: (a) => a.length > 0 && !a.every((x) => GIT_LISTERS.remote.test(x)),
  config: (a) => !a.some((x) => GIT_LISTERS.config.test(x)),
  // removing or moving one is fine: its path is checked like any other (one it made in temp, or inside)
  worktree: (a) => /^(prune|lock|unlock|repair)$/.test(a[0] ?? ''),
  // the stash is shared: dropping a named one (its own) is fine, the top one or all of them is not
  stash: (a) => a[0] === 'clear' || (a[0] === 'drop' && a.length < 2),
};
/** Where a command may write besides its own folder: the temp folders. */
const TEMP = ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders', '/dev/null', '/dev/stdout', '/dev/stderr', '/dev/stdin', '/dev/fd'];

/**
 * A command that stays inside `dir`, a worktree Drydock made for an agent's
 * work (held for review before it lands): it may build, test, edit and commit
 * there. It asks when it names a path outside (but temp), the home folder or
 * `..`, pipes text into a shell, runs a program in REACHES_OUT, or changes git
 * the user's checkout shares (push, branches but its own, remotes, config).
 * A check of what a command says, not a wall: a script it writes can still
 * reach out (the sandbox in docs/agent-safety-plan.md is the wall).
 */
export function staysInside(command: string, dir: string): boolean {
  const c = command.trim();
  if (!c || c.length > 20_000) return false;
  const root = posix.normalize(dir).replace(/\/$/, '');
  const inside = (p: string) => {
    const at = posix.normalize(p);
    return [root, ...TEMP].some((r) => at === r || at.startsWith(r + '/'));
  };
  if (/(^|[\s=:'"(])~|\$\{?HOME\b/.test(c)) return false;
  // paths outside quotes, and quoted words that are only a path
  const bare = unquoted(c);
  if (/(^|[\s=:/(<>])\.\.(\/|[\s;&|)]|$)/.test(bare)) return false;
  // (// is a comment in the code a script carries, not a path)
  for (const m of bare.matchAll(/(?:^|[\s=:(<>])(\/[^\s;&|()<>]*)/g)) if (!m[1].startsWith('//') && !inside(m[1])) return false;
  for (const m of c.matchAll(/(['"])([/~][\w.\-/@+ ]*)\1/g)) if (m[2].startsWith('~') || (!m[2].startsWith('//') && !inside(m[2]))) return false;
  if (/\|\s*(\S*\/)?(ba|z|da|k|fi)?sh\b/.test(bare)) return false;
  const s = substitutions(c);
  if (!s || !s.inner.every((x) => staysInside(x, dir))) return false;
  return partsOf(s.outer).every((part) => {
    const w = program(part);
    if (!w) return true;
    const [prog, ...args] = w;
    if (REACHES_OUT.has(prog) || /(^|\/)(ba|z|da|k|fi)?sh$/.test(prog) && args.some((a) => a === '-c')) return false;
    if (prog !== 'git') return true;
    // git's own options come before the subcommand; -c sets config, some of which runs things (a pager, an ssh command)
    let i = 0;
    while (i < args.length && args[i].startsWith('-')) {
      if (args[i] === '-c' && !/^(advice|color|log|format|status|init|user)\./.test(args[i + 1] ?? '')) return false;
      i += args[i] === '-C' || args[i] === '-c' ? 2 : 1;
    }
    const [sub, ...subArgs] = args.slice(i);
    return !sub || !GIT_SHARED[sub]?.(subArgs);
  });
}
