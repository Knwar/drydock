// A card's requirements became its description and its acceptance criteria: the "Done when: …" paragraph Plan wrote becomes the first criterion.
export default {
  collection: 'cards',
  version: 6,
  up: ({ requirements, ...card }) => {
    if (typeof requirements !== 'string' || !requirements.trim() || card.description) return card;
    const parts = requirements.split(/\n\s*\n/);
    const done = parts.filter((p) => /^Done when:/i.test(p.trim())).map((p) => p.trim().replace(/^Done when:\s*/i, ''));
    const description = parts.filter((p) => !/^Done when:/i.test(p.trim())).join('\n\n').trim();
    return { ...card, ...(description ? { description } : {}), ...(done.length ? { criteria: [...(card.criteria ?? []), ...done.map((text) => ({ text, done: false }))] } : {}) };
  },
};
