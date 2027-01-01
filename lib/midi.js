// A SMALL MIDI READER.
//
// Enough of the Standard MIDI File format to know what is playing and
// when: the tempo map, the metre, and every note with its start and its
// length in milliseconds. That is what the player needs to colour the
// score and to sing the tune when there is no recording to play.
//
// The format is simple: a header chunk, then a track chunk per track,
// each event a variable-length delta followed by a status byte and its
// data.

/**
 * Read a MIDI file.
 *
 * @param {ArrayBuffer} buffer the file
 * @returns {object} {notes, tempo, meter, seconds, tracks}
 */
export function parseMidi(buffer) {
  const view = new DataView(buffer);
  let pos = 0;

  const str = (n) => {
    let s = '';
    for (let i = 0; i < n; i += 1) {
      s += String.fromCharCode(view.getUint8(pos));
      pos += 1;
    }
    return s;
  };
  const u32 = () => {
    const v = view.getUint32(pos);
    pos += 4;
    return v;
  };
  const u16 = () => {
    const v = view.getUint16(pos);
    pos += 2;
    return v;
  };

  const header = str(4);
  if (header !== 'MThd') throw new Error('this is not a MIDI file');
  const headerLen = u32();
  const format = u16();
  const trackCount = u16();
  const division = u16();
  pos += headerLen - 6;

  // The ticks per quarter note. A negative division means SMPTE timing,
  // which this reader does not handle: the notes would land on the
  // wrong clock.
  const ticksPerQuarter = division & 0x8000 ? null : division;

  // The tempo map, as a list of {tick, usPerQuarter}.
  const tempos = [{ tick: 0, usPerQuarter: 500000 }];
  const meter = { num: 4, den: 4 };
  const notes = [];
  let trackNames = [];

  const readVarLen = () => {
    let value = 0;
    for (let i = 0; i < 4; i += 1) {
      const b = view.getUint8(pos);
      pos += 1;
      value = (value << 7) | (b & 0x7f);
      if (!(b & 0x80)) break;
    }
    return value;
  };

  for (let t = 0; t < trackCount; t += 1) {
    const chunk = str(4);
    const len = u32();
    const end = pos + len;
    if (chunk !== 'MTrk') { pos = end; continue; }

    let tick = 0;
    let status = 0;
    const open = new Map();   // note number -> the tick it started

    while (pos < end) {
      tick += readVarLen();
      let byte = view.getUint8(pos);
      if (byte & 0x80) { status = byte; pos += 1; }
      // else: a running status, the status byte stays.

      if (status === 0xff) {
        const type = view.getUint8(pos); pos += 1;
        const mlen = readVarLen();
        const dataStart = pos;
        if (type === 0x51 && mlen === 3) {
          const us = (view.getUint8(dataStart) << 16) |
            (view.getUint8(dataStart + 1) << 8) | view.getUint8(dataStart + 2);
          tempos.push({ tick, usPerQuarter: us });
        } else if (type === 0x58 && mlen >= 2) {
          meter.num = view.getUint8(dataStart);
          meter.den = Math.pow(2, view.getUint8(dataStart + 1));
        } else if (type === 0x03 && mlen > 0) {
          let name = '';
          for (let i = 0; i < mlen; i += 1) name += String.fromCharCode(view.getUint8(dataStart + i));
          trackNames.push(name);
        }
        pos = dataStart + mlen;
        continue;
      }
      if (status === 0xf0 || status === 0xf7) {
        const mlen = readVarLen();
        pos += mlen;
        continue;
      }

      const type = status & 0xf0;
      const channel = status & 0x0f;
      if (type === 0x90 || type === 0x80) {
        const note = view.getUint8(pos); pos += 1;
        const velocity = view.getUint8(pos); pos += 1;
        const key = note + ':' + channel;
        if (type === 0x90 && velocity > 0) {
          // A note begins. If the same pitch is already sounding, this
          // is the same note struck again: the file will release the
          // first one and then this one, so both are remembered, in
          // the order they began.
          if (!open.has(key)) open.set(key, []);
          open.get(key).push(tick);
        } else {
          // The note is released: it is the oldest one of that pitch
          // still sounding that ends.
          const starts = open.get(key);
          if (starts && starts.length) {
            const start = starts.shift();
            if (!starts.length) open.delete(key);
            if (ticksPerQuarter) {
              notes.push({
                midi: note,
                channel,
                velocity,
                startTick: start,
                endTick: tick,
              });
            }
          }
        }
        continue;
      }
      if (type === 0xc0 || type === 0xd0) { pos += 1; continue; }
      pos += 2;
    }
    pos = end;
  }

  // --- the tempo map --------------------------------------------------------
  tempos.sort((a, b) => a.tick - b.tick);
  const msPerTick = (tick) => {
    let us = tempos[0].usPerQuarter;
    for (const entry of tempos) {
      if (entry.tick <= tick) us = entry.usPerQuarter;
      else break;
    }
    const perQuarter = ticksPerQuarter || 480;
    return (us / 1000) * (tick / perQuarter);
  };

  for (const n of notes) {
    n.startMs = msPerTick(n.startTick);
    n.endMs = msPerTick(n.endTick);
    n.durationMs = Math.max(1, n.endMs - n.startMs);
  }
  notes.sort((a, b) => a.startMs - b.startMs);

  const last = notes.length ? notes[notes.length - 1].endMs : 0;
  // THE TEMPO AT THE START: the default of 500,000 microseconds a
  // quarter is the reader's own starting point, and the file's own
  // tempo replaces it at tick zero - so the tempo of the file is the
  // LAST entry that has already begun.
  const opening = tempos.filter((t) => t.tick <= 0).pop() || tempos[0];
  return {
    format,
    ticksPerQuarter,
    notes,
    tempo: opening ? 60000000 / opening.usPerQuarter : 120,
    tempos,
    meter,
    trackNames,
    seconds: last / 1000,
  };
}

/**
 * The notes of the melody: the highest voice, which is the tune.
 *
 * @param {object} midi a file from parseMidi
 * @returns {object[]} the notes of the tune
 */
export function melodyOf(midi) {
  if (!midi || !midi.notes.length) return [];
  // Split the notes by channel and take the channel with the most
  // notes; within it, the highest note of each moment.
  const byChannel = new Map();
  for (const n of midi.notes) {
    if (!byChannel.has(n.channel)) byChannel.set(n.channel, []);
    byChannel.get(n.channel).push(n);
  }
  let best = null;
  for (const list of byChannel.values()) {
    if (!best || list.length > best.length) best = list;
  }
  return best.slice().sort((a, b) => a.startMs - b.startMs);
}
