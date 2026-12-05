// How good a skill is at teaching an agent its job, by rules: free, instant,
// deterministic. 0-100, with one plain sentence per weakness saying what would
// fix it. It says nothing about safety (skill-checks.ts does that) and never
// affects approval, serving a skill or turning a package on.
//
// The rubric (points):
//   description  35  long enough to say what it does (10), says when to use it (20), not vague (5)
//   workflow     15  concrete steps (numbered, a checklist, or Step/Workflow headings)
//   examples     15  code blocks, worked examples, or the actual commands
//   checking     10  says how to check the work or what done looks like
//   specific     10  names files, tools, commands and formats (inline code, paths)
//   length       10  more than a few lines; long ones split into supporting files
//   structure     5  headings an agent can find its way by
//   minus 10 for a persona opening ("You are a senior …") instead of instructions,
//   minus 10 for template placeholders left in ([CUSTOMIZE], [TODO], lorem ipsum).
// Tuned on the 46 skills on one machine (Anthropic's, OpenAI's, plugins, the
// user's): under 75 means two real gaps, e.g. no "use when" and a persona.
import type { ReadSkill } from './skill-checks.js';

/** A skill scoring under this needs work. */
export const NEEDS_WORK = 75;

export interface Quality {
  score: number;
  needsWork: boolean;
  /** what is weak and what would fix it, the costliest first */
  findings: string[];
}

const TRIGGER = /\b(use (this|it|when|for|after|before|whenever|if|to)|when (the user|you|asked|working|a |an )|whenever|trigger(s|ed)? (on|when)|invoke when|applies when|read (this|it)( skill)? (before|when|whenever)|for (tasks|requests) (that|like|involving))/i;
const VAGUE = /\b(helps? with|various|anything|everything|all kinds of|general purpose|stuff|and more|etc\.?)\b/i;
const PERSONA = /^\s*(#[^\n]*\n\s*)*(you are (a|an|the)\b[^\n]{0,60}\b(senior|expert|world[- ]class|principal|lead|staff|seasoned|elite)|as an? (senior|expert)\b)/i;
const PLACEHOLDER = /\[(CUSTOMIZE|TODO|TBD|PLACEHOLDER|FILL[ _-]?IN)\b[^\]]*\]|\blorem ipsum\b/i;
const VERIFY = /\b(verify|verif(ies|ication)|check (that|the|it|your|each)|confirm (that|the|it)|validate|definition of done|done when|before (finishing|you finish|calling it done|reporting|returning)|success criteria|acceptance criteria|expected (output|result)|make sure (it|the|that|tests?)|tests? (pass|fail)|run the tests|self-check|quality gate|sanity check|checklist|proofread|review (it|the draft|against))\b/i;
const EXAMPLE_WORD = /(^#+ .*examples?\b|\bexamples?:|\be\.g\.|\bfor (example|instance)\b|^\s*(input|output|before|after):)/im;
const COMMAND = /`(npx?|npm|pnpm|yarn|bun|git|gh|python3?|pip|uv|node|docker|kubectl|curl|make|cargo|go|flutter|dart|tsc|eslint|pytest|bash|sh|cd|ls|cat|grep|rg|find|brew|claude|codex)\b[^`]*`/g;

const words = (t: string) => t.split(/\s+/).filter(Boolean).length;
const count = (t: string, re: RegExp) => [...t.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'))].length;

/** A skill's quality: score, whether it needs work, and what would make it better. */
export function qualityOf(s: ReadSkill): Quality {
  const lost: { points: number; why: string }[] = [];
  const miss = (points: number, why: string) => points > 0 && lost.push({ points, why });
  const fm = s.frontmatter ?? {};
  const desc = typeof fm.description === 'string' ? fm.description.trim() : '';
  const when = typeof fm.when_to_use === 'string' ? fm.when_to_use : '';
  const body = s.body;
  // what the agent can read: SKILL.md and its other text documents
  const docs = s.files.filter((f) => f.rel !== 'SKILL.md' && f.text !== null && /\.(md|markdown|txt)$/i.test(f.rel));
  const all = [body, ...docs.map((f) => f.text!)].join('\n');
  const prose = all.replace(/```[\s\S]*?```/g, '');
  const plain = prose.replace(/`[^`\n]*`/g, '');

  // the description: what it does, and when to use it
  if (!desc) miss(35, 'It has no description, so an agent cannot tell what it is for: add one saying what it does and when to use it.');
  else {
    if (desc.length < 40) miss(10, `The description is only ${desc.length} characters: say what the skill does in concrete terms (the task, the tools, the output).`);
    else if (desc.length < 80) miss(5, 'The description is short: name the task, the tools or formats it covers, and what it produces.');
    if (!TRIGGER.test(desc) && !TRIGGER.test(when)) miss(20, 'The description does not say when to use the skill: add "Use when …" with the requests or situations that should trigger it.');
    if (VAGUE.test(desc)) miss(5, `The description is vague ("${VAGUE.exec(desc)![0]}"): replace it with the specific tasks the skill covers.`);
  }

  // concrete steps
  const numbered = count(body, /^\s*\d+[.)]\s+\S/m);
  const checklist = count(body, /^\s*[-*] \[[ x]\]/m);
  const stepHeads = count(all, /^#+\s*(step\b|\d+[.)]|workflow|process|procedure|how to|instructions|quick ?start|usage)/im);
  if (numbered + checklist < 3 && !stepHeads) miss(numbered + checklist ? 8 : 15, 'It gives no clear steps: write the workflow as numbered steps an agent can follow in order.');

  // examples
  const fences = count(all, /^```/m) / 2;
  const commands = count(all, COMMAND);
  const exampleDocs = s.files.some((f) => /example/i.test(f.rel));
  if (!fences && !EXAMPLE_WORD.test(all) && !exampleDocs) miss(commands >= 3 ? 7 : 15, 'It has no examples: show a worked example (an input and the output wanted) or the exact commands or code to use.');
  else if (fences < 1 && commands < 3 && !exampleDocs) miss(5, 'Its examples are only mentioned: add a code block or a worked input and output.');

  // checking the work
  if (!VERIFY.test(prose)) miss(10, 'It never says how to check the work: add what "done" looks like and how to verify it (a test to run, a result to compare).');

  // specific names
  const specific = count(prose, /`[^`\n]{2,}`/g) + count(prose, /\b[\w-]+\.(json|ya?ml|toml|md|ts|tsx|js|py|sh|go|rs|sql|csv|html|css|xml|pdf|docx|xlsx|pptx)\b/gi);
  if (specific < 3) miss(10, 'It stays general: name the actual files, tools, commands and formats the agent should use (in `code` where they are literal).');
  else if (specific < 8) miss(4, 'It could be more specific: name more of the files, commands and formats involved.');

  // length and supporting files
  const n = words(body);
  if (n < 60) miss(10, `It is very thin (${n} words): an agent needs the steps, an example and how to check the result.`);
  else if (n < 150) miss(5, `It is short (${n} words): add the detail an agent would otherwise have to guess.`);
  else if (s.lines > 500 && !docs.length) miss(5, `SKILL.md is ${s.lines} lines with no supporting files: move reference detail into references/ and link to it.`);

  // structure
  const heads = count(body, /^#{1,4}\s+\S/m);
  if (heads < 2 && n >= 150) miss(heads ? 3 : 5, 'It has little structure: split it under headings (when to use, steps, examples, checking) so an agent can find its way.');

  if (PERSONA.test(body)) miss(10, 'It opens with a persona ("You are a senior …"): replace it with what to do, which is what an agent acts on.');
  if (PLACEHOLDER.test(plain)) miss(10, `It still holds template placeholders ("${PLACEHOLDER.exec(plain)![0].slice(0, 40)}"): fill them in with the real conventions or remove them.`);

  lost.sort((a, b) => b.points - a.points);
  const score = Math.max(0, 100 - lost.reduce((t, l) => t + l.points, 0));
  return { score, needsWork: score < NEEDS_WORK, findings: lost.map((l) => l.why) };
}
