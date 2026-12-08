// A word you don't know is one hover away (docs/plain-language-plan.md, R5):
// Drydock's own terms show their plain line on hover or focus, and the glossary
// lists them all, reached from every "Technical details".
import { GLOSSARY, meaningOf } from '@drydock/sdk';
import type { ReactNode } from 'react';
import { href } from '../lib/router';

/** A term with its meaning on hover; plain text when the word is not in the glossary. */
export function Term({ word, children }: { word: string; children?: ReactNode }) {
  const means = meaningOf(word);
  if (!means) return <>{children ?? word}</>;
  return <abbr className="term" title={means} tabIndex={0}>{children ?? word}</abbr>;
}

/** The link under a Detail to the whole list. */
export const GlossaryLink = () => <a className="glossary-link" href={href('glossary')}>What do these words mean?</a>;

/** The glossary page: Drydock's own words first, then the technical ones a Detail uses. */
export function GlossaryView() {
  const own = GLOSSARY.filter((g) => g.own);
  const tech = GLOSSARY.filter((g) => !g.own);
  const list = (items: typeof GLOSSARY) => (
    <dl className="glossary">
      {items.map((g) => (
        <div key={g.term} id={g.term.toLowerCase().replace(/\W+/g, '-')}>
          <dt>{g.term}{g.also?.length ? <span className="muted"> · also {g.also.join(', ')}</span> : null}</dt>
          <dd>{g.means}</dd>
        </div>
      ))}
    </dl>
  );
  return (
    <div className="page">
      <h1>What the words mean</h1>
      <p className="muted">Drydock’s own words, and the technical ones you may see in Technical details.</p>
      <h2>Drydock’s words</h2>
      {list(own)}
      <h2>In technical details</h2>
      {list(tech)}
    </div>
  );
}

const OWN = GLOSSARY.filter((g) => g.own && g.term !== 'Technical details' && g.term !== 'Tests' && g.term !== 'Review' && g.term !== 'Change' && g.term !== 'Task');
const OWN_RE = new RegExp(`\\b(${OWN.map((g) => g.term.replace(/[.*+?^${}()|[\]\\’]/g, '\\$&')).join('|')})\\b`, 'g');

/** A sentence with Drydock's own terms in it marked, each with its meaning on hover; only the first of each. */
export function Termed({ text }: { text: string }) {
  const seen = new Set<string>();
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(OWN_RE)) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    out.push(text.slice(last, m.index), <Term key={m.index} word={m[1]} />);
    last = m.index! + m[1].length;
  }
  out.push(text.slice(last));
  return <>{out}</>;
}
