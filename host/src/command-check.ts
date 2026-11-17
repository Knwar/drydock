// Which shell commands an agent may run without asking: ones that only read.
// A command is split on ; && || and | and every part must start with a
// reading program used in a reading way. Anything that could write, delete,
// install or run something hidden (redirection to a file, $(...), backticks,
// sed -i, find -exec, awk, xargs) is not read-only, and the user is asked.

const READERS = new Set(['cd', 'ls', 'cat', 'head', 'tail', 'wc', 'grep', 'egrep', 'fgrep', 'rg', 'sort', 'uniq', 'cut', 'tr', 'echo', 'printf', 'pwd', 'file', 'stat', 'tree', 'jq', 'diff', 'basename', 'dirname', 'realpath', 'which', 'du', 'nl', 'column', 'true', 'test', '[']);
const GIT_READERS = new Set(['status', 'log', 'show', 'diff', 'rev-parse', 'ls-files', 'ls-tree', 'grep', 'fetch', 'blame', 'describe', 'shortlog', 'merge-base', 'cat-file', 'rev-list', 'reflog']);
/** git subcommands that only read when they list, and write when given a name */
const GIT_LISTERS: Record<string, RegExp> = { branch: /^(-[arvl]+|--(all|remotes|list|verbose|contains|merged|no-merged|show-current)(=\S+)?|--format=\S+)$/, remote: /^(-v|--verbose|show|get-url)$/, tag: /^(-l|--list|--contains|--sort=\S+)$/, stash: /^(list|show)$/, worktree: /^list$/, config: /^(--get|--get-all|--list|-l)$/ };

/** A command split on ; & && || | and newlines, outside quotes (the & of 2>&1 is a redirection, not a split). */
function partsOf(c: string): string[] {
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
const unquoted = (c: string) => c.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, '""');

/** The words of a command part, quotes kept together (enough to see the program and its flags). */
function words(part: string): string[] {
  return part.match(/'[^']*'|"(?:[^"\\]|\\.)*"|\S+/g) ?? [];
}

export function readOnlyCommand(command: string): boolean {
  const c = command.trim();
  if (!c || c.length > 4000) return false;
  // anything that runs a hidden command, or writes through redirection (2>&1 and 2>/dev/null are fine)
  if (/`|\$\(|<\(|>\(/.test(c)) return false;
  const bare = unquoted(c);
  if (/(^|[^0-9&])>{1,2}(?!&)/.test(bare.replace(/\b2>&1\b/g, '').replace(/\b[12]?>\s*\/dev\/null\b/g, ''))) return false;
  // shell control flow is a script, not a command
  if (/(^|[;&|\s])(for|while|until|if|function|eval|exec|source|sudo)\b/.test(bare)) return false;
  const parts = partsOf(c);
  return parts.every((part) => {
    const w = words(part).filter((x, i, all) => !(i < all.length - 1 && /^[A-Z_][A-Z0-9_]*=\S*$/.test(x) && all.slice(0, i).every((y) => /^[A-Z_][A-Z0-9_]*=/.test(y))));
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
