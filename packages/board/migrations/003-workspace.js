// Projects became workspaces (built into Drydock): a card's project is now its workspace, with the same id.
export default {
  collection: 'cards',
  version: 3,
  up: ({ project, ...card }) => ({ ...card, workspace: card.workspace ?? project }),
};
