import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { firstSentence, plain } from './plain';

describe('agents’ words made plain', () => {
  it('takes ids and scope paths out, and what they leave', () => {
    assert.equal(plain('Garage PM asks you: approve the spec (spec 0mxciafp7f8beba8e, v4)?'), 'Garage PM asks you: approve the spec?');
    assert.equal(plain('Handed specs/0mxfnwjwjaf2e2c59 to the **Architect**.'), 'Handed to the Architect.');
    assert.equal(plain('Run `npm test` now'), 'Run npm test now');
  });
  it('gives the first sentence whole, and a long one cut at a word', () => {
    assert.equal(firstSentence('The build passes. Two cards remain.'), 'The build passes.');
    assert.equal(firstSentence('one two three four five six', 12), 'one two…');
  });
});
