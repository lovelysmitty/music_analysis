// THE KARAOKE PLAYER.
//
// The score is drawn from the 簡譜 (the numbered notation), and it is
// coloured as the music plays: the note that is sounding is lit, the
// notes already sung stay warm, and the notes still to come are dim.
// The page scrolls to follow the music.
//
// WHERE THE TIMING COMES FROM, in order of preference:
//   1. media/timing.json  - the exact milliseconds of each note, for a
//      recording that does not follow the written tempo;
//   2. the MIDI file       - the note on/off times of the recording;
//   3. the 簡譜 itself     - the notation says how long each note is.
//
// The clock is the recording's own clock when there is a recording, and
// the browser's audio clock when the score is being sung by the page
// itself. One clock either way, so the colour cannot drift.

import { parseJianpu, jianpuToText } from './lib/jianpu.js';
import { parseMidi, melodyOf } from './lib/midi.js';
import { createSinger } from './lib/synth.js';

const MEDIA = 'media/';
// The usual names, tried first.
const CANDIDATES = {
  jianpu: ['jianpu.txt', 'score.txt', '简谱.txt', 'jianpu.jpu'],
  // The recording is not looked for: the MIDI is the music. A file
  // called recording.mp3 sits beside it as a reference.
  audio: ['song.mp3', 'song.m4a', 'song.ogg', 'song.wav', 'song.mp4', 'song.mpeg',
    'song.mpg', 'audio.mp3', 'audio.mpeg', 'music.mp3'],
  midi: ['song.mid', 'song.midi', 'music.mid', 'music.midi'],
  timing: ['timing.json'],
};
// And any other name: the folder is read, and the first file of each
// kind is taken. So a file called anything at all is found.
const BY_EXTENSION = {
  jianpu: ['.txt', '.jpu'],
  audio: ['.mp3', '.mpeg', '.mpg', '.m4a', '.wav', '.ogg', '.oga', '.aac', '.flac', '.mp4'],
  midi: ['.mid', '.midi'],
  timing: [],
  image: ['.png', '.jpg', '.jpeg', '.webp'],
};

const el = (id) => document.getElementById(id);
const state = {
  score: null,        // the parsed 簡譜
  midi: null,         // the parsed MIDI
  timingSource: '',
  notes: [],          // the notes the player colours, in order
  bars: [],
  audio: null,
  singer: null,
  playing: false,
  offsetMs: 0,        // the recording's offset from the score
  tempoScale: 1,      // the recording's tempo against the written one
  lastIndex: -1,
  lastBar: -1,
  durationMs: 0,
};

// ---------------------------------------------------------------------------
// The media files. The manifest names them; without one the page looks
// for the usual names, so dropping the files in is enough.
// ---------------------------------------------------------------------------
async function findMedia() {
  // THE SINGLE FILE. When the page is built into one file, the score
  // and the recording are given from outside, and nothing is fetched:
  // that is what lets the page work when it is opened straight from
  // the disk, with no server.
  const given = window.KARAOKE_CONFIG;
  if (given) return given;
  try {
    const res = await fetch(MEDIA + 'song.json', { cache: 'no-store' });
    if (res.ok) {
      const m = await res.json();
      return {
        title: m.title || '',
        jianpu: m.jianpu || null,
        audio: m.audio || null,
        midi: m.midi || null,
        timing: m.timing || null,
        offsetMs: Number(m.offset_ms) || 0,
        tempoScale: Number(m.tempo_scale) || 1,
      };
    }
  } catch (e) { /* no manifest: fall through to the search */ }

  const found = { title: '', jianpu: null, audio: null, midi: null, timing: null, image: null };

  // The usual names.
  for (const [kind, names] of Object.entries(CANDIDATES)) {
    for (const name of names) {
      const url = MEDIA + name;
      try {
        const head = await fetch(url, { method: 'HEAD', cache: 'no-store' });
        if (head.ok) { found[kind] = name; break; }
      } catch (e) { /* keep looking */ }
    }
  }

  // THE FOLDER ITSELF, for any other name. A static server can list a
  // folder, and the first file of each kind is taken.
  let listed = [];
  try {
    const res = await fetch(MEDIA, { cache: 'no-store' });
    if (res.ok) {
      const html = await res.text();
      const names = [];
      const re = /href="([^"?]+)"/g;
      let m;
      while ((m = re.exec(html))) {
        const name = decodeURIComponent(m[1]);
        if (name === '/' || name.endsWith('/')) continue;
        names.push(name);
      }
      // The longest name first: the demo song is longer than a stray
      // readme, and the score is the longest text file.
      names.sort((a, b) => b.length - a.length);
      listed = names;
    }
  } catch (e) { /* no listing: the usual names will do */ }

  // THE SCORE IS SNIFFED, NOT GUESSED. A folder may hold a readme next
  // to the score, so the text files are opened and the one that starts
  // like a score ("1=C 4/4 tempo=96") is the score.
  const looksLikeScore = async (name) => {
    try {
      const res = await fetch(MEDIA + name, { cache: 'no-store' });
      if (!res.ok) return false;
      const text = await res.text();
      return /^\s*[1-7]\s*=/m.test(text) || /\|\s*\n/.test(text);
    } catch (e) { return false; }
  };
  const pick = async (kind, taken) => {
    if (found[kind]) return;
    const exts = BY_EXTENSION[kind] || [];
    const names = listed.filter((name) => !taken.has(name) &&
      exts.some((e) => name.toLowerCase().endsWith(e)));
    if (kind === 'jianpu') {
      for (const name of names) {
        if (await looksLikeScore(name)) { found[kind] = name; taken.add(name); return; }
      }
    }
    if (names.length) {
      found[kind] = names[0];
      taken.add(names[0]);
    }
  };
  const taken = new Set(Object.values(found).filter(Boolean));
  for (const kind of ['jianpu', 'audio', 'midi', 'timing', 'image']) await pick(kind, taken);
  // The timing file is JSON, not a score: it is named by its own name.
  if (!found.timing) {
    for (const name of listed) {
      if (name.toLowerCase().endsWith('.json') && !name.toLowerCase().includes('song')) {
        found.timing = name;
        break;
      }
    }
  }
  return found;
}

// ---------------------------------------------------------------------------
// The score and the timing.
// ---------------------------------------------------------------------------
async function loadScore(media) {
  const problems = [];

  // --- the 簡譜 ------------------------------------------------------------
  let score = null;
  if (media.jianpu) {
    try {
      const text = media.jianpuText != null
        ? media.jianpuText
        : await (await fetch(MEDIA + media.jianpu, { cache: 'no-store' })).text();
      score = parseJianpu(text);
      for (const w of score.warnings) problems.push(w);
    } catch (e) {
      problems.push('the 簡譜 could not be read: ' + e.message);
    }
  }

  // --- the MIDI ------------------------------------------------------------
  let midi = null;
  if (media.midiData != null) {
    // The MIDI is inside the page: that is what lets the single file
    // work when it is opened straight from the disk.
    try {
      const raw = atob(String(media.midiData));
      const bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
      midi = parseMidi(bytes.buffer);
    } catch (e) {
      problems.push('the MIDI could not be read: ' + e.message);
    }
  } else if (media.midi) {
    try {
      const buf = await (await fetch(MEDIA + media.midi, { cache: 'no-store' })).arrayBuffer();
      midi = parseMidi(buf);
    } catch (e) {
      problems.push('the MIDI could not be read: ' + e.message);
    }
  }

  // --- the timing ----------------------------------------------------------
  let notes = [];
  let bars = [];
  let timingSource = '';

  if (score) {
    notes = score.notes.map((n) => ({
      index: n.index,
      degree: n.degree,
      octave: n.octave,
      beams: n.beams,
      dots: n.dots,
      pitch: n.pitch,
      startMs: n.startMs,
      endMs: n.endMs,
      bar: n.bar,
    }));
    bars = score.bars.map((b) => ({
      index: b.index,
      startMs: b.startMs,
      endMs: b.endMs,
      notes: b.notes.slice(),
    }));
    timingSource = 'the 簡譜 (♩=' + score.bpm + ')';
  }

  // The MIDI's own notes are the music: the browser plays them, and
  // the score is coloured against them.
  state.midiNotes = midi ? midi.notes : [];
  state.melodyChannel = melodyOf(midi).length ? melodyOf(midi)[0].channel : 0;

  // The MIDI's own notes are the timing when the score and the MIDI
  // describe the same tune: the note count is the check.
  const melody = midi ? melodyOf(midi) : [];
  if (melody.length && notes.length === melody.length) {
    for (let i = 0; i < notes.length; i += 1) {
      notes[i].startMs = melody[i].startMs;
      notes[i].endMs = melody[i].endMs;
      if (notes[i].pitch == null) notes[i].pitch = melody[i].midi;
    }
    timingSource = 'the MIDI file (the note on/off times)';
  } else if (melody.length && !notes.length) {
    notes = melody.map((n, i) => ({
      index: i, degree: null, octave: null, beams: 0, dots: 0,
      pitch: n.midi, startMs: n.startMs, endMs: n.endMs, bar: 0,
    }));
    timingSource = 'the MIDI file';
  }

  // --- the exact timing ----------------------------------------------------
  if (media.timing || media.timingData) {
    try {
      const t = media.timingData != null
        ? media.timingData
        : await (await fetch(MEDIA + media.timing, { cache: 'no-store' })).json();
      const list = Array.isArray(t) ? t : (t.notes || []);
      if (list.length === notes.length) {
        for (let i = 0; i < notes.length; i += 1) {
          const row = list[i];
          notes[i].startMs = Number(row.start_ms != null ? row.start_ms : row.startMs);
          notes[i].endMs = Number(row.end_ms != null ? row.end_ms : row.endMs);
        }
        timingSource = 'timing.json (the exact note times)';
      } else {
        problems.push('timing.json has ' + list.length + ' notes but the score has ' + notes.length);
      }
    } catch (e) {
      problems.push('timing.json could not be read: ' + e.message);
    }
  }

  // The bars follow the notes, whatever the timing was.
  if (!bars.length && notes.length) {
    bars = [{ index: 0, startMs: notes[0].startMs, endMs: notes[notes.length - 1].endMs, notes: notes.map((n) => n.index) }];
  }

  state.score = score;
  state.midi = midi;
  state.notes = notes;
  state.bars = bars;
  state.timingSource = timingSource;
  return problems;
}

// THE PAGE SINGS THE SCORE. The notes are played by the browser's own
// audio, and the browser's audio clock is the clock the colouring
// follows - so the score still moves even with no recording at all.
function startSinger() {
  if (state.singer) return;
  const singer = createSinger();
  if (state.midiNotes && state.midiNotes.length) {
    // The MIDI is the music: the melody loud, the accompaniment behind
    // it.
    singer.load(state.midiNotes.map((n) => ({
      pitch: n.midi,
      startMs: n.startMs,
      endMs: n.endMs,
      gain: n.channel === state.melodyChannel ? 1 : 0.32,
    })));
  } else {
    singer.load(state.notes.filter((n) => n.pitch != null));
  }
  state.singer = singer;
  state.durationMs = Math.max(state.durationMs, singer.durationMs);
  if (state.recordingNote) state.recordingNote = state.recordingNote;
}

// ---------------------------------------------------------------------------
// Drawing the score.
// ---------------------------------------------------------------------------
function drawScore() {
  const scoreBox = el('score');
  scoreBox.innerHTML = '';
  const frag = document.createDocumentFragment();

  for (const bar of state.bars) {
    const barEl = document.createElement('div');
    barEl.className = 'bar';
    barEl.dataset.bar = String(bar.index);
    const barNo = document.createElement('span');
    barNo.className = 'bar-no';
    barNo.textContent = String(bar.index + 1);
    barEl.appendChild(barNo);
    for (const idx of bar.notes) {
      const n = state.notes[idx];
      if (!n) continue;
      const span = document.createElement('span');
      span.className = 'note'
        + (n.isRest || n.degree === 0 ? ' rest' : '')
        + (n.beams ? ' beam' + Math.min(3, n.beams) : '');
      span.dataset.index = String(n.index);
      span.dataset.start = String(n.startMs);
      span.dataset.end = String(n.endMs);
      span.innerHTML =
        '<span class="digits">' + (n.degree === null ? '•' : n.degree) + '</span>' +
        '<span class="octave up">' + "˙".repeat(Math.max(0, n.octave)) + '</span>' +
        '<span class="octave down">' + "·".repeat(Math.max(0, -n.octave)) + '</span>';
      span.title = n.pitch != null ? 'MIDI ' + n.pitch : '';
      barEl.appendChild(span);
    }
    frag.appendChild(barEl);
  }
  scoreBox.appendChild(frag);
  state.noteEls = Array.from(scoreBox.querySelectorAll('.note'));
}

// ---------------------------------------------------------------------------
// The clock.
// ---------------------------------------------------------------------------
function positionMs() {
  if (state.audio) {
    return Math.max(0, state.audio.currentTime * 1000 + state.offsetMs);
  }
  if (state.singer) return state.singer.positionMs;
  return 0;
}

function indexAt(ms) {
  const notes = state.notes;
  let lo = 0, hi = notes.length - 1, best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (notes[mid].startMs <= ms) { best = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  if (best >= 0 && ms > notes[best].endMs + 400) return -1;  // a rest between the notes
  return best;
}

// ---------------------------------------------------------------------------
// The paint: the colour of every note, and the scroll.
// ---------------------------------------------------------------------------
function paint() {
  const ms = positionMs();
  const idx = indexAt(ms);

  if (idx !== state.lastIndex) {
    // The notes that changed: the one before, the ones between, the one
    // now.
    const from = Math.min(idx, state.lastIndex);
    const to = Math.max(idx, state.lastIndex);
    if (from >= 0) {
      for (let i = from; i <= to; i += 1) {
        const e = state.noteEls[i];
        if (!e) continue;
        e.classList.toggle('sung', i < idx);
        e.classList.toggle('now', i === idx);
      }
    }
    state.lastIndex = idx;
  }

  // The bar that is playing, and the scroll that follows it.
  let bar = -1;
  for (const b of state.bars) {
    if (ms >= b.startMs - 50 && ms < b.endMs + 50) { bar = b.index; break; }
  }
  if (bar >= 0 && bar !== state.lastBar) {
    const box = el('score');
    const barEl = box.querySelector('.bar[data-bar="' + bar + '"]');
    if (barEl) {
      const target = barEl.offsetTop - box.clientHeight / 2 + barEl.clientHeight / 2;
      box.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
      for (const e of box.querySelectorAll('.bar')) {
        e.classList.toggle('playing', Number(e.dataset.bar) === bar);
      }
    }
    state.lastBar = bar;
  }

  // The bar at the bottom of the page.
  const total = state.durationMs || 1;
  el('progressFill').style.width = Math.min(100, (ms / total) * 100) + '%';
  el('clock').textContent = fmt(ms) + ' / ' + fmt(total);
  el('nowPlaying').textContent = idx >= 0 && state.notes[idx]
    ? ('now: ' + (state.notes[idx].degree === null ? 'note' : state.notes[idx].degree) +
       (state.notes[idx].pitch != null ? '  (MIDI ' + state.notes[idx].pitch + ')' : ''))
    : '';

  requestAnimationFrame(paint);
}

function fmt(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  return String(m).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}

// ---------------------------------------------------------------------------
// The controls.
// ---------------------------------------------------------------------------
async function play() {
  if (state.audio) {
    try {
      await state.audio.play();
      state.playing = true;
    } catch (e) {
      // The browser refused: sing the score instead of doing nothing.
      state.audio = null;
      startSinger();
      state.singer.play(positionMs());
      state.playing = true;
      state.recordingNote = 'the browser would not start the recording, so the page is singing the score instead';
      el('meta').textContent = el('meta').textContent + '  ·  ' + state.recordingNote;
    }
  } else if (state.singer) {
    // The song begins before the score does; the music starts where
    // the score starts.
    const first = state.notes.length ? state.notes[0].startMs : 0;
    state.singer.play(positionMs() || first);
    state.playing = true;
  }
  el('btnPlay').textContent = '❚❚';
}

function pause() {
  if (state.audio) state.audio.pause();
  else if (state.singer) state.singer.pause();
  state.playing = false;
  el('btnPlay').textContent = '▶';
}

function seek(ms) {
  const at = Math.max(0, Math.min(state.durationMs, ms));
  if (state.audio) state.audio.currentTime = Math.max(0, (at - state.offsetMs) / 1000);
  else if (state.singer) {
    const wasPlaying = state.singer.isPlaying;
    state.singer.play(at);
    if (!wasPlaying) state.singer.pause();
  }
  state.lastIndex = -1;
  state.lastBar = -1;
}

async function boot() {
  const media = await findMedia();
  state.offsetMs = media.offsetMs || 0;
  state.tempoScale = media.tempoScale || 1;

  const problems = await loadScore(media);
  state.recordingNote = '';
  if (!state.notes.length) {
    el('status').innerHTML =
      '<strong>No score yet.</strong> Drop the files into <code>media/</code>:<br>' +
      '<ul>' +
      '<li><code>jianpu.txt</code> — the numbered score (e.g. <code>1=C 4/4 ♩=96</code> then the notes)</li>' +
      '<li><code>song.mp3</code> — the recording (optional)</li>' +
      '<li><code>song.mid</code> — the MIDI (optional; it also gives the timing)</li>' +
      '<li><code>timing.json</code> — the exact note times (optional)</li>' +
      '</ul>' +
      (problems.length ? '<p class="warn">' + problems.join('<br>') + '</p>' : '');
    return;
  }

  drawScore();
  state.durationMs = Math.max(
    state.notes.length ? state.notes[state.notes.length - 1].endMs : 0,
    state.audio ? 0 : 0,
  );

  // --- the recording -------------------------------------------------------
  // A browser without the MP3 codec cannot play the recording, and a
  // recording that cannot play would leave the score frozen. So the
  // page checks first: if it cannot play the file, it sings the score
  // itself, from the MIDI or the notation, and says so.
  let recording = null;
  let recordingNote = '';
  if (media.audio) {
    const source = media.audioData ? media.audioData : MEDIA + media.audio;
    const probe = document.createElement('audio');
    const playable = media.audioData ? 'maybe'
      : (probe.canPlayType('audio/mpeg') || probe.canPlayType('audio/mp4') ||
        (media.audio.endsWith('.wav') ? 'maybe' : '') || (media.audio.endsWith('.ogg') ? 'maybe' : ''));
    if (!playable) {
      recordingNote = 'this browser cannot play ' + media.audio + ' (no MP3 decoder), so the page is singing the score instead';
    } else {
      recording = new Audio(source);
      recording.preload = 'auto';
      recording.addEventListener('loadedmetadata', () => {
        const len = recording.duration * 1000;
        if (len > state.durationMs) state.durationMs = len;
      });
      recording.addEventListener('ended', () => { state.playing = false; el('btnPlay').textContent = '▶'; });
      recording.addEventListener('error', () => {
        // The file is there but will not play: sing instead, rather
        // than freeze the score.
        recordingNote = media.audio + ' would not play, so the page is singing the score instead';
        state.audio = null;
        startSinger();
      });
      state.audio = recording;
    }
  }
  if (!state.audio) startSinger();

  el('title').textContent = media.title || '簡譜 karaoke';
  el('meta').textContent = [
    state.score ? ('1=' + state.score.key.tonic + (state.score.key.accidental || '') +
      ' ' + state.score.meter.num + '/' + state.score.meter.den + ' ♩=' + state.score.bpm) : null,
    state.notes.length + ' notes',
    'timing: ' + state.timingSource,
    state.audio ? ('audio: ' + media.audio) : 'no recording: the page sings the score',
    state.recordingNote || null,
  ].filter(Boolean).join('  ·  ');
  if (problems.length) {
    el('status').innerHTML = '<p class="warn">' + problems.join('<br>') + '</p>';
  }

  el('btnPlay').addEventListener('click', () => (state.playing ? pause() : play()));
  el('btnBack').addEventListener('click', () => seek(positionMs() - 5000));
  el('btnFwd').addEventListener('click', () => seek(positionMs() + 5000));
  el('progress').addEventListener('click', (e) => {
    const box = el('progress').getBoundingClientRect();
    seek(((e.clientX - box.left) / box.width) * state.durationMs);
  });
  document.addEventListener('keydown', (e) => {
    if (e.code === 'Space') { e.preventDefault(); state.playing ? pause() : play(); }
    else if (e.code === 'ArrowRight') { e.preventDefault(); seek(positionMs() + 5000); }
    else if (e.code === 'ArrowLeft') { e.preventDefault(); seek(positionMs() - 5000); }
  });
  // Click a note to go to it.
  el('score').addEventListener('click', (e) => {
    const note = e.target.closest('.note');
    if (!note) return;
    seek(Number(note.dataset.start));
  });

  requestAnimationFrame(paint);
}

boot();
