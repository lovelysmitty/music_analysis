// THE 簡譜 (JIANPU) READER.
//
// A numbered score is read into notes that carry their own timing: the
// notation already says how long each note lasts, so the score and the
// clock come from the same place and cannot disagree.
//
// The notation, in the plain text this reader takes:
//
//   1=C 4/4 ♩=96          the key, the metre and the tempo (one per line)
//   3 5 6' 1' - | 2' 3'   the music
//
//   0        a rest
//   1..7     the scale degree; 1 is the tonic of the key
//   '  ,     one octave up / one octave down (after the digit)
//   _        a beam: one underline is an eighth, two a sixteenth
//   .        a dot: the note is one half longer (two dots: a quarter longer)
//   -        the note is held on for one more beat of the metre
//   ~        tied: the note is held for its own length again
//   |        the barline
//
// Every length is counted in QUARTER notes, so a 6/8 bar is three
// eighths long and the tempo is always "quarters per minute".

// THE MAJOR SCALE, in semitones from the tonic.
const MAJOR = [0, 2, 4, 5, 7, 9, 11];
// THE LETTERS, and the pitch each one names in octave 4.
const LETTERS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
// The accidentals a key line may carry.
const ACCIDENTAL = { '': 0, '#': 1, 'b': -1 };

/**
 * Read a numbered score.
 *
 * @param {string} text the score
 * @returns {object} {key, meter, bpm, beatsPerBar, notes, bars, warnings}
 */
export function parseJianpu(text) {
  const src = String(text || '').replace(/\r\n?/g, '\n');
  const lines = src.split('\n');

  let key = { tonic: 'C', accidental: '', mode: 'major' };
  let meter = { num: 4, den: 4 };
  let bpm = 96;
  const warnings = [];

  // --- the header lines -----------------------------------------------------
  const body = [];
  for (const raw of lines) {
    // A COMMENT IS A WHOLE LINE, OR COMES AFTER A SPACE. The "#" on
    // its own is the sharp sign, and it must not be taken for a
    // comment: "1=F#" is a key, not a comment.
    let line = raw.trim();
    if (line.startsWith('#')) continue;
    line = line.replace(/\s+#.*$/, '').trim();
    if (!line) continue;

    // THE KEY: "1=C", "1=#F", "1=F#" (the accidental is written on
    // either side of the letter in real scores), "6=A minor".
    const keyMatch = /^\s*[1-7]\s*=\s*([#b]?)\s*([A-Ga-g])\s*([#b]?)\s*(minor|major|min|maj)?/i.exec(line);
    // THE METRE: "4/4".
    const meterMatch = /(\d{1,2})\s*\/\s*(\d{1,2})/.exec(line);
    // THE TEMPO: "♩=96", "=96", "BPM 96", "tempo=96".
    const tempoMatch = /(?:♩\s*=\s*|=\s*|bpm\s*[:=]?\s*|tempo\s*[:=]?\s*)(\d{2,3})(?!\d)/i.exec(line);

    let isHeader = false;
    if (keyMatch) {
      key = {
        tonic: keyMatch[2].toUpperCase(),
        accidental: keyMatch[1] || keyMatch[3] || '',
        mode: (keyMatch[4] || 'major').toLowerCase().startsWith('min') ? 'minor' : 'major',
      };
      isHeader = true;
    }
    // The metre and the tempo are read on their own, so a header line
    // that carries all three ("1=F# 4/4 ♩=120") is read whole.
    if (meterMatch) {
      meter = { num: Number(meterMatch[1]), den: Number(meterMatch[2]) };
      isHeader = true;
    }
    if (tempoMatch) {
      bpm = Number(tempoMatch[1]);
      isHeader = true;
    }
    if (isHeader) continue;
    body.push(line);
  }

  // The tonic's pitch in octave 4 (middle C = 60).
  const tonicMidi = 60 + LETTERS[key.tonic] + ACCIDENTAL[key.accidental];
  // A minor is the relative minor: its tonic is the sixth degree.
  const scaleRoot = key.mode === 'minor' ? tonicMidi - 9 : tonicMidi;
  const scale = key.mode === 'minor'
    ? [0, 2, 3, 5, 7, 8, 10]
    : MAJOR;

  const beatUnit = 4 / meter.den;        // one metronome beat, in quarters
  const barLength = meter.num * beatUnit;

  // --- the music ------------------------------------------------------------
  const notes = [];
  const bars = [];
  let beat = 0;                          // the position, in quarters
  let barStart = 0;
  let barIndex = 0;

  const pushBar = () => {
    bars.push({ index: barIndex, startBeat: barStart, endBeat: beat, notes: [] });
    barIndex += 1;
    barStart = beat;
  };

  for (const line of body) {
    // The tokens: a note is a digit with its marks, and the marks may
    // sit before the next digit.
    const tokens = line.match(/[0-7](?:[',˙ʻ•]*)(?:_*)(?:\.*)|[-~]|./g) || [];
    let i = 0;
    while (i < tokens.length) {
      const tok = tokens[i];
      i += 1;
      if (tok === '|') {
        pushBar();
        continue;
      }
      if (tok === ' ' || tok === '\t') continue;
      if (/[0-7]/.test(tok[0])) {
        // --- the note -------------------------------------------------------
        const degree = Number(tok[0]);
        const marks = tok.slice(1);
        let octave = 0;
        let beams = 0;
        let dots = 0;
        for (const ch of marks) {
          if (ch === "'" || ch === '˙' || ch === 'ʻ') octave += 1;
          else if (ch === ',' || ch === '•') octave -= 1;
          else if (ch === '_') beams += 1;
          else if (ch === '.') dots += 1;
        }
        // The marks that follow the token (an underline written after a
        // space, say) belong to this note as well. The space between
        // them is skipped, so "5 -" and "5 - " are the same note.
        while (i < tokens.length) {
          const next = tokens[i];
          if (next === ' ' || next === '\t') { i += 1; continue; }
          if (next === '_') { beams += 1; i += 1; continue; }
          if (next[0] === '.' && next.length === 1) { dots += 1; i += 1; continue; }
          break;
        }

        let length = beatUnit / Math.pow(2, beams);
        for (let d = 0; d < dots; d += 1) length *= 1.5;

        // The dashes and the ties that follow. A dash holds the note
        // for one more beat of the metre; a tie holds it for its own
        // length again. The space between them is skipped, so "5 -"
        // and "5  -" are the same note.
        for (;;) {
          if (i < tokens.length && (tokens[i] === ' ' || tokens[i] === '\t')) { i += 1; continue; }
          if (i >= tokens.length) break;
          const next = tokens[i];
          if (next === '-') { length += beatUnit; i += 1; continue; }
          if (next === '~') { length += beatUnit / Math.pow(2, beams); i += 1; continue; }
          break;
        }

        // The pitch. A rest has no pitch.
        let pitch = null;
        if (degree !== 0) {
          const semis = scale[degree - 1];
          pitch = scaleRoot + semis + octave * 12;
          // Keep it inside a sane octave range.
          while (pitch < 48) pitch += 12;
          while (pitch > 88) pitch -= 12;
        }

        // THE FIRST BAR EXISTS BEFORE THE FIRST NOTE. The notes before
        // the first barline belong to bar one, and a bar that is only
        // created when the barline arrives loses them.
        if (!bars.length) pushBar();
        const note = {
          index: notes.length,
          degree,
          octave,
          pitch,
          beats: length,
          startBeat: beat,
          endBeat: beat + length,
          bar: barIndex,
          beams,
          dots,
          isRest: degree === 0,
        };
        notes.push(note);
        if (bars.length) bars[bars.length - 1].notes.push(note.index);
        beat += length;
        continue;
      }
      // Anything else (a stray character) is ignored, but counted.
      if (tok.trim()) warnings.push('ignored the character ' + JSON.stringify(tok) + ' in the score');
    }
  }
  if (notes.length && bars.length) bars[bars.length - 1].endBeat = beat;
  if (!bars.length) pushBar();
  // A score that ends with a barline leaves an empty bar behind it:
  // the barline closes the last bar, it does not open another one.
  while (bars.length > 1 && bars[bars.length - 1].notes.length === 0) bars.pop();

  // --- the clock ------------------------------------------------------------
  // The tempo is in quarters per minute, and the positions are in
  // quarters, so the conversion is exact.
  const msPerQuarter = 60000 / (bpm || 96);
  for (const n of notes) {
    n.startMs = n.startBeat * msPerQuarter;
    n.endMs = n.endBeat * msPerQuarter;
  }
  for (const b of bars) {
    b.startMs = b.startBeat * msPerQuarter;
    b.endMs = b.endBeat * msPerQuarter;
  }

  return {
    key,
    meter,
    bpm,
    beatUnit,
    beatsPerBar: barLength,
    msPerQuarter,
    notes,
    bars,
    totalMs: beat * msPerQuarter,
    warnings,
  };
}

/**
 * The score as the plain text the player reads back, so a score can be
 * written by hand and checked against the file.
 *
 * @param {object} score a score from parseJianpu
 * @returns {string} the score text
 */
export function jianpuToText(score) {
  const out = [];
  out.push('1=' + score.key.tonic + (score.key.accidental || '') +
    (score.key.mode === 'minor' ? ' minor' : '') + ' ' +
    score.meter.num + '/' + score.meter.den + ' ♩=' + score.bpm);
  for (const bar of score.bars) {
    const parts = bar.notes.map((i) => {
      const n = score.notes[i];
      let s = String(n.degree);
      s += "'".repeat(Math.max(0, n.octave));
      s += ','.repeat(Math.max(0, -n.octave));
      s += '_'.repeat(n.beams);
      s += '.'.repeat(n.dots);
      return s;
    });
    out.push(parts.join(' ') + ' |');
  }
  return out.join('\n');
}
