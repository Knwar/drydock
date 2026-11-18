// Keys pasted into a chat (docs/deploy-plan.md 11.3 L1 §5): a message that
// looks like it holds one asks before it goes to an agent, and offers where a
// key belongs instead (Settings, or a deploy's variables).
const SHAPES: [RegExp, string][] = [
  [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/, 'an AWS access key'],
  [/\bdop_v1_[a-f0-9]{64}\b/, 'a DigitalOcean token'],
  [/\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36}\b|\bgithub_pat_[A-Za-z0-9_]{40,}/, 'a GitHub token'],
  [/\bsk-(ant-)?[A-Za-z0-9_-]{20,}/, 'an API key'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
  [/"type"\s*:\s*"service_account"[\s\S]*"private_key"/, 'a Google service account key'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, 'a Slack token'],
  [/\b0\.[0-9a-f-]{36}\.[A-Za-z0-9]+:[A-Za-z0-9+/=]{20,}/, 'a Bitwarden access token'],
  [/\bops_[A-Za-z0-9_-]{40,}/, 'a 1Password service account token'],
];

/** What kind of key a message seems to hold, or null. */
export function looksLikeKey(text: string): string | null {
  for (const [re, what] of SHAPES) if (re.test(text)) return what;
  return null;
}
