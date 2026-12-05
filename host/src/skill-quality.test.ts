import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { readSkill } from './skill-checks.js';
import { NEEDS_WORK, qualityOf } from './skill-quality.js';
import { improvedFiles } from './skills.js';

const root = mkdtempSync(join(tmpdir(), 'drydock-quality-'));
after(() => rmSync(root, { recursive: true, force: true }));

function skill(name: string, md: string, files: Record<string, string> = {}) {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'SKILL.md'), md);
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), body);
  }
  return qualityOf(readSkill(dir));
}
const DESC = 'Formats TypeScript and Markdown files with prettier and reports what changed. Use when the user asks to format code or tidy a diff before a commit.';
const GOOD_BODY = `# Formatting with prettier

## Steps

1. Find the config: \`.prettierrc\` or the \`prettier\` key in \`package.json\`.
2. Run \`npx prettier --write <files>\` on the files named, or \`npx prettier --write .\` for all of them.
3. Run \`git diff --stat\` and report which files changed and by how many lines.

## Example

\`\`\`sh
npx prettier --write src/app.ts README.md
\`\`\`

Before: \`const a={b:1}\`. After: \`const a = { b: 1 };\`.

## Checking the work

Run \`npx prettier --check .\`: it must exit 0. Done when it passes and the diff holds only formatting changes.
When a file cannot be parsed, prettier names it and the line: fix the syntax first, or leave the file out and say so.
When the project has no config, use the defaults and tell the user, rather than creating a config file nobody asked for.
`;
const good = (desc = DESC, body = GOOD_BODY) => `---\nname: x\ndescription: ${desc}\n---\n${body}`;
const has = (q: { findings: string[] }, re: RegExp) => q.findings.some((f) => re.test(f));

describe('skill quality', () => {
  it('a thorough skill scores high and does not need work', () => {
    const q = skill('good', good());
    assert.ok(q.score >= 90, `${q.score}: ${q.findings.join(' | ')}`);
    assert.equal(q.needsWork, false);
  });

  it('a thin, vague skill scores low, needs work, and says what to fix, the costliest first', () => {
    const q = skill('thin', '---\nname: thin\ndescription: Helps with code.\n---\nBe careful and write good code.\n');
    assert.ok(q.score < NEEDS_WORK, String(q.score));
    assert.equal(q.needsWork, true);
    assert.match(q.findings[0], /does not say when to use/);
    for (const re of [/only \d+ characters/, /vague \("Helps with"\)/, /no clear steps/, /no examples/, /how to check the work/, /stays general/, /very thin/]) assert.ok(has(q, re), String(re));
  });

  it('a description without a trigger, or missing, costs the most', () => {
    assert.ok(has(skill('notrigger', good('Senior engineer owning formatting, linting and code style across TypeScript and Markdown projects in the team.')), /"Use when …"/));
    const none = skill('nodesc', `---\nname: nodesc\n---\n${GOOD_BODY}`);
    assert.match(none.findings[0], /no description/);
    assert.ok(none.score <= 65);
    assert.ok(!has(skill('whentouse', `---\nname: w\ndescription: Formats TypeScript and Markdown files with prettier, reporting changes.\nwhen_to_use: When the user asks to format code.\n---\n${GOOD_BODY}`), /when to use/), 'Claude Code’s when_to_use counts');
  });

  it('each body rule: steps, examples, checking, specifics, length, structure', () => {
    const prose = 'Formatting matters because readers scan code quickly and consistent layout helps them. '.repeat(20);
    const q = skill('prose', good(DESC, `# Formatting\n\n${prose}\n`));
    for (const re of [/no clear steps/, /no examples/, /how to check the work/, /stays general/, /little structure/]) assert.ok(has(q, re), String(re));
    assert.ok(has(skill('short', good(DESC, '# A\n\n## B\n\n1. Run `npx prettier --write .`\n2. Run `npx prettier --check .` and verify it passes.\n3. Report `git diff --stat`, e.g. `2 files changed`, and name each file such as `a.ts` and `b.md`.\n\n```sh\nnpx prettier --write .\n```\nThat is all there is to it, really, for most of the projects you will see on this machine and elsewhere.\n')), /It is short/));
    const long = skill('long', good(DESC, GOOD_BODY + 'More detail on one option of the formatter, and when it applies to a project.\n'.repeat(500)));
    assert.ok(has(long, /no supporting files: move reference detail into references\//));
    assert.ok(!has(skill('long2', good(DESC, GOOD_BODY + 'More detail on one option of the formatter.\n'.repeat(500)), { 'references/options.md': 'Options.' }), /supporting files/));
  });

  it('examples may live in supporting files', () => {
    assert.ok(!has(skill('exfile', good(DESC, GOOD_BODY.replace(/## Example[\s\S]*?## Checking/, '## Checking')), { 'references/examples.md': 'Input: x\nOutput: y\n' }), /no examples/));
  });

  it('a persona opening and template placeholders cost points; placeholders in code do not', () => {
    assert.ok(has(skill('persona', good(DESC, `# Formatter\n\nYou are a **Senior** formatting expert.\n\n${GOOD_BODY}`)), /persona/));
    assert.ok(has(skill('tmpl', good(DESC, `${GOOD_BODY}\n> [CUSTOMIZE]: put your team’s rules here.\n`)), /placeholders \("\[CUSTOMIZE\]"\)/));
    assert.ok(!has(skill('tmplcode', good(DESC, `${GOOD_BODY}\nWrite \`[TODO: name]\` where a name is missing.\n`)), /placeholders/));
  });

  it('is deterministic', () => {
    assert.deepEqual(skill('det', good()), skill('det', good()));
  });
});

describe('an improved skill, from the agent’s answer', () => {
  const file = (path: string, text: string) => `===== NEW FILE: ${path} =====\n${text}\n===== END FILE =====\n`;
  const md = (name: string) => `---\nname: ${name}\ndescription: x\n---\nBody`;
  it('reads the files between the markers, named by the new SKILL.md', () => {
    const out = improvedFiles(`Sure.\n${file('SKILL.md', md('fmt-ts'))}${file('./references/a.md', 'A')}`, 'fmt');
    assert.deepEqual(out, { folder: 'fmt-ts', files: [{ path: 'SKILL.md', text: `${md('fmt-ts')}\n` }, { path: 'references/a.md', text: 'A\n' }] });
  });
  it('refuses files outside the skill, no SKILL.md, the original’s name, or no files at all', () => {
    assert.throws(() => improvedFiles(file('SKILL.md', md('a')) + file('../evil.md', 'x'), 'b'), /outside the skill/);
    assert.throws(() => improvedFiles(file('/etc/x', 'x') + file('SKILL.md', md('a')), 'b'), /outside the skill/);
    assert.throws(() => improvedFiles(file('README.md', 'x'), 'b'), /no SKILL.md/);
    assert.throws(() => improvedFiles(file('SKILL.md', md('fmt')), 'fmt'), /kept the name/);
    assert.throws(() => improvedFiles('I could not do it.', 'fmt'), /expected form/);
  });
});
