// A path as the disk spells it. On a Mac the disk ignores case, so
// /Users/me/Projects/site and /Users/me/projects/site are one folder; a
// workspace saved with one spelling and an agent using the other must not
// look like two places. Symlinks are followed too.
import { realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** The disk's spelling of the longest part of `p` that exists, the rest as given. */
export function onDisk(p: string): string {
  const rest: string[] = [];
  let head = p;
  for (;;) {
    try {
      const real = realpathSync.native(head);
      return rest.length ? join(real, ...rest.reverse()) : real;
    } catch {
      const up = dirname(head);
      if (up === head) return p;
      rest.push(basename(head));
      head = up;
    }
  }
}
