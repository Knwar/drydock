// Agent skills on this machine. The daemon finds them in each agent's folders,
// reads where each came from, checks it (skill-checks.ts, and Cisco's
// skill-scanner when installed), fingerprints it, and keeps one record per
// skill in the core's `skills` collection. It also turns the user's own skills
// off and on (by moving them aside, never deleting), keeps approvals so a
// skill that changes afterwards is flagged, and installs new skills only after
// staging and checking them.
//
// Where skills are found (home is the user's home folder):
//   Claude Code  ~/.claude/skills/<name>                   personal
//                ~/.claude/skills/synced/<account>/<name>  synced from claude.ai
//                installed plugins' skills/<name>           plugin (on when the plugin is enabled)
//                ~/.claude/plugins/synced/<account>/<plugin>/skills/<name>  claude.ai plugins
//   Codex        ~/.codex/skills/<name>, .system/<name>
//   Gemini CLI   ~/.gemini/skills/<name>
//   shared       ~/.agents/skills/<name>                    the Agent Skills folder several agents read
//   Drydock      <repo>/skills/<name>
//   packages     <library>/packages/<package>/<folder>  each skill a package that is on ships
import { execFile, execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { SKILLS_SCHEMA, type AiReview, type SkillAgent, type SkillFinding, type SkillScope, type StagedSkill } from '@drydock/sdk';
import { searchDirs } from './clis.js';
import { newId } from './files.js';
import { readSkill, riskOf, riskScan, specCheck, type ReadSkill } from './skill-checks.js';
import { qualityOf } from './skill-quality.js';
import type { Store } from './store.js';

const DRYDOCK_SKILLS = join(import.meta.dirname, '..', '..', 'skills');

export class SkillError extends Error {
  constructor(
    message: string,
    readonly kind: 'invalid' | 'not-found' | 'conflict' = 'invalid',
  ) {
    super(message);
  }
}

interface Found {
  dir: string;
  agent: SkillAgent;
  scope: SkillScope;
  active: boolean;
  inactiveReason: string | null;
  toggleable: boolean;
  source: string;
  author: string | null;
  version: string | null;
  license: string | null;
  repository: string | null;
  /** the folder it normally lives in (differs while Drydock keeps it turned off) */
  home: string;
  /** the Drydock package it ships with */
  package?: string;
}

const readJson = <T,>(file: string, fallback: T): T => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return fallback;
  }
};
const subdirs = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((n) => !n.startsWith('.') && statSync(join(dir, n), { throwIfNoEntry: false })?.isDirectory()) : []);
const skillDirs = (dir: string) => subdirs(dir).map((n) => join(dir, n)).filter((d) => existsSync(join(d, 'SKILL.md')));
const authorOf = (a: unknown): string | null => (typeof a === 'string' ? a : a && typeof a === 'object' && 'name' in a ? String((a as { name: unknown }).name) : null);
const repoOf = (r: unknown): string | null => (typeof r === 'string' ? r : r && typeof r === 'object' && 'url' in r ? String((r as { url: unknown }).url) : null);

/** The record id: readable, and stable for a skill's usual folder. */
export const skillId = (agent: SkillAgent, scope: SkillScope, home: string) =>
  `${agent}-${scope}-${basename(home).toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 40)}-${createHash('sha1').update(home).digest('hex').slice(0, 6)}`;

/** A git repository's remote and last author, when the folder sits in one. */
function gitInfo(dir: string): { repository: string | null; author: string | null } {
  let d = dir;
  for (let i = 0; i < 8 && d !== dirname(d); i++, d = dirname(d)) {
    if (!existsSync(join(d, '.git'))) continue;
    const run = (args: string[]) => {
      try {
        return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).trim() || null;
      } catch {
        return null;
      }
    };
    return { repository: run(['config', '--get', 'remote.origin.url']), author: run(['log', '-1', '--format=%an', '--', '.']) };
  }
  return { repository: null, author: null };
}

/** A skill a package ships: the package and the skill's folder. */
export interface PackageSkillDir {
  package: string;
  dir: string;
}

export interface SkillsPaths {
  /** the user's home folder (where agents keep their settings) */
  home: string;
  /** Drydock's home (~/.drydock) */
  drydock: string;
}

/** Every skill on the machine, with where it came from and whether its agent loads it. */
export function locate(p: SkillsPaths, packageSkills: PackageSkillDir[] = []): Found[] {
  const H = p.home;
  const out: Found[] = [];
  const installed = readJson<Record<string, { source: string; at: string }>>(join(p.drydock, 'skills-installed.json'), {});
  const base = (dir: string) => ({ dir, home: dir, active: true, inactiveReason: null, toggleable: false, author: null, version: null, license: null, repository: null });
  const personal = (dir: string, agent: SkillAgent, folder: string): Found => {
    const via = installed[dir];
    const git = gitInfo(dir);
    return { ...base(dir), agent, scope: 'personal', toggleable: true, source: via ? `Installed by Drydock from ${via.source}` : `Your ${folder} folder`, author: git.author, repository: via?.source ?? git.repository };
  };

  // Claude Code
  for (const d of skillDirs(join(H, '.claude', 'skills'))) out.push(personal(d, 'claude', 'Claude Code skills'));
  for (const acct of subdirs(join(H, '.claude', 'skills', 'synced'))) for (const d of skillDirs(join(H, '.claude', 'skills', 'synced', acct))) out.push({ ...base(d), agent: 'claude', scope: 'synced', source: 'Synced from your claude.ai account', author: 'Anthropic' });
  const settings = readJson<{ enabledPlugins?: Record<string, boolean> }>(join(H, '.claude', 'settings.json'), {});
  const markets = readJson<Record<string, { source?: { repo?: string; url?: string } }>>(join(H, '.claude', 'plugins', 'known_marketplaces.json'), {});
  const plugins = readJson<{ plugins?: Record<string, { installPath: string; version?: string }[]> }>(join(H, '.claude', 'plugins', 'installed_plugins.json'), {});
  for (const [key, installs] of Object.entries(plugins.plugins ?? {})) {
    const [name, market] = key.split('@');
    for (const inst of installs) {
      const meta = readJson<{ author?: unknown; version?: string; license?: string; repository?: unknown; homepage?: string }>(join(inst.installPath, '.claude-plugin', 'plugin.json'), {});
      const on = settings.enabledPlugins?.[key] === true;
      const repo = markets[market]?.source?.repo;
      for (const d of skillDirs(join(inst.installPath, 'skills')))
        out.push({
          ...base(d),
          agent: 'claude',
          scope: 'plugin',
          active: on,
          inactiveReason: on ? null : `the ${name} plugin is turned off in Claude Code`,
          source: `Claude Code plugin ${name}, from the ${market} marketplace${repo ? ` (github.com/${repo})` : ''}`,
          author: authorOf(meta.author),
          version: meta.version ?? inst.version ?? null,
          license: meta.license ?? null,
          repository: repoOf(meta.repository) ?? meta.homepage ?? (repo ? `https://github.com/${repo}` : null),
        });
    }
  }
  for (const acct of subdirs(join(H, '.claude', 'plugins', 'synced'))) {
    const root = join(H, '.claude', 'plugins', 'synced', acct);
    const manifest = readJson<{ plugins?: { name: string; generation?: number; marketplaceName?: string }[]; staleDirs?: string[] }>(join(root, 'manifest.json'), {});
    for (const pl of manifest.plugins ?? []) {
      const dir = join(root, (pl.generation ?? 1) > 1 ? `${pl.name}~g${pl.generation}` : pl.name);
      if (manifest.staleDirs?.includes(basename(dir))) continue;
      const meta = readJson<{ author?: unknown; version?: string; license?: string }>(join(dir, '.claude-plugin', 'plugin.json'), {});
      for (const d of skillDirs(join(dir, 'skills')))
        out.push({ ...base(d), agent: 'claude', scope: 'plugin', source: `claude.ai plugin ${pl.name}${pl.marketplaceName ? `, from ${pl.marketplaceName}` : ''}, synced to Claude Code`, author: authorOf(meta.author), version: meta.version ?? null, license: meta.license ?? null });
    }
  }

  // Codex, Gemini CLI, the shared folder, Drydock
  for (const d of skillDirs(join(H, '.codex', 'skills'))) out.push(personal(d, 'codex', 'Codex skills'));
  for (const d of skillDirs(join(H, '.codex', 'skills', '.system'))) out.push({ ...base(d), agent: 'codex', scope: 'system', source: 'Ships with Codex', author: 'OpenAI' });
  for (const d of skillDirs(join(H, '.gemini', 'skills'))) out.push(personal(d, 'gemini', 'Gemini CLI skills'));
  for (const d of skillDirs(join(H, '.agents', 'skills'))) out.push(personal(d, 'shared', 'shared skills (~/.agents/skills)'));
  for (const d of skillDirs(DRYDOCK_SKILLS)) out.push({ ...base(d), agent: 'drydock', scope: 'drydock', source: 'Ships with Drydock; agents read it with the package_guide tool', author: 'Drydock' });
  for (const ps of packageSkills) if (existsSync(join(ps.dir, 'SKILL.md'))) out.push({ ...base(ps.dir), agent: 'drydock', scope: 'package', package: ps.package, source: `Ships with the ${ps.package} package; on while the package is on`, author: null });

  // what Drydock has turned off: kept aside with a note of where it belongs
  const off = join(p.drydock, 'skills-off');
  for (const id of subdirs(off)) {
    const note = readJson<{ from: string; agent: SkillAgent; source: string; author: string | null; repository: string | null } | null>(join(off, `${id}.json`), null);
    const d = note && skillDirs(join(off, id))[0];
    if (note && d) out.push({ ...base(d), home: note.from, agent: note.agent, scope: 'personal', active: false, inactiveReason: 'turned off in Drydock', toggleable: true, source: note.source, author: note.author, repository: note.repository });
  }
  return out;
}

/** Cisco's skill-scanner, when it is installed: where it is. */
export function findCisco(env: NodeJS.ProcessEnv): string | null {
  const home = env.HOME ?? '';
  for (const d of [...searchDirs(env), join(home, '.local', 'bin')]) if (existsSync(join(d, 'skill-scanner'))) return join(d, 'skill-scanner');
  return null;
}

const SEVERITIES = ['info', 'low', 'medium', 'high', 'critical'] as const;
const sev = (v: unknown): SkillFinding['severity'] => {
  const s = String(v ?? '').toLowerCase();
  return (SEVERITIES as readonly string[]).includes(s) ? (s as SkillFinding['severity']) : s === 'safe' ? 'info' : s === 'warning' ? 'medium' : s === 'error' ? 'high' : 'medium';
};

/** Cisco's JSON output, read leniently (its field names are not documented). */
export function ciscoFindings(raw: unknown): SkillFinding[] {
  const root = Array.isArray(raw) ? raw[0] : raw;
  const list = ((root as { findings?: unknown[] })?.findings ?? (root as { results?: { findings?: unknown[] }[] })?.results?.flatMap((r) => r.findings ?? []) ?? []) as Record<string, any>[];
  return list.map((f) => ({
    engine: 'cisco' as const,
    rule: String(f.rule_id ?? f.ruleId ?? f.category ?? f.id ?? 'finding'),
    severity: sev(f.severity),
    message: String(f.title ?? f.description ?? f.message ?? f.rule_id ?? 'finding'),
    file: f.file_path ?? f.file ?? f.location?.file ?? null,
    line: typeof (f.line_number ?? f.line ?? f.location?.line) === 'number' ? (f.line_number ?? f.line ?? f.location?.line) : null,
    excerpt: typeof (f.snippet ?? f.evidence) === 'string' ? String(f.snippet ?? f.evidence).slice(0, 140) : null,
  }));
}

function runCisco(bin: string, dir: string): Promise<{ findings: SkillFinding[]; version: string | null } | { error: string }> {
  return new Promise((done) => {
    execFile(bin, ['scan', dir, '--format', 'json'], { timeout: 120_000, maxBuffer: 16 << 20 }, (err, stdout) => {
      // it may exit non-zero when it finds something: the JSON is what counts
      try {
        const start = stdout.search(/[[{]/);
        const json = JSON.parse(stdout.slice(start));
        done({ findings: ciscoFindings(json), version: null });
      } catch {
        done({ error: err ? err.message.split('\n')[0] : 'its output was not JSON' });
      }
    });
  });
}

interface Approval {
  hash: string;
  at: string;
}
interface CiscoResult {
  hash: string;
  at: string;
  findings: SkillFinding[];
}

/** A skill's checks: the spec, Drydock's rules, Cisco's findings when they are for these exact files, and its quality. */
function checks(s: ReadSkill, cisco: CiscoResult | undefined) {
  const spec = specCheck(s);
  const findings = [...riskScan(s), ...(cisco && cisco.hash === s.hash ? cisco.findings : [])];
  return { spec, findings, risk: riskOf(findings), quality: qualityOf(s) };
}

/** One skill folder's checks, as shown before installing it or turning on the package that ships it. */
export function checkDir(dir: string): Omit<StagedSkill, 'dir'> {
  const s = readSkill(dir);
  const { spec, findings, risk, quality } = checks(s, undefined);
  return { name: typeof s.frontmatter?.name === 'string' ? s.frontmatter.name : basename(dir), description: typeof s.frontmatter?.description === 'string' ? s.frontmatter.description : null, spec: spec.spec, specIssues: spec.issues, risk, findings, quality, hash: s.hash };
}

/** Why a package's skill keeps the package off: it breaks the spec, or it was flagged high or critical risk. */
export function blockedReason(c: Pick<StagedSkill, 'name' | 'spec' | 'specIssues' | 'risk' | 'findings'>): string | null {
  if (c.spec === 'fail') return `its skill ${c.name} breaks the Agent Skills spec: ${c.specIssues.join('; ')}`;
  if (c.risk === 'high' || c.risk === 'critical')
    return `its skill ${c.name} was flagged ${c.risk} risk: ${c.findings.filter((f) => f.severity === 'high' || f.severity === 'critical').map((f) => f.message).join('; ')}`;
  return null;
}

/**
 * The files of a new skill an agent wrote in its answer, each between
 * "===== NEW FILE: <path> =====" and "===== END FILE =====", and the folder to
 * stage it in (the name in its SKILL.md). Paths stay inside the skill; the
 * name must differ from the original's, so it installs as a new skill.
 */
export function improvedFiles(answer: string, original: string): { folder: string; files: { path: string; text: string }[] } {
  const files = [...answer.matchAll(/^===== NEW FILE: (.+?) =====\r?\n([\s\S]*?)\r?\n?===== END FILE =====/gm)].map((m) => ({ path: m[1].trim().replace(/^\.\//, ''), text: m[2] + '\n' }));
  if (!files.length) throw new SkillError(`the agent did not answer with files in the expected form: ${answer.slice(0, 300)}`);
  if (files.length > 30) throw new SkillError('the agent wrote more than 30 files');
  for (const f of files) if (isAbsolute(f.path) || f.path.split(/[\\/]/).includes('..') || !f.path) throw new SkillError(`the agent wrote a file outside the skill: ${f.path}`);
  const md = files.find((f) => f.path === 'SKILL.md');
  if (!md) throw new SkillError('the agent wrote no SKILL.md');
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md.text)?.[1] ?? '';
  const name = /^name:\s*["']?([a-z0-9-]{1,64})["']?\s*$/m.exec(fm)?.[1];
  if (!name) throw new SkillError('the new SKILL.md has no valid name');
  if (name === original) throw new SkillError(`the new skill kept the name ${original}: it must install as a new skill`);
  return { folder: name, files };
}

interface Stage {
  id: string;
  dir: string;
  source: string;
  skills: StagedSkill[];
}

export interface SkillsDeps {
  store: Store;
  paths: SkillsPaths;
  env: NodeJS.ProcessEnv;
  kick: () => void;
  log: (msg: string, data?: object) => void;
  /** the skills of the packages that are on */
  packageSkills?: () => PackageSkillDir[];
}

export class Skills {
  private stages = new Map<string, Stage>();
  private scannedAt: string | null = null;
  private scanning: Promise<number> | null = null;

  constructor(private d: SkillsDeps) {
    if ((d.store.schema('skills')?.version ?? 0) < SKILLS_SCHEMA.version) d.store.defineCollection(SKILLS_SCHEMA);
  }

  private dataFile = (name: string) => join(this.d.paths.drydock, name);
  private approvals = () => readJson<Record<string, Approval>>(this.dataFile('skills-approved.json'), {});
  private ciscoResults = () => readJson<Record<string, CiscoResult>>(this.dataFile('skills-cisco.json'), {});
  private reviews = () => readJson<Record<string, AiReview>>(this.dataFile('skills-reviews.json'), {});
  private save(name: string, value: unknown) {
    mkdirSync(this.d.paths.drydock, { recursive: true });
    writeFileSync(this.dataFile(name), JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  }

  status() {
    const H = this.d.paths.home;
    const cisco = findCisco(this.d.env);
    return {
      scannedAt: this.scannedAt,
      cisco: cisco ? { path: cisco } : null,
      locations: [
        { label: 'Claude Code', path: join(H, '.claude', 'skills') },
        { label: 'Codex', path: join(H, '.codex', 'skills') },
        { label: 'Gemini CLI', path: join(H, '.gemini', 'skills') },
        { label: 'Shared (Agent Skills)', path: join(H, '.agents', 'skills') },
      ].map((l) => ({ ...l, exists: existsSync(l.path) })),
    };
  }

  /** Find every skill, check it, and bring the records up to date (writing only what changed). */
  scan(): Promise<number> {
    this.scanning ??= Promise.resolve()
      .then(() => this.scanNow())
      .finally(() => (this.scanning = null));
    return this.scanning;
  }

  private scanNow(): number {
    const approvals = this.approvals();
    const cisco = this.ciscoResults();
    const reviews = this.reviews();
    const seen = new Set<string>();
    for (const f of locate(this.d.paths, this.d.packageSkills?.() ?? [])) {
      const id = skillId(f.agent, f.scope, f.home);
      if (seen.has(id)) continue;
      seen.add(id);
      let s: ReadSkill;
      try {
        s = readSkill(f.dir);
      } catch (e) {
        this.d.log('skill not readable', { dir: f.dir, error: String(e) });
        continue;
      }
      const { spec, findings, risk, quality } = checks(s, cisco[id]);
      const fm = s.frontmatter ?? {};
      const meta = (fm.metadata && typeof fm.metadata === 'object' ? fm.metadata : {}) as Record<string, unknown>;
      const approved = approvals[id];
      const props: Record<string, unknown> = {
        name: typeof fm.name === 'string' ? fm.name : basename(f.dir),
        ...(typeof fm.description === 'string' ? { description: fm.description } : {}),
        agent: f.agent,
        scope: f.scope,
        path: f.dir,
        active: f.active,
        ...(f.inactiveReason ? { inactiveReason: f.inactiveReason } : {}),
        toggleable: f.toggleable,
        source: f.source,
        ...(f.package ? { package: f.package } : {}),
        ...((authorOf(meta.author) ?? authorOf(fm.author) ?? f.author) ? { author: authorOf(meta.author) ?? authorOf(fm.author) ?? f.author } : {}),
        ...((typeof meta.version === 'string' ? meta.version : f.version) ? { version: typeof meta.version === 'string' ? meta.version : f.version } : {}),
        ...((typeof fm.license === 'string' ? fm.license : f.license) ? { license: typeof fm.license === 'string' ? fm.license : f.license } : {}),
        ...(f.repository ? { repository: f.repository } : {}),
        spec: spec.spec,
        specIssues: spec.issues,
        risk,
        findings,
        quality: quality.score,
        needsWork: quality.needsWork,
        qualityFindings: quality.findings,
        hash: s.hash,
        review: !approved ? 'new' : approved.hash === s.hash ? 'approved' : 'changed',
        ...(approved ? { approvedAt: approved.at } : {}),
        files: s.files.length,
        lines: s.lines,
        scripts: s.files.some((x) => x.binary || /\.(sh|bash|py|js|mjs|ts|rb|pl|ps1|exe|bin)$/i.test(x.rel)),
        ...(s.modifiedAt ? { modifiedAt: s.modifiedAt } : {}),
        cisco: cisco[id] ? { at: cisco[id].at, current: cisco[id].hash === s.hash } : null,
        aiReview: reviews[id] ?? null,
      };
      const before = this.d.store.index.get('skills', id);
      if (!before || JSON.stringify(before.props) !== JSON.stringify(props)) this.d.store.write('skills', id, props, null, { kind: 'daemon' });
    }
    for (const r of this.d.store.index.list('skills', 5000, 0)) if (!seen.has(r.id)) this.d.store.delete(r, { kind: 'daemon' });
    this.scannedAt = new Date().toISOString();
    this.d.kick();
    return seen.size;
  }

  private record(id: string) {
    const r = this.d.store.index.get('skills', id);
    if (!r) throw new SkillError(`no skill ${id}`, 'not-found');
    return r;
  }

  /** A package's skills, approved as they were checked when the user turned the package on. */
  approvePackage(skills: { dir: string; hash: string }[]): void {
    const at = new Date().toISOString();
    const approvals = this.approvals();
    for (const s of skills) approvals[skillId('drydock', 'package', s.dir)] = { hash: s.hash, at };
    this.save('skills-approved.json', approvals);
    this.scanNow();
  }

  /** The user has looked at it: remember its fingerprint, so a later change is flagged. */
  approve(id: string): void {
    const r = this.record(id);
    this.save('skills-approved.json', { ...this.approvals(), [id]: { hash: String(r.props.hash), at: new Date().toISOString() } });
    this.scanNow();
  }

  /** Turn a skill in the user's own folders off (moved aside into ~/.drydock/skills-off) or back on. */
  setEnabled(id: string, enabled: boolean): void {
    const r = this.record(id);
    if (!r.props.toggleable)
      throw new SkillError(
        r.props.scope === 'plugin' ? 'a plugin’s skills go on and off with the plugin: use /plugin in Claude Code' : r.props.scope === 'package' ? `a package’s skills go on and off with the package: turn ${r.props.package} off in Settings › Packages` : `Drydock does not turn ${r.props.scope} skills off: they belong to their agent`,
      );
    if (Boolean(r.props.active) === enabled) return;
    const off = join(this.d.paths.drydock, 'skills-off');
    const dir = String(r.props.path);
    if (!enabled) {
      mkdirSync(join(off, id), { recursive: true });
      writeFileSync(join(off, `${id}.json`), JSON.stringify({ from: dir, agent: r.props.agent, source: r.props.source, author: r.props.author ?? null, repository: r.props.repository ?? null }, null, 2) + '\n');
      renameSync(dir, join(off, id, basename(dir)));
    } else {
      const note = readJson<{ from: string } | null>(join(off, `${id}.json`), null);
      if (!note) throw new SkillError('Drydock has no note of where it belongs');
      if (existsSync(note.from)) throw new SkillError(`${note.from} exists again: move it away first`, 'conflict');
      mkdirSync(dirname(note.from), { recursive: true });
      renameSync(dir, note.from);
      rmSync(join(off, id), { recursive: true, force: true });
      rmSync(join(off, `${id}.json`), { force: true });
    }
    this.scanNow();
  }

  /** A file of a skill, as text, for the user to read. */
  file(id: string, rel: string): { text: string | null; size: number; binary: boolean } {
    const dir = String(this.record(id).props.path);
    const full = resolve(dir, rel);
    if (!full.startsWith(resolve(dir) + '/')) throw new SkillError('that file is outside the skill');
    if (!existsSync(full)) throw new SkillError(`${rel} does not exist`, 'not-found');
    const f = readSkill(dir).files.find((x) => x.rel === relative(dir, full));
    if (!f) throw new SkillError(`${rel} is not part of the skill`, 'not-found');
    return { text: f.text, size: f.size, binary: f.binary };
  }

  /** The record of a skill an agent asks for, by id or name: an active one, the user's approved one first. */
  find(nameOrId: string) {
    const all = this.d.store.index.list('skills', 5000, 0);
    const byId = all.find((r) => r.id === nameOrId);
    if (byId) return byId;
    const named = all.filter((r) => String(r.props.name).toLowerCase() === nameOrId.toLowerCase());
    return named.find((r) => r.props.active && r.props.review === 'approved') ?? named.find((r) => r.props.active) ?? named[0] ?? null;
  }

  /**
   * A skill for an agent to follow: its instructions (SKILL.md without the
   * frontmatter) and the names of its other files, or one of those files.
   * Refused when it is off, when it changed since it was checked (it is
   * checked again), or when its checks found high risk the user has not
   * approved.
   */
  load(nameOrId: string, file?: string): { name: string; text: string; files: string[] } {
    const r = this.find(nameOrId);
    if (!r) throw new SkillError(`there is no skill ${nameOrId}`, 'not-found');
    const name = String(r.props.name);
    if (!r.props.active) throw new SkillError(`the ${name} skill is turned off${r.props.inactiveReason ? `: ${r.props.inactiveReason}` : ''}`);
    const dir = String(r.props.path);
    const s = readSkill(dir);
    if (s.hash !== r.props.hash) {
      void this.scan();
      throw new SkillError(`the ${name} skill changed since it was checked; it is being checked again, try in a moment`, 'conflict');
    }
    if ((r.props.risk === 'high' || r.props.risk === 'critical') && r.props.review !== 'approved') throw new SkillError(`the ${name} skill was flagged ${r.props.risk} risk and the user has not approved it`);
    const files = s.files.filter((f) => f.rel !== 'SKILL.md' && !f.link).map((f) => f.rel);
    if (!file) return { name, text: s.body.trim(), files };
    const f = s.files.find((x) => x.rel === relative(dir, resolve(dir, file)));
    if (!f || f.link) throw new SkillError(`${file} is not part of the ${name} skill`, 'not-found');
    if (f.binary || f.text === null) throw new SkillError(`${file} is not a text file`);
    return { name, text: f.text, files };
  }

  /** Run Cisco's skill-scanner on one skill; its findings join Drydock's until the skill changes. */
  async deepScan(id: string): Promise<{ findings: number }> {
    const bin = findCisco(this.d.env);
    if (!bin) throw new SkillError('Cisco’s skill-scanner is not installed: uv tool install cisco-ai-skill-scanner (or pipx install cisco-ai-skill-scanner)');
    const r = this.record(id);
    const out = await runCisco(bin, String(r.props.path));
    if ('error' in out) throw new SkillError(`skill-scanner failed: ${out.error}`);
    this.save('skills-cisco.json', { ...this.ciscoResults(), [id]: { hash: String(r.props.hash), at: new Date().toISOString(), findings: out.findings } });
    this.scanNow();
    return { findings: out.findings.length };
  }

  /** Keep an AI review on the skill (the agent call happens in the API layer). */
  setReview(id: string, review: AiReview): void {
    this.save('skills-reviews.json', { ...this.reviews(), [id]: review });
    this.scanNow();
  }

  /** What a review (or an improvement) reads: every text file, hidden characters made visible, capped; and what the checks found. */
  reviewText(id: string): { name: string; hash: string; text: string; findings: SkillFinding[]; quality: number; qualityFindings: string[] } {
    const r = this.record(id);
    const s = readSkill(String(r.props.path));
    let room = 60_000;
    const parts: string[] = [];
    for (const f of s.files) {
      if (room <= 0) break;
      const body = f.link ? `(a link to ${f.link})` : f.binary ? `(a binary file, ${f.size} bytes, not shown)` : f.text!.replace(/[​-‏‪-‮⁠-⁤⁦-⁩﻿]/g, (c) => `<U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}>`).slice(0, room);
      room -= body.length;
      parts.push(`===== FILE: ${f.rel} =====\n${body}`);
    }
    return { name: String(r.props.name), hash: s.hash, text: parts.join('\n\n'), findings: (r.props.findings as SkillFinding[]) ?? [], quality: Number(r.props.quality ?? 0), qualityFindings: (r.props.qualityFindings as string[]) ?? [] };
  }

  // ── installing, after a look ────────────────────────────────────────

  /** Fetch a skill (a folder, a git URL, owner/repo, or a GitHub folder URL) into a staging area and check every skill in it. Nothing is installed. */
  async stage(source: string): Promise<Stage> {
    const id = newId();
    const dir = join(this.d.paths.drydock, 'skills-staging', id);
    mkdirSync(dir, { recursive: true });
    let root = dir;
    try {
      const gh = /^https:\/\/github\.com\/([^/]+)\/([^/#?]+?)(?:\.git)?(?:\/tree\/([^/]+)\/(.+))?\/?$/.exec(source);
      const short = /^([\w.-]+)\/([\w.-]+)$/.exec(source);
      if (isAbsolute(source) && existsSync(source)) {
        if (!statSync(source).isDirectory()) throw new SkillError(`${source} is not a folder`);
        cpSync(source, join(dir, basename(source)), { recursive: true, dereference: false, filter: (src) => !/[\\/](\.git|node_modules)$/.test(src) });
      } else if (gh || short || /^(https:\/\/|git@)[^\s]+$/.test(source)) {
        const url = gh ? `https://github.com/${gh[1]}/${gh[2]}.git` : short ? `https://github.com/${short[1]}/${short[2]}.git` : source;
        const args = ['clone', '--depth', '1', ...(gh?.[3] ? ['--branch', gh[3]] : []), url, join(dir, 'repo')];
        await new Promise<void>((ok, fail) =>
          execFile('git', args, { timeout: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, _o, stderr) => (err ? fail(new SkillError(`could not fetch ${source}: ${String(stderr).trim().split('\n').pop()}`)) : ok())),
        );
        root = gh?.[4] ? join(dir, 'repo', gh[4]) : join(dir, 'repo');
        if (!existsSync(root)) throw new SkillError(`${gh![4]} is not in that repository`, 'not-found');
      } else throw new SkillError('give a folder (absolute path), a git URL, owner/repo, or a GitHub folder URL');
      return await this.checkStaged(id, dir, root, source);
    } catch (e) {
      rmSync(dir, { recursive: true, force: true });
      throw e;
    }
  }

  /** Stage a skill written as text (an improved version an agent wrote): its files go into a staging area and are checked like any other. */
  async stageFiles(folder: string, files: { path: string; text: string }[], source: string): Promise<Stage> {
    const id = newId();
    const dir = join(this.d.paths.drydock, 'skills-staging', id);
    const root = join(dir, folder);
    try {
      for (const f of files) {
        const to = resolve(root, f.path);
        if (!to.startsWith(root + '/')) throw new SkillError(`${f.path} is outside the skill`);
        mkdirSync(dirname(to), { recursive: true });
        writeFileSync(to, f.text);
      }
      return await this.checkStaged(id, dir, root, source);
    } catch (e) {
      rmSync(dir, { recursive: true, force: true });
      throw e;
    }
  }

  /** Check every skill under a staging area's root, and keep the staging. */
  private async checkStaged(id: string, dir: string, root: string, source: string): Promise<Stage> {
    const found: string[] = [];
    const look = (d: string, depth: number) => {
      if (existsSync(join(d, 'SKILL.md'))) return void found.push(d);
      if (depth > 0) for (const n of subdirs(d)) look(join(d, n), depth - 1);
    };
    look(root, 4);
    if (!found.length) throw new SkillError('no skill there: no folder holds a SKILL.md', 'not-found');
    const bin = findCisco(this.d.env);
    const skills: StagedSkill[] = [];
    for (const sd of found.slice(0, 50)) {
      const s = readSkill(sd);
      const extra = bin ? await runCisco(bin, sd) : null;
      const { spec, findings, risk, quality } = checks(s, extra && !('error' in extra) ? { hash: s.hash, at: '', findings: extra.findings } : undefined);
      skills.push({ dir: relative(dir, sd), name: typeof s.frontmatter?.name === 'string' ? s.frontmatter.name : basename(sd), description: typeof s.frontmatter?.description === 'string' ? s.frontmatter.description : null, spec: spec.spec, specIssues: spec.issues, risk, findings, quality, hash: s.hash });
    }
    const stage = { id, dir, source, skills };
    this.stages.set(id, stage);
    return stage;
  }

  /** Install staged skills into an agent's folder, approved as they were checked. */
  install(stageId: string, dirs: string[], target: 'claude' | 'codex' | 'gemini' | 'shared'): { installed: string[] } {
    const st = this.stages.get(stageId);
    if (!st) throw new SkillError('that staging is gone: stage it again', 'not-found');
    const H = this.d.paths.home;
    const root = { claude: join(H, '.claude', 'skills'), codex: join(H, '.codex', 'skills'), gemini: join(H, '.gemini', 'skills'), shared: join(H, '.agents', 'skills') }[target];
    const picked = st.skills.filter((s) => dirs.includes(s.dir));
    if (!picked.length) throw new SkillError('pick at least one of the staged skills');
    for (const s of picked) if (existsSync(join(root, basename(s.dir)))) throw new SkillError(`${join(root, basename(s.dir))} exists already`, 'conflict');
    for (const s of picked) if (readSkill(join(st.dir, s.dir)).hash !== s.hash) throw new SkillError(`${s.name} changed after it was checked: stage it again`, 'conflict');
    mkdirSync(root, { recursive: true });
    const installed = readJson<Record<string, { source: string; at: string }>>(this.dataFile('skills-installed.json'), {});
    const approvals = this.approvals();
    const at = new Date().toISOString();
    const out: string[] = [];
    for (const s of picked) {
      const to = join(root, basename(s.dir));
      cpSync(join(st.dir, s.dir), to, { recursive: true, dereference: false });
      installed[to] = { source: st.source, at };
      approvals[skillId(target, 'personal', to)] = { hash: s.hash, at };
      out.push(to);
    }
    this.save('skills-installed.json', installed);
    this.save('skills-approved.json', approvals);
    this.discard(stageId);
    this.scanNow();
    return { installed: out };
  }

  discard(stageId: string): void {
    const st = this.stages.get(stageId);
    if (st) rmSync(st.dir, { recursive: true, force: true });
    this.stages.delete(stageId);
  }
}
