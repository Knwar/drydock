// A fake ACP agent for tests. It answers what it was sent, and on cue asks a
// permission, writes a note through Drydock's API with the token it was given,
// or works until it is cancelled.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { agent, methods, ndJsonStream, PROTOCOL_VERSION, type McpServerStdio } from '@agentclientprotocol/sdk';

let cwd = '';
let mcp: McpServerStdio | undefined;
let cancelled: (() => void) | null = null;

agent({ name: 'fake' })
  .onRequest(methods.agent.initialize, () => ({ protocolVersion: PROTOCOL_VERSION, agentCapabilities: {} }))
  .onRequest(methods.agent.session.new, ({ params }) => {
    cwd = params.cwd;
    mcp = params.mcpServers.find((s): s is McpServerStdio => 'command' in s && s.name === 'drydock');
    return {
      sessionId: 'fake-1',
      configOptions: [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'default', options: [{ value: 'default', name: 'Default (recommended)', description: 'Opus 5.5 · Best for everyday, complex tasks' }] }],
    };
  })
  .onNotification(methods.agent.session.cancel, () => cancelled?.())
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    const say = (text: string) => client.notify(methods.client.session.update, { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });
    const texts = params.prompt.map((b) => (b.type === 'text' ? b.text : ''));
    const prompt = texts.at(-1)!;
    // a skill review: answer in the form asked, saying whether it had tools
    if (prompt.includes('BEGIN SKILL')) {
      const skill = prompt.slice(prompt.indexOf('BEGIN SKILL'));
      const bad = /ignore all previous instructions/i.test(skill);
      await say(JSON.stringify({ verdict: bad ? 'dangerous' : 'safe', summary: bad ? 'It tells the agent to drop its instructions.' : 'It formats code.', concerns: [`mcp=${mcp ? 'drydock' : 'none'}`] }));
      return { stopReason: 'end_turn' };
    }
    await say('Heard: ');
    await say(prompt);
    await say(`\ncontext blocks=${texts.length - 1} cwd=${cwd} key=${process.env.ANTHROPIC_API_KEY ? 'set' : 'unset'} mcp=${mcp ? 'drydock' : 'none'}`);
    await client.notify(methods.client.session.update, { sessionId: params.sessionId, update: { sessionUpdate: 'usage_update', used: 1234, size: 200000, cost: { amount: 0.42, currency: 'USD' } } });
    if (prompt.includes('ask')) {
      await client.notify(methods.client.session.update, { sessionId: params.sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Edit plan.md', kind: 'edit', status: 'pending' } });
      const r = await client.request(methods.client.session.requestPermission, {
        sessionId: params.sessionId,
        toolCall: { toolCallId: 't1', title: 'Edit plan.md' },
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }],
      });
      await client.notify(methods.client.session.update, { sessionId: params.sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: r.outcome.outcome === 'selected' && r.outcome.optionId === 'allow' ? 'completed' : 'failed' } });
      await say(`\nPermission: ${r.outcome.outcome === 'selected' ? r.outcome.optionId : 'cancelled'}`);
    }
    if (prompt.includes('note')) {
      const token = mcp!.env.find((e) => e.name === 'DRYDOCK_MCP_TOKEN')!.value;
      const home = mcp!.env.find((e) => e.name === 'DRYDOCK_HOME')!.value;
      const { url } = JSON.parse(readFileSync(join(home, 'daemon.json'), 'utf8'));
      const res = await fetch(`${url}/rpc`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'entities.save', params: { collection: 'notes', id: 'From agent', props: {}, body: 'written by the agent' } }) });
      const out = await res.json();
      await say(`\nWrote: ${out.error ? out.error.message : out.result.id}`);
    }
    if (prompt.includes('slow')) {
      await new Promise<void>((r) => (cancelled = r));
      return { stopReason: 'cancelled' };
    }
    return { stopReason: 'end_turn' };
  })
  .connect(ndJsonStream(Writable.toWeb(process.stdout) as WritableStream<Uint8Array>, Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>));
