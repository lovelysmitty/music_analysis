#!/usr/bin/env node
// THE NOTE TIMES, FROM THE MIDI.
//
//   node tools/timing_from_midi.mjs
//
// The score has rests, and a rest has no sound, so the MIDI has fewer
// notes than the score. The two are lined up by walking the score and
// the MIDI together, skipping the rests on both sides - that is, the
// n-th note that sounds in the score is the n-th note in the MIDI.
//
// The result is media/timing.json: the exact milliseconds of every
// note of the score, the rests included. The colouring follows these
// times and the sound comes from the MIDI, so the two cannot drift.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseJianpu } from '../lib/jianpu.js';
import { parseMidi, melodyOf } from '../lib/midi.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const score = parseJianpu(fs.readFileSync(path.join(ROOT, 'media', 'jianpu.txt'), 'utf8'));
const buf = fs.readFileSync(path.join(ROOT, 'media', 'song.mid'));
const midi = parseMidi(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
const melody = melodyOf(midi);

const sounding = score.notes.filter((n) => n.pitch != null);
if (sounding.length !== melody.length) {
  console.error('the score has %d sounding notes but the MIDI has %d',
    sounding.length, melody.length);
  process.exit(1);
}

const out = [];
let k = 0;
for (const n of score.notes) {
  if (n.pitch == null) {
    // A rest: it has no sound, so it takes the gap between the notes
    // around it.
    const prev = out.length ? out[out.length - 1] : null;
    const next = k < melody.length ? melody[k] : null;
    const s = prev ? prev.end_ms : (next ? next.startMs : 0);
    const e = next ? next.startMs : (prev ? prev.end_ms : 0);
    out.push({ start_ms: Math.round(s), end_ms: Math.round(Math.max(s, e)), midi: 0 });
    continue;
  }
  const m = melody[k];
  k += 1;
  out.push({ start_ms: Math.round(m.startMs), end_ms: Math.round(m.endMs), midi: n.pitch });
}

fs.writeFileSync(path.join(ROOT, 'media', 'timing.json'), JSON.stringify(out, null, 2));
console.log('wrote media/timing.json: %d notes (%d sounding)',
  out.length, sounding.length);
console.log('  the first note at %d ms, the last ends at %d ms (%.1f s)',
  out[0].start_ms, out[out.length - 1].end_ms, out[out.length - 1].end_ms / 1000);

// A quick check: the times must not go backwards, and every sounding
// note must have a length.
let bad = 0;
for (let i = 0; i < out.length; i += 1) {
  if (out[i].start_ms < (i ? out[i - 1].start_ms : 0)) bad += 1;
  if (out[i].end_ms < out[i].start_ms) bad += 1;
}
console.log(bad ? `  ${bad} problems` : '  the times are in order and every note has a length');
if (bad) process.exit(1);
