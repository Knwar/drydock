// Secrets and model providers. Values live encrypted in ~/.drydock/secrets.sqlite
// (key in the OS keychain), never in the library. Nothing returns a value
// except secrets.get, to a package or agent whose grant names that secret.
import { z } from 'zod';

/** A secret's name: letters, digits and _ . : -. Provider keys are named provider:<profile>. */
export const SecretName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/, 'letters, digits and _ . : - (at most 160)');

export const ProviderKind = z.enum(['anthropic', 'openai', 'google', 'openrouter', 'compatible']);
export type ProviderKind = z.infer<typeof ProviderKind>;

/** A model provider the user set up: the vendor, and for 'compatible' its URL. The key is the secret provider:<name>. */
export const ProviderProfile = z.object({
  name: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, 'lowercase letters, digits and -'),
  kind: ProviderKind,
  /** 'compatible' only: the OpenAI-style API root, e.g. http://127.0.0.1:11434/v1 for Ollama */
  baseUrl: z.string().url().nullable(),
  /** the key's last 4 characters, to tell keys apart; null when it has none */
  keyHint: z.string().nullable(),
  /** 'openrouter' only: the model its agents run on unless an agent, or its level's table, names another, e.g. anthropic/claude-sonnet-4.5 */
  model: z.string().nullable().optional(),
  createdAt: z.string(),
});
export type ProviderProfile = z.infer<typeof ProviderProfile>;

/** A coding agent's CLI found on this machine, and whether it is signed in. Found by asking the CLI itself; Drydock never reads or reuses its login. */
export const CliAgent = z.object({
  id: z.enum(['claude', 'codex', 'gemini', 'copilot', 'cursor']),
  name: z.string(),
  /** the provider it counts as, when signed in */
  vendor: z.string(),
  installed: z.boolean(),
  path: z.string().nullable(),
  version: z.string().nullable(),
  /** null when the CLI has no way to ask without starting it */
  signedIn: z.boolean().nullable(),
  /** how: a subscription, an API key, a cloud account */
  auth: z.enum(['subscription', 'api-key', 'cloud']).nullable(),
  /** what to show, e.g. "Claude Max subscription" */
  detail: z.string().nullable(),
  /** its sign-in at the agents' own home, which sandboxed agents use (kept apart from the user's own) */
  forAgents: z.object({ signedIn: z.boolean().nullable(), auth: z.enum(['subscription', 'api-key', 'cloud']).nullable(), detail: z.string().nullable() }).optional(),
});
export type CliAgent = z.infer<typeof CliAgent>;

/** Automated runs (started by an agent or a package) need `needed` separate providers: one, or two when the user requires two (requireTwo); with fewer, Drydock is interactive only. A second provider is used when there is one. */
export const ProviderPolicy = z.object({
  /** separate providers set up: one per vendor (an API key or a signed-in CLI), one per host for 'compatible' (an OpenRouter key is one provider) */
  providers: z.array(z.string()),
  needed: z.number().int(),
  automated: z.boolean(),
  requireTwo: z.boolean(),
});
export type ProviderPolicy = z.infer<typeof ProviderPolicy>;
