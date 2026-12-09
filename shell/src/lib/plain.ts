// What agents write for each other, made fit to show the user: no record ids, no scope paths, no Markdown marks.
// (The exact text stays where details are kept: the chat's "Everything", a card's Technical details.)

/** Drydock's record ids: "0mxciafp7f8beba8e". */
const ID = /\b0m[a-z0-9]{12,}\b/g;

/** A line for the user: ids and scope paths taken out, with the brackets and commas they leave behind. */
export function plain(text: string): string {
  return text
    .replace(/[*_`>#]/g, '')
    .replace(/\b(specs|cards|teams|workspaces|plans|phases|changesets|sessions)\/0m[a-z0-9]{12,}\b/g, '')
    .replace(/\(\s*(spec|card|plan|phase)\s+0m[a-z0-9]{12,}(,\s*v\d+)?\s*\)/gi, '')
    .replace(ID, '')
    .replace(/\(\s*[,;]?\s*\)/g, '')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** The first sentence of a text, whole (never cut in the middle); a long one ends at a word with "…". */
export function firstSentence(text: string, max = 220): string {
  const t = plain(text).replace(/\s+/g, ' ');
  const s = /^.+?[.!?](\s|$)/.exec(t)?.[0].trim() ?? t;
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : max).replace(/[,;:]$/, '')}…`;
}
