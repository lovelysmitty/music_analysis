#!/usr/bin/env node
// BUILD THE MIDI FROM THE SCORE.
//
//   node tools/score_to_midi.mjs
//
// The handwritten 簡譜 (media/jianpu.txt) is the authority for the
// melody: its degrees, its octaves and its rhythm. This turns it into
// a MIDI file, so the note times come from the score itself and the
// colouring cannot drift away from the sound.
//
// Two tracks:
//   1. the melody, on channel 0 - this is the tune.
//   2. an accompaniment, on channel 1 - a bass on the beat and a soft
//      triad under each bar, so the karaoke has something to sing over.
//
// The tempo comes from the score's own header (♩=74), and the file's
// timing is exact: the ticks are the score's beats.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseJianpu } from '../lib/jianpu.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TPQ = 480;                      // ticks to a quarter note

// --- the score ---------------------------------------------------------------
const score = parseJianpu(fs.readFileSync(path.join(ROOT, 'media', 'jianpu.txt'), 'utf8'));
const bpm = score.bpm || 74;
const usPerQuarter = Math.round(60000000 / bpm);
console.log('the score: %d notes, %d bars, ♩=%d, key 1=%s%s',
  score.notes.length, score.bars.length, bpm, score.key.tonic, score.key.accidental || '');

// The ticks each note starts and ends on. The score's own beats.
let beat = 0;
for (const n of score.notes) {
  n.startTick = Math.round(beat * TPQ);
  beat += n.beats;
  n.endTick = Math.round(beat * TPQ);
}
const totalTicks = Math.round(beat * TPQ);

// --- the accompaniment -------------------------------------------------------
// A chord for each bar: the bar's first note is the root, and the
// triad above it is diatonic in the key.
const SCALE = { C: [0, 2, 4, 5, 7, 9, 11], D: [0, 2, 4, 6, 7, 9, 11], E: [0, 2, 4, 5, 7, 9, 11],
  F: [0, 2, 4, 5, 7, 9, 11], G: [0, 2, 4, 5, 7, 9, 11], A: [0, 2, 4, 5, 7, 9, 11],
  B: [0, 2, 4, 6, 7, 9, 11] };
const LETTERS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const ACC = { '#': 1, b: -1, '': 0 };
// The key's own scale, the same one the reader of the score uses.
const minor = score.key.mode === 'minor';
const tonic = 60 + LETTERS[score.key.tonic] + (ACC[score.key.accidental || ''] || 0);
const scaleRoot = minor ? tonic - 9 : tonic;
const scale = minor ? [0, 2, 3, 5, 7, 8, 10] : (SCALE[score.key.tonic] || SCALE.C);

const chords = [];
for (const bar of score.bars) {
  const first = score.notes.find((n) => bar.notes.includes(n.index));
  const degree = first && first.degree ? first.degree : 1;
  const semis = scale[(degree - 1) % 7];
  const root = scaleRoot + semis - 12;            // the bass's root, an octave down
  chords.push({ root, third: root + scale[degree % 7], fifth: root + scale[(degree + 2) % 7] });
}

// --- the MIDI ----------------------------------------------------------------
function varlen(value) {
  const out = [value & 0x7f];
  value >>= 7;
  while (value) { out.push((value & 0x7f) | 0x80); value >>= 7; }
  return Buffer.from(out.reverse());
}

function track(events) {
  // events: {tick, bytes}
  const sorted = events.slice().sort((a, b) => a.tick - b.tick);
  const buf = [];
  let last = 0;
  for (const e of sorted) {
    buf.push(varlen(Math.max(0, e.tick - last)));
    buf.push(Buffer.from(e.bytes));
    last = e.tick;
  }
  buf.push(varlen(0));
  buf.push(Buffer.from([0xff, 0x2f, 0x00]));
  return Buffer.concat(buf);
}

// The melody.
// The meta events come first: a reader wants the tempo before the
// notes, and the track name's length has to be the length of the name
// - one byte wrong and the reader loses its place in the file.
const meta = [
  { tick: 0, bytes: [0xff, 0x51, 0x03, (usPerQuarter >> 16) & 0xff, (usPerQuarter >> 8) & 0xff, usPerQuarter & 0xff] },
  { tick: 0, bytes: [0xff, 0x58, 0x04, score.meter.num, Math.log2(score.meter.den), 0, 0x08] },
  { tick: 0, bytes: [0xff, 0x03, 6, ...Buffer.from('melody', 'ascii')] },
];
const melody = meta.slice();
const lastOff = new Map();
for (const n of score.notes) {
  if (n.pitch == null) continue;                 // a rest has no sound
  let on = n.startTick;
  let off = Math.max(on + 24, n.endTick - 12);   // a little space before the next note
  const prev = lastOff.get(n.pitch);
  if (prev != null && on <= prev) { on = prev + 1; off = Math.max(on + 24, off); }
  lastOff.set(n.pitch, off);
  melody.push({ tick: on, bytes: [0x90, n.pitch, 96] });
  melody.push({ tick: off, bytes: [0x80, n.pitch, 0] });
}

// The accompaniment.
const accomp = [{ tick: 0, bytes: [0xff, 0x03, 6, ...Buffer.from('accomp', 'ascii')] }];
const lastOff2 = new Map();
const add = (tick, pitch, velocity, len) => {
  let on = tick;
  let off = Math.max(on + 24, tick + len - 12);
  const prev = lastOff2.get(pitch);
  if (prev != null && on <= prev) { on = prev + 1; off = Math.max(on + 24, off); }
  lastOff2.set(pitch, off);
  accomp.push({ tick: on, bytes: [0x91, pitch, velocity] });
  accomp.push({ tick: off, bytes: [0x81, pitch, 0] });
};
score.bars.forEach((bar, i) => {
  const c = chords[i];
  const start = bar.notes.length ? score.notes.find((n) => n.index === bar.notes[0]).startTick : 0;
  const end = bar.notes.length ? score.notes.find((n) => n.index === bar.notes[bar.notes.length - 1]).endTick : start + TPQ;
  const len = Math.max(TPQ / 2, end - start);
  // The bass: the root, on the beat.
  add(start, c.root, 70, len);
  if (len > TPQ * 1.5) add(start + Math.round(len / 2), c.root, 58, len / 2);
  // The pad: the triad, quietly, for the whole bar.
  add(start, c.third + 12, 40, len);
  add(start, c.fifth + 12, 38, len);
});
accomp.push({ tick: 0, bytes: [0xff, 0x03, 0x06, ...Buffer.from('accomp', 'ascii')] });

const header = Buffer.from('MThd', 'ascii');
const headerData = Buffer.alloc(6);
headerData.writeUInt16BE(1, 0);       // format 1
headerData.writeUInt16BE(2, 2);       // two tracks
headerData.writeUInt16BE(TPQ, 4);
const head = Buffer.concat([header, Buffer.from([0, 0, 0, 6]), headerData]);

function chunk(name, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  return Buffer.concat([Buffer.from(name, 'ascii'), len, data]);
}

const file = Buffer.concat([
  head,
  chunk('MTrk', track(melody)),
  chunk('MTrk', track(accomp)),
]);

const out = path.join(ROOT, 'media', 'song.mid');
fs.writeFileSync(out, file);
console.log('wrote %s (%d bytes, %d melody notes, %d accompaniment notes)',
  out, file.length, melody.length / 2 - 1, accomp.length / 2);
console.log('  the score is %d ticks long (%.1f s)',
  totalTicks, totalTicks / TPQ * (60 / bpm));
