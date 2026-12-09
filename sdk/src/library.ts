// library.yaml, at the library root.
import { z } from 'zod';

export const LibraryFile = z.object({
  id: z.string(),
  name: z.string(),
  /** the host API version that last opened it */
  hostApi: z.string(),
  packages: z
    .record(
      z.string(),
      z.object({
        enabled: z.boolean().default(true),
        /** where it was installed from: a path or a git URL */
        source: z.string().optional(),
        /** git commit it was installed at */
        commit: z.string().optional(),
        /** sha-256 of package.yaml at install */
        manifestHash: z.string().optional(),
        /** the capabilities the user approved when enabling it; an upgrade that asks for more needs approval again */
        approved: z.unknown().optional(),
      }),
    )
    .default({}),
  /** the theme package in use, if any */
  theme: z.string().nullable().default(null),
  /** how Drydock looks (themes.ts): left out until the user changes it, then it holds the theme too */
  appearance: z.record(z.string(), z.unknown()).optional(),
  /** schema version per collection, after migrations */
  schemaVersions: z.record(z.string(), z.number().int()).default({}),
  /** the library backed up to a remote of the user's (with the machine's git sign-in): where, whether daily, and how the last one went */
  backup: z
    .object({
      remote: z.string().nullable().default(null),
      daily: z.boolean().default(false),
      last: z.object({ at: z.string(), ok: z.boolean(), message: z.string(), commit: z.string().nullable() }).nullable().default(null),
    })
    .default({ remote: null, daily: false, last: null }),
});
export type LibraryFile = z.infer<typeof LibraryFile>;
export const BackupInfo = LibraryFile.shape.backup.unwrap();
export type BackupInfo = z.infer<typeof BackupInfo>;
