// A level table filled in from an engine's model list.
import { strict as assert } from 'node:assert';
import { it } from 'node:test';
import { suggestLevels } from './agents.js';

const m = (value: string, name = value) => ({ value, name });

it('Claude: the newest Opus, Sonnet and Haiku; an alias is the newest', () => {
  assert.deepEqual(suggestLevels([m('default', 'Default (Opus 5.5)'), m('claude-opus-4-1'), m('opus', 'Opus'), m('opusplan', 'Opus Plan Mode'), m('sonnet', 'Sonnet'), m('sonnet[1m]', 'Sonnet (1M context)'), m('claude-haiku-4-5'), m('claude-haiku-3-5')]), { high: 'opus', moderate: 'sonnet', light: 'claude-haiku-4-5' });
});

it('OpenAI: the newest GPT, the variant named for the level first; mini for light', () => {
  assert.deepEqual(suggestLevels([m('gpt-5-codex/low'), m('gpt-5-codex/medium'), m('gpt-5-codex/high'), m('gpt-5.1-codex/low'), m('gpt-5.1-codex/medium'), m('gpt-5.1-codex/high'), m('gpt-5.1-codex-mini/medium')]), { high: 'gpt-5.1-codex/high', moderate: 'gpt-5.1-codex/medium', light: 'gpt-5.1-codex-mini/medium' });
});

it('nothing plain: nothing chosen', () => {
  assert.deepEqual(suggestLevels([m('default', 'Default (recommended)'), m('fast', 'Fast')]), { high: null, moderate: null, light: null });
});
