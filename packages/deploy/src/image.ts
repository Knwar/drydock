// Building a container image of a release on this machine (docs/deploy-plan.md
// 5.7): in the clean checkout of its commit, for the target's architecture,
// with buildx. A project with no Dockerfile gets one written for its kind, in
// the checkout only (never the user's folder).
const NODE = (p: any) => {
  const pm = p.packageManager ?? 'npm';
  const lock = { npm: 'package-lock.json*', pnpm: 'pnpm-lock.yaml', yarn: 'yarn.lock', bun: 'bun.lock*' }[pm as 'npm'];
  const enable = pm === 'pnpm' || pm === 'yarn' ? 'RUN corepack enable\n' : pm === 'bun' ? 'RUN npm install -g bun\n' : '';
  const major = /(\d{2})/.exec(String(p.runtime?.node ?? ''))?.[1] ?? '22';
  return `FROM node:${major}-slim
WORKDIR /app
${enable}COPY package.json ${lock} ./
RUN ${p.install ?? 'npm ci'}
COPY . .
${p.build ? `RUN ${p.build}\n` : ''}ENV NODE_ENV=production PORT=${p.port}
EXPOSE ${p.port}
CMD ["/bin/sh", "-c", ${JSON.stringify(p.start)}]
`;
};

const PYTHON = (p: any) => `FROM python:${/(\d\.\d+)/.exec(String(p.runtime?.python ?? ''))?.[1] ?? '3.12'}-slim
WORKDIR /app
COPY . .
RUN ${p.install ?? 'pip install -r requirements.txt'}${/gunicorn/.test(p.start ?? '') ? ' && pip install gunicorn' : ''}${/uvicorn/.test(p.start ?? '') ? ' && pip install uvicorn' : ''}
ENV PORT=${p.port}
EXPOSE ${p.port}
CMD ["/bin/sh", "-c", ${JSON.stringify(p.start)}]
`;

const GO = (p: any) => `FROM golang:1.23 AS build
WORKDIR /src
COPY . .
RUN CGO_ENABLED=0 go build -o /app .
FROM gcr.io/distroless/static
COPY --from=build /app /app
ENV PORT=${p.port}
EXPOSE ${p.port}
ENTRYPOINT ["/app"]
`;

/** Static files: built (when there is a build) and served by Caddy. */
const STATIC = (p: any) => {
  const out = p.output && p.output !== '.' ? p.output : '.';
  if (!p.build) return `FROM caddy:2\nCOPY ${out} /srv\nEXPOSE ${p.port}\nCMD ["caddy", "file-server", "--root", "/srv", "--listen", ":${p.port}"]\n`;
  return `FROM node:22-slim AS build
WORKDIR /app
COPY . .
RUN ${p.install ?? 'npm ci'} && ${p.build}
FROM caddy:2
COPY --from=build /app/${out} /srv
EXPOSE ${p.port}
CMD ["caddy", "file-server", "--root", "/srv", "--listen", ":${p.port}"]
`;
};

/** The Dockerfile a profile builds with, when the project has none. */
export function dockerfileFor(p: any): string | null {
  if (p.kind === 'container') return null;
  if (p.kind === 'node') return NODE(p);
  if (p.kind === 'python') return PYTHON(p);
  if (p.kind === 'go') return GO(p);
  if (p.kind === 'static') return STATIC(p);
  throw new Error(`Drydock can't build a ${p.kind} project into an image yet: add a Dockerfile`);
}

/** Build the image in `dir` (a checkout inside the workspace's folder). Returns its tag, digest and size. */
export async function buildImage(ctx: any, o: { workspace: string; dir: string; profile: any; platform: string; tag: string; line: (t: string) => void; signal?: AbortSignal }) {
  const files = (await ctx.host.files.list(o.workspace, o.dir)).entries.map((e: any) => e.name);
  let dockerfile = files.includes('Dockerfile') ? 'Dockerfile' : files.includes('Containerfile') ? 'Containerfile' : null;
  if (!dockerfile) {
    const text = dockerfileFor(o.profile)!;
    const w = await ctx.host.processes.run({ workspace: o.workspace, cwd: o.dir, command: ['/bin/sh', '-c', 'cat > Dockerfile.drydock'], stdin: text });
    if (w.code !== 0) throw new Error('could not write the Dockerfile for the build');
    dockerfile = 'Dockerfile.drydock';
    o.line(`no Dockerfile: built with one for ${o.profile.framework ?? o.profile.kind} (Dockerfile.drydock, in the checkout only)`);
  }
  // .env files never go into an image, even when git ignores them (a clean checkout has none, but be sure)
  const ignore = await ctx.host.processes.run({ workspace: o.workspace, cwd: o.dir, command: ['/bin/sh', '-c', 'touch .dockerignore && grep -qx ".env\\*" .dockerignore || printf "\\n.env*\\n!.env.example\\n.git\\n.drydock\\n" >> .dockerignore'] });
  if (ignore.code !== 0) throw new Error('could not write .dockerignore for the build');
  o.line(`docker buildx build --platform ${o.platform} -t ${o.tag}`);
  const r = await ctx.host.processes.run({ workspace: o.workspace, cwd: o.dir, command: ['docker', 'buildx', 'build', '--platform', o.platform, '--load', '-f', dockerfile, '-t', o.tag, '.'] }, (l: any) => o.line(l.text));
  if (r.code !== 0) throw new Error(`the image did not build: ${r.lines.slice(-3).map((l: any) => l.text).join(' ')}`);
  const inspect = await ctx.host.processes.run({ workspace: o.workspace, cwd: o.dir, command: ['docker', 'image', 'inspect', '--format', '{{.Id}} {{.Size}}', o.tag] });
  const [digest, size] = (inspect.lines.find((l: any) => l.stream === 'stdout')?.text ?? '').split(' ');
  o.line(`image ${digest?.slice(0, 19)}… (${Math.round(Number(size) / 1e6)} MB)`);
  return { image: o.tag, digest: digest ?? null, size: Number(size) || null };
}
