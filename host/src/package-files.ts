// A package's own files in a workspace (capability `files`): what it makes
// there (rendered images, a kit to hand over) and what the user gives it
// (screenshots), kept in <folder>/.drydock/files/<package>/. A package only
// reaches its own folder; nothing in it is ever a workspace file under review.
// Bytes go in and out as base64.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { writeAtomic } from './files.js';
import { isInside } from './library.js';

/** The most one write may carry (its base64 is about a third more, under the API's 10 MB a request). */
export const MAX_FILE = 7 * 1024 * 1024;
const MAX_LIST = 5000;

export class PackageFilesError extends Error {
  constructor(
    message: string,
    readonly kind: 'not-found' | 'invalid' = 'invalid',
  ) {
    super(message);
  }
}

export interface PackageFileInfo {
  path: string;
  size: number;
  modifiedAt: string;
}

export class PackageFiles {
  constructor(private folderOf: (workspace: string) => string | null) {}

  /** The package's folder in the workspace, made if it isn't there. */
  dir(workspace: string, pkg: string): string {
    if (!/^[a-z][a-z0-9-]*$/.test(pkg)) throw new PackageFilesError(`not a package name: ${pkg}`);
    const folder = this.folderOf(workspace);
    if (!folder || !existsSync(folder)) throw new PackageFilesError('this workspace has no folder on disk', 'not-found');
    const dir = join(folder, '.drydock', 'files', pkg);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  /** A path inside the package's folder: relative, no `..`, no hidden or odd names. */
  private at(workspace: string, pkg: string, path: string): { dir: string; abs: string; rel: string } {
    const dir = this.dir(workspace, pkg);
    const clean = path.replace(/\\/g, '/');
    if (clean.startsWith('/')) throw new PackageFilesError(`not a relative path: ${path}`);
    if (!clean || clean.split('/').some((s) => !s || s === '.' || s === '..' || s.startsWith('.') || !/^[\w .@+-]{1,120}$/.test(s))) throw new PackageFilesError(`not a file name it may use: ${path}`);
    const abs = resolve(dir, clean);
    if (!isInside(dir, abs) || abs === dir) throw new PackageFilesError(`outside its folder: ${path}`);
    return { dir, abs, rel: relative(dir, abs).split(sep).join('/') };
  }

  write(workspace: string, pkg: string, path: string, base64: string): PackageFileInfo {
    const { abs, rel } = this.at(workspace, pkg, path);
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) throw new PackageFilesError('data must be base64');
    const buf = Buffer.from(base64, 'base64');
    if (buf.length > MAX_FILE) throw new PackageFilesError(`${rel} is ${Math.ceil(buf.length / 1024 / 1024)} MB, over the ${MAX_FILE / 1024 / 1024} MB a file may be`);
    writeAtomic(abs, buf);
    return { path: rel, size: buf.length, modifiedAt: new Date().toISOString() };
  }

  read(workspace: string, pkg: string, path: string): PackageFileInfo & { data: string } {
    const { abs, rel } = this.at(workspace, pkg, path);
    if (!existsSync(abs) || statSync(abs).isDirectory()) throw new PackageFilesError(`there is no ${rel}`, 'not-found');
    const st = statSync(abs);
    if (st.size > 40 * 1024 * 1024) throw new PackageFilesError(`${rel} is too large to read here`);
    return { path: rel, size: st.size, modifiedAt: st.mtime.toISOString(), data: readFileSync(abs).toString('base64') };
  }

  /** Every file under `prefix` (all of them when none is given), sorted by path. */
  list(workspace: string, pkg: string, prefix = ''): PackageFileInfo[] {
    const dir = this.dir(workspace, pkg);
    const start = prefix ? this.at(workspace, pkg, prefix).abs : dir;
    const out: PackageFileInfo[] = [];
    const walk = (d: string) => {
      if (!existsSync(d) || out.length >= MAX_LIST) return;
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.name.startsWith('.')) continue;
        const abs = join(d, e.name);
        if (e.isDirectory()) walk(abs);
        else if (e.isFile()) {
          const st = statSync(abs);
          out.push({ path: relative(dir, abs).split(sep).join('/'), size: st.size, modifiedAt: st.mtime.toISOString() });
        }
      }
    };
    if (existsSync(start) && statSync(start).isFile()) {
      const st = statSync(start);
      return [{ path: relative(dir, start).split(sep).join('/'), size: st.size, modifiedAt: st.mtime.toISOString() }];
    }
    walk(start);
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  /** Remove a file or a folder of them. */
  remove(workspace: string, pkg: string, path: string): boolean {
    const { abs } = this.at(workspace, pkg, path);
    if (!existsSync(abs)) return false;
    rmSync(abs, { recursive: true, force: true });
    return true;
  }
}
