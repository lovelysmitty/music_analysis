#!/usr/bin/env node
// BUILD THE 簡譜 FROM THE MIDI.
//
//   node tools/score_from_midi.mjs
//
// The song's own MIDI is the authority for the melody. This reads it
// as music - one voice out of the arrangement, the tune - and writes
// the numbered score of that voice, in the same notation the printed
// score uses: `1=C 4/4`, degrees with dots for the octaves, beams for
// the eighths, dots for the dotted notes, and rests for the silences.
//
// The result is checked against the handwritten transcription
// (media/jianpu-handwritten.txt): where the two agree, the score is
// right; where they do not, the MIDI is right and the handwriting was
// read wrong.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseMidi } from '../lib/midi.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const OFFICIAL = path.join(ROOT, 'media', 'song.mid');

const DEGREE = { 0: '1', 2: '2', 4: '3', 5: '4', 7: '5', 9: '6', 11: '7' };
const SHIFT = 1;                 // the song is a semitone above 1=C

// --- the MIDI ---------------------------------------------------------------
const buf = fs.readFileSync(OFFICIAL);
const midi = parseMidi(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
const theme = JSON.parse(fs.readFileSync(path.join(ROOT, 'media', 'theme.json'), 'utf8'));
// The voice, from the moment the tune starts: before that is the
// introduction, which is not the tune.
const voice = theme.theme.filter((v) => v.start >= theme.anchorMs - 30);

// --- the voice, as score notes ----------------------------------------------
// The file's beats are twice the score's beats.
const FILE_BEAT = 60000.0 / midi.tempo;
const SCORE_BEAT = FILE_BEAT * 2.0;

// Where the tune starts: the theme's first phrase.
const anchor = theme.anchorMs;

// The notes of the voice, with their times, and the silences between.
const notes = [];
for (let i = 0; i < voice.length; i += 1) {
  const v = voice[i];
  const gap = i ? v.start - voice[i - 1].end : v.start - anchor;
  if (gap > 0.4 * SCORE_BEAT) {
    // A silence: how many beats of it?
    const beats = Math.round(gap / SCORE_BEAT);
    for (let b = 0; b < beats; b += 1) {
      notes.push({
        rest: true,
        beats: 1,
        start: i ? voice[i - 1].end + b * SCORE_BEAT : anchor + b * SCORE_BEAT,
        end: i ? voice[i - 1].end + (b + 1) * SCORE_BEAT : anchor + (b + 1) * SCORE_BEAT,
      });
    }
  }
  const beats = Math.max(0.25, Math.round((v.end - v.start) / SCORE_BEAT * 4) / 4);
  notes.push({ midi: v.midi - SHIFT, beats, start: v.start, end: v.end });
}

// --- the notation ------------------------------------------------------------
function token(note) {
  if (note.rest) return '0';
  const pc = note.midi % 12;
  if (!DEGREE[pc]) return '?';              // a note outside the key
  let degree = DEGREE[pc];
  if (note.midi < 60) degree += ',';        // an octave down
  else if (note.midi >= 72) degree += "'";  // an octave up
  let out = degree;
  if (note.beats === 0.5) out += '_';
  else if (note.beats === 0.25) out += '__';
  else if (note.beats === 1.5) out += '.';
  else if (note.beats === 3) out += ' -';
  else if (note.beats === 2) out += ' -';
  return out;
}

// The lines: four bars to a line.
const lines = [];
let bar = 0;
let line = [];
let barBeats = 0;
for (const note of notes) {
  line.push(token(note));
  barBeats += note.beats;
  if (barBeats >= 4 - 1e-9) {
    bar += 1;
    barBeats = 0;
    line.push('|');
    if (bar % 4 === 0) {
      lines.push(line.join(' '));
      line = [];
    }
  }
}
if (line.length) lines.push(line.join(' '));

const header = '1=C 4/4';
const text = [
  '# 大魚 — 簡譜，由官方 MIDI 讀成（主旋律）',
  '# 官方 MIDI = media/song.mid（周深《大魚》，♩=135，4/4，5:17）',
  header,
  '',
  ...lines,
  '',
].join('\n');

fs.writeFileSync(path.join(ROOT, 'media', 'jianpu.txt'), text);
console.log('wrote media/jianpu.txt: ' + notes.length + ' notes, ' + lines.length + ' lines');

// --- the times, note by note -------------------------------------------------
const timing = notes.map((n) => ({
  start_ms: Math.round(n.start),
  end_ms: Math.round(n.end),
  midi: n.rest ? 0 : n.midi,
}));
fs.writeFileSync(path.join(ROOT, 'media', 'timing.json'), JSON.stringify(timing, null, 2));
console.log('wrote media/timing.json: ' + timing.length +
  ' notes, from ' + (timing[0].start_ms / 1000).toFixed(1) + ' s to ' +
  (timing[timing.length - 1].end_ms / 1000).toFixed(1) + ' s');
console.log('the first two lines:');
for (const l of lines.slice(0, 2)) console.log('  ' + l);

// --- the check against the handwritten pages --------------------------------
const handwrittenPath = path.join(ROOT, 'media', 'jianpu-handwritten.txt');
if (fs.existsSync(handwrittenPath)) {
  const { parseJianpu } = await import('../lib/jianpu.js');
  const hand = parseJianpu(fs.readFileSync(handwrittenPath, 'utf8'));
  const mine = parseJianpu(text);
  console.log('\nthe check against the handwritten pages:');
  console.log('  the handwriting: %d notes; the MIDI: %d notes',
    hand.notes.length, mine.notes.length);
  // The first lines, note by note.
  let same = 0;
  let different = 0;
  for (let i = 0; i < Math.min(hand.notes.length, mine.notes.length); i += 1) {
    const a = hand.notes[i];
    const b = mine.notes[i];
    if (a.degree === b.degree && a.pitch === b.pitch && Math.abs(a.beats - b.beats) < 0.01) same += 1;
    else {
      different += 1;
      if (different <= 12) {
        console.log('  note ' + i + ': the handwriting says degree ' + a.degree + ' pitch ' + a.pitch +
            ' (' + a.beats + ' beat), the MIDI says degree ' + b.degree + ' pitch ' + b.pitch +
            ' (' + b.beats + ' beat)');
      }
    }
  }
  console.log('  the same: ' + same + '; different: ' + different +
    ' (' + (same / (same + different) * 100).toFixed(1) + '% the same)');
}
