#!/usr/bin/env node
// The vendor hook bridge: the command `drydock hooks install` puts in an agent
// CLI's settings (Claude Code and Codex: PreToolUse; Gemini CLI: BeforeTool).
// The CLI runs it before each tool call with the call as JSON on stdin; it asks
// the daemon (tools.check runs tool.call.before) and blocks the call when a
// package vetoes it: exit 2, the reason on stderr, which all three CLIs show
// the agent. Plain JavaScript with no imports beyond Node, because it runs
// before every tool call and must start fast.
//
// When Drydock is not running, or does not answer in time, the call goes
// ahead: a stopped Drydock must not stop the user's terminal.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const agent = process.argv[2];
if (!['claude', 'codex', 'gemini'].includes(agent)) {
  process.stderr.write('usage: drydock-hook.mjs claude|codex|gemini\n');
  process.exit(1);
}

const allow = () => process.exit(0);

let input;
try {
  input = JSON.parse(readFileSync(0, 'utf8'));
} catch {
  allow();
}

// the three CLIs name these the same; a few spellings are accepted in case one differs
const tool = input.tool_name ?? input.toolName ?? input.tool;
const args = input.tool_input ?? input.toolInput ?? input.args ?? {};
const session = input.session_id ?? input.sessionId ?? null;
if (typeof tool !== 'string' || !tool) allow();

const home = process.env.DRYDOCK_HOME ?? join(homedir(), '.drydock');
let url;
let token;
try {
  url = JSON.parse(readFileSync(join(home, 'daemon.json'), 'utf8')).url;
  token = process.env.DRYDOCK_TOKEN ?? readFileSync(join(home, 'token'), 'utf8').trim();
} catch {
  allow(); // not running
}

let res;
try {
  const r = await fetch(`${url}/rpc`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools.check', params: { agent, session: typeof session === 'string' ? session : null, tool, args } }),
    signal: AbortSignal.timeout(8000),
  });
  res = await r.json();
} catch {
  allow(); // not running, or too slow
}

if (res?.result?.allow === false) {
  process.stderr.write(`Blocked by Drydock (${res.result.package}): ${res.result.reason}\n`);
  process.exit(2);
}
allow();
