// Model providers: Anthropic, OpenAI, Google, OpenRouter, or any
// OpenAI-compatible URL (Ollama, LM Studio, a gateway). A profile is kept in
// ~/.drydock/providers.json; its key is the secret provider:<name>. The
// library may name a profile, never hold a key.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CliAgent, ProviderKind, ProviderPolicy, ProviderProfile } from '@drydock/sdk';
import type { Secrets } from './secrets.js';

/** Automated runs need this many separate providers (the plan's rule). */
export const PROVIDERS_NEEDED = 2;

const BASE: Record<Exclude<ProviderKind, 'compatible'>, string> = {
  anthropic: 'https://api.anthropic.com/v1',
  openai: 'https://api.openai.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta',
  openrouter: 'https://openrouter.ai/api/v1',
};

/** OpenRouter's API root, without /v1: it speaks OpenAI's API there and Anthropic's too, which is how each engine is pointed at it. DRYDOCK_OPENROUTER_URL replaces it (tests). */
export const openrouterBase = (env: NodeJS.ProcessEnv) => (env.DRYDOCK_OPENROUTER_URL ?? 'https://openrouter.ai/api').replace(/\/+$/, '');

export class ProviderError extends Error {}

export const keyName = (profile: string) => `provider:${profile}`;

/** Which provider a profile counts as: its vendor, or for a compatible URL its host (two Ollama ports are one). */
export const vendorOf = (p: Pick<ProviderProfile, 'kind' | 'baseUrl'>) => (p.kind === 'compatible' ? `compatible:${new URL(p.baseUrl!).hostname}` : p.kind);

/** Separate providers: API-key profiles by vendor, plus each signed-in agent CLI's vendor (a Claude subscription through Claude Code is anthropic). */
export function policyOf(profiles: ProviderProfile[], clis: CliAgent[] = []): ProviderPolicy {
  const providers = [...new Set([...profiles.map(vendorOf), ...clis.filter((c) => c.signedIn || c.forAgents?.signedIn).map((c) => c.vendor)])].sort();
  return { providers, needed: PROVIDERS_NEEDED, automated: providers.length >= PROVIDERS_NEEDED };
}

export class Providers {
  private file: string;

  constructor(
    home: string,
    private secrets: Secrets,
  ) {
    this.file = join(home, 'providers.json');
  }

  list(): ProviderProfile[] {
    return existsSync(this.file) ? (JSON.parse(readFileSync(this.file, 'utf8')) as ProviderProfile[]) : [];
  }

  get(name: string): ProviderProfile | null {
    return this.list().find((p) => p.name === name) ?? null;
  }

  private write(profiles: ProviderProfile[]): void {
    writeFileSync(this.file, JSON.stringify(profiles, null, 2) + '\n', { mode: 0o600 });
  }

  save(input: { name: string; kind: ProviderKind; baseUrl: string | null; key?: string; model?: string | null }, now = new Date()): ProviderProfile {
    const before = this.get(input.name);
    if (input.kind === 'compatible' && !input.baseUrl) throw new ProviderError('a compatible provider needs its URL, e.g. http://127.0.0.1:11434/v1');
    if (input.kind !== 'compatible' && input.baseUrl) throw new ProviderError(`${input.kind} has a fixed URL; a URL is for compatible providers only`);
    if (input.baseUrl && !/^https?:$/.test(new URL(input.baseUrl).protocol)) throw new ProviderError('the URL must be http or https');
    const hasKey = input.key !== undefined || (before !== null && this.secrets.has(keyName(input.name)));
    if (input.kind !== 'compatible' && !hasKey) throw new ProviderError(`${input.kind} needs an API key`);
    if (input.key !== undefined) this.secrets.set(keyName(input.name), input.key, now);
    const profile: ProviderProfile = {
      name: input.name,
      kind: input.kind,
      baseUrl: input.baseUrl,
      keyHint: input.key !== undefined ? input.key.slice(-4) : hasKey ? (before?.keyHint ?? null) : null,
      createdAt: before?.createdAt ?? now.toISOString(),
      ...(input.kind === 'openrouter' ? { model: input.model === undefined ? (before?.model ?? null) : input.model?.trim() || null } : {}),
    };
    this.write([...this.list().filter((p) => p.name !== input.name), profile].sort((a, b) => a.name.localeCompare(b.name)));
    return profile;
  }

  delete(name: string): boolean {
    const had = this.get(name) !== null;
    this.write(this.list().filter((p) => p.name !== name));
    this.secrets.delete(keyName(name));
    return had;
  }

  /** Ask the provider for its models with the stored key. Never puts the key in the message. */
  async check(name: string): Promise<{ ok: boolean; message: string; models: number | null }> {
    const p = this.get(name);
    if (!p) throw new ProviderError(`no provider ${name}`);
    const key = this.secrets.get(keyName(name));
    const base = (p.kind === 'compatible' ? p.baseUrl! : BASE[p.kind]).replace(/\/+$/, '');
    const headers: Record<string, string> =
      p.kind === 'anthropic' ? { 'x-api-key': key ?? '', 'anthropic-version': '2023-06-01' } : p.kind === 'google' ? { 'x-goog-api-key': key ?? '' } : key ? { authorization: `Bearer ${key}` } : {};
    // OpenRouter lists models without a key, so ask about the key itself
    const url = p.kind === 'openrouter' ? `${base}/key` : `${base}/models`;
    let res: Response;
    try {
      res = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
    } catch (e) {
      return { ok: false, message: `could not reach ${new URL(url).host}: ${(e as Error).cause ?? (e as Error).message}`, models: null };
    }
    if (res.status === 401 || res.status === 403) return { ok: false, message: `${new URL(url).host} refused the key (HTTP ${res.status})`, models: null };
    if (!res.ok) return { ok: false, message: `${new URL(url).host} answered HTTP ${res.status}`, models: null };
    const body = (await res.json().catch(() => null)) as { data?: unknown[]; models?: unknown[] } | null;
    const list = body?.data ?? body?.models;
    const models = p.kind !== 'openrouter' && Array.isArray(list) ? list.length : null;
    return { ok: true, message: models !== null ? `the key works: ${models} models` : 'the key works', models };
  }
}
