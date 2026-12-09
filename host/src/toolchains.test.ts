import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { seatbeltProfile, sessionPolicy } from './sandbox.js';
import { execFileSync } from 'node:child_process';
import { AGENT_BIN, FlutterCopies, flutterPin, flutterSource, isFlutterProject, tempMatch, toolEnv } from './toolchains.js';

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'drydock-toolchains-')));
after(() => rmSync(dir, { recursive: true, force: true }));
const mac = process.platform === 'darwin';

describe('the tools of a sandboxed agent', () => {
  const agentHome = join(dir, 'agent-home');
  const userHome = join(dir, 'user');
  mkdirSync(join(userHome, '.rustup'), { recursive: true });

  it('keep their state in the agents’ home, not in folders the user exported', () => {
    const env = toolEnv({ PATH: '/usr/bin:/bin', GRADLE_USER_HOME: join(userHome, '.gradle'), CARGO_HOME: join(userHome, '.cargo'), PUB_CACHE: join(userHome, '.pub-cache'), JAVA_HOME: '/opt/jdk' }, agentHome, userHome);
    assert.equal(env.CARGO_HOME, null);
    assert.equal(env.PUB_CACHE, null);
    assert.equal(env.GRADLE_USER_HOME, join(agentHome, '.gradle'));
    assert.equal(env.JAVA_TOOL_OPTIONS, `-Duser.home=${agentHome}`);
    // where a toolchain is installed is read, not moved
    assert.equal('JAVA_HOME' in env, false);
    assert.equal(env.NPM_CONFIG_PREFIX, join(agentHome, '.npm-global'));
    assert.equal(env.GOPATH, join(agentHome, 'go'));
    // rustup's toolchains stay where the user has them, so cargo runs
    assert.equal(env.RUSTUP_HOME, join(userHome, '.rustup'));
    assert.ok(existsSync(join(agentHome, '.npm-global', 'bin')));
    assert.ok(existsSync(join(agentHome, 'Library', 'Application Support')));
  });

  it('find what they installed first, then the user’s PATH', () => {
    const env = toolEnv({ PATH: '/usr/bin:/bin' }, agentHome, join(dir, 'nobody'));
    const path = env.PATH!.split(delimiter);
    assert.deepEqual(path.slice(-2), ['/usr/bin', '/bin']);
    assert.ok(path.indexOf(join(agentHome, '.npm-global', 'bin')) < path.indexOf('/usr/bin'));
    assert.equal(env.RUSTUP_HOME, null);
    if (mac) {
      assert.equal(path[0], AGENT_BIN);
      assert.equal(env.CFFIXED_USER_HOME, agentHome);
    }
  });

  it('run Xcode with its own package sandbox off (macOS has no sandbox inside another)', { skip: !mac }, () => {
    for (const f of ['xcrun', 'xcodebuild']) {
      const text = readFileSync(join(AGENT_BIN, f), 'utf8');
      assert.match(text, /-IDEPackageSupportDisableManifestSandbox=YES/);
      assert.ok(statSync(join(AGENT_BIN, f)).mode & 0o111, `${f} runs`);
    }
  });

  it('may write the few names Xcode makes in the per-user temp folder, and nothing else there', { skip: !mac }, () => {
    const [rule] = tempMatch();
    const re = new RegExp(rule);
    const t = rule.slice(1, rule.indexOf('/(')).replace(/\\/g, '');
    assert.ok(re.test(`${t}/TemporaryItems/NSIRD_x`));
    assert.ok(re.test(`${t}/xcrun_db-abc`));
    assert.ok(re.test(`${t}/ib1ew-IBTOOLD-IN.abc`));
    assert.ok(!re.test(`${t}/com.apple.Safari/x`));
    assert.ok(!re.test(`${t}/../C/x`));
    const profile = seatbeltProfile(sessionPolicy({ home: userHome, folder: join(dir, 'ws'), writable: true, agentHome, libraryData: join(dir, 'lib'), gitDir: null, toolchains: [], install: dir, keep: [], extraWrite: [], writeMatch: [rule] }));
    assert.ok(profile.includes(`(regex #"${rule}")`));
  });
});

describe('a workspace’s own Flutter', () => {
  const sdk = join(dir, 'flutter-sdk');
  const project = join(dir, 'app');
  const plain = join(dir, 'plain');
  const logs: string[] = [];
  const copies = new FlutterCopies({ root: join(dir, 'toolchains'), env: { PATH: `${join(sdk, 'bin')}${delimiter}/usr/bin${delimiter}/bin` }, agentHome: () => join(dir, 'agent-home'), log: (m) => logs.push(m) });
  mkdirSync(join(sdk, 'bin', 'cache'), { recursive: true });
  // a stand-in Flutter: its first run writes a stamp in its own cache, as the real one does
  writeFileSync(join(sdk, 'bin', 'flutter'), '#!/bin/sh\nhere=$(cd "$(dirname "$0")" && pwd)\nmkdir -p "$here/cache"\necho ran > "$here/cache/engine.stamp"\necho "$*" >> "$here/cache/runs"\n', { mode: 0o755 });
  writeFileSync(join(sdk, 'version'), '3.44.9\n');
  // the user's Flutter is a git checkout, as Flutter's own installs are: an older release tagged, the newest checked out
  const git = (...args: string[]) => execFileSync('git', ['-C', sdk, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'ignore' });
  writeFileSync(join(sdk, '.gitignore'), 'bin/cache/\n');
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', '3.44.9');
  git('tag', '3.44.9');
  writeFileSync(join(sdk, 'version'), '3.50.1\n');
  git('commit', '-q', '-am', '3.50.1');
  git('tag', '3.50.1');
  mkdirSync(join(project, 'mobile', 'ios'), { recursive: true });
  writeFileSync(join(project, 'mobile', 'pubspec.yaml'), 'name: app\n');
  mkdirSync(plain, { recursive: true });

  it('is found on PATH, where it really is', () => {
    assert.deepEqual(flutterSource({ PATH: join(sdk, 'bin') }), { root: sdk, version: '3.50.1' });
    assert.equal(flutterSource({ PATH: '/usr/bin' }), null);
  });

  it('is only for a Flutter or Dart project, its pubspec at the top or a level or two down', () => {
    assert.ok(isFlutterProject(project));
    assert.ok(!isFlutterProject(project, 0));
    assert.ok(!isFlutterProject(plain));
  });

  it('is a copy made once, run once outside the sandbox, and left alone after', async () => {
    assert.equal(await copies.ready('w1', plain), null);
    const made = await copies.ready('w1', project);
    assert.equal(made, join(dir, 'toolchains', 'w1', 'flutter'));
    assert.equal(readFileSync(join(made!, 'bin', 'cache', 'engine.stamp'), 'utf8'), 'ran\n');
    assert.equal(readFileSync(join(made!, 'bin', 'cache', 'runs'), 'utf8'), '--version --suppress-analytics\n', 'no platform folder beside the top: nothing fetched ahead');
    // the user's own is untouched
    assert.ok(!existsSync(join(sdk, 'bin', 'cache', 'engine.stamp')));
    writeFileSync(join(made!, 'mine'), 'kept');
    assert.equal(await copies.ready('w1', project), made);
    assert.ok(existsSync(join(made!, 'mine')), 'not made again while the version is the same');
    // two at once make one copy
    const [a, b] = await Promise.all([copies.ready('w2', project), copies.ready('w2', project)]);
    assert.equal(a, b);
  });

  it('is at the release the project pins, or the workspace sets: the copy’s checkout moves there and its cache is fetched again', async () => {
    const pinnedApp = join(dir, 'pinned');
    mkdirSync(join(pinnedApp, 'ios'), { recursive: true });
    mkdirSync(join(pinnedApp, 'android'), { recursive: true });
    writeFileSync(join(pinnedApp, 'pubspec.yaml'), 'name: pinned\n');
    writeFileSync(join(pinnedApp, '.fvmrc'), JSON.stringify({ flutter: '3.44.9' }));
    const made = await copies.ready('w3', pinnedApp);
    assert.equal(readFileSync(join(made!, 'version'), 'utf8'), '3.44.9\n');
    assert.equal(readFileSync(join(made!, 'bin', 'cache', 'runs'), 'utf8'), '--version --suppress-analytics\nprecache --ios --android --suppress-analytics\n', 'only what this release ran: the user’s cache went');
    assert.equal(readFileSync(join(sdk, 'version'), 'utf8'), '3.50.1\n', 'the user’s stays on its own');
    assert.deepEqual(copies.state('w3', pinnedApp, null), { project: true, installed: '3.50.1', pinned: '3.44.9', setting: null, copy: '3.44.9', error: null });
    // the workspace's setting comes before the project's pin; a release nobody has is said, not guessed
    assert.equal(await copies.ready('w3', pinnedApp, '9.9.9'), null);
    assert.match(copies.state('w3', pinnedApp, '9.9.9').error ?? '', /Flutter 9\.9\.9/);
    const back = await copies.ready('w3', pinnedApp, '3.50.1');
    assert.equal(readFileSync(join(back!, 'version'), 'utf8'), '3.50.1\n');
  });

  it('is made again when the user’s Flutter changes version, and goes with its workspace', async () => {
    writeFileSync(join(sdk, 'version'), '3.51.0\n');
    const made = await copies.ready('w1', project);
    assert.ok(!existsSync(join(made!, 'mine')));
    assert.equal(readFileSync(join(made!, 'version'), 'utf8'), '3.51.0\n');
    copies.forget('w1');
    assert.ok(!existsSync(join(dir, 'toolchains', 'w1')));
  });

  it('reads a project’s pin where version managers keep it', () => {
    const at = (f: string, text: string) => {
      const p = mkdtempSync(join(dir, 'pin-'));
      mkdirSync(join(p, '.fvm'), { recursive: true });
      writeFileSync(join(p, f), text);
      return flutterPin(p);
    };
    assert.equal(at('.fvmrc', '{"flutter":"3.44.9"}'), '3.44.9');
    assert.equal(at('.fvm/fvm_config.json', '{"flutterSdkVersion":"3.22.1"}'), '3.22.1');
    assert.equal(at('.tool-versions', 'nodejs 22.1.0\nflutter 3.24.5-stable\n'), '3.24.5');
    assert.equal(at('.mise.toml', '[tools]\nflutter = "3.27.0"\n'), '3.27.0');
    // a branch, or anything git would read as an option, is not a release
    assert.equal(at('.fvmrc', '{"flutter":"--upload-pack=touch /tmp/x"}'), null);
    assert.equal(at('.fvmrc', '{"flutter":"stable"}'), null);
  });
});
