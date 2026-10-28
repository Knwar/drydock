// workspace.yaml, at the workspace root.
import { z } from 'zod';

export const WorkspaceFile = z.object({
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
  /** schema version per collection, after migrations */
  schemaVersions: z.record(z.string(), z.number().int()).default({}),
});
export type WorkspaceFile = z.infer<typeof WorkspaceFile>;
