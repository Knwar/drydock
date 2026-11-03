// Writes the protocol as JSON Schema to sdk/schemas/: the language-neutral
// spec any client or alternative daemon can be built against.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { CatalogView, CollectionSchema, Entity, EntityInput, hookCatalog, Manifest, METHODS, ThemeTokens, WorkspaceFile } from '../src/index.js';

const out = join(import.meta.dirname, '..', 'schemas');
rmSync(out, { recursive: true, force: true });
const write = (rel: string, schema: unknown) => {
  mkdirSync(join(out, rel, '..'), { recursive: true });
  writeFileSync(join(out, rel), JSON.stringify(schema, null, 2) + '\n');
};
const json = (s: z.ZodType, io: 'input' | 'output') => z.toJSONSchema(s, { io, unrepresentable: 'any' });

write('entity.json', json(Entity, 'output'));
write('entity-input.json', json(EntityInput, 'input'));
write('collection-schema.json', json(CollectionSchema, 'input'));
write('package-manifest.json', json(Manifest, 'input'));
write('workspace.json', json(WorkspaceFile, 'input'));
write('catalog-view.json', json(CatalogView, 'input'));
write('theme-tokens.json', json(ThemeTokens, 'input'));
for (const h of hookCatalog()) write(`hooks/${h.point}.json`, { kind: h.kind, since: h.since, description: h.description, payload: h.payload });
for (const [name, spec] of Object.entries(METHODS))
  write(`methods/${name}.json`, { access: spec.access, description: spec.description, params: json(spec.params, 'input'), result: json(spec.result, 'output') });
console.log(`schemas written to ${out}`);
