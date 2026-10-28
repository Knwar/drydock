// package.yaml: everything the daemon needs before loading any package code.
import { z } from 'zod';
import { CollectionName } from './entities.js';

export const PackageId = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);

export const ToolName = z.string().regex(/^[a-z][a-z0-9-]*\.[a-z][a-z0-9_]*$/, 'tools are named <package>.<tool>');

export const HookDecl = z.object({
  point: z.string(),
  /** lower runs first; package id breaks ties */
  priority: z.number().int().default(100),
  /** filters only: 200 ms by default, at most 2000 */
  timeout_ms: z.number().int().positive().max(2000).optional(),
});

export const Activation = z.union([
  z.object({ onHook: z.string() }),
  z.object({ onView: z.string() }),
  z.object({ onTool: z.string() }),
  z.object({ onCommand: z.string() }),
]);

export const Manifest = z.object({
  name: PackageId,
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[\w.]+)?$/),
  description: z.string().optional(),
  /** the host API versions it works with, e.g. ">=0.1 <1" */
  hostApi: z.string(),
  trust: z.enum(['local', 'registry']).default('local'),
  /** the module the extension host loads, relative to the package folder */
  main: z.string().default('src/index.ts'),
  /** schema files of the collections it owns */
  collections: z.array(z.string()).default([]),
  views: z.array(z.object({ id: z.string(), kind: z.enum(['catalog', 'iframe']), source: z.string(), slot: z.enum(['main', 'sidebar', 'entity', 'overlay']).default('main') })).default([]),
  hooks: z.array(HookDecl).default([]),
  tools: z.array(z.object({ name: ToolName, description: z.string().optional(), schema: z.string().optional() })).default([]),
  capabilities: z
    .object({
      collections: z.object({ read: z.array(CollectionName.or(z.literal('*'))).default([]), write: z.array(CollectionName.or(z.literal('*'))).default([]) }).default({ read: [], write: [] }),
      network: z.enum(['none', 'connectors']).default('none'),
      connectors: z.array(z.string()).default([]),
      spawnAgents: z.boolean().default(false),
    })
    .default({ collections: { read: [], write: [] }, network: 'none', connectors: [], spawnAgents: false }),
  activation: z.array(Activation).default([]),
});
export type Manifest = z.infer<typeof Manifest>;
