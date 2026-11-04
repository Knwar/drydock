// The change feed's eyes: watches the library folder and hands each changed
// path to the store, which diffs it against the index. Bursts of events for
// one path (editors write in several steps) settle into one reconcile. The
// daemon's own writes come back here too and are no-ops, because the index
// already holds their hash.
import { watch, type FSWatcher } from 'node:fs';
import { sep } from 'node:path';
import type { Store } from './store.js';

const IGNORED = /^(?:\.drydock|\.git|packages|node_modules)(?:\/|$)|(?:^|\/)\.[^/]*\.tmp$/;

export class Watcher {
  private fsw: FSWatcher | null = null;
  /** a watcher per mounted workspace folder (its .drydock/) */
  private mounts = new Map<string, FSWatcher>();
  private pending = new Map<string, NodeJS.Timeout>();

  constructor(
    private store: Store,
    private settleMs = 75,
    private onError: (e: unknown) => void = () => {},
  ) {}

  start(): void {
    this.fsw = watch(this.store.lib.root, { recursive: true }, (_type, filename) => {
      if (!filename) return this.later('*');
      const rel = filename.toString().split(sep).join('/');
      if (!IGNORED.test(rel)) this.later(rel);
    });
    this.fsw.on('error', this.onError);
  }

  /** Watch a workspace's folder: its records come back as @<id>/collections/…. */
  watchMount(id: string, dir: string): void {
    this.unwatchMount(id);
    try {
      const fsw = watch(dir, { recursive: true }, (_type, filename) => {
        if (!filename) return this.later(`@${id}/*`);
        const rel = filename.toString().split(sep).join('/');
        if (rel.startsWith('collections/') && !/(?:^|\/)\.[^/]*\.tmp$/.test(rel)) this.later(`@${id}/${rel}`);
      });
      fsw.on('error', this.onError);
      this.mounts.set(id, fsw);
    } catch (e) {
      this.onError(e);
    }
  }

  unwatchMount(id: string): void {
    this.mounts.get(id)?.close();
    this.mounts.delete(id);
  }

  stop(): void {
    this.fsw?.close();
    this.fsw = null;
    for (const w of this.mounts.values()) w.close();
    this.mounts.clear();
    for (const t of this.pending.values()) clearTimeout(t);
    this.pending.clear();
  }

  private later(rel: string): void {
    clearTimeout(this.pending.get(rel));
    this.pending.set(
      rel,
      setTimeout(() => {
        this.pending.delete(rel);
        try {
          if (rel === '*') this.store.reconcileAll();
          else if (rel.endsWith('/*')) this.store.reconcileMount(rel.slice(1, -2));
          else this.store.reconcile(rel);
        } catch (e) {
          this.onError(e);
        }
      }, this.settleMs),
    );
  }
}
