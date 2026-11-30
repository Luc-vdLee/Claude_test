// Four-part (SATB) voicing in chorale style.
//
// For every chord all voicings within the voice ranges are listed and scored.
// The score adds up penalties for poor doubling and spacing and, against the
// previous chord, for large motion, upper voices that move more than a 3rd,
// common tones that are not kept in the same voice, upper voices that move with
// the bass when the chords share no note, parallel/direct 5ths and octaves,
// unresolved tendency tones (leading tone, 7ths, suspensions, augmented 6ths) and
// augmented melodic intervals. The lowest score wins; the rest are alternatives.
//
// The motion rules follow the usual guidelines (e.g. Berklee's "voice leading
// rules"): keep common tones in the same voice, move the other voices by step if
// possible, move no upper voice more than a 3rd; the bass may leap freely. When two
// chords share no note, the traditional (classical) solution moves the upper voices
// against the bass.

import { pc, midi, noteName, spellingKey, sameSpelling, withOctave, intervalName } from './pitch.js';

export const VOICES = ['Bass', 'Tenor', 'Alto', 'Soprano'];
export const RANGES = { Bass: [40, 62], Tenor: [48, 67], Alto: [55, 74], Soprano: [60, 79] };

const FIRST_BASS = 48; // C3
const IDEAL_FIRST_SOPRANO = 70;

/** Per-pitch voicing requirements for one stage of a decoded chord. */
export function buildSpec(stage) {
  const { analysis, notes } = stage;
  const bass = notes[0];
  return analysis.pitches.map((p) => {
    const role = analysis.roles.get(spellingKey(p)) ?? { member: 'other', tendency: 0 };
    const sources = notes.filter((n) => sameSpelling(n, p) && n.figure !== 1);
    const isBass = sameSpelling(p, bass);
    let doubleCost;
    if (role.tendency !== 0) doubleCost = 60;
    else if (analysis.type === 'tertian') {
      const inv = analysis.inversion;
      const softThird = inv === 1 || analysis.quality !== 'major' || analysis.numeral?.base === 'N';
      doubleCost = { root: inv === 2 ? 3 : 0, fifth: inv === 2 ? 0 : 2, third: softThird ? 1 : 4, seventh: 60 }[role.member] ?? 3;
    } else if (analysis.type === 'aug6') {
      doubleCost = role.member === 'aug6-third' ? 0 : 5;
    } else doubleCost = isBass ? 0 : 3;

    const optional = analysis.type === 'tertian' && role.member === 'fifth' && analysis.inversion === 0
      && sources.length > 0 && sources.every((n) => n.implicit);
    return {
      note: p,
      pc: pc(p),
      member: role.member,
      tendency: role.tendency,
      suspension: role.suspension ?? null,
      kind: tendencyKind(role, analysis),
      doubleCost,
      required: !optional,
      seventhChord: analysis.type === 'tertian' && analysis.isSeventh,
    };
  });
}

function tendencyKind(role, analysis) {
  if (!role.tendency) return null;
  if (role.suspension) return 'suspension';
  if (role.member === 'seventh') return 'seventh';
  if (role.member.startsWith('aug6')) return 'aug6';
  if (analysis.type === 'tertian' && role.tendency > 0) return 'leading tone';
  return 'tendency';
}

/** Adds `n` to `parts[label]` when a breakdown is wanted; returns `n`. */
function tally(parts, label, n) {
  if (parts && n) parts[label] = (parts[label] ?? 0) + n;
  return n;
}

function rangeOptions([lo, hi], pcs) {
  const out = [];
  for (let m = lo; m <= hi; m++) if (pcs.has(((m % 12) + 12) % 12)) out.push(m);
  return out;
}

/** Possible bass octaves with a cost: stay close to the previous bass, keep it low-ish. */
function bassOptions(spec, prevBass) {
  const bassPc = spec[0].pc;
  const target = prevBass ?? FIRST_BASS;
  const out = [];
  for (let m = RANGES.Bass[0]; m <= RANGES.Bass[1]; m++) {
    if (((m % 12) + 12) % 12 !== bassPc) continue;
    let cost = Math.abs(m - target) * 0.4;
    if (m > 55) cost += (m - 55) * 1.5;
    if (m < 43) cost += 43 - m;
    out.push({ midi: m, cost });
  }
  return out;
}

function staticCost(spec, midis, issues, parts) {
  let cost = 0;
  const counts = new Map(spec.map((e) => [e.pc, 0]));
  for (const m of midis) counts.set(((m % 12) + 12) % 12, counts.get(((m % 12) + 12) % 12) + 1);
  for (const e of spec) {
    const c = counts.get(e.pc);
    if (c === 0) {
      if (e.required) return Infinity;
      cost += tally(parts, 'Missing 5th', e.seventhChord ? 3 : 8);
      issues?.push({ level: 'info', text: 'The 5th is left out (allowed in root position).' });
    } else if (c > 1) {
      cost += tally(parts, 'Doubling', (c - 1) * e.doubleCost + (c > 2 ? 4 : 0));
      if (e.doubleCost >= 60) issues?.push({ level: 'warn', text: `Doubled ${e.kind ?? 'tendency tone'} — avoid doubling notes that must resolve.` });
    }
  }
  const [b, t, a, s] = midis;
  if (t - b > 19) cost += tally(parts, 'Spacing', t - b - 19);
  return cost;
}

const PAIRS = [];
for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) PAIRS.push([i, j]);

function entryFor(spec, midi) {
  return spec.find((e) => e.pc === ((midi % 12) + 12) % 12);
}

function transitionCost(prevSpec, prev, spec, cur, issues, parts) {
  let cost = 0;
  const dB = cur[0] - prev[0];

  for (let v = 1; v < 4; v++) {
    const d = Math.abs(cur[v] - prev[v]);
    cost += tally(parts, 'Motion', d);
    // Upper voices: held, by step or by a 3rd at most (a 3rd is up to 4 semitones).
    if (d > 4) cost += tally(parts, 'Leaps', (d - 4) * 2);
    if (d > 12) {
      cost += tally(parts, 'Leaps', 30);
      issues?.push({ level: 'warn', text: `${VOICES[v]} leaps more than an octave.` });
    }
    if (v < 3 && cur[v] > prev[v + 1]) { cost += tally(parts, 'Overlap', 6); issues?.push({ level: 'info', text: `${VOICES[v]} overlaps the previous ${VOICES[v + 1].toLowerCase()} note.` }); }
    if (v > 0 && cur[v] < prev[v - 1]) { cost += tally(parts, 'Overlap', 6); issues?.push({ level: 'info', text: `${VOICES[v]} overlaps the previous ${VOICES[v - 1].toLowerCase()} note.` }); }
  }

  for (const [i, j] of PAIRS) {
    if (prev[i] === cur[i] || prev[j] === cur[j]) continue;
    const pi = (((prev[j] - prev[i]) % 12) + 12) % 12;
    const ci = (((cur[j] - cur[i]) % 12) + 12) % 12;
    if (pi === ci && (ci === 0 || ci === 7)) {
      cost += tally(parts, 'Parallels', 100);
      const contrary = Math.sign(cur[i] - prev[i]) !== Math.sign(cur[j] - prev[j]);
      const what = ci === 7 ? '5ths' : 'octaves';
      issues?.push({ level: 'error', text: contrary
        ? `Consecutive ${what} by contrary motion: ${VOICES[j]} and ${VOICES[i]}.`
        : `Parallel ${what}: ${VOICES[j]} and ${VOICES[i]}.` });
    }
  }

  // Common tones: a note both chords share stays in the same upper voice.
  const curPcs = new Set(spec.map((e) => e.pc));
  const prevPcs = new Set(prevSpec.map((e) => e.pc));
  const shared = [...curPcs].filter((x) => prevPcs.has(x));
  for (let v = 1; v < 4; v++) {
    const from = entryFor(prevSpec, prev[v]);
    if (!from || from.tendency || cur[v] === prev[v] || !curPcs.has(from.pc)) continue;
    cost += tally(parts, 'Common tone', 3);
    issues?.push({ level: 'info', text: `${VOICES[v]}: ${noteName(from.note)} is in both chords; keeping it in the same voice is smoothest.` });
  }

  // No common tone and the bass moves by step (e.g. IV–V): the upper voices move against the bass.
  if (shared.length === 0 && dB !== 0 && Math.abs(dB) <= 2) {
    for (let v = 1; v < 4; v++) {
      const d = cur[v] - prev[v];
      if (d === 0 || Math.sign(d) !== Math.sign(dB)) continue;
      const from = entryFor(prevSpec, prev[v]);
      if (from?.tendency && Math.sign(d) === from.tendency) continue; // resolving as it must
      cost += tally(parts, 'Contrary motion', 3);
      issues?.push({ level: 'info', text: `${VOICES[v]} moves the same way as the bass; with no common tone, move the upper voices against the bass.` });
    }
  }

  const dS = cur[3] - prev[3];
  const outer = (((cur[3] - cur[0]) % 12) + 12) % 12;
  if (dS !== 0 && dB !== 0 && Math.sign(dS) === Math.sign(dB) && (outer === 0 || outer === 7) && Math.abs(dS) > 2) {
    cost += tally(parts, 'Direct 5th/8ve', 15);
    issues?.push({ level: 'warn', text: `Direct ${outer === 7 ? '5th' : 'octave'} between Soprano and Bass (similar motion with a leap in the soprano).` });
  }

  for (let v = 1; v < 4; v++) {
    const from = entryFor(prevSpec, prev[v]);
    if (!from?.tendency) continue;
    const resolution = spec.find((e) => {
      const letterStep = (((e.note.letter - from.note.letter) % 7) + 7) % 7;
      return letterStep === (from.tendency > 0 ? 1 : 6);
    });
    const toEntry = entryFor(spec, cur[v]);
    if (resolution) {
      const resolved = sameSpelling(toEntry.note, resolution.note) && Math.sign(cur[v] - prev[v]) === from.tendency && Math.abs(cur[v] - prev[v]) <= 2;
      if (!resolved) {
        let penalty = { suspension: 120, seventh: 40, aug6: 40 }[from.kind] ?? (v === 3 ? 40 : 10);
        if (from.kind === 'seventh' && cur[v] === prev[v]) penalty = 15;
        cost += tally(parts, 'Unresolved', penalty);
        const dir = from.tendency > 0 ? 'up' : 'down';
        issues?.push({ level: penalty >= 40 ? 'error' : 'warn', text: `${VOICES[v]}: ${from.kind ?? 'tendency tone'} doesn't resolve ${dir} by step.` });
      }
    }
  }

  for (let v = 1; v < 4; v++) {
    if (prev[v] === cur[v]) continue;
    const a = withOctave(entryFor(prevSpec, prev[v]).note, prev[v]);
    const b = withOctave(entryFor(spec, cur[v]).note, cur[v]);
    const iv = intervalName(a, b);
    const augmented = iv.quality.startsWith('A');
    if (augmented || iv.quality.startsWith('d')) {
      cost += tally(parts, 'Awkward interval', augmented ? 20 : 4);
      if (augmented) issues?.push({ level: 'warn', text: `${VOICES[v]} moves by an augmented interval (${iv.short}).` });
    }
    if (augmented || iv.number > 8) continue; // reported above, or by the octave check
    if (iv.number === 7) {
      cost += tally(parts, 'Leaps', 8);
      issues?.push({ level: 'warn', text: `${VOICES[v]} leaps a 7th (${iv.short}); avoid melodic 7ths.` });
    } else if (iv.number > 3) {
      issues?.push({ level: 'info', text: `${VOICES[v]} leaps ${iv.number === 8 ? 'an octave' : 'a ' + iv.simpleName} (${iv.short}); upper voices move most smoothly by step or by a 3rd at most.` });
    }
  }
  return cost;
}

function firstChordCost(midis, parts) {
  const [, t, a, s] = midis;
  return tally(parts, 'Soprano height', Math.abs(s - IDEAL_FIRST_SOPRANO) / 2)
    + tally(parts, 'Spacing', Math.max(0, s - a - 7) / 2 + Math.max(0, a - t - 7) / 2);
}

/** All valid voicings of a chord, best first. `fixedBass` (midi) pins the bass octave. */
export function rankVoicings(spec, prev, prevBass, fixedBass = null) {
  const pcs = new Set(spec.map((e) => e.pc));
  const sOpts = rangeOptions(RANGES.Soprano, pcs);
  const aOpts = rangeOptions(RANGES.Alto, pcs);
  const tOpts = rangeOptions(RANGES.Tenor, pcs);
  const out = [];
  const basses = fixedBass != null ? [{ midi: fixedBass, cost: 0 }] : bassOptions(spec, prev ? prev.midis[0] : prevBass);
  for (const { midi: bass, cost: bassCost } of basses) for (const s of sOpts) {
    for (const a of aOpts) {
      if (a > s || s - a > 12) continue;
      for (const t of tOpts) {
        if (t > a || a - t > 12 || t < bass) continue;
        const midis = [bass, t, a, s];
        let cost = staticCost(spec, midis) + bassCost;
        if (!Number.isFinite(cost)) continue;
        cost += prev ? transitionCost(prev.spec, prev.midis, spec, midis) : firstChordCost(midis);
        out.push({ midis, cost, bassCost });
      }
    }
  }
  out.sort((x, y) => x.cost - y.cost || x.midis[3] - y.midis[3]);
  return out;
}

function describe(spec, midis, prev) {
  const issues = [];
  staticCost(spec, midis, issues);
  if (prev) transitionCost(prev.spec, prev.midis, spec, midis, issues);
  const seen = new Set();
  return issues.filter((i) => (seen.has(i.text) ? false : seen.add(i.text)));
}

/**
 * Voice a whole progression. `chords` is a list of decoded chords (from decode()),
 * or null for a rest (skipped: the next chord connects to the one before the rest);
 * `choices[i][stage]` picks an alternative (0 = best) for that stage;
 * `fixedBass[i]` (midi) pins chord i's bass to an octave instead of choosing it.
 * Returns, per chord, a list of stage voicings.
 */
export function voiceProgression(chords, choices = [], fixedBass = []) {
  let prev = null;
  return chords.map((chord, ci) => (chord ? chord.stages.map((stage, si) => {
    const spec = buildSpec(stage);
    const ranked = rankVoicings(spec, prev, null, fixedBass[ci] ?? null);
    if (ranked.length === 0) {
      prev = null;
      return { spec, midis: null, notes: null, issues: [{ level: 'error', text: 'No four-part voicing fits the voice ranges.' }], alternatives: 0, choice: 0 };
    }
    const choice = Math.min(choices[ci]?.[si] ?? 0, ranked.length - 1);
    const { midis } = ranked[choice];
    const notes = midis.map((m) => withOctave(entryFor(spec, m).note, m));
    const issues = describe(spec, midis, prev);
    if (si === 0 && (midis[0] < RANGES.Bass[0] || midis[0] > RANGES.Bass[1])) {
      issues.unshift({ level: 'warn', text: 'The bass is outside the usual range (E2–D4).' });
    }
    const result = { spec, midis, notes, issues, alternatives: ranked.length, choice, prevMidis: prev?.midis ?? null };
    // Kept for explainVoicings(): the best few candidates and what they connect to.
    Object.defineProperty(result, 'ranking', { value: { ranked: ranked.slice(0, Math.max(EXPLAIN_COUNT, choice + 1)), prev } });
    prev = { spec, midis };
    return result;
  }) : null));
}

const EXPLAIN_COUNT = 5;

/**
 * Why the engine picked this voicing: the best candidates it scored, each with
 * its total penalty split by rule (lower is better). `chosen` marks the one in use.
 * @returns {Array<{ notes, midis, cost, parts: Array<[label, points]>, chosen }>}
 */
export function explainVoicings(voiced) {
  if (!voiced?.ranking) return [];
  const { ranked, prev } = voiced.ranking;
  const spec = voiced.spec;
  return ranked.map(({ midis, cost, bassCost }, i) => {
    const parts = {};
    tally(parts, 'Bass octave', bassCost);
    staticCost(spec, midis, null, parts);
    if (prev) transitionCost(prev.spec, prev.midis, spec, midis, null, parts);
    else firstChordCost(midis, parts);
    return {
      midis,
      notes: midis.map((m) => withOctave(entryFor(spec, m).note, m)),
      cost,
      parts: Object.entries(parts).sort((a, b) => b[1] - a[1]),
      chosen: i === voiced.choice,
    };
  });
}

/** For each voice: tendency of the note it sings in this voicing, if any. */
export function tendenciesOf(voiced) {
  if (!voiced.midis) return [];
  return voiced.midis.map((m) => {
    const e = entryFor(voiced.spec, m);
    return e.tendency ? { kind: e.kind, direction: e.tendency, suspension: e.suspension } : null;
  });
}

const MEMBER_NAMES = {
  root: 'root', third: '3rd', fifth: '5th', seventh: '7th',
  'aug6-low': 'lower note of the augmented 6th', 'aug6-high': 'upper note of the augmented 6th', 'aug6-third': '3rd', 'aug6-other': 'added tone',
};

/**
 * Check a voicing written by the user.
 * @param {Array} spec      from buildSpec
 * @param {Array} notes     [bass, tenor, alto, soprano] as spelled pitches with octaves
 * @param {{spec, midis}|null} prev  the previous (valid) voicing, for voice-leading checks
 * @returns {{ issues: Array<{level, text}>, valid: boolean }}  valid = only chord tones, usable as `prev`
 */
export function checkVoicing(spec, notes, prev) {
  const issues = [];
  const midis = notes.map(midi);
  let wrong = false;
  for (let v = 1; v < 4; v++) {
    const e = entryFor(spec, midis[v]);
    if (!e) {
      wrong = true;
      issues.push({ level: 'error', text: `${VOICES[v]}: ${noteName(notes[v])} is not in this chord.` });
    } else if (!sameSpelling(e.note, notes[v])) {
      issues.push({ level: 'warn', text: `${VOICES[v]}: spell ${noteName(notes[v])} as ${noteName(e.note)}.` });
    }
  }
  for (let v = 0; v < 3; v++) {
    if (midis[v] > midis[v + 1]) issues.push({ level: 'error', text: `Voice crossing: the ${VOICES[v + 1].toLowerCase()} is below the ${VOICES[v].toLowerCase()}.` });
  }
  if (midis[3] - midis[2] > 12) issues.push({ level: 'warn', text: 'More than an octave between soprano and alto.' });
  if (midis[2] - midis[1] > 12) issues.push({ level: 'warn', text: 'More than an octave between alto and tenor.' });
  for (let v = 1; v < 4; v++) {
    const [lo, hi] = RANGES[VOICES[v]];
    if (midis[v] < lo || midis[v] > hi) issues.push({ level: 'info', text: `${VOICES[v]} is outside its usual range.` });
  }
  if (wrong) return { issues, valid: false };

  const counts = new Map(spec.map((e) => [e.pc, 0]));
  for (const m of midis) counts.set(((m % 12) + 12) % 12, counts.get(((m % 12) + 12) % 12) + 1);
  for (const e of spec) {
    if (counts.get(e.pc) === 0 && e.required) {
      issues.push({ level: 'error', text: `Missing the ${MEMBER_NAMES[e.member] ?? noteName(e.note)} (${noteName(e.note)}).` });
    }
  }
  staticCost(spec, midis, issues);
  if (prev) transitionCost(prev.spec, prev.midis, spec, midis, issues);
  const seen = new Set();
  return { issues: issues.filter((i) => (seen.has(i.text) ? false : seen.add(i.text))), valid: true };
}

const TENDENCY_NAMES = { 'leading tone': 'leading tone', seventh: '7th of the chord', suspension: 'suspension', aug6: 'augmented-6th note', tendency: 'tendency tone' };

/**
 * A hint for one chord in Practice mode that doesn't give the whole answer away.
 * Level 1 gives up to two nudges (what to fix first, tendency tones to resolve,
 * common tones to keep, which notes to use). Level 2 also names one note of the
 * app's solution, for the selected voice if it is still wrong there.
 * @param {object} o
 * @param {Array} o.spec               from buildSpec
 * @param {Array} o.notes              [bass, tenor, alto, soprano]; upper voices may be null
 * @param {{spec, midis}|null} o.prev  the user's previous chord, if written and valid
 * @param {Array|null} o.solution      the app's notes for this chord [bass, tenor, alto, soprano]
 * @param {number} o.level             1 or 2
 * @param {number} o.voice             the selected voice (1 tenor, 2 alto, 3 soprano)
 * @param {string} [o.system]          note-name system
 * @returns {{ nudges: string[], reveal: {voice, note, text}|null, done: boolean }}
 */
export function practiceHint({ spec, notes, prev, solution, level = 1, voice = 3, system = 'english' }) {
  const name = (n) => noteName(n, system);
  const midis = notes.map((n) => (n ? midi(n) : null));
  const complete = midis.every((m) => m != null);
  const nudges = [];
  let done = false;

  if (complete) {
    const { issues } = checkVoicing(spec, notes, prev);
    const errors = issues.filter((i) => i.level === 'error');
    const warns = issues.filter((i) => i.level === 'warn');
    if (!errors.length && !warns.length) done = true;
    else nudges.push(`Fix this first: ${(errors[0] ?? warns[0]).text}`);
  }

  if (!done && prev) {
    // Tendency tones in the previous chord must resolve by step.
    for (const v of [3, 2, 1]) {
      const from = entryFor(prev.spec, prev.midis[v]);
      if (!from?.tendency) continue;
      const step = from.tendency > 0 ? 1 : 6;
      const to = spec.find((e) => (((e.note.letter - from.note.letter) % 7) + 7) % 7 === step);
      if (!to) continue;
      const ok = midis[v] != null && pc(notes[v]) === to.pc && Math.sign(midis[v] - prev.midis[v]) === from.tendency && Math.abs(midis[v] - prev.midis[v]) <= 2;
      if (ok) continue;
      nudges.push(`The ${VOICES[v].toLowerCase()} had ${name(from.note)}, the ${TENDENCY_NAMES[from.kind] ?? 'tendency tone'}: let it ${from.tendency > 0 ? 'rise' : 'fall'} by step to ${name(to.note)}.`);
    }
    // Common tones stay in the same voice.
    const curPcs = new Set(spec.map((e) => e.pc));
    for (const v of [3, 2, 1]) {
      const from = entryFor(prev.spec, prev.midis[v]);
      if (!from || from.tendency || !curPcs.has(from.pc) || midis[v] === prev.midis[v]) continue;
      nudges.push(`${name(from.note)} is in both chords: keep it in the ${VOICES[v].toLowerCase()}, on the same note.`);
    }
    // No shared note and the bass moves by step: the upper voices go the other way.
    const prevPcs = new Set(prev.spec.map((e) => e.pc));
    const dB = midis[0] - prev.midis[0];
    if (![...curPcs].some((x) => prevPcs.has(x)) && dB !== 0 && Math.abs(dB) <= 2) {
      nudges.push(`No note is shared with the previous chord and the bass moves ${dB > 0 ? 'up' : 'down'}: move soprano, alto and tenor ${dB > 0 ? 'down' : 'up'} to the nearest chord notes.`);
    }
  }

  if (!done) {
    // Which notes to use, and which one to double.
    const bassEntry = entryFor(spec, midis[0]);
    const ORDER = ['root', 'third', 'fifth', 'seventh'];
    const rank = (e) => (ORDER.includes(e.member) ? ORDER.indexOf(e.member) : 9);
    const sorted = [...spec].sort((a, b) => rank(a) - rank(b));
    const others = sorted.filter((e) => e !== bassEntry && e.required);
    const optional = sorted.filter((e) => e !== bassEntry && !e.required);
    let text = `This chord is ${sorted.map((e) => name(e.note)).join(' – ')}. The bass sings ${name(bassEntry.note)}`;
    if (others.length) text += `, so the upper voices need ${others.map((e) => name(e.note)).join(' and ')}`;
    if (optional.length) text += ` (and usually ${optional.map((e) => name(e.note)).join(' and ')})`;
    if (spec.length < 4) {
      const best = spec.filter((e) => !e.tendency).sort((a, b) => a.doubleCost - b.doubleCost)[0];
      if (best) text += `; the best note to double is ${name(best.note)} (the ${MEMBER_NAMES[best.member] ?? 'bass note'})`;
    }
    nudges.push(`${text}.`);
  }

  let reveal = null;
  if (level >= 2 && solution) {
    const wrong = (v) => midis[v] == null || midis[v] !== midi(solution[v]);
    const v = wrong(voice) ? voice : [3, 2, 1].find(wrong);
    if (v != null) {
      const note = solution[v];
      reveal = { voice: v, note, text: `The app's solution has ${name(note)}${note.octave} in the ${VOICES[v].toLowerCase()}.` };
    }
  }
  return { nudges: nudges.slice(0, 2), reveal, done };
}
