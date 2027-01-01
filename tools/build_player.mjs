#!/usr/bin/env node
// BUILD THE SINGLE FILE.
//
// The page as it stands is three scripts and a stylesheet, and it reads
// its music over the network - which means it needs a server, and
// opening it straight from the disk does not work (the browser will
// not load a module, or a file, from a file:// address).
//
// This builds one file with all of it inside: the code, the score, the
// timing, and (with --embed-audio) the recording itself. That file can
// be opened from the disk, with no server and no network.
//
//   node tools/build_player.mjs
//   node tools/build_player.mjs --embed-audio
//
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const embedAudio = process.argv.includes('--embed-audio');
const title = process.env.KARAOKE_TITLE || '簡譜 karaoke';

const css = read('styles.css');
const libs = ['lib/jianpu.js', 'lib/midi.js', 'lib/synth.js']
  .map((p) => read(p).replace(/^export\s+/gm, ''))
  .join('\n');
let app = read('app.js').replace(/^import\s+.*$/gm, '');

// THE MEDIA. The score and the timing are put in as they are; the
// recording is either a path next to the file, or inside it.
const jianpu = fs.existsSync(path.join(ROOT, 'media', 'jianpu.txt'))
  ? read('media/jianpu.txt') : '';
let timingData = null;
const timingPath = path.join(ROOT, 'media', 'timing.json');
if (fs.existsSync(timingPath)) {
  try { timingData = JSON.parse(fs.readFileSync(timingPath, 'utf8')); } catch (e) { timingData = null; }
}
// THE MIDI GOES INSIDE. The music is the MIDI, so the single file
// carries it: that is what lets the page work when it is opened
// straight from the disk, with no server and no network.
let midiData = null;
const midiPath = path.join(ROOT, 'media', 'song.mid');
if (fs.existsSync(midiPath)) {
  midiData = fs.readFileSync(midiPath).toString('base64');
}
// The recording sits next to the page in the folder as a reference: it
// is not what the page plays.

const config = {
  title,
  jianpu: 'jianpu.txt',
  jianpuText: jianpu,
  timing: timingData ? 'timing.json' : null,
  timingData,
  midi: midiData ? 'song.mid' : null,
  midiData,
  // The music is the MIDI; the recording is only a reference file, so
  // the page does not play it.
  audio: null,
  audioData: null,
};
if (!jianpu) {
  console.log('there is no media/jianpu.txt: the file will be built without a score');
}

const html = `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
${css}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1 id="title">${title}</h1>
    <div class="meta" id="meta">loading…</div>
  </header>

  <div class="score-frame">
    <div id="score" aria-label="the score"></div>
  </div>

  <div class="transport">
    <div class="controls">
      <button id="btnBack" title="back five seconds">⏪</button>
      <button id="btnPlay" class="primary" title="play or pause (space)">▶</button>
      <button id="btnFwd" title="forward five seconds">⏩</button>
      <div id="progress"><div id="progressFill"></div></div>
      <div class="clock" id="clock">00:00 / 00:00</div>
    </div>
    <div class="now-playing" id="nowPlaying"></div>
  </div>

  <div class="status" id="status"></div>
  <div class="hint">
    Space plays and pauses. ← and → jump five seconds. Click a note to go to it.
  </div>
</div>
<script>
window.KARAOKE_CONFIG = ${JSON.stringify(config)};
</script>
<script>
(function () {
${libs}
${app}
})();
</script>
</body>
</html>
`;

const out = path.join(ROOT, 'player.html');
fs.writeFileSync(out, html);
console.log('wrote ' + out + ' (' + (html.length / 1024 / 1024).toFixed(1) + ' MB)');
if (midiData) console.log('  the MIDI is inside the file (' + (midiData.length / 1024).toFixed(0) + ' KB)');
console.log('  the recording is the file recording.mp3 next to it');
