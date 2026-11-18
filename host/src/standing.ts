// Standing approvals: something the user turned on that later acts for them
// without a click each time (auto-deploy to an environment). A package records
// one only in a call the user made, for one of its own tools and the
// arguments it must match; later, a call of that tool with `standing` whose
// arguments match counts as the user's. Kept by the daemon (agents can't write
// here), listed for the user, and gone when the user turns the thing off.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface Standing {
  id: string;
  pkg: string;
  tool: string;
  /** the arguments a call must have, exactly, to count */
  match: Record<string, string | number | boolean>;
  /** what the user turned on, in words */
  label: string;
  createdAt: string;
}

export class StandingApprovals {
  constructor(private file: string) {}

  list(): Standing[] {
    try {
      return existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : [];
    } catch {
      return [];
    }
  }

  private save(list: Standing[]): void {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(list, null, 2) + '\n', { mode: 0o600 });
  }

  private same = (a: Record<string, unknown>, b: Record<string, unknown>) => Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => b[k] === v);

  grant(pkg: string, tool: string, match: Standing['match'], label: string): Standing {
    const list = this.list().filter((s) => !(s.pkg === pkg && s.tool === tool && this.same(s.match, match)));
    const s: Standing = { id: randomBytes(8).toString('hex'), pkg, tool, match, label: label.slice(0, 200), createdAt: new Date().toISOString() };
    this.save([...list, s]);
    return s;
  }

  revoke(pkg: string, tool: string, match: Standing['match']): boolean {
    const list = this.list();
    const next = list.filter((s) => !(s.pkg === pkg && s.tool === tool && this.same(s.match, match)));
    this.save(next);
    return next.length < list.length;
  }

  remove(id: string): boolean {
    const list = this.list();
    const next = list.filter((s) => s.id !== id);
    this.save(next);
    return next.length < list.length;
  }

  /** The approval a call of `pkg`'s `tool` with `args` comes under, if any: every matched argument equal. */
  covers(pkg: string, tool: string, args: unknown): Standing | null {
    const a = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
    return this.list().find((s) => s.pkg === pkg && s.tool === tool && Object.entries(s.match).every(([k, v]) => a[k] === v)) ?? null;
  }
}
