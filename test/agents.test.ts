// Agents Drydock runs (P2-T3), against a fake ACP agent: the options and the
// default, a session's life, context from packages, permissions, the MCP token
// a session gets, and who may start one.
import { strict as assert } from 'node:assert';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { createClient } from '@drydock/sdk';
import { Sandbox, until, type Proc } from './helpers.js';

const box = new Sandbox();
const TSX = createRequire(import.meta.url).resolve('tsx');
let d: Proc;
let openrouter: Server;
let OR = '';
const asked: string[] = [];

const transcript = async (session: string) => (await d.client.call('agents.transcript', { session })).entries;
const said = async (session: string) => (await transcript(session)).filter((e) => e.kind === 'text').map((e) => e.text).join('\n');
const status = async (session: string) => (await d.client.call('entities.get', { collection: 'sessions', id: session }))!.props.status;
const settled = (session: string) => until(async () => ((await status(session)) === 'ready' ? true : null), 30_000, `session ${session} ready`);

before(async () => {
  // a signed-in Claude Code on this "machine", and the fake agent in place of every adapter
  const bin = join(box.dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.314 (Claude Code)";; auth) echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}';; esac\n`, { mode: 0o755 });
  Object.assign(box.env, {
    DRYDOCK_ACP_AGENT: JSON.stringify({ command: process.execPath, args: ['--import', TSX, join(import.meta.dirname, 'fixtures', 'fake-agent.ts')] }),
    ANTHROPIC_API_KEY: 'sk-in-the-daemon-env-must-not-reach-a-subscription-run',
  });
  // a stand-in for OpenRouter's model list (which needs no key)
  openrouter = createServer((req, res) => {
    asked.push(req.url ?? '');
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'acme/coder-1', name: 'Acme: Coder 1', supported_parameters: ['tools', 'max_tokens'] }, { id: 'acme/talker', name: 'Acme: Talker', supported_parameters: ['max_tokens'] }, { id: 'zeta/builder', name: 'Zeta: Builder', supported_parameters: ['tools'] }] }));
  });
  await new Promise<void>((r) => openrouter.listen(0, '127.0.0.1', r));
  OR = `http://127.0.0.1:${(openrouter.address() as { port: number }).port}/api`;
  Object.assign(box.env, { DRYDOCK_OPENROUTER_URL: OR });
  d = await box.start();
  box.install('briefing');
  await d.stop();
  d = await box.start();
  await d.client.call('providers.scan');
});
after(async () => {
  openrouter?.close();
  await d?.kill();
  box.cleanup();
});

describe('agent options and the default', () => {
  it('a signed-in CLI is an option, and the default until one is picked', async () => {
    const { options, default: def } = await d.client.call('agents.options');
    const cli = options.find((o) => o.id === 'claude:cli')!;
    assert.equal(cli.label, 'Claude Code · Claude Max subscription');
    assert.equal(cli.available, true);
    assert.match(cli.notice!, /usage limits/);
    assert.equal(def, 'claude:cli');
  });

  it('an API-key profile is another option; picking it makes it the default', async () => {
    await d.client.call('providers.save', { name: 'work', kind: 'anthropic', key: 'sk-ant-work-key-0001' });
    assert.equal((await d.client.call('agents.setDefault', { option: 'claude:key:work' })).default, 'claude:key:work');
    assert.equal((await d.client.call('agents.options')).default, 'claude:key:work');
    await assert.rejects(d.client.call('agents.setDefault', { option: 'nope' }), /no agent option nope/);
    await d.client.call('agents.setDefault', { option: 'claude:cli' });
  });
});

describe('a session', () => {
  let s: string;

  it('runs a prompt in the library with the CLI sign-in, the MCP server, and the packages’ context capped', async () => {
    ({ session: s } = await d.client.call('agents.run', { prompt: 'hello there' }));
    await settled(s);
    const text = await said(s);
    assert.match(text, /^Heard: hello there/);
    assert.match(text, new RegExp(`cwd=${box.library} `));
    assert.match(text, /key=unset/, 'a subscription run does not get the daemon’s API key');
    assert.match(text, /mcp=drydock/);
    assert.match(text, /context blocks=1/);
    const rec = (await d.client.call('entities.get', { collection: 'sessions', id: s }))!.props;
    assert.deepEqual({ option: rec.option, turns: rec.turns, contextChars: rec.contextChars, contextSources: rec.contextSources, contextTokens: rec.contextTokens, startedBy: rec.startedBy }, { option: 'claude:cli', turns: 1, contextChars: 4000, contextSources: ['briefing'], contextTokens: 1234, startedBy: 'local' });
    const kinds = (await transcript(s)).map((e) => e.kind);
    assert.deepEqual(kinds.slice(0, 3), ['user', 'context', 'text']);
    await until(async () => (await d.client.call('entities.query', { collection: 'runs', where: { session: s } })).length > 0, 10_000, 'agent.run.after reached the package');
  });

  it('waits on a permission until the user answers', async () => {
    await d.client.call('agents.prompt', { session: s, prompt: 'ask first' });
    await until(async () => ((await status(s)) === 'waiting' ? true : null), 10_000, 'waiting');
    const { pending } = await d.client.call('agents.transcript', { session: s });
    assert.deepEqual(pending[0].options.map((o) => o.optionId), ['allow', 'reject']);
    await d.client.call('agents.permit', { session: s, request: pending[0].id, optionId: 'allow' });
    await settled(s);
    assert.match(await said(s), /Permission: allow/);
    const tool = (await transcript(s)).find((e) => e.kind === 'tool')!;
    assert.deepEqual(tool.data, { id: 't1', status: 'completed', kind: 'edit' });
  });

  it('the agent writes through Drydock with the session’s own token', async () => {
    await d.client.call('agents.prompt', { session: s, prompt: 'write a note' });
    await settled(s);
    assert.match(await said(s), /Wrote: From agent/);
    assert.equal((await d.client.call('entities.get', { collection: 'notes', id: 'From agent' }))!.body!.trim(), 'written by the agent');
  });

  it('a package can refuse a prompt; a turn can be stopped; a session can be closed', async () => {
    await d.client.call('agents.prompt', { session: s, prompt: 'something forbidden' });
    await until(async () => (await transcript(s)).some((e) => e.kind === 'error' && /Refused by briefing: not that/.test(e.text ?? '')), 10_000, 'the veto');
    await d.client.call('agents.prompt', { session: s, prompt: 'go slow' });
    await until(async () => ((await status(s)) === 'running' ? true : null), 10_000, 'running');
    await assert.rejects(d.client.call('agents.prompt', { session: s, prompt: 'again' }), /still on the last prompt/);
    await d.client.call('agents.cancel', { session: s });
    await settled(s);
    assert.ok((await transcript(s)).some((e) => e.kind === 'status' && e.text === 'Stopped.'));
    await d.client.call('agents.close', { session: s });
    assert.equal(await status(s), 'closed');
    await assert.rejects(d.client.call('agents.prompt', { session: s, prompt: 'x' }), /is not open/);
    assert.ok((await transcript(s)).length > 5, 'the transcript is kept after it closes');
  });

  it('an API-key run gets its key; the key never shows', async () => {
    const { session } = await d.client.call('agents.run', { prompt: 'with a key', option: 'claude:key:work' });
    await settled(session);
    assert.match(await said(session), /key=set/);
    assert.doesNotMatch(JSON.stringify(await transcript(session)), /sk-ant-work/);
    await d.client.call('agents.close', { session });
  });
});

describe('agents on OpenRouter', () => {
  it('an OpenRouter key is an option on each engine that can be pointed at it', async () => {
    await d.client.call('providers.save', { name: 'or', kind: 'openrouter', key: 'sk-or-v1-secret-key-0001' });
    const { options } = await d.client.call('agents.options');
    const claude = options.find((o) => o.id === 'claude:key:or')!;
    assert.deepEqual([claude.label, claude.vendor, claude.via, claude.available], ['OpenRouter (or) · Claude Code engine', 'openrouter', 'api-key', true]);
    assert.equal(options.find((o) => o.id === 'codex:key:or')!.label, 'OpenRouter (or) · Codex engine');
    assert.equal(options.some((o) => o.id === 'gemini:key:or'), false, 'Gemini CLI cannot be pointed at it');
    // an Anthropic key is still Claude Code's own, not Codex's
    assert.equal(options.some((o) => o.id === 'codex:key:work'), false);
  });

  it('its models are OpenRouter’s own, those that can use tools; it needs one chosen to run', async () => {
    const listed = await d.client.call('profiles.models', { engine: 'claude:key:or' });
    assert.deepEqual(listed, { models: [{ value: 'acme/coder-1', name: 'Acme: Coder 1' }, { value: 'zeta/builder', name: 'Zeta: Builder' }], current: null });
    assert.deepEqual(asked, ['/api/v1/models']);
    await assert.rejects(d.client.call('agents.run', { prompt: 'routed-to', option: 'claude:key:or' }), /has no model yet/);
    const saved = await d.client.call('providers.save', { name: 'or', kind: 'openrouter', model: 'acme/coder-1' });
    assert.deepEqual([saved.model, saved.keyHint], ['acme/coder-1', '0001'], 'the key is kept');
    assert.equal((await d.client.call('profiles.models', { engine: 'claude:key:or' })).current, 'acme/coder-1');
  });

  it('the Claude Code engine is pointed at OpenRouter with the key and the model', async () => {
    const { session } = await d.client.call('agents.run', { prompt: 'routed-to', option: 'claude:key:or' });
    await settled(session);
    assert.match(await said(session), new RegExp(`Routed: claude=${OR} acme/coder-1 token=set codex=- - key=-`));
    assert.equal((await d.client.call('entities.get', { collection: 'sessions', id: session }))!.props.model, 'acme/coder-1');
    assert.doesNotMatch(JSON.stringify(await transcript(session)), /sk-or-v1/);
    await d.client.call('agents.close', { session });
  });

  it('the Codex engine too, as a model provider of its own kind', async () => {
    const { session } = await d.client.call('agents.run', { prompt: 'routed-to', option: 'codex:key:or' });
    await settled(session);
    assert.match(await said(session), new RegExp(`codex=${OR}/v1 acme/coder-1 key=set`));
    await d.client.call('agents.close', { session });
  });

  it('an agent’s own model comes before the provider’s default', async () => {
    const agent = await d.client.call('profiles.save', { name: 'Router', soul: 'Works through OpenRouter.', engine: 'claude:key:or', model: 'zeta/builder' });
    const { session } = await d.client.call('agents.run', { prompt: 'routed-to', profile: agent.id });
    await settled(session);
    assert.match(await said(session), /zeta\/builder token=set/);
    assert.equal((await d.client.call('entities.get', { collection: 'sessions', id: session }))!.props.model, 'zeta/builder');
    assert.doesNotMatch(JSON.stringify(await transcript(session)), /does not offer the model/);
    await d.client.call('agents.close', { session });
    await d.client.call('providers.delete', { name: 'or' });
  });
});

describe('usage, as the widgets show it', () => {
  it('a subscription: the model from its last session, and plan usage from the agent (or why not)', async () => {
    const u = await d.client.call('agents.usage', { fresh: true });
    assert.equal(u.option, 'claude:cli');
    assert.equal(u.model, 'Opus 5.5');
    assert.equal(u.modelFrom, 'last-session');
    assert.match(u.notice!, /usage limits/);
    // the fake claude here is no Claude Code, so it cannot answer; that is said, not hidden
    assert.match(u.note!, /did not report its plan usage/);
  });

  it('any option by name; an API key has no plan windows, and says why', async () => {
    const u = await d.client.call('agents.usage', { option: 'claude:key:work' });
    assert.equal(u.via, 'api-key');
    assert.equal(u.model, 'Opus 5.5');
    assert.deepEqual(u.windows, []);
    assert.match(u.note!, /Anthropic does not tell an API key how much it has left/);
    await assert.rejects(d.client.call('agents.usage', { option: 'nope' }), /no agent option nope/);
  });
});

describe('who may start agents', () => {
  it('not an MCP connection, and nobody writes session records', async () => {
    const agent = createClient(d.url, (await d.client.call('connections.create', { name: 'outside' })).token);
    await assert.rejects(agent.call('agents.run', { prompt: 'x' }), /may not start agents/);
    await assert.rejects(d.client.call('entities.save', { collection: 'sessions', id: 'x', props: {} }), /written by Drydock only/);
    await assert.rejects(d.client.call('agents.run', { prompt: 'x', cwd: 'relative/path' }), /not a folder/);
  });

  it('after a restart, sessions that were open are closed', async () => {
    const { session } = await d.client.call('agents.run', { prompt: 'left open' });
    await settled(session);
    await d.stop();
    d = await box.start();
    assert.equal(await status(session), 'closed');
  });
});
