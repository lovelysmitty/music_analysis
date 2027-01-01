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
let audioData = null;
// The recording sits next to the page in the folder, so the zip of the
// repository works as it is.
let audioName = 'media/song.mp3';
if (embedAudio) {
  const audioPath = path.join(ROOT, 'media', 'song.mp3');
  if (fs.existsSync(audioPath)) {
    audioData = 'data:audio/mpeg;base64,' + fs.readFileSync(audioPath).toString('base64');
  }
}

const config = {
  title,
  jianpu: 'jianpu.txt',
  jianpuText: jianpu,
  timing: timingData ? 'timing.json' : null,
  timingData,
  audio: audioName,
  audioData,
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
console.log('wrote %s (%.1f MB)' % (out, html.length / 1024 / 1024));
if (audioData) console.log('  the recording is inside the file');
else console.log('  the recording is the file song.mp3 next to it');
