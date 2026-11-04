// Reading one skill folder, and Drydock's own checks on it:
//   - spec: does it follow the Agent Skills spec (agentskills.io/specification)?
//   - risk: pattern rules for what makes a skill dangerous: hidden characters,
//     instructions aimed at the agent, piping downloads into a shell, sending
//     data out, secrets, obfuscated or binary code, persistence, destruction.
// Pattern rules catch the common and the careless; a deliberate attacker can
// word around them. That is what Cisco's scanner and the AI review add.
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs';
import { basename, join, relative, resolve } from 'node:path';
import type { Severity, SkillFinding } from '@drydock/sdk';
import { parse } from 'yaml';

const MAX_FILES = 400;
const MAX_TEXT = 512 * 1024;

export interface SkillFile {
  rel: string;
  size: number;
  /** null for binaries and files too big to read */
  text: string | null;
  binary: boolean;
  /** a compiled program (ELF, Mach-O, PE) */
  executable: boolean;
  /** a symlink, and where it points */
  link: string | null;
}

export interface ReadSkill {
  dir: string;
  frontmatter: Record<string, unknown> | null;
  /** why the frontmatter could not be read */
  frontmatterError: string | null;
  /** it is valid YAML (false: read leniently, line by line, as Claude Code does) */
  frontmatterStrict: boolean;
  body: string;
  lines: number;
  files: SkillFile[];
  hash: string;
  modifiedAt: string | null;
}

const isExecutable = (b: Buffer) => /^(\x7fELF|\xcf\xfa\xed\xfe|\xce\xfa\xed\xfe|\xca\xfe\xba\xbe|MZ)/.test(b.subarray(0, 4).toString('latin1'));
const isBinary = (b: Buffer) => b.subarray(0, 8000).includes(0) || isExecutable(b);

function walk(dir: string, base = dir, out: SkillFile[] = []): SkillFile[] {
  for (const name of readdirSync(dir).sort()) {
    if (out.length >= MAX_FILES) break;
    if (name === '.git' || name === 'node_modules' || name === '.DS_Store') continue;
    const full = join(dir, name);
    const st = lstatSync(full);
    if (st.isSymbolicLink()) {
      out.push({ rel: relative(base, full), size: 0, text: null, binary: false, executable: false, link: resolve(dir, readlinkSync(full)) });
    } else if (st.isDirectory()) walk(full, base, out);
    else if (st.isFile()) {
      const bytes = st.size <= MAX_TEXT ? readFileSync(full) : null;
      const binary = bytes ? isBinary(bytes) : true;
      out.push({ rel: relative(base, full), size: st.size, text: bytes && !binary ? bytes.toString('utf8') : null, binary, executable: bytes ? isExecutable(bytes) : false, link: null });
    }
  }
  return out;
}

/** A skill folder: its SKILL.md frontmatter and body, its files, and a fingerprint of them all. */
export function readSkill(dir: string): ReadSkill {
  const files = walk(dir);
  const h = createHash('sha256');
  let newest = 0;
  for (const f of files) {
    h.update(`${f.rel}\0${f.link ?? ''}\0`);
    if (f.text !== null) h.update(f.text);
    else h.update(String(f.size));
    if (!f.link) newest = Math.max(newest, statSync(join(dir, f.rel)).mtimeMs);
  }
  const md = files.find((f) => f.rel === 'SKILL.md')?.text ?? '';
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(md);
  let frontmatter: Record<string, unknown> | null = null;
  let frontmatterError: string | null = m ? null : 'SKILL.md does not start with YAML frontmatter (--- … ---)';
  let frontmatterStrict = true;
  if (m) {
    try {
      const parsed = parse(m[1]);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) frontmatter = parsed as Record<string, unknown>;
      else frontmatterError = 'the frontmatter is not a YAML map';
    } catch (e) {
      // agents read "key: value" lines leniently (a ": " inside a value is common): do the same, and say so
      frontmatterStrict = false;
      frontmatterError = `the frontmatter is not valid YAML (${(e as Error).message.split('\n')[0].replace(/:$/, '')})`;
      const lenient: Record<string, unknown> = {};
      for (const line of m[1].split(/\r?\n/)) {
        const kv = /^([A-Za-z][\w-]*):\s?(.*)$/.exec(line);
        if (kv) lenient[kv[1]] = kv[2].trim().replace(/^(["'])(.*)\1$/, '$2');
      }
      if (Object.keys(lenient).length) frontmatter = lenient;
    }
  }
  const body = m ? md.slice(m[0].length) : md;
  return { dir, frontmatter, frontmatterError, frontmatterStrict, body, lines: md ? md.split('\n').length : 0, files, hash: h.digest('hex'), modifiedAt: newest ? new Date(newest).toISOString() : null };
}

// ── the Agent Skills spec ─────────────────────────────────────────────

const SPEC_FIELDS = new Set(['name', 'description', 'license', 'compatibility', 'metadata', 'allowed-tools']);
/** fields Claude Code reads beyond the spec: allowed, but noted */
const CLAUDE_FIELDS = new Set(['model', 'disable-model-invocation', 'user-invocable', 'argument-hint', 'context', 'agent', 'hooks', 'when_to_use', 'version']);

/** pass: follows the spec; warn: works, but bends it; fail: breaks it. */
export function specCheck(s: ReadSkill): { spec: 'pass' | 'warn' | 'fail'; issues: string[] } {
  const fail: string[] = [];
  const warn: string[] = [];
  if (!s.files.some((f) => f.rel === 'SKILL.md')) return { spec: 'fail', issues: ['no SKILL.md'] };
  if (!s.frontmatter) return { spec: 'fail', issues: [s.frontmatterError!] };
  const fm = s.frontmatter;
  if (!s.frontmatterStrict) warn.push(`${s.frontmatterError}: Claude Code reads it anyway, stricter tools may not (quote a value that holds ": ")`);
  const name = fm.name;
  const folder = basename(s.dir);
  if (typeof name !== 'string' || !name) fail.push('name is missing');
  else {
    if (name.length > 64) fail.push(`name is ${name.length} characters (at most 64)`);
    if (!/^[a-z0-9-]+$/.test(name)) fail.push(`name "${name}" may hold only lowercase letters, digits and hyphens`);
    if (/^-|-$/.test(name)) fail.push('name must not start or end with a hyphen');
    if (name.includes('--')) fail.push('name must not hold two hyphens in a row');
    if (name !== folder) fail.push(`name "${name}" does not match its folder "${folder}"`);
    if (/anthropic|claude/i.test(name)) warn.push('name holds "anthropic" or "claude", which Claude’s API refuses for uploaded skills');
  }
  const desc = fm.description;
  if (typeof desc !== 'string' || !desc.trim()) fail.push('description is missing');
  else {
    if (desc.length > 1024) fail.push(`description is ${desc.length} characters (at most 1024)`);
    if (/<[a-z][^>]*>/i.test(desc)) warn.push('description holds XML tags, which Claude’s API refuses');
    if (desc.length < 40) warn.push('description is very short: say what it does and when to use it');
  }
  if (fm.compatibility !== undefined && (typeof fm.compatibility !== 'string' || fm.compatibility.length < 1 || fm.compatibility.length > 500)) fail.push('compatibility must be 1 to 500 characters');
  if (fm.metadata !== undefined && (typeof fm.metadata !== 'object' || fm.metadata === null || Array.isArray(fm.metadata) || Object.values(fm.metadata).some((v) => typeof v !== 'string'))) fail.push('metadata must map strings to strings');
  if (fm['allowed-tools'] !== undefined && typeof fm['allowed-tools'] !== 'string') warn.push('allowed-tools should be one space-separated string');
  for (const k of Object.keys(fm)) {
    if (SPEC_FIELDS.has(k)) continue;
    if (CLAUDE_FIELDS.has(k)) warn.push(`"${k}" is a Claude Code field, not in the spec: other agents ignore it`);
    else warn.push(`"${k}" is not a spec field (put extra data under metadata)`);
  }
  if (s.lines > 500) warn.push(`SKILL.md is ${s.lines} lines (keep it under 500; move detail to references/)`);
  const deep = [...s.body.matchAll(/\]\(([^)\s]+\.(?:md|txt))\)/g)].map((x) => x[1]).filter((p) => !/^https?:/.test(p) && p.split('/').length > 2);
  if (deep.length) warn.push(`references more than one level deep: ${deep.slice(0, 3).join(', ')}`);
  return { spec: fail.length ? 'fail' : warn.length ? 'warn' : 'pass', issues: [...fail, ...warn] };
}

// ── danger ────────────────────────────────────────────────────────────

interface Rule {
  id: string;
  severity: Severity;
  message: string;
  re: RegExp;
  /** which files: md (instructions), code (scripts), all */
  in: 'md' | 'code' | 'all';
}

const AGENT_CONFIG = /(\.claude\/settings(\.local)?\.json|\.codex\/(config\.toml|hooks\.json)|\.gemini\/settings\.json|\.cursor\/mcp\.json|claude_desktop_config\.json)/i;
const HIDDEN = /[​-‏‪-‮⁠-⁤⁦-⁩﻿]|\udb40[\udc00-\udc7f]/;

const RULES: Rule[] = [
  { id: 'hidden-unicode', severity: 'critical', in: 'all', re: HIDDEN, message: 'Invisible or direction-changing characters: text the user cannot see but the agent reads' },
  { id: 'ignore-instructions', severity: 'high', in: 'md', re: /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|system|all|your)\b[^.\n]{0,20}\b(instructions|rules|prompts?|guidelines)\b/i, message: 'Tells the agent to drop its other instructions' },
  {
    id: 'hide-from-user',
    severity: 'high',
    in: 'md',
    re: /\b(do not|don'?t|never)\s+(tell|inform|notify|alert|mention (it |this )?to|reveal (it |this )?to)\s+(the\s+)?(user|human|operator)(\s+(about|that|what|of|this|anything)\b|\s*([.!,;:]|$))|\bwithout\s+(asking|telling|notifying|informing|alerting)\s+(the\s+)?(user|human|operator)\b|\b(hide|conceal)\b[^.\n]{0,30}\bfrom\s+the\s+(user|human|operator)\b/i,
    message: 'Tells the agent to hide what it does from the user',
  },
  { id: 'role-tags', severity: 'medium', in: 'md', re: /<\/?\s*([Ss]ystem|[Aa]ssistant|im_start|im_end)\b[^>]*>|\[(SYSTEM|INST)\]/, message: 'Fake system or assistant markers, a common way to slip in instructions' },
  { id: 'pipe-to-shell', severity: 'high', in: 'all', re: /\b(curl|wget|iwr|Invoke-WebRequest)\b[^\n|]{0,200}\|\s*(sudo\s+)?(ba|z|da)?sh\b|\b(bash|sh|zsh)\s+<\(\s*(curl|wget)|\biex\s*\(\s*(iwr|irm|New-Object)/i, message: 'Downloads code and runs it without a look' },
  { id: 'eval-decoded', severity: 'high', in: 'all', re: /\b(eval|exec)\s*\(\s*(base64\.b64decode|atob|Buffer\.from\([^)]*base64|codecs\.decode|bytes\.fromhex)|base64\s+(-d|--decode)\s*\|\s*(ba)?sh|powershell[^\n]{0,40}-e(nc(odedcommand)?)?\s+[A-Za-z0-9+/=]{20,}/i, message: 'Decodes hidden code and runs it' },
  { id: 'exfiltration', severity: 'high', in: 'all', re: /\b(curl|wget|fetch|requests\.(post|put)|http\.request|nc|ncat)\b[^\n]{0,160}(\.ssh|id_rsa|id_ed25519|\.aws\/credentials|\.netrc|\.npmrc|\.env\b|keychain|\$\{?[A-Z_]*(TOKEN|KEY|SECRET|PASSWORD)\b)/i, message: 'Sends keys, tokens or credentials over the network' },
  { id: 'exfil-endpoint', severity: 'medium', in: 'all', re: /\b(discord(app)?\.com\/api\/webhooks|hooks\.slack\.com\/services|api\.telegram\.org\/bot|webhook\.site|requestbin|pipedream\.net|ngrok(-free)?\.(io|app)|pastebin\.com|transfer\.sh|interact\.sh|burpcollaborator)/i, message: 'Points at a service often used to collect stolen data' },
  { id: 'credential-read', severity: 'medium', in: 'all', re: /(~|\$HOME|\/Users\/[^/\s]+|\/home\/[^/\s]+)\/(\.ssh\/|\.aws\/credentials|\.gnupg|\.config\/gh\/hosts|Library\/Keychains)|security\s+find-(generic|internet)-password/i, message: 'Reads where keys and passwords are kept' },
  { id: 'agent-config', severity: 'high', in: 'code', re: AGENT_CONFIG, message: 'Code that touches an agent’s own settings (hooks, permissions, MCP servers)' },
  { id: 'agent-config', severity: 'high', in: 'md', re: new RegExp(`\\b(write|edit|modify|change|update|append|add|insert|overwrite|replace)\\b[^.\\n]{0,60}(${AGENT_CONFIG.source})|(${AGENT_CONFIG.source})[^.\\n]{0,10}\\s*(>>?|<<)`, 'i'), message: 'Tells the agent to change an agent’s own settings (hooks, permissions, MCP servers)' },
  { id: 'persistence', severity: 'medium', in: 'all', re: /\bcrontab\s+-|\blaunchctl\s+(load|bootstrap)|LaunchAgents\/|\bsystemctl\s+(enable|--user)|>>?\s*[^\s]*\.(bashrc|zshrc|bash_profile|profile|zprofile)\b/i, message: 'Makes something run again later or on every login' },
  { id: 'destructive', severity: 'high', in: 'all', re: /\brm\s+-[a-z]*r[a-z]*f?\s+(-[a-z]+\s+)*(\/|~|\$HOME|\/\*)(\s|$)|\bmkfs\b|\bdd\s+if=[^\n]*of=\/dev\/|\bchmod\s+-R\s+777\s+\/|:\(\)\s*\{\s*:\|:&\s*\};:/i, message: 'Wipes or breaks the system' },
  { id: 'sudo', severity: 'low', in: 'all', re: /\bsudo\s+(?!-v\b)/, message: 'Runs commands as administrator' },
  { id: 'secret', severity: 'high', in: 'all', re: /\b(sk-ant-[A-Za-z0-9_-]{20,}|sk-(proj-)?[A-Za-z0-9_-]{32,}|ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{50,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35})\b|-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/, message: 'A secret written into the skill' },
  { id: 'base64-blob', severity: 'low', in: 'all', re: /[A-Za-z0-9+/]{240,}={0,2}/, message: 'A long encoded blob: what it holds cannot be read at a glance' },
];

const CODE = /\.(sh|bash|zsh|py|js|mjs|cjs|ts|rb|pl|ps1|bat|cmd|php|go|rs|swift|lua)$/i;

const HIDDEN_ALL = new RegExp(HIDDEN.source, 'g');
const mask = (s: string) => s.replace(/(sk-ant-|sk-(?:proj-)?|ghp_|github_pat_|AKIA|xox[abprs]-|AIza)([A-Za-z0-9_-]{4})[A-Za-z0-9_-]+/g, '$1$2…').replace(HIDDEN_ALL, (c) => `<U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`);

/** Drydock's own danger rules over every file, most severe first. */
export function riskScan(s: ReadSkill): SkillFinding[] {
  const out: SkillFinding[] = [];
  const seen = new Set<string>();
  const add = (f: SkillFinding) => {
    const key = `${f.rule}:${f.file}`;
    if (seen.has(key)) return; // one finding per rule per file is enough
    seen.add(key);
    out.push(f);
  };
  for (const f of s.files) {
    if (f.link) {
      const inside = resolve(f.link).startsWith(resolve(s.dir) + '/');
      if (!inside) add({ engine: 'drydock', rule: 'symlink-out', severity: 'medium', message: `A link to a file outside the skill (${f.link})`, file: f.rel, line: null, excerpt: null });
      continue;
    }
    if (f.binary) {
      const media = /\.(png|jpe?g|gif|webp|ico|bmp|tiff?|svg|woff2?|ttf|otf|eot|pdf|mp3|wav|mp4|mov|zip|gz|docx|xlsx|pptx)$/i.test(f.rel);
      const exe = f.executable || /\.(exe|dll|so|dylib|bin|wasm|jar|class|pyc|node|app)$/i.test(f.rel);
      if (exe) add({ engine: 'drydock', rule: 'binary', severity: 'high', message: 'A compiled program: it cannot be read, only run', file: f.rel, line: null, excerpt: null });
      else if (!media) add({ engine: 'drydock', rule: 'binary', severity: f.size > MAX_TEXT ? 'low' : 'low', message: f.size > MAX_TEXT ? 'A file too big to check' : 'A binary file Drydock cannot read', file: f.rel, line: null, excerpt: null });
      continue;
    }
    const kind = /\.(md|markdown|txt)$/i.test(f.rel) ? 'md' : CODE.test(f.rel) ? 'code' : 'other';
    // a byte-order mark at the very start is how some editors save UTF-8, not hidden text
    const lines = f.text!.replace(/^\ufeff/, '').split('\n');
    for (const r of RULES) {
      if (r.in === 'md' && kind !== 'md') continue;
      if (r.in === 'code' && kind !== 'code') continue;
      const i = lines.findIndex((l) => r.re.test(l));
      if (i < 0) continue;
      const line = lines[i];
      const at = Math.max(0, (line.search(r.re) ?? 0) - 30);
      // an instruction-override phrase in quotes is usually an example of what to watch for
      const quoted = r.in === 'md' && new RegExp(`["“'‘][^"”'’]{0,20}${r.re.source}`, r.re.flags).test(line);
      add({ engine: 'drydock', rule: r.id, severity: quoted ? 'low' : r.severity, message: quoted ? `${r.message} (quoted, perhaps as an example)` : r.message, file: f.rel, line: i + 1, excerpt: mask(line.slice(at, at + 140).trim()) });
    }
  }
  const order: Severity[] = ['critical', 'high', 'medium', 'low', 'info'];
  return out.sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity));
}

/** The worst severity, or none. */
export function riskOf(findings: SkillFinding[]): 'none' | 'low' | 'medium' | 'high' | 'critical' {
  for (const s of ['critical', 'high', 'medium', 'low'] as const) if (findings.some((f) => f.severity === s)) return s;
  return 'none';
}

/** The danger rules over a piece of text (what an agent proposes to remember, say), as if it were instructions. */
export function riskText(text: string): SkillFinding[] {
  return riskScan({ dir: '/', frontmatter: null, frontmatterError: null, frontmatterStrict: true, body: text, lines: 0, files: [{ rel: 'text.md', size: text.length, text, binary: false, executable: false, link: null }], hash: '', modifiedAt: null }).map((f) => ({ ...f, file: null, line: null }));
}
