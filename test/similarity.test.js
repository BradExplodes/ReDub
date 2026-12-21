import assert from 'node:assert/strict';
import test from 'node:test';
import { teamMatch, waveformMatch } from '../src/public/similarity.js';

test('team match averages individual scores, counting zero and ignoring unscored players', () => {
  assert.equal(teamMatch([{ match: 77 }, { match: 65 }, { match: 63 }]), 68);
  assert.equal(teamMatch([{ match: 91 }, { match: 0 }, { match: null }]), 46);
  assert.equal(teamMatch([{ match: null }]), null);
  assert.equal(teamMatch([]), null);
});

const sound = Array(20).fill(1);
const pause = Array(20).fill(0);
const line = { id: 1, wave: [...sound, ...pause, ...sound] };
const score = (wave) => waveformMatch([line], new Map([[1, { wave }]]));

test('the same shape matches at different mic volumes, including trailing silence', () => {
  assert.equal(score([...line.wave.map((x) => x * 0.1), ...pause]), 100);
});

test('timing, missing words and extra speech affect the score', () => {
  const late = [...pause, ...pause, ...pause, ...pause, ...sound];
  assert.equal(score(late), 0);
  assert.ok(score([...pause, ...line.wave]) < score([0, 0, ...line.wave]));
  assert.ok(score(sound) < 100);
  assert.ok(score([...line.wave, ...sound]) < 100);
  assert.ok(score([...sound, ...sound, ...sound]) < 100);
});

test('each final take counts once and unused roles do not affect the average', () => {
  const lines = [line, { id: 2, wave: sound }, { id: 3, wave: sound }];
  const takes = new Map([[1, { wave: line.wave }], [2, { wave: pause }], [4, { wave: sound }]]);
  assert.equal(waveformMatch(lines, takes), 50);
  takes.set(2, { wave: sound });
  assert.equal(waveformMatch(lines, takes), 100);
});

test('no reference or no local take means no percentage, distinct from a zero match', () => {
  assert.equal(waveformMatch([line], new Map()), null);
  assert.equal(waveformMatch([{ id: 1, wave: pause }], new Map([[1, { wave: sound }]])), null);
  assert.equal(score(pause), 0);
  assert.equal(score(new Array(50)), 0);
});
