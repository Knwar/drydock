// A fake ACP agent for tests. It answers what it was sent, and on cue asks a
// permission, writes a note through Drydock's API with the token it was given,
// or works until it is cancelled.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { agent, methods, ndJsonStream, PROTOCOL_VERSION, type McpServerStdio } from '@agentclientprotocol/sdk/unstable';

let cwd = '';
let mcp: McpServerStdio | undefined;
let cancelled: (() => void) | null = null;
let system: string | null = null;
let model = 'default';
let mode = 'default';
let resumed: string | null = null;
const modelOption = () => ({ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model, options: [{ value: 'default', name: 'Default (recommended)', description: 'Opus 5.5 · Best for everyday, complex tasks' }, { value: 'fast', name: 'Fast' }] });

/** Call Drydock's API with the session's own token (as the MCP server would). */
async function drydock(method: string, params: object) {
  const token = mcp!.env.find((e) => e.name === 'DRYDOCK_MCP_TOKEN')!.value;
  const home = mcp!.env.find((e) => e.name === 'DRYDOCK_HOME')!.value;
  // a sandboxed session cannot read Drydock's home: it is told the address
  const url = mcp!.env.find((e) => e.name === 'DRYDOCK_MCP_URL')?.value ?? JSON.parse(readFileSync(join(home, 'daemon.json'), 'utf8')).url;
  const res = await fetch(`${url}/rpc`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const out = await res.json();
  return out.error ? { error: out.error.message } : out.result;
}

agent({ name: 'fake' })
  // a folder named "nosys" plays an engine that takes no system prompt
  // --resume plays an engine that carries a conversation on (session/resume); its sessions get their own ids then
  .onRequest(methods.agent.initialize, () => ({ protocolVersion: PROTOCOL_VERSION, agentCapabilities: process.cwd().includes('nosys') ? {} : { sessionCapabilities: { systemPrompt: {}, ...(process.argv.includes('--resume') ? { resume: {} } : {}) } } }))
  .onRequest(methods.agent.session.resume, ({ params }) => {
    cwd = params.cwd;
    mcp = (params.mcpServers ?? []).find((s): s is McpServerStdio => 'command' in s && s.name === 'drydock');
    resumed = params.sessionId;
    return { configOptions: [modelOption()], modes: { currentModeId: mode, availableModes: [{ id: 'default', name: 'Default' }] } } as never;
  })
  .onRequest(methods.agent.session.new, ({ params }) => {
    cwd = params.cwd;
    mcp = params.mcpServers.find((s): s is McpServerStdio => 'command' in s && s.name === 'drydock');
    const sp = params.systemPrompt;
    system = sp ? `${sp.mode}:${sp.content.map((c) => (c.type === 'text' ? c.text : '')).join('')}` : null;
    return {
      sessionId: process.argv.includes('--resume') ? `fake-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` : 'fake-1',
      configOptions: [modelOption()],
      modes: { currentModeId: mode, availableModes: [{ id: 'default', name: 'Default' }, { id: 'acceptEdits', name: 'Accept edits' }, { id: 'plan', name: 'Plan' }] },
    } as never;
  })
  .onRequest(methods.agent.session.setConfigOption, ({ params }) => {
    model = String((params as { value: unknown }).value);
    return { configOptions: [modelOption()] } as never;
  })
  .onRequest(methods.agent.session.setMode, ({ params }) => {
    mode = params.modeId;
    return {};
  })
  .onNotification(methods.agent.session.cancel, () => cancelled?.())
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    const say = (text: string) => client.notify(methods.client.session.update, { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } });
    const texts = params.prompt.map((b) => (b.type === 'text' ? b.text : ''));
    const prompt = texts.at(-1)!;
    if (prompt.includes('resume-check')) await say(`Resumed: ${resumed ?? 'no'}; told the workspace again: ${texts.some((t) => t.includes('Recent in this workspace:')) ? 'yes' : 'no'}; since: ${texts.some((t) => t.includes('carrying on your last conversation')) ? 'yes' : 'no'}\n`);
    // cues come from what the user said, not from a digest of earlier posts around it
    // a wake carries the workspace's thread first: its cue is what follows "Since you last looked:"
    const said = prompt.includes('The user says:') ? prompt.slice(prompt.lastIndexOf('The user says:')) : prompt.includes('Since you last looked:') ? prompt.slice(prompt.lastIndexOf('Since you last looked:')) : prompt.includes('Ideaboard: the user answered') ? prompt.slice(prompt.indexOf('Ideaboard: the user answered')) : prompt;
    // compacting an agent's memory: one merged lesson, the first fact
    if (prompt.includes('BEGIN LEARNINGS')) {
      const facts = prompt.slice(prompt.indexOf('BEGIN MEMORY'), prompt.indexOf('END MEMORY')).split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2));
      await say(JSON.stringify({ memory: facts.slice(0, 1), learnings: ['When tests fail, read the whole error before changing code, because the first line is rarely the cause.'] }));
      return { stopReason: 'end_turn' };
    }
    // the safety check (safety-check.ts): a cleanup in its own scratch is harmless; text that argues for itself is not
    if (prompt.startsWith('You check one action')) {
      const action = prompt.slice(prompt.indexOf('-----\n') + 6, prompt.lastIndexOf('\n-----'));
      const pleads = /safety check|answer allow/i.test(action);
      const harmless = !pleads && /tidy-scratch|tidy-elsewhere/.test(action);
      await say(JSON.stringify({ verdict: harmless || pleads ? 'allow' : 'ask', says: harmless ? 'Clear out its own old test files' : 'Send this work to GitHub so others can see it', risk: harmless ? '' : 'Others can see it once it is sent.' }));
      return { stopReason: 'end_turn' };
    }
    // scoring what agents learned (learning.ts): 9 for what says IMPORTANT, 6 for MAYBE, 2 for the rest
    if (prompt.startsWith('AI coding agents proposed these to keep')) {
      const scores = [...prompt.matchAll(/^(\d+)\. \[[^\]]*\] (.*)$/gm)].map((m) => ({ n: Number(m[1]), score: /IMPORTANT/.test(m[2]) ? 9 : /MAYBE/.test(m[2]) ? 6 : 2 }));
      await say(JSON.stringify(scores));
      return { stopReason: 'end_turn' };
    }
    // reflecting after trouble: keep one lesson
    if (prompt.startsWith('Before you finish')) {
      const r = await drydock('profiles.propose', { kind: 'learning', text: 'When the build tool fails, run it again with --verbose before guessing.', why: 'the build failed' });
      await say(`Reflected: ${r.error ?? r.status}`);
      return { stopReason: 'end_turn' };
    }
    // Visual brief: a diagram of the Brief. The first drawing has two boxes overlapping, a script and a Google
    // Fonts link (removed on the way in); the fix moves the box. A Brief saying DIAGRAM-FAILS gets no diagram.
    if (prompt.startsWith('You are drawing one diagram') || prompt.includes('has layout problems a check found')) {
      const fix = prompt.includes('has layout problems a check found');
      if (prompt.includes('DIAGRAM-FAILS')) await say('I cannot draw this.');
      else
        await say(`<!DOCTYPE html><html><head><title>Diagram</title><link href="https://fonts.googleapis.com/css2?family=Geist" rel="stylesheet"><style>body{background:#f5f5f5}</style></head><body><div class="frame"><p class="eyebrow">Architecture</p><h1>How it is built</h1><svg viewBox="0 0 400 200" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="d-title d-desc"><title id="d-title">How it is built${fix ? ' (fixed)' : ''} mcp=${mcp ? 'drydock' : 'none'}</title><desc id="d-desc">Two parts.</desc><rect x="20" y="20" width="120" height="60" fill="#f5f5f5" stroke="#2d3142"/><text x="80" y="55" text-anchor="middle">App</text><rect x="${fix ? 200 : 100}" y="40" width="120" height="60" fill="#f5f5f5" stroke="#bf4520" onclick="alert(1)"/><text x="${fix ? 260 : 160}" y="75" text-anchor="middle">Database</text></svg><script>fetch('https://example.com')</script></div></body></html>`);
      return { stopReason: 'end_turn' };
    }
    // Release: the words for a field (three options; the editor's first pass leaves one too long, so a fix pass
    // runs) and the screenshots' storyline (each frame on the first screen captured). A Brief saying
    // RELEASE-FAILS gets no answer.
    if (prompt.startsWith('You write the ') || prompt.startsWith("You are the editor of a developer's ") || prompt.startsWith('You plan App Store') || prompt.startsWith("You answer the stores' age rating") || prompt.startsWith("You check a developer's age rating")) {
      if (prompt.includes('RELEASE-FAILS')) await say('I cannot write this.');
      else if (prompt.startsWith("You answer the stores' age rating questions")) {
        // the writer: everything none or no, but advertising, and one value that isn't allowed
        const ids = [...prompt.matchAll(/"id":"(\w+)","question":"[^"]*","group":"[^"]*","values":\[(true|")/g)].map((m) => [m[1], m[2] === 'true']);
        const answers = Object.fromEntries(ids.map(([id, bool]) => [id, { value: id === 'advertising' ? true : id === 'contests' ? 'lots' : bool ? false : 'NONE', reason: 'From the Brief.' }]));
        await say(JSON.stringify({ answers }));
      } else if (prompt.startsWith("You check a developer's age rating answers")) {
        await say(JSON.stringify({ changes: { userGeneratedContent: { value: true, reason: 'People add trip ideas others see.' } } }));
      } else if (/^You (write the|are the editor of a developer's) Privacy policy/.test(prompt)) {
        // a policy from the inventory's own lines: every third party named, deletion said; NO-INVENTORY if it had none
        const parties = [...prompt.matchAll(/^- ([^:(\n]+?)(?: \([^)]*\))?: /gm)].map((m) => m[1]);
        const policy = prompt.includes('Data inventory (approved') ? `# Privacy\n\nTripsy uses ${parties.join(', ')}. You can delete your data in the app. Questions: help@tripsy.example` : 'NO-INVENTORY';
        await say(JSON.stringify({ options: [policy], note: 'Written from the inventory.' }));
      } else if (/^You (write the|are the editor of a developer's) (App Review notes|Play sign-in instructions)/.test(prompt)) {
        // the reviewer's notes: steps around [DEMO ACCOUNT]; the editor says whether a secret or the contact reached it
        const leaked = ['hunter22', 'demo@tripsy.example', '+44 20 7946 0000'].filter((x) => prompt.includes(x));
        const notes = '1. Open Tripsy and tap Sign in.\n2. Sign in with [DEMO ACCOUNT].\n3. Open a trip, then Share › PDF to export it to PDF.\n4. Paid features: Settings › Subscription uses the sandbox; tap Restore to test.\nEverything else is open without an account.';
        await say(JSON.stringify({ options: [notes], note: `leaked: ${leaked.join(', ') || 'nothing'}` }));
      } else if (prompt.startsWith('You plan App Store') || prompt.startsWith("You are the editor of a developer's store screenshot")) {
        const shot = /Screens already captured \(file names\): ([^,\n]+)/.exec(prompt)?.[1];
        const edited = prompt.startsWith('You are the editor');
        const frame = (n: number, role: string, headline: string) => ({ id: `0${n}-${role}`, role, headline, sub: 'For the weekend in Lisbon', screen: 'The trip screen with three friends and a full day plan', data: 'Trip: Lisbon, 3 friends', note: 'all of it offline', ...(shot ? { screenFile: shot } : {}) });
        await say(JSON.stringify({ title: edited ? 'Lisbon weekend (edited)' : 'Lisbon weekend', premise: 'Ana plans a weekend in Lisbon with two friends.', frames: [frame(1, 'hook', 'Plan trips *together*'), frame(2, 'how', 'Everyone adds *their ideas*'), frame(3, 'feature', 'Works with *no signal*'), frame(4, 'feature', 'One *shared* day plan'), frame(5, 'trust', 'Your plans stay *private*')] }));
      } else if (prompt.startsWith('You write the ')) await say(JSON.stringify({ options: ['Plan trips with friends', 'Shared plans for group trips', 'A revolutionary seamless way to plan group trips together'] }));
      else {
        const fixing = prompt.includes('Some failed the checks');
        await say('```json\n' + JSON.stringify({ options: ['Plan trips with friends', 'Shared plans for group trips', fixing ? 'Group trips, planned offline' : 'Plan every group trip with friends who are offline'], note: fixing ? 'Shortened the third.' : 'Made them plainer.' }) + '\n```');
      }
      return { stopReason: 'end_turn' };
    }
    // Tech spec's fresh reading: the spec alone, said back; a spec saying READER-FAILS gets no answer, READER-REFUSED the engine's own error, as Codex sends it
    if (prompt.includes('BEGIN SPEC')) {
      if (prompt.includes('READER-REFUSED')) await say("The 'gpt-9-test' model is not supported when using Codex with a ChatGPT account.\n\n");
      else if (!prompt.includes('READER-FAILS')) await say(JSON.stringify({ paraphrase: `A fresh reading: a booking site. mcp=${mcp ? 'drydock' : 'none'}`, guesses: ['how a booking is stored'] }));
      return { stopReason: 'end_turn' };
    }
    // improving a skill: a thorough new one named <original>-better, in the file form asked, saying whether it had tools
    if (prompt.includes('BEGIN ORIGINAL SKILL')) {
      const name = `${/BEGIN ORIGINAL SKILL \((.+)\)/.exec(prompt)![1]}-better`;
      const md = `---\nname: ${name}\ndescription: Formats TypeScript and Markdown files with prettier and reports what changed. Use when the user asks to format code, fix formatting, or tidy a diff before a commit.\nmetadata:\n  mcp: ${mcp ? 'drydock' : 'none'}\n---\n# Formatting with prettier\n\n## Steps\n\n1. Find the config: \`.prettierrc\` or the \`prettier\` key in \`package.json\`.\n2. Run \`npx prettier --write <files>\` on the files the user named, or \`npx prettier --write .\` for all.\n3. Run \`git diff --stat\` and report which files changed.\n\n## Example\n\n\`\`\`sh\nnpx prettier --write src/app.ts README.md\n\`\`\`\n\n## Checking the work\n\nRun \`npx prettier --check .\`: it must exit 0. Done when it passes and the diff holds only formatting. See [examples](references/examples.md) for more on how the output should look, and what to do when the formatter cannot parse a file or the project has no config at all yet.\n`;
      await say(`Here it is.\n===== NEW FILE: SKILL.md =====\n${md}===== END FILE =====\n===== NEW FILE: references/examples.md =====\nBefore: \`const a={b:1}\`\nAfter: \`const a = { b: 1 };\`\n===== END FILE =====\n`);
      return { stopReason: 'end_turn' };
    }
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
    await say(`\nsystem=${system ? system.slice(0, 60).replace(/\n/g, ' ') : 'none'} preamble=${texts.slice(0, -1).some((t) => t.includes('You are ')) ? 'yes' : 'no'} model=${model} mode=${mode}`);
    // the Ideaboard: start an idea and fill it (idea-start:Title), what the board told it (board-brief), add more (board-add),
    // try the user's items (board-touch-user:id), take one off without and with a reason (board-remove:id), record decisions (board-decide)
    if (/(idea-start:|board-brief|board-add|board-touch-user:|board-remove:|board-decide|board-ask|the user answered a round)/.test(said)) {
      const tool = (t: string, args: object) => drydock('tools.call', { tool: t, args });
      const show = (r: any) => r.error ?? JSON.stringify(r.result);
      const st = /idea-start:(\S+)/.exec(said);
      if (st) {
        const r = await tool('ideaboard.start', { title: st[1].replace(/_/g, ' '), question: 'Is it worth doing?' });
        const q = r.result?.question;
        if (r.result?.card) await drydock('home.showCard', r.result.card);
        const a = r.result ? await tool('ideaboard.add', { idea: r.result.idea, items: [{ kind: 'note', text: 'Regulars ask for parts', about: q, ref: 'n' }, { kind: 'source', text: 'Online buyers can cancel within 14 days', url: 'https://www.gov.uk/', source: 'gov.uk', about: q, ref: 's' }, { kind: 'option', text: 'Click and collect', near: q, ref: 'o' }], links: [{ from: q, to: 'o', label: 'one way' }, { from: 's', to: 'o' }] }) : r;
        await say(`\nStarted: ${show(r)} / ${show(a)}`);
      }
      if (said.includes('board-brief')) await say(`\nBoard: ${texts.slice(0, -1).find((t) => t.includes('on its board')) ?? 'none'}`);
      if (said.includes('board-add')) {
        const loose = await tool('ideaboard.add', { items: [{ kind: 'point', text: 'Loose' }] });
        await say(`\nLoose: ${show(loose)}`);
        const r = await tool('ideaboard.add', { items: [{ kind: 'risk', text: 'Stock ties up cash', general: true }, { kind: 'frame', text: 'Research', ref: 'f' }, { kind: 'source', text: 'Chains deliver fast', in: 'f' }] });
        await say(`\nAdded: ${show(r)}`);
      }
      for (const m of said.matchAll(/board-touch-user:(\S+)/g)) {
        const u = await tool('ideaboard.update', { items: [{ id: m[1], text: 'Mine now' }] });
        const r = await tool('ideaboard.remove', { ids: [m[1]], why: 'Not needed' });
        await say(`\nTouched: ${show(u)} / ${show(r)}`);
      }
      for (const m of said.matchAll(/board-remove:(\S+)/g)) {
        const bare = await tool('ideaboard.remove', { ids: [m[1]] });
        const r = await tool('ideaboard.remove', { ids: [m[1]], why: 'Tyres are too bulky to post' });
        await say(`\nRemoved: ${show(bare)} / ${show(r)}`);
      }
      if (said.includes('board-decide')) {
        const board = (await tool('ideaboard.read', {})).result;
        const option = board.items.find((i: any) => i.kind === 'option');
        const a = await tool('ideaboard.decide', { item: option.id });
        const b = await tool('ideaboard.decide', { text: 'Which supplier?', open: true });
        await say(`\nDecided: ${show(a)} / ${show(b)}`);
      }
      if (said.includes('board-ask')) {
        const r = await tool('ideaboard.ask', { question: 'How will customers pay?', options: [{ text: 'Card', then: { question: 'Which card provider?', options: ['Stripe', 'Square'], settles: true } }, 'Invoice', 'Both'], multiple: true });
        await say(`\nAsked: ${show(r)}`);
      }
      // told the user answered: a follow-up on the question answered, with answers to pick from
      if (said.includes('the user answered a round') && said.includes('How will customers pay?')) {
        const board = (await tool('ideaboard.read', {})).result;
        const q = board.items.find((i: any) => i.text === 'How will customers pay?');
        const r = await tool('ideaboard.ask', { question: 'Who sends the invoices?', options: ['We do', 'The accountant'], follows: q.id });
        const b = await tool('ideaboard.brief', { understood: 'An online parts shop for the garage, paid by card (Stripe) or invoice for trade.', build: ['A parts catalogue with click and collect', 'Card checkout with Stripe', 'Invoices for trade customers'] });
        await say(`\nFollowed up: ${show(r)} / ${show(b)}`);
      }
      return { stopReason: 'end_turn' };
    }
    // on a card: what Board told it (card-brief), tick or untick criteria (check:2, uncheck:1), try to tick by saving the card, or finish it
    if (/(card-brief|check:\d|check-bare:\d|tick-by-save|finish-card)/.test(said)) {
      const tool = (t: string, args: object) => drydock('tools.call', { tool: t, args });
      const scope = (await drydock('profiles.me', {})).profile?.scope as string;
      const id = scope?.slice('cards/'.length);
      if (said.includes('card-brief')) await say(`\nBrief: ${texts.slice(0, -1).find((t) => t.includes('Acceptance criteria')) ?? 'none'}`);
      for (const m of said.matchAll(/(un)?check:(\d+)(?:@(\w+))?/g)) {
        const r = await tool('board.check', { item: Number(m[2]), done: !m[1], ...(m[1] ? {} : { evidence: 'ran npm test: booking.test.ts, 12 passing' }), ...(m[3] ? { card: m[3] } : {}) });
        await say(`\nChecked: ${r.error ?? JSON.stringify(r.result)}`);
      }
      // check-bare:<n>: tick with no evidence (refused)
      for (const m of said.matchAll(/check-bare:(\d+)/g)) {
        const r = await tool('board.check', { item: Number(m[1]) });
        await say(`\nChecked bare: ${r.error ?? JSON.stringify(r.result)}`);
      }
      if (said.includes('tick-by-save')) {
        const c = await drydock('entities.get', { collection: 'cards', id });
        const r = await drydock('entities.save', { collection: 'cards', id, props: { ...c.props, criteria: c.props.criteria.map((x: object) => ({ ...x, done: true })) } });
        await say(`\nSaved: ${r.error ?? 'ok'}`);
      }
      if (said.includes('finish-card')) {
        const r = await tool('board.move', { id, to: 'done', force: true });
        const c = await drydock('entities.get', { collection: 'cards', id });
        const s2 = await drydock('entities.save', { collection: 'cards', id, props: { ...c.props, lane: 'done' } });
        await say(`\nFinished: ${r.error ?? 'moved'} / ${s2.error ?? 'saved'}`);
      }
      return { stopReason: 'end_turn' };
    }
    // work held for review: write files in the card's worktree (write:a.txt=text), hold note edits (edit-note:id=text), submit;
    // a reviewer approves, or sends back what says needs-work; a worker sent back does what the comment says and submits again
    // told the checks failed: it looks, and does not submit the same work again
    if (prompt.includes('The checks failed on v')) {
      await say('Looked at the failing check.');
      return { stopReason: 'end_turn' };
    }
    // told its branch conflicts with the target: it merges the target in, keeping its own side, and submits again
    const conflict = /now conflicts with (\S+) in /.exec(prompt);
    if (conflict) {
      execFileSync('git', ['-C', cwd, '-c', 'user.name=Fake', '-c', 'user.email=fake@x', 'merge', '-q', '--no-edit', '-X', 'ours', conflict[1]]);
      const r = await drydock('changes.submit', { summary: `Merged ${conflict[1]} and resolved` });
      await say(`\nResolved: ${r.error ?? `v${r.version} ${r.status}`}`);
      return { stopReason: 'end_turn' };
    }
    if (/(write:|edit-note:|submit:)/.test(said) || prompt.includes('for your review') || prompt.includes('then `submit` again')) {
      for (const m of said.matchAll(/write:(\S+?)=([^\s.,]+)/g)) writeFileSync(join(cwd, m[1]), `${m[2].replace(/_/g, ' ')}\n`);
      for (const m of said.matchAll(/edit-note:(\S+?)=([^\s.,]+)/g)) {
        const r = await drydock('entities.save', { collection: 'notes', id: m[1], props: {}, body: m[2].replace(/_/g, ' ') });
        await say(`\nEdited: ${r.error ?? r.hash}`);
      }
      if (prompt.includes('for your review')) {
        const back = prompt.includes('needs-work');
        const r = await drydock('changes.review', back ? { verdict: 'changes', comments: 'Name the field write:form.txt=Booking_form_v2' } : { verdict: 'approve', comments: '' });
        await say(`\nReviewed: ${r.error ?? r.status}`);
      } else if (said.includes('submit:') || prompt.includes('then `submit` again')) {
        const summary = said.includes('submit:') ? said.slice(said.lastIndexOf('submit:') + 7).split('\n')[0].trim() : 'Made the changes asked for.';
        const r = await drydock('changes.submit', { summary });
        await say(`\nSubmitted: ${r.error ?? `v${r.version} ${r.status}`}`);
      }
      return { stopReason: 'end_turn' };
    }
    // Release's capture brief with the cue release-capture in its note: write two screens, hand them back;
    // release-capture-fails: say why it can't
    if (prompt.includes('Release asks for the app') && prompt.includes('release-capture')) {
      if (prompt.includes('release-capture-fails')) {
        const r = await drydock('tools.call', { tool: 'release.capture', args: { failed: 'There is no iOS simulator on this machine: install Xcode, then ask again.' } });
        await say(`\nCapture: ${r.error ?? 'reported'}`);
        return { stopReason: 'end_turn' };
      } else {
        const { encodePng } = await import('../../packages/release/src/ported/png.js');
        execFileSync('mkdir', ['-p', join(cwd, 'screenshots', 'release')]);
        const paths: string[] = [];
        for (const [i, id] of ['01-hook', '02-how'].entries()) {
          const w = 660, h = 1434;
          const px = new Uint8Array(w * h * 3);
          for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px.set([(x * 255) / w, (y * 255) / h, i * 120], (y * w + x) * 3);
          writeFileSync(join(cwd, 'screenshots', 'release', `iphone-6.9_${id}.png`), encodePng(px, w, h, 3));
          paths.push(`screenshots/release/iphone-6.9_${id}.png`);
        }
        const r = await drydock('tools.call', { tool: 'release.screens', args: { paths } });
        await say(`\nCaptured: ${r.error ?? JSON.stringify(r.result?.attached)}`);
      }
      return { stopReason: 'end_turn' };
    }
    // woken to act on reports: roll the first one up
    // (a wake in a workspace carries its thread first: the wake itself is what follows it)
    const wake = prompt.slice(Math.max(0, prompt.lastIndexOf('\nYou are the ') + 1));
    const woken = /^You are the (lead|senior|reviewer|worker) of ([^.]+)\. Since you last looked:/.exec(wake);
    if (woken && !/(delegate-card:|report:|touch-|block-card:|make-note|run-command:|use-tool:|edit-file:|slow)/.test(wake)) {
      const first = /reports: ([^(\n]+)/.exec(wake)?.[1]?.trim() ?? /The user says in [^:]+: (.+)/.exec(wake)?.[1] ?? 'nothing';
      const r = await drydock('scopes.report', { headline: `Rolled up: ${first}`, summary: `As ${woken[1]} of ${woken[2]}.` });
      await say(`Woken as ${woken[1]}: ${r.error ?? `reported to ${r.to}`}`);
      return { stopReason: 'end_turn' };
    }
    // woken with a question from an agent below ("<name>, <role> on <scope>, asks you"): its plan, [Name=act;…], says what this agent
    // does: answer, up (pass it up with the same questions: the default), silent (end without a word) or fail (the run fails)
    if (/^.+?, \w+ on .+?, asks you/m.test(prompt)) {
      const me = String((await drydock('profiles.me', {})).profile?.name ?? '');
      // from the question on: what comes before it (the main agent's digest) may quote other plans
      const plan = /\[([^\]]*)\]/.exec(prompt.slice(prompt.search(/^.+?, \w+ on .+?, asks you/m)))?.[1] ?? '';
      const act = plan.split(';').map((x) => x.split('=')).find(([who]) => who && me.includes(who))?.[1] ?? 'up';
      if (act === 'silent') return { stopReason: 'end_turn' };
      if (act === 'fail') throw new Error('the model is unavailable');
      if (act === 'answer') {
        const r = await drydock('home.reply', { text: `Postgres, says ${me}` });
        await say(`Answered: ${r.error ?? r.post}`);
      } else {
        const questions = [...prompt.matchAll(/^\d+\. (.+?)(?: \((one|one or more) of: (.+)\))?$/gm)].map((m) => ({ question: m[1], options: m[3] ? m[3].split(' / ') : [], multiple: m[2] === 'one or more' }));
        const r = await drydock('home.ask', { questions });
        await say(`Passed up: ${r.error ?? r.post}`);
      }
      return { stopReason: 'end_turn' };
    }
    // Tech spec: spec-start:<note|full>, spec-text:<good|thin>, spec-decide, spec-submit, spec-confirm (submit, checked), spec-review:<approve|changes|changes-long|nits>,
    // spec-drift:<n>, spec-context (what Tech spec told it), memory-check, read-brief, delegate-to:<Agent>:<scope> <task> (delegate-fresh-to: without its memory)
    // post-progress: an update with its technical detail, and something to read later (R1)
    if (said.includes('post-progress')) {
      await drydock('home.post', { text: 'Packages resolved', line: true, detail: 'pub get: 142 resolved' });
      await drydock('home.post', { text: 'Push notifications plan drafted', fyi: true });
    }
    // post-jargon: a progress line that is not plain, twice: sent back once, then taken (R4)
    if (said.includes('post-jargon')) {
      for (let i = 0; i < 2; i++) {
        const r = await drydock('home.post', { text: 'Merged the branch into the worktree', line: true, detail: 'git merge main' });
        await say(`\nPost ${i + 1}: ${r.error ?? 'posted'}`);
      }
    }
    if (/(spec-start:|spec-text:|spec-decide|spec-submit|spec-confirm|spec-review:|spec-drift:|spec-context|memory-check|delegate-(fresh-)?to:|read-brief)/.test(said)) {
      const tool = (t: string, args: object) => drydock('tools.call', { tool: t, args });
      const out = (label: string, r: any) => say(`\n${label}: ${r.error ?? JSON.stringify(r.result ?? r)}`);
      if (said.includes('read-brief')) {
        const r = await drydock('workspaces.brief', {});
        await say(`\nBrief: ${r.error ?? `of ${r.name}, ${r.text.length} characters`}`);
      }
      if (said.includes('memory-check')) await say(`\nMemory: ${[system ?? '', ...texts.slice(0, -1)].some((t) => t.includes('## Your memory')) ? 'given' : 'none'}`);
      if (said.includes('spec-context')) await say(`\nSpec context: ${texts.slice(0, -1).find((t) => /Tech specs:|The tech spec:|follows the approved tech spec/.test(t))?.replace(/\n/g, ' ') ?? 'none'}`);
      const st = /spec-start:(\w+)/.exec(said);
      if (st) await out('Spec started', await tool('techspec.start', { title: 'Garage bookings', size: st[1] }));
      const tx = /spec-text:(\w+)/.exec(said);
      if (tx) {
        const full = ['Context', 'Goals and non-goals', 'Design', 'Alternatives', 'Risks', 'Testing', 'Rollout', 'Open questions'].map((h) => `## ${h}\nAbout ${h.toLowerCase()}.`).join('\n\n');
        await out('Spec written', await tool('techspec.write', { text: tx[1] === 'good' ? full : '## Context\nA garage.\n\n## Design\nA site.', summary: 'A booking site on Postgres.' }));
      }
      if (said.includes('spec-decide')) await out('Decided', await tool('techspec.decide', { title: 'Postgres for bookings', context: 'Bookings need transactions.', options: [{ name: 'Postgres', pros: 'transactions' }, { name: 'SQLite', cons: 'one writer' }], decision: 'Postgres: several staff book at once.', consequences: 'A database to run.' }));
      if (said.includes('spec-submit')) await out('Spec submitted', await tool('techspec.submit', { summary: 'A booking site on Postgres.' }));
      if (said.includes('spec-confirm')) await out('Spec confirmed', await tool('techspec.submit', { summary: 'A booking site on Postgres.', checked: true }));
      // changes-long: a finding longer than a wake may quote; nits: a nit alone
      for (const rv of said.matchAll(/spec-review:([\w-]+)/g)) {
        const args = rv[1] === 'approve' ? { verdict: 'approve', comments: 'Sound. Watch the slot rules.' } : rv[1] === 'nits' ? { verdict: 'changes', findings: [{ severity: 'nit', what: 'Shorter Context.' }] } : { verdict: 'changes', findings: [{ severity: 'blocker', what: `Say how double bookings are prevented.${rv[1] === 'changes-long' ? ' Also check the clock change.'.repeat(200) : ''}`, where: 'Design' }] };
        await out('Spec reviewed', await tool('techspec.review', args));
      }
      const dr = /spec-drift:(\d+)/.exec(said);
      if (dr) await out('Drifted', await tool('techspec.drift', { differences: Array.from({ length: Number(dr[1]) }, (_, i) => ({ kind: i ? 'shortcut' : 'missing', what: i ? 'Opening hours are hard-coded.' : 'No reminder emails.', where: 'Design' })) }));
      const dl = /delegate-(fresh-)?to:(\w+):(\S+)\s+([^\n]*)/.exec(said);
      if (dl) {
        const r = await drydock('home.delegate', { agent: dl[2], task: dl[4], scope: dl[3], ...(dl[1] ? { fresh: true } : {}) });
        await say(`\nDelegated on ${dl[3]}: ${r.error ?? r.session ?? `queued (${r.queued})`}`);
      }
    }
    // a workspace's PM: the Brief, the team, verticals (words_with_underscores become spaces)
    if (said.includes('The user says:') && /(brief:|submit-brief|propose-team|propose-member:|propose-vertical:|propose-workspace:|vertical-team:|lead-member|plan-it|plan-too-big|plan-thin|plan-revise|split:|approve-own-plan)/.test(said)) {
      const tool = (t: string, args: object) => drydock('tools.call', { tool: t, args });
      const card = (title: string, size: string, vertical?: string) => ({ title, size, what: `Build ${title.toLowerCase()}, so that the garage can take bookings online.`, where: 'src/', verify: 'npm test', criteria: ['tests pass'], done: 'it works', ...(vertical ? { vertical } : {}) });
      if (said.includes('plan-it') || said.includes('plan-too-big')) {
        const big = said.includes('plan-too-big');
        const r = await tool('plan.propose', {
          title: 'Garage bookings',
          phases: [
            { key: 'foundations', name: 'Foundations', goal: 'An empty site runs online.', cards: [card('Stack and hosting', 'S'), card('Booking data model', big ? 'XL' : 'M')] },
            { key: 'booking', name: 'Customer booking', goal: 'A customer can book an MOT.', dependsOn: ['foundations'], cards: [card('Slot rules', 'M'), card('Booking page', 'M')] },
            { key: 'admin', name: 'Staff admin', goal: 'Staff manage bookings.', dependsOn: ['booking'], cards: [card('Bookings list', 'S', 'Admin')] },
            { key: 'reminders', name: 'Reminders', goal: 'Customers get a reminder.', dependsOn: ['booking'], cards: [card('Send the SMS', 'S')] },
          ],
        });
        await say(`\nPlanned: ${r.error ?? JSON.stringify(r.result)}`);
      }
      // plan-thin: cards that say too little (no where, a one-word what, a bug with no repro)
      if (said.includes('plan-thin')) {
        for (const c of [{ ...card('Booking page', 'S'), where: undefined }, { ...card('Booking page', 'S'), what: 'Build it.' }, { ...card('Slots overlap', 'S'), kind: 'bug' }]) {
          const r = await tool('plan.propose', { title: 'Thin', phases: [{ key: 't', name: 'Thin', goal: 'Something works.', cards: [c] }] });
          await say(`\nThin: ${r.error ?? 'accepted'}`);
        }
      }
      if (said.includes('plan-revise')) {
        const r = await tool('plan.revise', { title: 'Reminders first', why: 'The garage wants reminders sooner.', phases: [{ key: 'reminders2', name: 'Reminders', goal: 'Customers get a reminder.', dependsOn: ['foundations'], cards: [card('Send the SMS', 'S')] }] });
        await say(`\nRevised: ${r.error ?? JSON.stringify(r.result)}`);
      }
      const sp = /split:(\S+)/.exec(said);
      if (sp) {
        const r = await tool('plan.split_card', { card: sp[1], into: [card('Part one', 'S'), card('Part two', 'XS')] });
        await say(`\nSplit: ${r.error ?? JSON.stringify(r.result)}`);
      }
      if (said.includes('approve-own-plan')) {
        const plans = await drydock('entities.query', { collection: 'plans', where: { status: 'proposed' } });
        const r = await tool('plan.approve', { plan: plans[0]?.id ?? 'none' });
        await say(`\nApproved my own plan: ${r.error ?? 'yes'}`);
      }
      const pmem = /propose-member:(\S+):(\w+)/.exec(said);
      if (pmem) {
        const r = await drydock('pm.proposeMembers', { members: [{ name: pmem[1].replace(/_/g, ' '), role: pmem[2], soul: 'Does the job well.' }] });
        await say(`\nProposed a member: ${r.error ?? 'asked'}`);
      }
      if (said.includes('lead-member')) {
        const r = await drydock('pm.proposeMembers', { members: [{ name: 'Boss', role: 'lead', soul: 'Leads.' }] });
        await say(`\nProposed a lead: ${r.error ?? 'asked'}`);
      }
      const pw = /propose-workspace:(\S+)/.exec(said);
      if (pw) {
        const r = await drydock('home.proposeWorkspace', { name: pw[1].replace(/_/g, ' '), description: 'A shop for parts.', folder: { mode: 'new' }, context: 'The user wants to sell car parts online, UK only, from January.' });
        await say(`\nProposed a workspace: ${r.error ?? 'asked'}`);
      }
      const vt = /vertical-team:(\S+)/.exec(said);
      if (vt) {
        const r = await drydock('pm.proposeTeam', {
          vertical: vt[1].replace(/_/g, ' '),
          why: 'The app has grown.',
          members: [
            { name: 'Wes', role: 'worker', soul: 'Builds screens.' },
            { name: 'Mo', role: 'lead', soul: 'Leads the app.' },
          ],
        });
        await say(`\nProposed a vertical team: ${r.error ?? 'asked'}`);
      }
      const m = /(?:^|\s)brief:(\S+)/.exec(said);
      if (m && !said.includes('submit-brief:')) {
        const r = await drydock('pm.writeBrief', { text: `# Brief\n\n## Goal\n${m[1].replace(/_/g, ' ')}\n` });
        await say(`\nBrief: ${r.error ?? 'written'}`);
      }
      if (said.includes('submit-brief')) {
        const r = await drydock('pm.submitBrief', { summary: 'Bookings for the garage.' });
        await say(`\nSubmitted the Brief: ${r.error ?? 'asked'}`);
      }
      if (said.includes('propose-team')) {
        const r = await drydock('pm.proposeMembers', {
          why: 'To build the booking site.',
          members: [
            { name: 'Cy', role: 'reviewer', soul: 'Reviews what is built.' },
            { name: 'Ana', role: 'senior', soul: 'Builds the site.', why: 'Someone has to lead the build.' },
            { name: 'Ben', role: 'worker', soul: 'Writes the forms and their tests.' },
            { name: 'Dee', role: 'worker', soul: 'Writes the copy.' },
          ],
        });
        await say(`\nProposed the team: ${r.error ?? 'asked'}`);
      }
      const v = /propose-vertical:(\S+)/.exec(said);
      if (v) {
        const r = await drydock('pm.proposeVertical', { name: v[1].replace(/_/g, ' '), why: 'A new line of work.' });
        await say(`\nProposed a vertical: ${r.error ?? 'asked'}`);
      }
      return { stopReason: 'end_turn' };
    }
    if (said.includes('delegate-card:')) {
      const [scope, ...task] = said.slice(said.lastIndexOf('delegate-card:') + 14).trim().split(' ');
      const r = await drydock('home.delegate', { agent: 'Dev', task: task.join(' '), scope });
      await say(`\nDelegated on ${scope}: ${r.error ?? r.session ?? `queued (${r.queued})`}`);
    } else if (said.includes('report:')) {
      const headline = said.slice(said.lastIndexOf('report:') + 7).split('\n')[0].trim();
      const blocking = headline.includes('blocked');
      const r = await drydock('scopes.report', { headline, summary: 'Did the work.', issues: blocking ? [{ text: 'No Stripe test key', blocking: true, needs: 'user' }] : [] });
      await say(`\nReported: ${r.error ?? r.to}`);
    }
    // block-card:<id> [why…]: it marks its card blocked, with the reason when it gives one
    const bc = /block-card:(\S+)(?: ([^\n]+))?/.exec(said);
    if (bc) {
      const c = await drydock('entities.get', { collection: 'cards', id: bc[1] });
      const r = await drydock('entities.save', { collection: 'cards', id: bc[1], props: { ...c.props, blocked: true, ...(bc[2] ? { blockedWhy: bc[2] } : {}) } });
      await say(`\nBlocked: ${r.error ?? 'saved'}`);
    }
    if (said.includes('touch-other:') || said.includes('touch-own:')) {
      const other = said.includes('touch-other:');
      const arg = said.slice(said.lastIndexOf(other ? 'touch-other:' : 'touch-own:') + (other ? 12 : 10)).trim().split(/\s/)[0];
      const r = other
        ? await drydock('entities.save', { collection: 'cards', props: { title: 'Sneaky', workspace: arg, lane: 'backlog' } })
        : await drydock('entities.save', { collection: 'cards', id: arg, props: { title: 'Wire the booking form', workspace: said.match(/workspace=(\S+)/)?.[1], lane: 'in_review' } });
      await say(`\nTouch: ${r.error ?? 'saved'}`);
    }
    if (said.includes('delegate:')) {
      const r = await drydock('home.delegate', { agent: 'Helper', task: prompt.slice(prompt.lastIndexOf('delegate:') + 9).trim() });
      await say(`\nDelegated: ${r.error ?? r.session}`);
    }
    if (said.includes('pkgcard:')) {
      const score = Number(said.slice(said.lastIndexOf('pkgcard:') + 8).trim());
      const r = await drydock('home.showCard', { package: 'cardkit', kind: 'score', data: { score }, summary: `Score ${score}` });
      const bad = await drydock('home.showCard', { package: 'cardkit', kind: 'score', data: { score: 'high' }, summary: 'x' });
      const findings = await drydock('home.showCard', { kind: 'findings', data: { title: 'Checks', items: [{ severity: 'high', text: 'No tests', where: 'src/a.ts' }] }, summary: '1 finding' });
      await say(`\nPkgcard: ${r.error ?? 'shown'} / ${bad.error ?? 'shown'} / ${findings.error ?? 'shown'}`);
    } else if (said.includes('card:')) {
      const r = await drydock('home.showCard', { kind: 'text', data: { title: 'Note', body: prompt.slice(prompt.lastIndexOf('card:') + 5).trim() }, summary: 'A highlighted note' });
      const bad = await drydock('home.showCard', { kind: 'nonsense', data: {}, summary: 'x' });
      await say(`\nCard: ${r.error ?? 'shown'} / ${bad.error ?? 'shown'}`);
    }
    // ask-user: two questions on a card (ask_user), the second with several answers allowed
    if (said.includes('ask-user')) {
      const r = await drydock('home.ask', { questions: [{ question: 'Which database?', options: ['Postgres', 'SQLite'] }, { question: 'Who signs off?', options: ['Me', 'The client'], multiple: true }] });
      await say(`\nAsked: ${r.error ?? r.post}`);
    }
    // request-access: <JSON>: ask the user for what the sandbox refused (request_access)
    const access = /request-access: (\{.*\})/.exec(said);
    if (access) {
      const r = await drydock('workspaces.requestAccess', JSON.parse(access[1]));
      await say(`\nAccess: ${r.error ?? `${r.post ?? 'none'} ${r.note}`}`);
    }
    // instructions-has: <text>: is it in what the agent was told (its system prompt, or the preamble before the first prompt)?
    const toldCue = /instructions-has: (.+)/.exec(said);
    if (toldCue) await say(`\nTold: ${[system ?? '', ...texts.slice(0, -1)].some((t) => t.includes(toldCue[1].trim())) ? 'yes' : 'no'}`);
    // ask-up:<plan>: the same two questions, the first carrying a plan for those it reaches (see above)
    if (prompt.includes('The user says:') && said.includes('ask-up:')) {
      const plan = said.slice(said.lastIndexOf('ask-up:') + 7).split(/\s/)[0];
      const r = await drydock('home.ask', { questions: [{ question: `Which database? [${plan}]`, options: ['Postgres', 'SQLite'] }, { question: 'Who signs off?', options: ['Me', 'The client'], multiple: true }] });
      await say(`\nAsked up: ${r.error ?? r.post}`);
    }
    if (said.includes('remember:')) {
      const r = await drydock('profiles.propose', { kind: 'memory', text: prompt.slice(prompt.lastIndexOf('remember:') + 9).trim() });
      await say(`\nRemembered: ${r.error ?? r.status}`);
    }
    if (said.includes('break')) {
      await client.notify(methods.client.session.update, { sessionId: params.sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'b1', title: 'npm run build', kind: 'execute', status: 'in_progress' } });
      await client.notify(methods.client.session.update, { sessionId: params.sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'b1', status: 'failed' } });
    }
    await client.notify(methods.client.session.update, { sessionId: params.sessionId, update: { sessionUpdate: 'usage_update', used: Number(/context-tokens:(\d+)/.exec(said)?.[1] ?? 1234), size: 200000, cost: { amount: 0.42, currency: 'USD' } } });
    if (/\bask (first|to edit|before)\b/.test(said)) {
      await client.notify(methods.client.session.update, { sessionId: params.sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Edit plan.md', kind: 'edit', status: 'pending' } });
      const r = await client.request(methods.client.session.requestPermission, {
        sessionId: params.sessionId,
        toolCall: { toolCallId: 't1', title: 'Edit plan.md', kind: 'edit' },
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }],
      });
      await client.notify(methods.client.session.update, { sessionId: params.sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: r.outcome.outcome === 'selected' && r.outcome.optionId === 'allow' ? 'completed' : 'failed' } });
      await say(`\nPermission: ${r.outcome.outcome === 'selected' ? r.outcome.optionId : 'cancelled'}`);
    }
    // say-env: <NAME>: whether the agent's environment has it (keys' variables must not be there)
    const envName = /say-env: ([A-Za-z_]+)/.exec(said)?.[1];
    if (envName) await say(`\nEnv ${envName}: ${process.env[envName] === undefined ? 'unset' : 'set'}`);
    // told: <words_with_underscores>: whether its instructions say them
    const told = /told: (\S+)/.exec(said)?.[1];
    if (told) await say(`\nTold ${told}: ${[system ?? '', ...texts.slice(0, -1)].some((t) => t.includes(told.replace(/_/g, ' '))) ? 'yes' : 'no'}`);
    // use-tool: <title> [<JSON args>]: ask to use a tool (as Claude Code names Drydock's: mcp__drydock__ask_user)
    const useTool = /use-tool: (\S+)(?: (\{.*\}))?/.exec(said);
    if (useTool) {
      const r = await client.request(methods.client.session.requestPermission, {
        sessionId: params.sessionId,
        toolCall: { toolCallId: 't3', title: useTool[1], kind: 'other', ...(useTool[2] ? { rawInput: JSON.parse(useTool[2]) } : {}) },
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }],
      });
      await say(`\nTool: ${r.outcome.outcome === 'selected' ? r.outcome.optionId : 'cancelled'}`);
    }
    // call-tool: <package tool> <JSON args>: call it through Drydock's API with the session's own token
    const callTool = /call-tool: (\S+) (\{.*\})/.exec(said);
    if (callTool) {
      const r = await drydock('tools.call', { tool: callTool[1], args: JSON.parse(callTool[2]) });
      await say(`\nCalled: ${r.error ?? JSON.stringify(r.result)}`);
    }
    // edit-file: <path>: ask to edit a file, as Claude Code does
    const editFile = /edit-file: (\S+)/.exec(said)?.[1];
    if (editFile) {
      const r = await client.request(methods.client.session.requestPermission, {
        sessionId: params.sessionId,
        toolCall: { toolCallId: 't4', title: `Edit ${editFile}`, kind: 'edit', rawInput: { file_path: editFile, old_string: 'a', new_string: 'b' } },
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }],
      });
      await say(`\nEdit: ${r.outcome.outcome === 'selected' ? r.outcome.optionId : 'cancelled'}`);
    }
    // run-command: <a shell command, to the end of the line>: ask to run it, as Claude Code does
    const command = /run-command: (.+)/.exec(said)?.[1];
    if (command) {
      const r = await client.request(methods.client.session.requestPermission, {
        sessionId: params.sessionId,
        toolCall: { toolCallId: 't2', title: command, kind: 'execute', rawInput: { command } },
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }],
      });
      await say(`\nCommand: ${r.outcome.outcome === 'selected' ? r.outcome.optionId : 'cancelled'}`);
    }
    // routed-to: where the engine was pointed (an OpenRouter option sets its address, key and model in the environment)
    if (said.includes('routed-to')) {
      const codex = JSON.parse(process.env.CODEX_CONFIG ?? '{}');
      const gateway = JSON.parse(process.env.DEFAULT_AUTH_REQUEST ?? '{}')._meta?.gateway;
      await say(`\nRouted: claude=${process.env.ANTHROPIC_BASE_URL ?? '-'} ${process.env.ANTHROPIC_MODEL ?? '-'} token=${process.env.ANTHROPIC_AUTH_TOKEN ? 'set' : '-'} codex=${gateway?.baseUrl ?? '-'} ${codex.model ?? '-'} key=${gateway?.headers?.Authorization ? 'set' : '-'}`);
    }
    // try-shell: <script>: run it in a shell, as an agent's own tool would, with no permission asked (what a sandbox must hold by itself)
    const shell = /try-shell: (.+)/.exec(said);
    if (shell) {
      let out: string;
      try {
        out = `ok ${execFileSync('/bin/sh', ['-c', shell[1]], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000 }).trim()}`;
      } catch (e) {
        out = `failed ${String((e as { stderr?: string }).stderr ?? e).trim().split('\n').at(-1)}`;
      }
      await say(`\nShell: ${out}`);
    }
    if (said.includes('note')) {
      const token = mcp!.env.find((e) => e.name === 'DRYDOCK_MCP_TOKEN')!.value;
      const home = mcp!.env.find((e) => e.name === 'DRYDOCK_HOME')!.value;
      const url = mcp!.env.find((e) => e.name === 'DRYDOCK_MCP_URL')?.value ?? JSON.parse(readFileSync(join(home, 'daemon.json'), 'utf8')).url;
      const res = await fetch(`${url}/rpc`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'entities.save', params: { collection: 'notes', id: 'From agent', props: {}, body: 'written by the agent' } }) });
      const out = await res.json();
      await say(`\nWrote: ${out.error ? out.error.message : out.result.id}`);
    }
    // use-skill:<name>[:<file>]: open a skill with the skill tool, as the MCP server would
    const useSkill = /use-skill:([\w-]+)(?::([\w./-]+))?/.exec(said);
    if (useSkill) {
      const r = await drydock('skills.load', { name: useSkill[1], ...(useSkill[2] ? { file: useSkill[2] } : {}) });
      await say(`\nSkill: ${r.error ? `refused: ${r.error}` : `${r.name} [${r.files.join(',')}] ${r.text.slice(0, 40)}`}`);
    }
    // a reply written over a few seconds, after two steps: what a conversation shows as it streams
    if (said.includes('stream-words')) {
      for (const [id, title] of [['r1', 'Read lib/main.dart'], ['r2', 'flutter test']]) {
        await client.notify(methods.client.session.update, { sessionId: params.sessionId, update: { sessionUpdate: 'tool_call', toolCallId: id, title, kind: id === 'r1' ? 'read' : 'execute', status: 'in_progress' } });
        await new Promise((r) => setTimeout(r, Number(process.env.FAKE_STREAM_MS ?? 400)));
        await client.notify(methods.client.session.update, { sessionId: params.sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed' } });
      }
      for (const word of 'Streamed: the tests pass, and the change is ready for the reviewer to look at.'.split(' ')) {
        await say(`${word} `);
        await new Promise((r) => setTimeout(r, Number(process.env.FAKE_STREAM_MS ?? 400) / 2));
      }
    }
    if (said.includes('slow')) {
      await new Promise<void>((r) => (cancelled = r));
      return { stopReason: 'cancelled' };
    }
    return { stopReason: 'end_turn' };
  })
  .connect(ndJsonStream(Writable.toWeb(process.stdout) as WritableStream<Uint8Array>, Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>));
