import { test } from 'node:test';
import assert from 'node:assert/strict';

import { makeKey } from '../src/theory/key.js';
import { parseNote, midi } from '../src/theory/pitch.js';
import { decode } from '../src/theory/decode.js';
import { buildSpec, practiceHint } from '../src/theory/voicing.js';

const key = makeKey('C', 'major');
const p = (s) => {
  const m = /^(.+?)(\d)$/.exec(s);
  return { ...parseNote(m[1]), octave: Number(m[2]) };
};
const spec = (bass, figs) => buildSpec(decode(key, parseNote(bass), figs).stages[0]);

test('an empty first chord: hint names the chord notes and the doubling, no note given away', () => {
  const h = practiceHint({ spec: spec('C', ''), notes: [p('C3'), null, null, null], prev: null, solution: null, level: 1 });
  assert.equal(h.done, false);
  assert.equal(h.reveal, null);
  assert.match(h.nudges[0], /C – E – G/);
  assert.match(h.nudges[0], /double is C/);
});

test('after V7 the hint asks the leading tone and the 7th to resolve', () => {
  const v7 = spec('G', '7');
  const prevNotes = ['G2', 'D4', 'F4', 'B4'].map(p);
  const h = practiceHint({ spec: spec('C', ''), notes: [p('C3'), null, null, null], prev: { spec: v7, midis: prevNotes.map(midi) }, solution: null, level: 1 });
  assert.match(h.nudges[0], /soprano had B, the leading tone: let it rise by step to C/);
  assert.match(h.nudges[1], /alto had F, the 7th of the chord: let it fall by step to E/);
});

test('a finished, correct chord is reported as done', () => {
  const h = practiceHint({ spec: spec('C', ''), notes: ['C3', 'G3', 'E4', 'C5'].map(p), prev: null, solution: null, level: 1 });
  assert.equal(h.done, true);
  assert.deepEqual(h.nudges, []);
});

test('a wrong note is named first', () => {
  const h = practiceHint({ spec: spec('C', ''), notes: ['C3', 'G3', 'F4', 'C5'].map(p), prev: null, solution: null, level: 1 });
  assert.match(h.nudges[0], /^Fix this first: Alto: F is not in this chord/);
});

test('level 2 reveals one note, for the selected voice when it is wrong', () => {
  const solution = ['C3', 'G3', 'E4', 'C5'].map(p);
  const notes = [p('C3'), null, p('E4'), p('C5')];
  const h = practiceHint({ spec: spec('C', ''), notes, prev: null, solution, level: 2, voice: 3 });
  assert.equal(h.reveal.voice, 1, 'soprano is right, so the tenor is revealed');
  assert.match(h.reveal.text, /G3 in the tenor/);
  const h2 = practiceHint({ spec: spec('C', ''), notes: [p('C3'), null, null, null], prev: null, solution, level: 2, voice: 2 });
  assert.equal(h2.reveal.voice, 2);
});
