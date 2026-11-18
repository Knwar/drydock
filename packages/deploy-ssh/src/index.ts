// SSH servers, a provider of deploy's (docs/deploy-plan.md 5.3). Commands on
// the server go through Drydock's ssh: the host key pinned (never accepted on
// its own), the key the user's ssh-agent or a write-only secret. The release
// is a container image built here, sent over, and run as
// drydock-<environment>-<release>; its variables go over ssh's stdin into an
// env file only the deploy user reads. With Caddy on the server, the new
// container answers before Caddy switches to it; without, the old one stops
// first (a brief gap), and Drydock's health check decides either way.

const fail = (m: string): never => {
  throw new Error(m);
};
const short = (s: string) => String(s ?? '').slice(0, 7);
/** a word safe in a shell script and a container name */
const safe = (s: string) => String(s).replace(/[^A-Za-z0-9_.-]/g, '-');
const q = (s: string) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** Where ssh goes, from a connection: its host key must be pinned. */
function remote(c: any) {
  const v = c?.values ?? {};
  if (!v.host || !v.user) fail('the connection needs a host and a user');
  if (!v.knownHost) fail(`accept ${v.host}'s host key first (Settings › Deployment providers)`);
  return { host: String(v.host), port: Number(v.port || 22), user: String(v.user), knownHost: String(v.knownHost), ...(c.heldBy !== 'agent' && c.secrets?.key ? { key: c.secrets.key } : {}) };
}

/** A shell script on the server; its output lines, or a failure saying what it said. */
async function onServer(ctx: any, c: any, script: string, opts: { workspace?: string; redact?: string[] } = {}) {
  const r = await ctx.host.processes.run({ ...(opts.workspace ? { workspace: opts.workspace } : {}), command: ['sh', '-s'], stdin: script, remote: remote(c), ...(opts.redact?.length ? { redact: opts.redact } : {}) });
  const out = r.lines.filter((l: any) => l.stream === 'stdout').map((l: any) => l.text);
  const err = r.lines.filter((l: any) => l.stream === 'stderr').map((l: any) => l.text);
  if (r.code !== 0) explain(c, err.join('\n'), r.code);
  return { out, err, lines: r.lines };
}

/** Why ssh failed, in words: a host key that isn't the pinned one stops everything. */
function explain(c: any, said: string, code: number | null): never {
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed/i.test(said)) fail(`${c.values.host}'s host key is not the one pinned: deploys stop until you check why. If the server was rebuilt, remove the connection and attach it again.`);
  if (/Permission denied/i.test(said)) fail(`${c.values.user}@${c.values.host} refused the key${c.heldBy === 'agent' ? ': is it in your ssh-agent?' : ''}`);
  return fail(said.split('\n').filter(Boolean).slice(-3).join(' ') || `the server said nothing and stopped (${code})`);
}

const dir = (env: any) => `$HOME/.drydock-deploy/${safe(env.id)}`;
const archOf = (c: any) => (/aarch64|arm64/.test(String(c?.lastCheck?.details?.arch ?? '')) ? 'linux/arm64' : 'linux/amd64');

/** Run on the server to install Docker and Caddy (Debian, Ubuntu), shown to the user to read and run themselves. */
const SETUP = `# On the server, as a user with sudo (Debian or Ubuntu):
curl -fsSL https://get.docker.com | sudo sh
sudo apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt-get update && sudo apt-get install -y caddy
# a user for Drydock that may run Docker, and nothing else
sudo adduser --disabled-password --gecos "" deploy
sudo usermod -aG docker deploy
# Caddy routes Drydock's sites: the deploy user writes them, Caddy reads them
sudo mkdir -p /home/deploy/.drydock-deploy && sudo chown deploy /home/deploy/.drydock-deploy
echo 'import /home/deploy/.drydock-deploy/*/site.caddy' | sudo tee -a /etc/caddy/Caddyfile
echo 'deploy ALL=(root) NOPASSWD: /usr/bin/systemctl reload caddy' | sudo tee /etc/sudoers.d/drydock-caddy`;

export default {
  tools: {
    'deploy-ssh.describe': async () => ({
      label: 'SSH servers',
      connection: true,
      remote: true,
      summary: 'Any Linux server you can reach: your app runs in Docker there, behind Caddy for HTTPS when a domain is set.',
      labelHint: 'deploy@203.0.113.7',
      connectLabel: 'Connect and check',
      heldBy: [
        { value: 'agent', label: 'Your ssh-agent', note: 'Nothing is stored: the key stays in your ssh-agent, or 1Password’s or Bitwarden’s, which ask with Touch ID.' },
        { value: 'reference', label: 'From your password manager', note: 'A reference to the private key: read when a deploy uses it.' },
        { value: 'stored', label: 'A private key, stored here', note: 'Encrypted on this machine, never shown again.' },
      ],
      fields: [
        { name: 'host', label: 'Host', placeholder: '203.0.113.7 or server.example.com' },
        { name: 'port', label: 'Port', default: '22' },
        { name: 'user', label: 'User', default: 'deploy', hint: 'A user in the docker group, not root.' },
        { name: 'key', label: 'Private key', secret: true, multiline: true, when: ['stored', 'reference'] },
      ],
      permissions: { title: 'On the server', note: 'a user that may run Docker, and Caddy for HTTPS. Read it, then run it there yourself:', text: SETUP },
    }),

    'deploy-ssh.check': async (a: any, ctx: any) => {
      const c = a.connection;
      const v = c?.values ?? {};
      if (!v.host) return { ok: false, problems: ['the connection needs a host'] };
      // the first time: the server's host key, to pin once the user has looked at it
      if (!v.knownHost) {
        const scan = await ctx.host.processes.run({ command: ['ssh-keyscan', '-p', String(v.port || 22), '-t', 'ed25519,ecdsa,rsa', String(v.host)] });
        const keys = scan.lines.filter((l: any) => l.stream === 'stdout' && !l.text.startsWith('#')).map((l: any) => l.text.trim()).filter(Boolean);
        if (!keys.length) return { ok: false, problems: [`${v.host} did not answer on port ${v.port || 22}`] };
        const fp = await ctx.host.processes.run({ command: ['ssh-keygen', '-lf', '-'], stdin: `${keys[0]}\n` });
        const fingerprint = fp.lines.find((l: any) => l.stream === 'stdout')?.text ?? '';
        return { ok: false, problems: [`accept ${v.host}'s host key (${fingerprint.split(' ')[1] ?? 'unknown'})`], details: { hostKey: { line: keys[0], fingerprint } } };
      }
      try {
        const { out } = await onServer(ctx, c, `echo "arch=$(uname -m)"
echo "os=$( (. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME") || uname -s)"
echo "docker=$(docker version --format '{{.Server.Version}}' 2>/dev/null || echo none)"
echo "caddy=$(command -v caddy >/dev/null 2>&1 && echo yes || echo no)"
echo "free=$(df -Pk "$HOME" | awk 'NR==2{print $4}')"
`);
        const d = Object.fromEntries(out.map((l: string) => l.split('=')).filter((x: string[]) => x.length >= 2).map(([k, ...r]: string[]) => [k, r.join('=')]));
        const problems: string[] = [];
        if (d.docker === 'none' || !d.docker) problems.push(`Docker isn't installed or ${v.user} may not run it: run the setup`);
        const freeGb = Number(d.free) / 1024 / 1024;
        if (freeGb < 2) problems.push(`only ${freeGb.toFixed(1)} GB free`);
        return { ok: problems.length === 0, account: `${v.user}@${v.host}`, allows: ['run containers'], problems, details: { arch: d.arch, os: d.os, docker: d.docker, caddy: d.caddy === 'yes', freeGb: Math.round(freeGb * 10) / 10, ...(problems.length ? { setup: SETUP } : {}) } };
      } catch (e) {
        return { ok: false, account: `${v.user}@${v.host}`, problems: [(e as Error).message] };
      }
    },

    'deploy-ssh.plan': async (a: any) => {
      const c = a.connection;
      const caddy = Boolean(c?.lastCheck?.details?.caddy);
      const platform = archOf(c);
      const port = Number(a.environment.settings?.port ?? 8080);
      return {
        build: 'image',
        push: true,
        platform,
        image: `drydock/${safe(a.workspace)}-${safe(a.environment.key)}`.toLowerCase(),
        steps: [`build the image here, for ${platform}`, `send it to ${c?.values?.host} (docker save, docker load)`, `run it as a container, its variables in an env file only ${c?.values?.user} reads`, caddy ? `Caddy routes ${a.environment.domain ?? `port ${port}`} to it once it answers: no gap` : `published on port ${port}: the old one stops first, a brief gap (install Caddy for none)`],
        create: a.environment.url ? [] : [`~/.drydock-deploy/${safe(a.environment.id)} on the server`],
        cost: 'your server: nothing more',
      };
    },

    'deploy-ssh.push': async (a: any, ctx: any) => {
      const image = a.release.image ?? fail('the release has no image');
      const tar = `.drydock/deploy/builds/${safe(a.release.id)}.tar`;
      const save = await ctx.host.processes.run({ workspace: a.workspace, command: ['docker', 'save', '-o', tar, image] });
      if (save.code !== 0) fail(`docker save failed: ${save.lines.slice(-2).map((l: any) => l.text).join(' ')}`);
      const load = await ctx.host.processes.run({ workspace: a.workspace, command: ['docker', 'load'], stdinFile: tar, remote: remote(a.connection) });
      await ctx.host.processes.run({ workspace: a.workspace, command: ['rm', '-f', tar] });
      if (load.code !== 0) explain(a.connection, load.lines.map((l: any) => l.text).join('\n'), load.code);
      return { ref: image, log: load.lines.map((l: any) => l.text).slice(-3) };
    },

    'deploy-ssh.release': async (a: any, ctx: any) => {
      const env = a.environment;
      const c = a.connection;
      const image = a.release.image ?? fail('the release has no image');
      const cport = Number(a.profile?.port ?? 3000);
      const pub = Number(env.settings?.port ?? 8080);
      const health = env.health || a.profile?.health || '/';
      const name = `drydock-${safe(env.id)}-${short(a.release.commit)}-${Date.now().toString(36)}`.toLowerCase();
      const vars = Object.entries<string>(a.variables ?? {})
        .map(([k, v]) => `${k}=${v}`)
        .join('\n');
      const site = env.domain ? String(env.domain) : `:${pub}`;
      const script = `set -e
D="${dir(env)}"
mkdir -p "$D"; chmod 700 "$D"; umask 077
cat > "$D/env.new" <<'DRYDOCK_ENV_EOF'
PORT=${cport}
${vars}
DRYDOCK_ENV_EOF
mv "$D/env.new" "$D/env"
OLD=$(docker ps -aq --filter label=drydock.env=${q(env.id)})
if command -v caddy >/dev/null 2>&1 && [ -d /etc/caddy ]; then
  # no gap: the new one answers on a port of its own, then Caddy switches to it
  P=$(awk 'BEGIN{srand(); print 20000 + int(rand()*10000)}')
  docker run -d --name ${q(name)} --restart unless-stopped --label drydock.env=${q(env.id)} --label drydock.release=${q(a.release.id)} --env-file "$D/env" -p 127.0.0.1:$P:${cport} ${q(image)} >/dev/null
  ok=0; for i in $(seq 1 60); do if curl -fsS -o /dev/null "http://127.0.0.1:$P${health}"; then ok=1; break; fi; sleep 2; done
  if [ "$ok" != 1 ]; then docker logs --tail 20 ${q(name)} >&2 || true; docker rm -f ${q(name)} >/dev/null; echo "the new release did not answer on ${health}" >&2; exit 3; fi
  printf '%s {\\n  reverse_proxy 127.0.0.1:%s\\n}\\n' ${q(site)} "$P" > "$D/site.caddy"
  sudo -n systemctl reload caddy 2>/dev/null || caddy reload --config /etc/caddy/Caddyfile 2>/dev/null || true
  for o in $OLD; do docker rm -f "$o" >/dev/null; done
  echo "routed=caddy"
else
  for o in $OLD; do docker rm -f "$o" >/dev/null; done
  docker run -d --name ${q(name)} --restart unless-stopped --label drydock.env=${q(env.id)} --label drydock.release=${q(a.release.id)} --env-file "$D/env" -p ${pub}:${cport} ${q(image)} >/dev/null
  echo "routed=port"
fi
echo "container=${name}"
`;
      const { out } = await onServer(ctx, c, script, { workspace: a.workspace });
      const routed = out.find((l: string) => l.startsWith('routed='))?.slice(7);
      const url = env.domain ? `https://${env.domain}/` : `http://${c.values.host}:${pub}/`;
      return { url, providerId: name, log: [`${name} runs ${short(a.release.commit)}`, routed === 'caddy' ? `Caddy routes ${site} to it` : `published on port ${pub}`] };
    },

    'deploy-ssh.status': async (a: any, ctx: any) => {
      try {
        const { out } = await onServer(ctx, a.connection, `docker ps -a --filter label=drydock.env=${q(a.environment.id)} --format '{{.Names}}|{{.State}}|{{.Label "drydock.release"}}'`);
        const rows = out.map((l: string) => l.split('|'));
        if (!rows.length) return { state: 'missing' };
        const running = rows.find((r: string[]) => r[1] === 'running');
        return running ? { state: 'running', release: running[2], container: running[0] } : { state: 'stopped', release: rows[0][2], container: rows[0][0] };
      } catch (e) {
        return { state: 'unknown', problem: (e as Error).message };
      }
    },

    'deploy-ssh.logs': async (a: any, ctx: any) => {
      const { out, err } = await onServer(ctx, a.connection, `C=$(docker ps -q --filter label=drydock.env=${q(a.environment.id)} | head -1); [ -n "$C" ] && docker logs --tail 500 --timestamps "$C" 2>&1 || true`, { redact: a.redact });
      const all = [...out, ...err].map((text: string, n: number) => {
        const m = /^(\d{4}-\d\d-\d\dT[\d:.]+Z?) (.*)$/.exec(text);
        return { n, at: m ? m[1] : new Date().toISOString(), stream: 'stdout', text: m ? m[2] : text };
      });
      const from = Number(a.from ?? 0);
      return { lines: all.filter((l: any) => l.n >= from), next: all.length };
    },

    'deploy-ssh.control': async (a: any, ctx: any) => {
      const action = String(a.action);
      if (!['restart', 'stop', 'start'].includes(action)) fail('action is restart, stop or start');
      await onServer(ctx, a.connection, `for c in $(docker ps -aq --filter label=drydock.env=${q(a.environment.id)}); do docker ${action} "$c" >/dev/null; done`);
      return { ok: true };
    },

    'deploy-ssh.destroy': async (a: any, ctx: any) => {
      await onServer(ctx, a.connection, `for c in $(docker ps -aq --filter label=drydock.env=${q(a.environment.id)}); do docker rm -f "$c" >/dev/null; done
rm -rf "${dir(a.environment)}"
sudo -n systemctl reload caddy 2>/dev/null || true`);
      return { removed: ['its containers', 'its env file', 'its route'] };
    },
  },
};
