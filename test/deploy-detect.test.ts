// Deploy's detection (docs/deploy-plan.md 4.1): a fixture folder per kind of
// project, and the run profile each should give, with where each line came from.
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { detect, type Reader } from '../packages/deploy/src/detect.js';
import { parse, stringify } from '../packages/deploy/src/yaml.js';

/** A folder in memory: paths to contents ('' marks an empty folder), and names "found in code". */
function folder(files: Record<string, string>, inCode: { name: string; file: string }[] = []): Reader {
  return {
    list: async (path) => {
      const prefix = path ? `${path}/` : '';
      const names = new Set<string>();
      for (const f of Object.keys(files)) if (f.startsWith(prefix)) names.add(f.slice(prefix.length).split('/')[0]);
      return [...names].filter(Boolean);
    },
    read: async (path) => (path in files && !files[path].endsWith('/') ? files[path] : null),
    envInCode: async () => inCode,
  };
}

describe('deploy: detecting how a project runs', () => {
  it('a Dockerfile: a container, its port from EXPOSE', async () => {
    const p = await detect(folder({ Dockerfile: 'FROM node:20\nWORKDIR /app\nEXPOSE 8080\nCMD ["node", "server.js"]' }));
    assert.equal(p.kind, 'container');
    assert.equal(p.port, 8080);
    assert.equal(p.sources.port, 'Dockerfile line 3');
    assert.ok(p.deployable);
  });

  it('compose: the app is the service with build and ports, postgres and redis are services', async () => {
    const p = await detect(folder({ 'compose.yaml': 'services:\n  web:\n    build: .\n    ports: ["4000:4000"]\n  db:\n    image: postgres:16\n  cache:\n    image: redis:7\n' }));
    assert.equal(p.kind, 'compose');
    assert.equal(p.app, 'web');
    assert.equal(p.port, 4000);
    assert.deepEqual(p.services, [{ name: 'db', image: 'postgres:16' }, { name: 'cache', image: 'redis:7' }]);
  });

  it('Next.js: build and start from the framework, variables from .env.example and the code, the health route', async () => {
    const p = await detect(
      folder(
        {
          'package.json': JSON.stringify({ scripts: { build: 'next build', start: 'next start', dev: 'next dev' }, dependencies: { next: '15.0.0', react: '19.0.0' }, engines: { node: '>=20' } }),
          'package-lock.json': '{}',
          '.env.example': 'DATABASE_URL=postgres://localhost/app\n# a comment\nSESSION_SECRET=\n',
          'app/api/health/route.ts': 'export const GET = () => new Response("ok")',
        },
        [{ name: 'MAPS_API_KEY', file: 'app/map/page.tsx' }, { name: 'NODE_ENV', file: 'next.config.js' }],
      ),
    );
    assert.equal(p.kind, 'node');
    assert.equal(p.framework, 'Next.js');
    assert.equal(p.packageManager, 'npm');
    assert.equal(p.install, 'npm ci');
    assert.equal(p.build, 'npm run build');
    assert.equal(p.start, 'npx next start -p $PORT');
    assert.equal(p.dev, 'npx next dev -p $PORT');
    assert.equal(p.port, 3000);
    assert.equal(p.health, '/api/health');
    assert.equal(p.sources.health, 'app/api/health/route.ts');
    assert.equal(p.runtime.node, '>=20');
    assert.deepEqual(p.variables, [
      { name: 'DATABASE_URL', required: true, seen: '.env.example' },
      { name: 'SESSION_SECRET', required: true, seen: '.env.example' },
      { name: 'MAPS_API_KEY', required: false, seen: 'seen in code: app/map/page.tsx' },
    ]);
  });

  it('a Vite app with no server: a static site built into dist/, served by Drydock; Vite for Local', async () => {
    const p = await detect(folder({ 'package.json': JSON.stringify({ scripts: { build: 'vite build', dev: 'vite' }, devDependencies: { vite: '6.0.0' } }), 'pnpm-lock.yaml': '' }));
    assert.equal(p.kind, 'static');
    assert.equal(p.output, 'dist');
    assert.equal(p.build, 'pnpm run build');
    assert.equal(p.dev, 'pnpm vite --port $PORT --strictPort --host 127.0.0.1');
    assert.equal(p.packageManager, 'pnpm');
  });

  it('a node project with no start script is not deployable, and says why', async () => {
    const p = await detect(folder({ 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }) }));
    assert.equal(p.deployable, false);
    assert.match(p.reason!, /no start script/);
  });

  it('FastAPI: uvicorn on the app module, port 8000', async () => {
    const p = await detect(folder({ 'requirements.txt': 'fastapi==0.110\nuvicorn\n', 'main.py': 'from fastapi import FastAPI\napp = FastAPI()' }));
    assert.equal(p.kind, 'python');
    assert.equal(p.framework, 'FastAPI');
    assert.equal(p.start, 'uvicorn main:app --host 0.0.0.0 --port $PORT');
    assert.equal(p.port, 8000);
  });

  it('Django: gunicorn on the project’s wsgi', async () => {
    const p = await detect(folder({ 'manage.py': '', 'requirements.txt': 'django\n', 'shop/wsgi.py': '', 'shop/settings.py': '' }));
    assert.equal(p.framework, 'Django');
    assert.equal(p.start, 'gunicorn shop.wsgi --bind 0.0.0.0:$PORT');
  });

  it('Go: built and run, reading PORT', async () => {
    const p = await detect(folder({ 'go.mod': 'module example.com/app\n', 'main.go': 'package main' }));
    assert.equal(p.kind, 'go');
    assert.equal(p.build, 'go build -o app .');
  });

  it('only an index.html: a static site', async () => {
    const p = await detect(folder({ 'public/index.html': '<h1>hi</h1>', 'public/style.css': '' }));
    assert.equal(p.kind, 'static');
    assert.equal(p.output, 'public');
  });

  it('a Flutter app without web/ is a mobile app, not deployable here; with web/ it is a static site', async () => {
    const mobile = await detect(folder({ 'pubspec.yaml': 'name: pikachat\n', 'lib/main.dart': '', 'ios/Runner.xcodeproj/x': '', 'android/app/build.gradle': '' }));
    assert.equal(mobile.deployable, false);
    assert.match(mobile.reason!, /a mobile app/);
    const web = await detect(folder({ 'pubspec.yaml': 'name: site\n', 'lib/main.dart': '', 'web/index.html': '' }));
    assert.equal(web.kind, 'static');
    assert.equal(web.build, 'flutter build web');
    assert.equal(web.output, 'build/web');
  });

  it('drydock.deploy.yaml is the user’s own profile, used as it is', async () => {
    const own = { kind: 'node', start: 'node server.js', port: 5000, health: '/up', variables: [{ name: 'TOKEN', required: true, seen: 'drydock.deploy.yaml' }] };
    const p = await detect(folder({ 'drydock.deploy.yaml': stringify(own), 'package.json': '{"scripts":{"start":"other"}}' }));
    assert.equal(p.start, 'node server.js');
    assert.equal(p.port, 5000);
    assert.equal(p.health, '/up');
    assert.equal(p.sources.start, 'drydock.deploy.yaml');
    assert.deepEqual(parse(stringify(own)), own);
  });

  it('nothing it knows: not deployable, said plainly', async () => {
    const p = await detect(folder({ 'notes.md': '# notes' }));
    assert.equal(p.deployable, false);
    assert.match(p.reason!, /nothing here says how it runs/);
  });
});
