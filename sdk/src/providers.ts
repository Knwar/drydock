// Secrets and model providers. Values live encrypted in ~/.drydock/secrets.sqlite
// (key in the OS keychain), never in the workspace. Nothing returns a value
// except secrets.get, to a package or agent whose grant names that secret.
import { z } from 'zod';

/** A secret's name: letters, digits and _ . : -. Provider keys are named provider:<profile>. */
export const SecretName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/, 'letters, digits and _ . : - (at most 80)');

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
  createdAt: z.string(),
});
export type ProviderProfile = z.infer<typeof ProviderProfile>;

/** The plan's rule: anything automated needs at least two separate providers; with fewer, Drydock is interactive only. */
export const ProviderPolicy = z.object({
  /** separate providers set up: one per vendor, one per host for 'compatible' (an OpenRouter key is one provider) */
  providers: z.array(z.string()),
  needed: z.number().int(),
  automated: z.boolean(),
});
export type ProviderPolicy = z.infer<typeof ProviderPolicy>;
