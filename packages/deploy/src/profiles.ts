// Run profiles: detected from the project's files (detect.ts), confirmed by
// the user, saved as the workspace's record and, when the user says so,
// written to drydock.deploy.yaml in the folder.
import { stringify } from './yaml.js';
import { detect, type Profile, type Reader } from './detect.js';
import { fail, now, scopeOf, userOnly, workspaceOf } from './util.js';

const ENV_IN_CODE = String.raw`(process\.env\.|import\.meta\.env\.|os\.environ\[["']|os\.environ\.get\(["']|os\.getenv\(["']|os\.Getenv\(")[A-Z_][A-Z0-9_]*`;

/** A reader over a workspace's folder, through the host: the files API and a grep for variables. */
export function readerFor(ctx: any, workspace: string): Reader {
  return {
    list: async (path) => {
      try {
        return (await ctx.host.files.list(workspace, path)).entries.map((e: any) => e.name);
      } catch {
        return [];
      }
    },
    read: async (path) => {
      try {
        const f = await ctx.host.files.read(workspace, path);
        return typeof f.text === 'string' ? f.text : null;
      } catch {
        return null;
      }
    },
    envInCode: async () => {
      const r = await ctx.host.processes.run({
        workspace,
        command: ['grep', '-rIoE', '--exclude-dir=node_modules', '--exclude-dir=.git', '--exclude-dir=.drydock', '--exclude-dir=dist', '--exclude-dir=build', '--exclude-dir=.next', '--exclude-dir=venv', '--exclude-dir=.venv', ENV_IN_CODE, '.'],
      });
      const out: { name: string; file: string }[] = [];
      for (const l of r.lines) {
        const m = /^\.\/(.+?):.*?([A-Z_][A-Z0-9_]*)$/.exec(l.text);
        if (m && !out.some((x) => x.name === m[2])) out.push({ name: m[2], file: m[1] });
        if (out.length >= 100) break;
      }
      return out;
    },
  };
}

/** The saved profile of a workspace, or null. */
export async function savedProfile(ctx: any, workspace: string): Promise<(Profile & { confirmed: boolean; confirmedAt?: string }) | null> {
  const e = await ctx.host.get('run_profiles', workspace);
  return e ? (e.props as any) : null;
}

export const tools = {
  /** What the project's files say (a draft), and the saved profile when there is one. */
  'deploy.detect': async (args: any, ctx: any) => {
    const w = await workspaceOf(ctx, args?.workspace);
    const draft = await detect(readerFor(ctx, w.id));
    return { draft, saved: await savedProfile(ctx, w.id) };
  },

  /** The user confirms a profile (the draft, or their edits): only a confirmed profile deploys. */
  'deploy.save_profile': async (args: any, ctx: any) => {
    userOnly(ctx, 'confirm how a project runs');
    const w = await workspaceOf(ctx, args?.workspace);
    const p = args?.profile as Profile;
    if (!p || typeof p !== 'object' || typeof p.kind !== 'string') fail('profile is required');
    if (p.kind === 'none' || p.deployable === false) fail('a project that is not deployable has no profile to confirm');
    if (!Number.isInteger(p.port) || p.port < 1 || p.port > 65535) fail('port must be a number from 1 to 65535');
    if (typeof p.health !== 'string' || !p.health.startsWith('/')) fail('the health path starts with /');
    if (!['container', 'compose'].includes(p.kind) && p.kind !== 'static' && !p.start) fail('a start command is required');
    const clean: Profile = {
      kind: p.kind,
      deployable: true,
      ...(p.framework ? { framework: p.framework } : {}),
      ...(p.packageManager ? { packageManager: p.packageManager } : {}),
      ...(p.install ? { install: p.install } : {}),
      ...(p.build ? { build: p.build } : {}),
      ...(p.start ? { start: p.start } : {}),
      ...(p.dev ? { dev: p.dev } : {}),
      port: p.port,
      health: p.health,
      ...(p.output ? { output: p.output } : {}),
      ...(p.app ? { app: p.app } : {}),
      services: Array.isArray(p.services) ? p.services : [],
      variables: (Array.isArray(p.variables) ? p.variables : []).filter((v: any) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(String(v?.name))).map((v: any) => ({ name: v.name, required: Boolean(v.required), seen: String(v.seen ?? 'added by you') })),
      runtime: p.runtime ?? {},
      sources: p.sources ?? {},
    };
    const saved = await ctx.host.save({ collection: 'run_profiles', id: w.id, props: { ...clean, workspace: w.id, scope: scopeOf(w.id), confirmed: true, confirmedAt: now() } });
    if (args?.writeFile) {
      const { sources: _s, deployable: _d, ...file } = clean;
      const r = await ctx.host.processes.run({ workspace: w.id, command: ['/bin/sh', '-c', 'cat > drydock.deploy.yaml'], stdin: `# How this project builds and runs, for Drydock's deploys (docs: drydock deploy).\n${stringify(file)}` });
      if (r.code !== 0) fail(`could not write drydock.deploy.yaml: ${r.lines.map((l: any) => l.text).join(' ')}`);
    }
    return saved.props;
  },
};
