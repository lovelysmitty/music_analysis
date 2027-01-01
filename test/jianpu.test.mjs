// THE READERS.
//
// The 簡譜 reader has to get three things right: which note it is, how
// long it lasts, and which bar it belongs to. The MIDI reader has to
// give the same notes the same times - that is what lets the score be
// coloured from the recording.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const { parseJianpu } = await import(path.join(ROOT, 'lib', 'jianpu.js'));
const { parseMidi } = await import(path.join(ROOT, 'lib', 'midi.js'));

test('the header gives the key, the metre and the tempo', () => {
  const s = parseJianpu('1=C 4/4 ♩=96\n1 1 5 5 |');
  assert.equal(s.key.tonic, 'C');
  assert.equal(s.meter.num, 4);
  assert.equal(s.meter.den, 4);
  assert.equal(s.bpm, 96);
});

test('the degrees become the pitches of the scale', () => {
  const s = parseJianpu('1=C 4/4 ♩=96\n1 2 3 4 5 6 7 |');
  // C4 is middle C.
  assert.deepEqual(s.notes.map((n) => n.pitch), [60, 62, 64, 65, 67, 69, 71]);
});

test('the octave marks move the note', () => {
  const s = parseJianpu("1=C 4/4 ♩=96\n1 1' 1, |");
  assert.deepEqual(s.notes.map((n) => n.pitch), [60, 72, 48]);
});

test('the underline is a beam, and the dash holds the note', () => {
  const s = parseJianpu('1=C 4/4 ♩=96\n1 _ 1 _ 1 - |');
  assert.deepEqual(s.notes.map((n) => n.beats), [0.5, 0.5, 2]);
});

test('the dash is found even with a space in front of it', () => {
  const s = parseJianpu('1=C 4/4 ♩=96\n1 1 5 5 | 6 6 5 - |');
  // "5 -" is a note of two beats, not a note and a stray dash.
  assert.equal(s.warnings.length, 0);
  const fives = s.notes.filter((n) => n.degree === 5);
  assert.equal(fives[fives.length - 1].beats, 2, 'the held 5 is not two beats long');
});

test('the notes before the first barline belong to the first bar', () => {
  const s = parseJianpu('1=C 4/4 ♩=96\n1 1 5 5 | 6 6 5 - |');
  assert.equal(s.bars.length, 2);
  assert.equal(s.bars[0].notes.length, 4);
});

test('the score ends with no empty bar', () => {
  const s = parseJianpu('1=C 4/4 ♩=96\n1 1 5 5 | 6 6 5 - |');
  assert.equal(s.bars.length, 2);
  assert.ok(s.bars.every((b) => b.notes.length > 0));
});

test('the times follow the tempo', () => {
  const s = parseJianpu('1=C 4/4 ♩=96\n1 1 5 5 |');
  // A quarter at 96 to the minute is 625 milliseconds.
  assert.equal(s.notes[0].startMs, 0);
  assert.equal(s.notes[1].startMs, 625);
  assert.equal(s.notes[2].startMs, 1250);
});

test('the key is read whichever side the sharp sign is on', () => {
  const sharp = parseJianpu('1=F# 4/4 ♩=120\n1 1 5 |');
  assert.equal(sharp.key.tonic, 'F');
  assert.equal(sharp.key.accidental, '#');
  assert.equal(sharp.bpm, 120);
  const flat = parseJianpu('1=#F 4/4 ♩=72\n1 1 5 |');
  assert.equal(flat.key.tonic, 'F');
  assert.equal(flat.key.accidental, '#');
  assert.equal(flat.bpm, 72);
});

test('a comment is not taken for a sharp sign', () => {
  const s = parseJianpu('# a note about the tune\n1=C 4/4 ♩=96\n1 1 5 |');
  assert.equal(s.key.tonic, 'C');
  assert.equal(s.bpm, 96);
  assert.equal(s.notes.length, 3);
});

test('the MIDI reader gives the notes and the tempo of the file', () => {
  const buf = fs.readFileSync(path.join(ROOT, 'media', 'demo', 'song.mid'));
  const m = parseMidi(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length));
  assert.equal(m.tempo, 96);
  assert.equal(m.notes.length, 55);
  assert.equal(m.notes[0].midi, 60);
  assert.equal(m.notes[0].startMs, 0);
  assert.equal(m.notes[1].startMs, 625);
});

test('the written score and the MIDI agree about the tune', () => {
  const score = parseJianpu(fs.readFileSync(path.join(ROOT, 'media', 'demo', 'jianpu.txt'), 'utf8'));
  const buf = fs.readFileSync(path.join(ROOT, 'media', 'demo', 'song.mid'));
  const midi = parseMidi(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length));
  assert.equal(score.notes.length, midi.notes.length);
  for (let i = 0; i < score.notes.length; i += 1) {
    assert.equal(score.notes[i].pitch, midi.notes[i].midi, 'note ' + i + ' differs');
    assert.equal(Math.round(score.notes[i].startMs), Math.round(midi.notes[i].startMs),
      'note ' + i + ' starts at a different time');
  }
});
