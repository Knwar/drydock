// Detection: is a workspace's project deployable, and how does it build and
// run (its run profile). Read-only, from the project's own files, in the order
// of docs/deploy-plan.md 4.1: the first that answers decides the kind, the
// rest add to it. Every line says where it came from, so the user can check it.
import { parse } from './yaml.js';

export type Kind = 'container' | 'compose' | 'node' | 'python' | 'go' | 'rust' | 'ruby' | 'static' | 'none';

export interface Variable {
  name: string;
  required: boolean;
  /** where it was found: ".env.example", "seen in code: src/db.ts" */
  seen: string;
}

export interface Profile {
  kind: Kind;
  deployable: boolean;
  /** why it is not deployable here */
  reason?: string;
  framework?: string;
  packageManager?: 'npm' | 'pnpm' | 'yarn' | 'bun';
  /** shell lines, run in the project's folder; $PORT is the port */
  install?: string;
  build?: string;
  start?: string;
  /** what Local runs (a dev server with hot reload), when it differs from start */
  dev?: string;
  port: number;
  health: string;
  /** static sites: the folder that is served after the build */
  output?: string;
  /** compose: the app's service */
  app?: string;
  services: { name: string; image: string }[];
  variables: Variable[];
  runtime: { node?: string; python?: string };
  /** where each field came from */
  sources: Record<string, string>;
}

/** What detection reads: files by path from the project's top, and names found in code. */
export interface Reader {
  /** the names in a folder ('' is the top), or [] when it isn't one */
  list(path: string): Promise<string[]>;
  /** a file's text, or null */
  read(path: string): Promise<string | null>;
  /** environment variable names read in code, each with one file it is in */
  envInCode(): Promise<{ name: string; file: string }[]>;
}

const SERVICE_IMAGES = ['postgres', 'mysql', 'mariadb', 'redis', 'mongo', 'rabbitmq', 'memcached', 'elasticsearch', 'minio'];
const HEALTH_PATHS = ['/api/health', '/healthz', '/health'];

const lineOf = (text: string, re: RegExp) => {
  const i = text.split('\n').findIndex((l) => re.test(l));
  return i < 0 ? null : i + 1;
};

const empty = (kind: Kind): Profile => ({ kind, deployable: true, port: 3000, health: '/', services: [], variables: [], runtime: {}, sources: {} });

/** The run profile a project's files suggest: a draft the user confirms. */
export async function detect(r: Reader): Promise<Profile> {
  const top = new Set(await r.list(''));
  const has = (f: string) => top.has(f);

  // 1. the user's own profile
  if (has('drydock.deploy.yaml')) {
    const own = parse((await r.read('drydock.deploy.yaml')) ?? '') ?? {};
    const p: Profile = { ...empty(own.kind ?? 'node'), ...own, services: own.services ?? [], variables: own.variables ?? [], runtime: own.runtime ?? {}, sources: {} };
    for (const k of Object.keys(own)) p.sources[k] = 'drydock.deploy.yaml';
    p.deployable = p.kind !== 'none';
    return p;
  }

  // 8 first, as it overrides what else is there: a mobile app isn't a server
  if (has('pubspec.yaml')) {
    if (has('web')) {
      const p = empty('static');
      Object.assign(p, { framework: 'flutter', build: 'flutter build web', output: 'build/web', port: 8080 });
      p.sources = { kind: 'pubspec.yaml and web/', build: 'Flutter web', output: 'Flutter web' };
      return finish(p, r);
    }
    return notDeployable('a Flutter app with no web/ folder: a mobile app. Releasing it to the app stores is a later module.', 'pubspec.yaml');
  }
  if ([...top].some((f) => f.endsWith('.xcodeproj') || f.endsWith('.xcworkspace'))) return notDeployable('an Xcode project: a mobile or desktop app. Releasing it to the stores is a later module.', 'an .xcodeproj');
  if (has('settings.gradle') || has('settings.gradle.kts')) {
    const gradle = (await r.read('settings.gradle')) ?? (await r.read('settings.gradle.kts')) ?? '';
    if (gradle.includes(':app') || (await r.list('app')).includes('src')) return notDeployable('an Android project: a mobile app. Releasing it to the stores is a later module.', 'settings.gradle');
  }

  let p: Profile | null = null;

  // 2. a container image
  const dockerfile = has('Dockerfile') ? 'Dockerfile' : has('Containerfile') ? 'Containerfile' : null;
  if (dockerfile) {
    const text = (await r.read(dockerfile)) ?? '';
    p = empty('container');
    p.sources.kind = dockerfile;
    const expose = /^\s*EXPOSE\s+(\d+)/im.exec(text);
    if (expose) {
      p.port = Number(expose[1]);
      p.sources.port = `${dockerfile} line ${lineOf(text, /^\s*EXPOSE\s/i)}`;
    } else p.sources.port = 'default (no EXPOSE in the Dockerfile)';
    p.start = '(the image’s own command)';
    p.sources.start = dockerfile;
  }

  // 3. compose
  const composeFile = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml'].find(has);
  if (composeFile) {
    const doc = parse((await r.read(composeFile)) ?? '') ?? {};
    const services = Object.entries<any>(doc.services ?? {});
    const app = services.find(([, s]) => s?.build && s?.ports) ?? services.find(([, s]) => s?.build) ?? null;
    const others = services.filter(([n]) => n !== app?.[0]);
    if (!p) {
      p = empty('compose');
      p.sources.kind = composeFile;
    }
    if (app) {
      p.app = app[0];
      p.sources.app = `${composeFile}: the service with build${app[1].ports ? ' and ports' : ''}`;
      const port = String(app[1].ports?.[0] ?? '').split(':').pop()?.split('/')[0];
      if (port && /^\d+$/.test(port) && p.kind === 'compose') {
        p.port = Number(port);
        p.sources.port = `${composeFile}: ${app[0]}'s ports`;
      }
    }
    for (const [name, s] of others) {
      const image = String(s?.image ?? '');
      const known = SERVICE_IMAGES.find((x) => image.split(':')[0].split('/').pop() === x);
      if (known) p.services.push({ name, image });
    }
    if (p.services.length) p.sources.services = composeFile;
  }

  // 4. node
  if (has('package.json')) {
    const pkg = JSON.parse((await r.read('package.json')) ?? '{}');
    const node = nodeProfile(pkg, top);
    if (!p) p = node;
    else {
      // a Dockerfile or compose decides how it runs; package.json still says how it builds, for Local
      p.framework = node.framework;
      p.packageManager = node.packageManager;
      p.dev = node.dev;
      p.sources.dev = node.sources.dev;
    }
    const nvm = has('.nvmrc') ? ((await r.read('.nvmrc')) ?? '').trim() : '';
    if (pkg.engines?.node) {
      p.runtime.node = String(pkg.engines.node);
      p.sources.runtime = 'package.json engines';
    } else if (nvm) {
      p.runtime.node = nvm;
      p.sources.runtime = '.nvmrc';
    }
  }

  // 5. python
  if (!p && (has('pyproject.toml') || has('requirements.txt') || has('manage.py'))) p = await pythonProfile(r, top);

  // 6. go, rust, ruby
  if (!p && has('go.mod')) {
    p = empty('go');
    Object.assign(p, { build: 'go build -o app .', start: './app', port: 8080 });
    p.sources = { kind: 'go.mod', build: 'go.mod', start: 'go.mod', port: 'default for go (it reads PORT)' };
  }
  if (!p && has('Cargo.toml')) {
    const cargo = (await r.read('Cargo.toml')) ?? '';
    const name = /^\s*name\s*=\s*"([^"]+)"/m.exec(cargo)?.[1] ?? 'app';
    p = empty('rust');
    Object.assign(p, { build: 'cargo build --release', start: `./target/release/${name}`, port: 8080 });
    p.sources = { kind: 'Cargo.toml', build: 'Cargo.toml', start: `Cargo.toml line ${lineOf(cargo, /^\s*name\s*=/)}`, port: 'default (it reads PORT)' };
  }
  if (!p && has('Gemfile') && /\brails\b/.test((await r.read('Gemfile')) ?? '')) {
    p = empty('ruby');
    Object.assign(p, { framework: 'rails', install: 'bundle install', build: 'bundle exec rails assets:precompile', start: 'bundle exec rails server -b 0.0.0.0 -p $PORT', port: 3000 });
    p.sources = { kind: 'Gemfile (rails)', start: 'rails' };
  }

  // 7. only static files
  if (!p) {
    for (const d of ['.', 'public', 'dist', 'build']) {
      if ((d === '.' ? [...top] : await r.list(d)).includes('index.html')) {
        p = empty('static');
        Object.assign(p, { output: d, port: 8080 });
        p.sources = { kind: `${d === '.' ? '' : `${d}/`}index.html`, output: `${d === '.' ? 'the top folder' : `${d}/`}` };
        break;
      }
    }
  }

  if (!p) return notDeployable('nothing here says how it runs: no Dockerfile, compose file, package.json, Python, Go, Rust or Ruby project, or index.html.', 'the folder');
  return finish(p, r);
}

function notDeployable(reason: string, from: string): Profile {
  return { ...empty('none'), deployable: false, reason, sources: { kind: from } };
}

function nodeProfile(pkg: any, top: Set<string>): Profile {
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const scripts: Record<string, string> = pkg.scripts ?? {};
  const pm: Profile['packageManager'] = top.has('pnpm-lock.yaml') ? 'pnpm' : top.has('yarn.lock') ? 'yarn' : top.has('bun.lockb') || top.has('bun.lock') ? 'bun' : 'npm';
  const run = (s: string) => (pm === 'npm' ? `npm run ${s}` : `${pm} run ${s}`);
  const install = { npm: top.has('package-lock.json') ? 'npm ci' : 'npm install', pnpm: 'pnpm install --frozen-lockfile', yarn: 'yarn install --frozen-lockfile', bun: 'bun install' }[pm];
  const p = empty('node');
  p.packageManager = pm;
  p.install = install;
  p.sources.packageManager = pm === 'npm' ? (top.has('package-lock.json') ? 'package-lock.json' : 'no lock file: npm') : `${pm}'s lock file`;
  const set = (field: 'build' | 'start' | 'dev', value: string, from: string) => {
    p[field] = value;
    p.sources[field] = from;
  };
  const frameworks: [string, string][] = [
    ['next', 'Next.js'],
    ['@remix-run/node', 'Remix'],
    ['nuxt', 'Nuxt'],
    ['@sveltejs/kit', 'SvelteKit'],
    ['@nestjs/core', 'Nest'],
    ['fastify', 'Fastify'],
    ['express', 'Express'],
    ['vite', 'Vite'],
  ];
  const fw = frameworks.find(([d]) => deps[d]);
  p.framework = fw?.[1];
  if (fw) p.sources.framework = `package.json: ${fw[0]}`;
  if (scripts.build) set('build', run('build'), 'package.json scripts.build');
  if (fw?.[0] === 'next') {
    set('start', `${pm === 'npm' ? 'npx' : pm} next start -p $PORT`, 'Next.js');
    set('dev', `${pm === 'npm' ? 'npx' : pm} next dev -p $PORT`, 'Next.js');
    p.port = 3000;
  } else if (fw?.[0] === 'nuxt') {
    set('start', 'node .output/server/index.mjs', 'Nuxt');
    set('dev', `${pm === 'npm' ? 'npx' : pm} nuxt dev --port $PORT`, 'Nuxt');
  } else if (fw?.[0] === '@sveltejs/kit') {
    set('start', 'node build', 'SvelteKit (adapter-node)');
    set('dev', `${pm === 'npm' ? 'npx' : pm} vite dev --port $PORT --strictPort`, 'SvelteKit');
    p.port = 3000;
  } else if (fw?.[0] === 'vite' && !scripts.start) {
    // a Vite app without a server of its own: built, then served as static files
    p.kind = 'static';
    p.output = 'dist';
    p.sources.output = 'Vite builds into dist/';
    set('dev', `${pm === 'npm' ? 'npx' : pm} vite --port $PORT --strictPort --host 127.0.0.1`, 'Vite');
    p.port = 8080;
  } else {
    if (scripts.start) set('start', run('start'), 'package.json scripts.start');
    else if (pkg.main) set('start', `node ${pkg.main}`, 'package.json main');
    if (scripts.dev) set('dev', run('dev'), 'package.json scripts.dev');
  }
  if (fw?.[0] === '@remix-run/node' && scripts.dev) set('dev', run('dev'), 'package.json scripts.dev');
  if (!p.start && p.kind === 'node') {
    p.deployable = false;
    p.reason = 'package.json has no start script or main, so nothing says how it runs as a server.';
  }
  p.sources.port ??= p.kind === 'static' ? 'static files' : 'default for node (it reads PORT)';
  return p;
}

async function pythonProfile(r: Reader, top: Set<string>): Promise<Profile> {
  const text = [(await r.read('pyproject.toml')) ?? '', (await r.read('requirements.txt')) ?? ''].join('\n').toLowerCase();
  const p = empty('python');
  p.port = 8000;
  p.install = top.has('requirements.txt') ? 'pip install -r requirements.txt' : 'pip install .';
  p.sources = { kind: top.has('pyproject.toml') ? 'pyproject.toml' : 'requirements.txt', install: p.sources.kind ?? 'python', port: 'default for python' };
  if (top.has('manage.py') || /\bdjango\b/.test(text)) {
    p.framework = 'Django';
    let project = 'app';
    for (const name of top) if ((await r.list(name)).includes('wsgi.py')) project = name;
    p.start = `gunicorn ${project}.wsgi --bind 0.0.0.0:$PORT`;
    p.dev = 'python manage.py runserver 127.0.0.1:$PORT';
    p.sources.start = `Django (${project}/wsgi.py)`;
  } else {
    const fw = /\bfastapi\b/.test(text) ? 'FastAPI' : /\bflask\b/.test(text) ? 'Flask' : null;
    // the app module: main.py or app.py, at the top or in app/
    const module = top.has('main.py') ? 'main' : top.has('app.py') ? 'app' : (await r.list('app')).includes('main.py') ? 'app.main' : 'main';
    p.framework = fw ?? undefined;
    if (fw === 'FastAPI') {
      p.start = `uvicorn ${module}:app --host 0.0.0.0 --port $PORT`;
      p.dev = `uvicorn ${module}:app --reload --host 127.0.0.1 --port $PORT`;
    } else {
      p.start = `gunicorn ${module}:app --bind 0.0.0.0:$PORT`;
      if (fw === 'Flask') p.dev = `flask --app ${module} run --port $PORT --debug`;
    }
    p.sources.start = `${fw ?? 'python'} (${module.replace('.', '/')}.py)`;
  }
  const version = ((await r.read('.python-version')) ?? '').trim();
  if (version) {
    p.runtime.python = version;
    p.sources.runtime = '.python-version';
  }
  return p;
}

/** What every kind adds: variables, the health path. */
async function finish(p: Profile, r: Reader): Promise<Profile> {
  const top = new Set(await r.list(''));
  const seen = new Map<string, Variable>();
  for (const f of ['.env.example', '.env.sample', '.env.template']) {
    if (!top.has(f)) continue;
    for (const line of ((await r.read(f)) ?? '').split('\n')) {
      const m = /^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=/.exec(line);
      if (m && !seen.has(m[1])) seen.set(m[1], { name: m[1], required: true, seen: f });
    }
  }
  for (const { name, file } of await r.envInCode()) {
    if (['PORT', 'NODE_ENV', 'HOME', 'PATH', 'PWD', 'CI'].includes(name)) continue;
    if (!seen.has(name)) seen.set(name, { name, required: false, seen: `seen in code: ${file}` });
  }
  p.variables = [...seen.values()];
  if (p.variables.length) p.sources.variables = 'env example files and the code';

  // a health route, if the code has one
  if (p.kind !== 'static') {
    for (const path of HEALTH_PATHS) {
      const candidates = [`app${path}/route.ts`, `app${path}/route.js`, `src/app${path}/route.ts`, `pages${path}.ts`, `pages${path}.js`, `src/pages${path}.ts`];
      for (const c of candidates) {
        if ((await r.read(c)) !== null) {
          p.health = path;
          p.sources.health = c;
          return p;
        }
      }
    }
    p.sources.health = 'no health route found: the home page';
  }
  return p;
}
