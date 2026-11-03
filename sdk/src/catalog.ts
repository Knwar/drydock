// Catalog views: a package draws UI as a JSON tree of the shell's own
// components. No package code runs in the browser; the shell renders each
// node with its own React components, so every catalog view gets the theme,
// keyboard behaviour and accessibility for free.
//
// Strings may hold {{templates}}: {{params.0}} (the page's route params),
// {{<bind name>.props.title}} (a bound query's result), {{item.id}} (the row
// in a table), {{context.project}} (what a slot's provider passes in). A
// string that is a single template keeps the value's type.
import { z } from 'zod';
import { Action } from './manifest.js';

/** A read the view binds to. Only reads: writes go through actions. Runs with the package's own grant. */
export const Query = z.object({
  method: z.enum(['entities.get', 'entities.list', 'entities.query', 'entities.backlinks', 'search', 'collections.list']),
  params: z.record(z.string(), z.unknown()).default({}),
});
export type Query = z.infer<typeof Query>;

/** An action, optionally followed by another once it succeeds ({{result}} is the first one's result). */
export const CatalogAction: z.ZodType<CatalogAction> = z.lazy(() => z.intersection(Action, z.object({ then: CatalogAction.optional(), confirm: z.string().optional() })));
export type CatalogAction = z.infer<typeof Action> & { then?: CatalogAction; confirm?: string };

export interface CatalogNode {
  type: 'stack' | 'row' | 'heading' | 'text' | 'button' | 'table' | 'form' | 'tabs' | 'slot' | 'card' | 'empty';
  [key: string]: unknown;
}

export const Node: z.ZodType<CatalogNode> = z.lazy(() =>
  z.discriminatedUnion('type', [
    z.object({ type: z.literal('stack'), children: z.array(Node), gap: z.number().optional() }),
    z.object({ type: z.literal('row'), children: z.array(Node) }),
    z.object({ type: z.literal('heading'), text: z.string(), level: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(1) }),
    z.object({ type: z.literal('text'), text: z.string(), muted: z.boolean().optional() }),
    z.object({ type: z.literal('button'), label: z.string(), action: CatalogAction, variant: z.enum(['primary', 'plain', 'danger']).default('plain') }),
    /** rows from a query; each column's value is a template over {{item}} */
    z.object({
      type: z.literal('table'),
      data: Query,
      columns: z.array(z.object({ label: z.string(), value: z.string() })),
      rowAction: CatalogAction.optional(),
      empty: z.string().optional(),
    }),
    /** a form for a collection's fields; on submit, the values go to a tool (as args.props) or are saved directly */
    z.object({
      type: z.literal('form'),
      collection: z.string(),
      fields: z.array(z.string()).optional(),
      submit: z.object({ label: z.string(), tool: z.string().optional(), then: CatalogAction.optional() }),
      initial: z.string().optional(),
    }),
    /** tabs: its own, then every view placed in `slot`, each given `context` */
    z.object({
      type: z.literal('tabs'),
      items: z.array(z.object({ id: z.string(), label: z.string(), child: Node })).default([]),
      slot: z.string().optional(),
      context: z.record(z.string(), z.unknown()).default({}),
    }),
    /** every view placed in a slot, one after another, each given `context` */
    z.object({ type: z.literal('slot'), id: z.string(), context: z.record(z.string(), z.unknown()).default({}) }),
    z.object({ type: z.literal('card'), title: z.string().optional(), children: z.array(Node) }),
    z.object({ type: z.literal('empty'), text: z.string() }),
  ]) as z.ZodType<CatalogNode>,
);

/** A catalog view file: queries to bind, then the tree. */
export const CatalogView = z.object({
  bind: z.record(z.string(), Query).default({}),
  root: Node,
});
export type CatalogView = z.infer<typeof CatalogView>;
