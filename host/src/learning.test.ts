import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { parseScores, scorePrompt } from './learning.js';

describe('scoring what agents learned', () => {
  it('numbers each candidate, with why', () => {
    const p = scorePrompt([{ n: 1, kind: 'learning', agent: 'Dev', text: 'Run flutter pub get after changing pubspec.yaml', why: 'the build failed' }]);
    assert.match(p, /^1\. \[learning, Dev\] Run flutter pub get after changing pubspec\.yaml\n {3}why: the build failed$/m);
  });
  it('reads the scores, clamped, and skips what is not one', () => {
    const s = parseScores('Here: [{"n":1,"score":9},{"n":2,"score":14},{"n":3,"score":"x"},{"n":9,"score":5}]', 3);
    assert.deepEqual([...s.entries()], [[1, 9], [2, 10]]);
    assert.equal(parseScores('no json', 2).size, 0);
  });
});
