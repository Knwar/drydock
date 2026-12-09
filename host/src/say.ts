// The check a plain message from an agent is held to (docs/plain-language-plan.md,
// R4): a field the user reads first (a progress line, a report's headline, what
// an access request is for, a card's summary) has no word from the list and no
// raw text. A message that fails goes back to the agent once, with what to
// change; the next try is taken as it is, flagged rough, so an agent never loops
// on wording. A rule, not a model call: it costs nothing per message.
import { plainProblems } from '@drydock/sdk';

const KEEP = 500;

export class SayCheck {
  /** per session, the fields already sent back once */
  private bounced = new Map<string, Set<string>>();

  /**
   * `ok` with `rough` when it is taken (rough: it failed again after being sent
   * back); else the message that sends it back, naming what to change and where
   * the technical part goes.
   */
  check(session: string, field: string, text: string, detailField: string): { ok: true; rough: boolean } | { ok: false; message: string } {
    const problems = plainProblems(text);
    if (!problems.length) return { ok: true, rough: false };
    const sent = this.bounced.get(session) ?? new Set<string>();
    if (sent.has(field)) return { ok: true, rough: true };
    sent.add(field);
    this.bounced.set(session, sent);
    if (this.bounced.size > KEEP) this.bounced.delete(this.bounced.keys().next().value!);
    return { ok: false, message: `${field} is what the user reads first, so it is in plain words for someone who is not an engineer: ${problems.join('; ')}. Write ${field} again in plain words (what it means for the user), and put the exact technical part in ${detailField}. This is asked once: the next ${field} is posted as it is.` };
  }
}

/** One check for the daemon: what was sent back is remembered per session. */
export const sayCheck = new SayCheck();
