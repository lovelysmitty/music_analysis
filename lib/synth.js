// THE SINGER.
//
// When there is no recording, the score is still playable: the notes
// are played by the browser's own audio, and the same clock drives the
// colouring. The voice is a small electric piano: two oscillators, an
// envelope, and a filter that opens and closes with the note.
//
// The clock is the AudioContext's clock, not the wall clock: the page's
// animation frame and the sound then come from one time base, so the
// colour cannot drift away from the note.

const A4 = 440;

/**
 * The frequency of a MIDI note number.
 *
 * @param {number} midi the note number
 * @returns {number} the frequency in Hz
 */
export function frequencyOf(midi) {
  return A4 * Math.pow(2, (midi - 69) / 12);
}

/**
 * A player that sings a list of notes.
 *
 * @param {object} o
 * @param {number} [o.gain] the volume
 * @returns {object} the singer
 */
export function createSinger({ gain = 0.22 } = {}) {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx();
  const master = ctx.createGain();
  master.gain.value = gain;
  master.connect(ctx.destination);

  let notes = [];
  let startedAt = 0;      // the AudioContext time of position 0
  let fromMs = 0;        // the position the song was started from
  let playing = false;
  let voice = [];

  const stopAll = () => {
    for (const v of voice) {
      try { v.gain.gain.cancelScheduledValues(ctx.currentTime); v.gain.gain.setTargetAtTime(0, ctx.currentTime, 0.01); v.stopAt(ctx.currentTime + 0.08); } catch (e) {}
    }
    voice = [];
  };

  const sing = (note, atCtxTime) => {
    const dur = Math.max(0.08, (note.endMs - note.startMs) / 1000);
    const freq = frequencyOf(note.pitch);
    const g = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(9000, freq * 6), atCtxTime);
    filter.frequency.exponentialRampToValueAtTime(Math.max(220, freq * 1.6), atCtxTime + dur * 0.9);
    filter.Q.value = 0.7;

    const o1 = ctx.createOscillator();
    o1.type = 'triangle';
    o1.frequency.value = freq;
    const o2 = ctx.createOscillator();
    o2.type = 'sine';
    o2.frequency.value = freq * 2;
    const g2 = ctx.createGain();
    g2.gain.value = 0.25;

    g.gain.setValueAtTime(0.0001, atCtxTime);
    g.gain.exponentialRampToValueAtTime(1, atCtxTime + 0.012);
    g.gain.exponentialRampToValueAtTime(0.55, atCtxTime + Math.min(0.25, dur * 0.5));
    g.gain.exponentialRampToValueAtTime(0.0001, atCtxTime + dur);

    o1.connect(g);
    o2.connect(g2);
    g2.connect(g);
    g.connect(filter);
    filter.connect(master);

    o1.start(atCtxTime);
    o2.start(atCtxTime);
    o1.stop(atCtxTime + dur + 0.05);
    o2.stop(atCtxTime + dur + 0.05);
    voice.push({ gain: g, stopAt: atCtxTime + dur + 0.05 });
  };

  return {
    context: ctx,
    /** Load the notes to sing. */
    load(list) {
      notes = (list || []).filter((n) => n && n.pitch != null)
        .map((n) => ({ pitch: n.pitch, startMs: n.startMs, endMs: n.endMs }));
    },
    /** Play from a position, in milliseconds. */
    play(fromMs = 0) {
      stopAll();
      if (ctx.state === 'suspended') ctx.resume();
      fromMs = Math.max(0, fromMs);
      startedAt = ctx.currentTime;
      this.fromMs = fromMs;
      playing = true;
      const base = ctx.currentTime - fromMs / 1000;
      for (const n of notes) {
        if (n.endMs <= fromMs) continue;
        const at = base + n.startMs / 1000;
        if (at < ctx.currentTime) continue;
        sing(n, at);
      }
    },
    /** Stop playing, and remember where we were. */
    pause() {
      if (!playing) return this.positionMs();
      const at = this.positionMs();
      stopAll();
      playing = false;
      return at;
    },
    /** The position, in milliseconds. */
    get positionMs() {
      if (!playing) return this.fromMs || 0;
      return Math.max(0, (ctx.currentTime - startedAt) * 1000 + (this.fromMs || 0));
    },
    get isPlaying() { return playing; },
    /** The total length of the notes, in milliseconds. */
    get durationMs() {
      return notes.length ? Math.max(...notes.map((n) => n.endMs)) : 0;
    },
  };
}
