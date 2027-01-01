// WHY DOES THE MIDI HAVE TWO FEWER NOTES THAN THE SCORE?
//
// The score has 267 notes that sound; the MIDI that was written has
// 265. Two of them collided: a note was still sounding when the next
// note of the same pitch began, so the second one replaced the first
// instead of following it.
//
// This finds every such collision and says which note it was.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseJianpu } from '../lib/jianpu.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const score = parseJianpu(fs.readFileSync(path.join(ROOT, 'media', 'jianpu.txt'), 'utf8'));
const TPQ = 480;

let beat = 0;
const rows = [];
for (const n of score.notes) {
  const start = Math.round(beat * TPQ);
  beat += n.beats;
  const end = Math.round(beat * TPQ);
  if (n.pitch != null) rows.push({ pitch: n.pitch, start, end, degree: n.degree, index: n.index });
}

// The writer's rule: the note starts at its own tick, and a note of
// the same pitch that is still sounding pushes it later.
const lastOff = new Map();
const placed = [];
for (const r of rows) {
  let on = r.start;
  let off = Math.max(on + 24, r.end - 12);
  const prev = lastOff.get(r.pitch);
  const pushed = prev != null && on <= prev;
  if (pushed) { on = prev + 1; off = Math.max(on + 24, off); }
  lastOff.set(r.pitch, off);
  placed.push({ ...r, on, off, pushed });
}

console.log('the score has %d notes that sound', rows.length);
const pushed = placed.filter((p) => p.pushed);
console.log('of those, %d were pushed because the same pitch was still sounding:', pushed.length);
for (const p of pushed.slice(0, 20)) {
  console.log('  note %d (degree %d, pitch %d): the score has it at tick %d, it was moved to %d',
    p.index, p.degree, p.pitch, p.start, p.on);
}

// A note that was pushed onto the next note of the same pitch will
// swallow it: the note-off of the first comes after the note-on of
// the second, so a reader keeps only one.
let swallowed = 0;
for (let i = 1; i < placed.length; i += 1) {
  if (placed[i].on <= placed[i - 1].off && placed[i].pitch === placed[i - 1].pitch) swallowed += 1;
}
console.log('\npairs that overlap after the move: %d', swallowed);

// What the score says the lengths are.
const short = rows.filter((r) => r.end - r.start < 40);
console.log('notes shorter than 40 ticks (%.0f ms): %d', 40 / TPQ * (60000 / 74), short.length);
for (const r of short.slice(0, 10)) {
  console.log('  note %d degree %d pitch %d: %d ticks', r.index, r.degree, r.pitch, r.end - r.start);
}
