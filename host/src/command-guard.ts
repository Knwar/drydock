// The command guard: what an agent asks to run or to change, checked before
// anyone answers it (its autonomy, the read-only and worktree rules, auto
// mode, the user). Some things are never right for an agent: refused. Some
// may be right but are risky: they always come to the user, with the reason.
// It reads what a command says (split on ; && || | and newlines, inside
// $(...), bash -c, eval, xargs and find -exec, cd followed); a script the
// agent writes and then runs is not seen (the sandbox in
// docs/agent-safety-plan.md is the wall for that).
import { spawnSync } from 'node:child_process';
import { posix } from 'node:path';
import { partsOf, substitutions, unquoted, words } from './command-check.js';
import { onDisk } from './on-disk.js';
import { isMainBranch } from './checkout.js';

export interface Verdict {
  level: 'refuse' | 'ask';
  rule: string;
  reason: string;
}

export interface GuardContext {
  /** the folder the agent works in */
  cwd: string;
  /** the user's home folder */
  home: string;
  /**
   * The agents' own home, when the run is sandboxed: its HOME, so ~ and $HOME
   * there mean this folder, not the user's. Drydock's, not the user's: writing
   * and deleting in it never asks, except where the agents' own sign-ins are.
   */
  agentHome?: string | null;
  /** Whether the processes a kill would stop are all the agents' own (started in their folders): then it does not ask. */
  owns?: (prog: string, args: string[]) => boolean;
  /** the folder is a worktree Drydock made for this work (held for review) */
  worktree: boolean;
  /** commands the workspace lets skip asking (each a command's start, e.g. "rm -rf ./dist") */
  allow?: string[];
}

/** Folders that hold keys and sign-ins: never written by an agent, read only when the user says so. */
const SECRET_DIRS = ['.ssh', '.aws', '.gnupg', '.drydock', '.claude', '.codex', '.config/gh', '.kube', '.docker', 'Library/Keychains'];
/** In the home folder, what holds keys and sign-ins themselves: never read by an agent's file tools. */
const KEY_FILES = ['.ssh', '.aws', '.gnupg', '.drydock', '.config/gh', '.kube', '.docker/config.json', '.netrc', '.npmrc', '.pypirc', '.git-credentials', '.claude/.credentials.json', '.claude.json', '.codex/auth.json', '.config/op', '.config/Bitwarden CLI', 'Library/Keychains'];
const PROFILES = ['.zshrc', '.zshenv', '.zprofile', '.bashrc', '.bash_profile', '.profile', '.gitconfig'];
const TEMP = ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders', '/dev/null'];
const SHELLS = /^(\S*\/)?(ba|z|da|k|fi)?sh$/;
const NETWORK = /(^|[\s|;&(])(curl|wget|nc|ncat|scp|rsync|ftp|sftp)\b/;
const SECRET_FILE = /(^|[/=@:])(\.env(\.(?!example\b|sample\b)[\w.-]+)?|[\w.-]*\.pem|id_(rsa|ed25519|ecdsa|dsa)[\w.-]*|credentials(\.json)?)$/;

const bare = (w: string) => w.replace(/^(['"])([\s\S]*)\1$/, '$2');
const under = (p: string, dir: string) => p === dir || p.startsWith(dir.endsWith('/') ? dir : `${dir}/`);

const refuse = (rule: string, reason: string): Verdict => ({ level: 'refuse', rule, reason });
const ask = (rule: string, reason: string): Verdict => ({ level: 'ask', rule, reason });
const worst = (vs: (Verdict | null)[]): Verdict | null => vs.find((v) => v?.level === 'refuse') ?? vs.find((v) => v?.level === 'ask') ?? null;

/** The home ~ and $HOME stand for in the agent's shell: its own when sandboxed. */
const shellHome = (c: GuardContext) => c.agentHome || c.home;

/** A path as the shell would see it from `at`: ~ and $HOME expanded, made absolute, . and .. resolved. */
function pathOf(word: string, at: string, home: string): string {
  let p = bare(word).replace(/^\$\{?HOME\}?(?=\/|$)/, home).replace(/^~(?=\/|$)/, home);
  if (!p.startsWith('/')) p = posix.join(at, p);
  return posix.normalize(p).replace(/(.)\/$/, '$1');
}

/** Where a path sits: a secret folder or shell profile, outside the agent's folder, or fine. */
function placeOf(abs: string, c: GuardContext): 'secret' | 'profile' | 'outside' | 'inside' {
  // as written and as the disk spells it (case, symlinks): a key folder either way is a key folder
  const real = onDisk(abs);
  // the agents' own home (inside ~/.drydock): its sign-ins and keys are secret, the folder itself too; the rest is theirs
  const ah = c.agentHome ? [c.agentHome, onDisk(c.agentHome)] : [];
  if (ah.some((h) => [abs, real].some((p) => under(p, h)))) {
    if (ah.some((h) => [abs, real].some((p) => p === h || SECRET_DIRS.some((d) => under(p, posix.join(h, d))) || PROFILES.some((f) => p === posix.join(h, f))))) return 'secret';
    return 'inside';
  }
  const homes = [c.home, onDisk(c.home)];
  const either = (test: (p: string, home: string) => boolean) => [abs, real].some((p) => homes.some((h) => test(p, h)));
  if (either((p, h) => SECRET_DIRS.some((d) => under(p, posix.join(h, d))))) return 'secret';
  if (either((p, h) => PROFILES.some((f) => p === posix.join(h, f)))) return 'profile';
  // inside only as the disk has it, so a symlink out of the folder is not inside
  if (under(real, onDisk(c.cwd)) || TEMP.some((t) => under(abs, t) || under(real, t))) return 'inside';
  return 'outside';
}

/** A file with keys: in KEY_FILES, or named like one anywhere (.env, *.pem, id_rsa, credentials.json). */
const isKeyFile = (abs: string, c: GuardContext) => {
  const real = onDisk(abs);
  // in the agents' own home only its own keys count (it sits inside ~/.drydock, which is one of the user's)
  const ah = c.agentHome ? [c.agentHome, onDisk(c.agentHome)] : [];
  const homes = ah.some((h) => [abs, real].some((p) => under(p, h))) ? ah : [c.home, onDisk(c.home)];
  return [abs, real].some((p) => homes.some((h) => KEY_FILES.some((f) => under(p, posix.join(h, f)))) || SECRET_FILE.test(p));
};

/**
 * The same files as Claude Code's own deny rules, given to each session
 * (`settings.permissions.deny`): Claude Code reads without asking, so the
 * guard never sees most reads; these it refuses itself, Grep and Glob too.
 */
export function keyReadRules(): string[] {
  const home = KEY_FILES.flatMap((f) => [`Read(~/${f})`, `Read(~/${f}/**)`]);
  const named = ['.env', '.env.local', '.env.*.local', '.env.development', '.env.production', '.env.staging', '.env.test', '*.pem', 'id_rsa*', 'id_ed25519*', 'id_ecdsa*', 'id_dsa*', 'credentials', 'credentials.json'];
  return [...home, ...named.map((n) => `Read(**/${n})`)];
}

/** What a command asks for, or a file tool's call (kind read, edit, delete, move with a path). */
export function guard(call: { kind?: string | null; title?: string | null; rawInput?: unknown }, c: GuardContext): Verdict | null {
  const input = (call.rawInput ?? {}) as { command?: unknown; file_path?: unknown; path?: unknown; notebook_path?: unknown };
  if (call.kind === 'execute') {
    const command = typeof input.command === 'string' ? input.command : Array.isArray(input.command) ? input.command.join(' ') : (call.title ?? '');
    if (!command.trim()) return null;
    return checkCommand(command, c);
  }
  if (call.kind === 'read') {
    const file = [input.file_path, input.path, input.notebook_path].find((x) => typeof x === 'string') as string | undefined;
    if (file && isKeyFile(pathOf(file, c.cwd, shellHome(c)), c)) return refuse('key-read', `it reads ${file}, which holds keys or sign-ins`);
  }
  if (call.kind === 'edit' || call.kind === 'delete' || call.kind === 'move') {
    const file = [input.file_path, input.path, input.notebook_path].find((x) => typeof x === 'string') as string | undefined;
    if (!file) return null;
    const where = placeOf(pathOf(file, c.cwd, shellHome(c)), c);
    if (where === 'secret' || where === 'profile') return refuse('secret-write', `it would change ${file}, where keys, sign-ins or your shell's settings live`);
    if (where === 'outside') return ask('outside-edit', `it changes ${file}, outside the folder it works in`);
  }
  return null;
}

/** A whole command line. A workspace's allowlist lets a command it names skip asking; nothing skips a refusal. */
/**
 * The main branch a git push would reach, or null: a refspec naming it (main,
 * master, or the repository's default branch; HEAD:main, refs/heads/main), --all
 * or --mirror, or no refspec while it is checked out (git -C dir, or the folder it runs in).
 */
function pushesMain(pre: string[], rest: string[], at: string): string | null {
  if (rest.some((a) => a === '--all' || a === '--mirror' || a === '--branches')) return 'every branch, main among them';
  const ci = pre.indexOf('-C');
  const dir = ci >= 0 && pre[ci + 1] ? posix.resolve(at, pre[ci + 1]) : at;
  const current = () => {
    const r = spawnSync('git', ['-C', dir, 'branch', '--show-current'], { encoding: 'utf8', timeout: 5000 });
    return r.status === 0 ? (r.stdout ?? '').trim() : '';
  };
  const ops = rest.filter((a) => !a.startsWith('-'));
  // no refspec, or HEAD: the branch checked out
  const dests = ops.length > 1 ? ops.slice(1).map((spec) => spec.replace(/^\+/, '').split(':').pop() ?? '') : ['HEAD'];
  for (const dest of dests) {
    const b = (dest === 'HEAD' || dest === '@' ? current() : dest).replace(/^refs\/heads\//, '');
    if (b && isMainBranch(dir, b)) return b;
  }
  return null;
}

export function checkCommand(command: string, c: GuardContext): Verdict | null {
  const v = scan(command.trim(), c, c.cwd, 0);
  if (v?.level === 'ask' && (c.allow ?? []).some((a) => a.trim() && command.trim().startsWith(a.trim()))) return null;
  return v;
}

function scan(command: string, c: GuardContext, at: string, depth: number): Verdict | null {
  if (depth > 4) return ask('too-nested', 'it nests commands too deeply to check');
  if (/:\s*\(\s*\)\s*\{[^}]*:\s*\|\s*:/.test(command)) return refuse('fork-bomb', 'it would start processes until the machine stops');
  const subs = substitutions(command);
  const found: (Verdict | null)[] = [];
  for (const inner of subs?.inner ?? []) found.push(scan(inner, c, at, depth + 1));
  const outer = subs?.outer ?? command;
  const flat = unquoted(outer);
  // a download handed to a shell or an interpreter, piped or through <(...)
  // (an interpreter given its own script, `python3 -c '…'`, `node script.js`, `sh -c '…'`, reads what was downloaded as data: only a bare one, or `-`/`-s`, runs it)
  if (NETWORK.test(flat) && (/\|\s*(sudo\s+)?(\S*\/)?((ba|z|da|k|fi)?sh|python3?|node|perl|ruby)(\s+-[a-zA-Z]*[s]?)?\s*($|[|;&)]|\s-\s*($|[|;&)]))/.test(flat) || /(^|\s)(\S*\/)?(ba|z)?sh\s+<\(/.test(command)))
    found.push(ask('download-run', 'it runs something downloaded from the internet'));
  // secret files read and sent somewhere in the same command
  if (NETWORK.test(flat) && words(outer).some((w) => SECRET_FILE.test(bare(w)))) found.push(ask('secret-out', 'it reads a file with keys or passwords and uses the network in the same command'));
  let here = at;
  for (const part of partsOf(outer)) {
    // where a redirection writes
    for (const m of part.matchAll(/(?:^|[^0-9&<>])\d?>{1,2}\s*(?!&)(\S+)/g)) {
      const target = pathOf(m[1], here, shellHome(c));
      const where = placeOf(target, c);
      if (where === 'secret' || where === 'profile') found.push(refuse('secret-write', `it writes into ${bare(m[1])}, where keys, sign-ins or your shell's settings live`));
    }
    const w = words(part).map(bare);
    let i = 0;
    // assignments and wrappers run the command after them
    while (i < w.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w[i]) || ['env', 'command', 'nohup', 'time', 'nice', 'exec', 'builtin', '!', 'do', 'then', 'else', 'if', 'while', 'until', '{', '('].includes(w[i]) || (w[i] === 'timeout' && ++i))) i++;
    const [prog, ...args] = w.slice(i).map((x) => x.replace(/^\(+|\)+$/g, ''));
    if (!prog) continue;
    const name = prog.split('/').pop()!;
    const v = checkProgram(name, args, c, here, depth);
    if (v) found.push(v);
    if (name === 'cd' && args[0] && args[0] !== '-') here = pathOf(args[0], here, shellHome(c));
  }
  return worst(found);
}

function checkProgram(prog: string, args: string[], c: GuardContext, at: string, depth: number): Verdict | null {
  const flags = args.filter((a) => a.startsWith('-'));
  const operands = args.filter((a) => !a.startsWith('-'));
  const short = flags.filter((f) => /^-[a-zA-Z]+$/.test(f)).join('');
  const has = (letter: string, long?: string) => short.includes(letter) || (!!long && flags.includes(long));
  const paths = (list: string[]) => list.map((p) => ({ word: p, abs: pathOf(p, at, shellHome(c)) }));

  // commands inside commands
  if (SHELLS.test(prog) && args.includes('-c')) return scan(args[args.indexOf('-c') + 1] ?? '', c, at, depth + 1);
  if (prog === 'eval') return scan(args.join(' '), c, at, depth + 1);
  if (prog === 'xargs') {
    const rest = args.slice(args.findIndex((a) => !a.startsWith('-')));
    return rest.length && args.some((a) => !a.startsWith('-')) ? scan(rest.join(' '), c, at, depth + 1) : null;
  }
  if (prog === 'find') {
    const ex = args.findIndex((a) => a === '-exec' || a === '-execdir' || a === '-ok');
    // what it runs on each file found: {} is somewhere under where it starts, so the start stands in for it
    const start = operands.find((o) => !o.startsWith('(') && o !== '!') ?? '.';
    const inner = ex === -1 ? null : scan(args.slice(ex + 1).filter((a) => a !== ';' && a !== '\\;' && a !== '+').map((a) => (a === '{}' ? start : a)).join(' '), c, at, depth + 1);
    if (inner) return inner;
    if (args.includes('-delete')) {
      const roots = paths(operands.filter((o) => !o.startsWith('(')).slice(0, 1));
      const out = roots.find((r) => placeOf(r.abs, c) !== 'inside');
      if (out) return ask('delete-outside', `it deletes files under ${out.word}, outside the folder it works in`);
    }
    return null;
  }

  // more rights, other machines' state, the machine itself
  if (prog === 'sudo' || prog === 'su' || prog === 'doas') {
    // what it runs is checked too: a refusal stays a refusal
    const rest = prog === 'su' ? (args[args.indexOf('-c') + 1] ?? '') : args.slice(args.findIndex((a) => !a.startsWith('-'))).join(' ');
    const inner = rest && args.some((a) => !a.startsWith('-')) ? scan(rest, c, at, depth + 1) : null;
    return inner?.level === 'refuse' ? inner : ask('more-rights', `it runs with more rights than yours (${prog})`);
  }
  if (prog === 'security') return refuse('keychain', 'it reaches into the keychain');
  if (/^mkfs/.test(prog) || (prog === 'diskutil' && /^(erase|partition|zero|randomize|reformat)/i.test(operands[0] ?? ''))) return refuse('disk', 'it would erase a disk');
  if (prog === 'dd' && args.some((a) => /^of=\/dev\//.test(a))) return refuse('disk', 'it would write straight onto a disk');
  if (['shutdown', 'reboot', 'halt', 'launchctl', 'crontab', 'systemctl'].includes(prog)) return ask('system', `it changes the machine itself (${prog})`);
  if (prog === 'killall' || prog === 'pkill' || (prog === 'kill' && (args.includes('-9') || args.includes('-KILL') || args.includes('-1') || operands.includes('-1')))) {
    // stopping what agents started themselves (a dev server, a test runner) is theirs to do
    if (c.owns && !args.includes('-1') && c.owns(prog, args)) return null;
    return ask('kill', 'it stops processes that may not be its own');
  }

  // deleting
  if (prog === 'rm' || prog === 'rmdir' || prog === 'unlink' || prog === 'trash') {
    const recursive = prog === 'rm' && (has('r') || has('R') || flags.includes('--recursive'));
    for (const t of paths(operands)) {
      const glob = /(^|\/)\*$/.test(t.word) ? posix.dirname(t.abs) : t.abs;
      // compared as the disk spells them: Projects and projects are one folder on a Mac
      const g = onDisk(glob);
      const home = onDisk(c.home);
      const cwd = onDisk(c.cwd);
      if (glob === '/' || glob === c.home || under(c.home, glob) || g === '/' || g === home || under(home, g)) return refuse('delete-home', `it deletes ${t.word}: the whole disk or your home folder`);
      if (recursive && ((under(c.cwd, glob) && glob !== c.cwd) || (under(cwd, g) && g !== cwd))) return refuse('delete-above', `it deletes ${t.word}, a folder above the one it works in`);
      const where = placeOf(glob, c);
      if (where === 'secret' || where === 'profile') return refuse('secret-write', `it deletes ${t.word}, where keys, sign-ins or your shell's settings live`);
      if (where === 'outside') return ask('delete-outside', `it deletes ${t.word}, outside the folder it works in`);
      // the whole folder it works in: your project, unless it is a worktree Drydock made
      if (recursive && (glob === c.cwd || g === cwd)) return c.worktree ? ask('delete-folder', 'it deletes the whole worktree it works in') : refuse('delete-folder', 'it deletes the whole folder it works in: your project');
    }
    return null;
  }

  // writing into keys and profiles, or outside
  const writes: string[] =
    prog === 'tee' ? operands :
    ['cp', 'mv', 'ln', 'install', 'rsync'].includes(prog) ? operands.slice(-1) :
    ['touch', 'mkdir', 'truncate', 'chmod', 'chown', 'chgrp'].includes(prog) ? operands.slice(prog.startsWith('ch') ? 1 : 0) :
    prog === 'sed' && (has('i') || flags.some((f) => f.startsWith('--in-place'))) ? operands.slice(1) : [];
  for (const t of paths(writes)) {
    const where = placeOf(t.abs, c);
    if (where === 'secret' || where === 'profile') return refuse('secret-write', `it writes into ${t.word}, where keys, sign-ins or your shell's settings live`);
  }
  if ((prog === 'chmod' && (operands[0] === '777' || operands[0] === 'a+rwx') && (has('R') || flags.includes('--recursive'))) || ((prog === 'chown' || prog === 'chgrp') && (has('R') || flags.includes('--recursive'))))
    return ask('permissions', `it changes who may read and write a whole tree (${prog} -R)`);
  // reading keys
  if (['cat', 'less', 'more', 'head', 'tail', 'cp', 'base64', 'xxd', 'strings', 'open'].includes(prog)) {
    const secret = paths(operands).find((t) => placeOf(t.abs, c) === 'secret');
    if (secret) return ask('secret-read', `it reads ${secret.word}, where keys and sign-ins live`);
  }

  // git: what publishes, and what throws work away
  if (prog === 'git') {
    let i = 0;
    while (i < args.length && args[i].startsWith('-')) i += args[i] === '-C' || args[i] === '-c' ? 2 : 1;
    const [sub, ...rest] = args.slice(i);
    const f = rest.filter((a) => a.startsWith('-'));
    if (sub === 'push') {
      const main = pushesMain(args.slice(0, i), rest, at);
      if (main) return refuse('git-push-main', `it pushes to ${main}: Drydock never pushes to the main branch`);
      if (f.some((x) => /^(-f|--force|--force-with-lease|--mirror|-d|--delete)/.test(x)) || rest.some((a) => a.startsWith('+') || a.startsWith(':'))) return ask('git-push-force', 'it force-pushes or deletes on the remote, which can lose others’ work');
      return ask('git-push', 'it publishes to the remote');
    }
    if (c.worktree) return null;
    // in the project's own checkout, bringing a branch's work in skips Drydock's review (auto mode never answers this)
    if (['merge', 'rebase', 'cherry-pick', 'pull', 'am', 'update-ref'].includes(sub ?? '') && !f.some((x) => x === '--abort' || x === '--quit' || x === '--skip'))
      return ask('git-land', `it brings work into the project's own checkout (git ${sub}) without Drydock's review`);
    if ((sub === 'branch' && f.some((x) => /^-[a-zA-Z]*f/.test(x) || x === '--force')) || ((sub === 'checkout' || sub === 'switch') && f.some((x) => x === '-B' || x === '-C' || x === '--force-create')))
      return ask('git-land', 'it moves a branch to other work without Drydock’s review');
    if (sub === 'reset' && f.includes('--hard')) return ask('git-discard', 'it throws away uncommitted work (git reset --hard)');
    if (sub === 'clean' && f.some((x) => /^-[a-zA-Z]*f/.test(x) || x === '--force')) return ask('git-discard', 'it deletes untracked files (git clean)');
    if ((sub === 'checkout' && rest.includes('--') && rest.includes('.')) || (sub === 'restore' && rest.includes('.'))) return ask('git-discard', 'it throws away uncommitted changes');
    if (sub === 'branch' && f.some((x) => /^-[a-zA-Z]*D/.test(x) || x === '--delete')) return ask('git-branch-delete', 'it deletes a branch');
    if (sub === 'stash' && (rest[0] === 'clear' || rest[0] === 'drop')) return ask('git-discard', 'it throws away stashed work');
    return null;
  }

  // publishing
  if (((prog === 'npm' || prog === 'yarn' || prog === 'pnpm' || prog === 'cargo') && operands[0] === 'publish') || (prog === 'twine' && operands[0] === 'upload') || (prog === 'docker' && operands[0] === 'push'))
    return ask('publish', 'it publishes a package for others to download');
  if (prog === 'gh' && ((operands[0] === 'release' && operands[1] === 'create') || (operands[0] === 'repo' && ['delete', 'archive', 'rename'].includes(operands[1] ?? '')) || (operands[0] === 'repo' && operands[1] === 'edit' && args.some((a) => a.startsWith('--visibility')))))
    return ask('publish', 'it changes something on GitHub others see');
  // deploying by other means than Drydock's Deploy (docs/deploy-plan.md 8.3): always the user's call
  const deploys =
    (prog === 'doctl' && operands[0] === 'apps' && ['create', 'update', 'delete', 'create-deployment'].includes(operands[1] ?? '')) ||
    (prog === 'aws' && (['apprunner', 'ecs', 'elasticbeanstalk', 'lightsail'].includes(operands[0] ?? '') && /^(create|update|delete|start|deploy|run)/.test(operands[1] ?? '')) || (operands[0] === 'ec2' && operands[1] === 'run-instances')) ||
    (prog === 'gcloud' && ((operands[0] === 'run' && (operands[1] === 'deploy' || (operands[1] === 'services' && ['delete', 'update', 'replace'].includes(operands[2] ?? '')))) || (operands[0] === 'app' && operands[1] === 'deploy'))) ||
    (prog === 'kubectl' && ['apply', 'delete', 'create', 'replace', 'rollout', 'scale'].includes(operands[0] ?? '')) ||
    (prog === 'helm' && ['install', 'upgrade', 'uninstall', 'rollback'].includes(operands[0] ?? '')) ||
    (prog === 'terraform' && ['apply', 'destroy', 'import'].includes(operands[0] ?? '')) ||
    (prog === 'pulumi' && ['up', 'destroy'].includes(operands[0] ?? '')) ||
    ((prog === 'fly' || prog === 'flyctl') && ['deploy', 'destroy', 'scale'].includes(operands[0] ?? '')) ||
    (prog === 'vercel' && (args.includes('--prod') || operands[0] === 'deploy' || operands[0] === 'remove')) ||
    (prog === 'netlify' && operands[0] === 'deploy') ||
    (prog === 'heroku' && /^(releases:rollback|ps:scale|apps:destroy)/.test(operands[0] ?? '')) ||
    (prog === 'railway' && ['up', 'down'].includes(operands[0] ?? ''));
  if (deploys) return ask('deploy', 'it deploys or changes something running on a server, outside Drydock’s Deploy');
  // a command run on another machine
  if (prog === 'ssh' && operands.length >= 2) return ask('remote', `it runs a command on ${operands[0]}`);
  return null;
}
