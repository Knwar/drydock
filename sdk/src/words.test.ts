import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { accessWords, actionOf, plainProblems, stepWords } from './words.js';

describe('the plain-words check', () => {
  it('passes plain sentences', () => {
    for (const t of ['To download the Android tools Google publishes, so it can build the Android app', 'Builder is rebuilding the iPhone app; you can try it tonight.', 'All 18 tests pass, so the change is ready for your review.']) assert.deepEqual(plainProblems(t), [], t);
  });

  it('names each word from the list with what to say instead, and raw text that belongs in the detail', () => {
    assert.deepEqual(plainProblems('Merged the branch into the worktree'), ['“worktree”: say the agent’s copy of the project', '“branch”: say its changes']);
    assert.match(plainProblems('Calls mcp__drydock__delegate')[0], /internal name/);
    assert.match(plainProblems('Run `flutter build ios`')[0], /code in backticks/);
    assert.match(plainProblems('Changed lib/chat/receipts.dart')[0], /a file path/);
    assert.match(plainProblems('Needs analyzer >=7.0')[0], /version range/);
    assert.match(plainProblems('At commit 3f9a2c41b7e0d')[0] + plainProblems('At 3f9a2c41b7e0d').join(), /long id/);
  });

  it('does not take a word inside another for one from the list', () => {
    assert.deepEqual(plainProblems('A branchless design; landscape mode; tokens of thanks'), []);
  });
});

describe('a step in words', () => {
  it('says what it does, and keeps the exact step beside it', () => {
    assert.deepEqual(stepWords({ kind: 'tool', text: 'npm test -- --watch=false' }), { say: 'Running the tests', detail: 'npm test -- --watch=false' });
    assert.equal(stepWords({ kind: 'tool', text: 'flutter build ios --simulator' })?.say, 'Building the app');
    assert.equal(stepWords({ kind: 'tool', text: 'flutter pub get' })?.say, 'Installing packages');
    assert.equal(stepWords({ kind: 'tool', text: 'Read lib/app.dart' })?.say, 'Reading app.dart');
    assert.equal(stepWords({ kind: 'tool', text: 'Edit `pubspec.yaml`' })?.say, 'Changing pubspec.yaml');
    assert.equal(stepWords({ kind: 'tool', text: 'mcp__drydock__delegate' })?.say, 'Handing work to another agent');
    assert.equal(stepWords({ kind: 'tool', text: 'mcp__github__create_issue' })?.say, 'Using create issue (github)');
    assert.equal(stepWords({ kind: 'tool', text: 'rm -rf build' })?.say, 'Running a command');
    assert.deepEqual(stepWords({ kind: 'thought' }), { say: 'Thinking', detail: null });
  });

  it('says what an agent asks to do', () => {
    assert.equal(actionOf({ title: 'mcp__drydock__request_access' }), 'ask you for access');
    assert.equal(actionOf({ title: 'npm install', kind: 'execute' }), 'run a command');
  });
});

describe('Drydock’s own words', () => {
  it('an access request says what yes and no do, where it is taken back, all of it plain', () => {
    const site = accessWords({ agent: 'Builder', folder: null, domain: 'dl.google.com', say: null, why: 'gradle: 403' });
    assert.equal(site.question, 'Let Builder connect to dl.google.com?');
    assert.equal(site.forWhat, 'gradle: 403', 'no plain words from the agent: its technical why, as it is');
    const folder = accessWords({ agent: 'Builder', folder: '/Users/ann/caches/gradle', domain: null, say: 'To keep its downloads between runs', why: 'EPERM' });
    assert.equal(folder.question, 'Let Builder change files in “gradle”?');
    for (const w of [site, folder]) for (const k of ['question', 'yes', 'no', 'undo'] as const) assert.deepEqual(plainProblems(w[k]), [], `${k}: ${w[k]}`);
  });
});

describe('the glossary', () => {
  it('defines every word from the list, each in plain words', async () => {
    const { GLOSSARY, JARGON, meaningOf } = await import('./words.js');
    // a definition may name its own term; the rest of it is plain
    for (const g of GLOSSARY) {
      const own = [g.term, ...(g.also ?? [])].map((w) => w.toLowerCase());
      const left = plainProblems(g.means.replace(/mcp__\.?/, '')).filter((p) => !own.some((w) => p.toLowerCase().startsWith(`“${w}”`)));
      assert.deepEqual(left, [], `${g.term}: ${g.means}`);
    }
    for (const w of ['brief', 'card', 'vertical', 'sandbox', 'command guard', 'token', 'worktree', 'branch', 'commit', 'land', 'egress', 'session', 'MCP tool', 'exit code', 'bubblewrap']) assert.ok(meaningOf(w), w);
    assert.equal(meaningOf('banana'), null);
    assert.ok(JARGON.length > 0);
  });
});
