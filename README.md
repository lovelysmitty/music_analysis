# 簡譜 karaoke

A karaoke page for a numbered score (簡譜). The music plays, the score is
coloured as it goes — the note that is sounding is lit, the notes already
sung stay warm, the notes still to come are dim — and the page scrolls to
keep the music in view.

It is a static page: no build step, no CDN, no network. Open it on the
machine that has the music on it.

```
python3 -m http.server 8931      # then open http://127.0.0.1:8931/
```

**Or take one file and open it from the disk.** `player.html` has the
whole page inside it — the code, the score and the timing — so it needs
no server and no network. Open it and it plays. (The page as it stands
cannot be opened this way: a browser will not load a module, or a file,
from a `file://` address, which is what the CORS error in the console
was.)

```
node tools/build_player.mjs                    # writes player.html
node tools/build_player.mjs --embed-audio      # and the recording inside it
```

## What is in `media/` now

- `song.mid` — **the music**: the official MIDI of 周深《大魚》(Big Fish),
  four instruments, ♩=135, 5:17. The page plays it and the score is
  coloured against it, so the colour and the sound cannot drift apart.
- `jianpu.txt` — **the score**: the tune read out of that MIDI as
  music — one voice out of the arrangement — and written in the same
  notation the printed page uses (`1=C 4/4`, 516 notes, 75 bars).
  `node tools/score_from_midi.mjs` writes it, and `media/theme.json`
  holds the voice it read.
- `timing.json` — the milliseconds at which each of those 516 notes is
  sung, written by the same tool, straight from the MIDI.
- `jianpu-handwritten.txt` — the two handwritten 簡譜 pages, read by eye
  into text (281 notes). Kept as the reference: the first two lines
  match the MIDI note for note, and the dense rows do not, so the MIDI
  is what the page shows.
- `score-page1.jpg`, `score-page2.jpg` — the two handwritten pages.
- `recording.mp3` — the recording that came with the song, kept as a
  reference. The page does not play it: its length and its phrasing are
  not the song's, so the colours would drift.
- `demo/` — the demo song (a public-domain tune) and its score.

## What goes in `media/`

Drop the files in and the page finds them. Nothing else is needed.

| file | what it is | needed |
| --- | --- | --- |
| `jianpu.txt` | the numbered score | yes (or a MIDI) |
| `song.mid` | the MIDI — the music the page plays | yes, if there is a score |
| `song.mp3` | the recording (`.m4a`, `.ogg`, `.wav` also work) | optional |
| `timing.json` | the exact milliseconds of every note | optional |
| `song.json` | a manifest that names the files above | optional |

With no manifest the page looks for `jianpu.txt`, `song.mp3`, `song.mid`
and `timing.json` in `media/`.

If the usual names are not there, the page reads the folder itself and
takes the first file of each kind — so a recording called anything at
all (`Twinkle Twinkle.mpeg`, say) is found. When more than one text file
is there, the score is the one that starts like a score (`1=C 4/4` and
bar lines), not the first one alphabetically.

### Where the score came from

The official MIDI is read as MUSIC, which is much easier than reading
a recording: every note has its exact time, and the lines are in
separate tracks.

1. Which track sings the tune is found by testing each one against the
   tune's own opening, in all twelve keys. Here it is the electric
   piano, and the tune appears six times (45.1 s, 52.2 s, 59.3 s,
   144.7 s, 151.8 s, 158.9 s).
2. The tune's track also holds the piano's chords, so the notes are
   walked through in time and the voice is followed: of the notes
   sounding together, the one nearest the last note of the line is the
   one being sung. 663 notes become a line of 582.
3. That line is written out as a 簡譜 in the printed notation, with the
   times of every note.

The handwritten pages are the check on it: their first two lines (41
notes) match the MIDI note for note, so the notation agrees with the
printed page; the dense rows do not match, so the handwriting was read
wrong there and the MIDI is what the page shows.

### The 簡譜 text

```
1=C 4/4 ♩=96
1 1 5 5 | 6 6 5 - | 4 4 3 3 | 2 2 1 - |
```

- the first line is the key, the metre and the tempo: `1=C 4/4 ♩=96`
- `0` is a rest, `1`–`7` are the degrees of the scale
- `'` after a digit is an octave up, `,` an octave down
- `_` is a beam: one is an eighth, two a sixteenth
- `.` is a dot: the note is one half longer
- `-` holds the note for one more beat of the metre
- `|` is the barline

### The timing

The clock is the recording's own clock, and the colours follow it. The
note times come from, in order of preference:

1. **`timing.json`** — the exact times, when the recording does not
   follow the written tempo:
   ```json
   [{"start_ms": 0, "end_ms": 625}, {"start_ms": 625, "end_ms": 1250}]
   ```
   One entry per note, in the order of the score.
2. **the MIDI file** — the note on and note off times of the recording.
3. **the 簡譜 itself** — the notation says how long each note is.

If there is no recording, the page sings the score itself (from the MIDI
or the notation) and uses the browser's own audio clock, so the colours
still move. If the browser cannot play the recording at all — some
builds have no MP3 decoder — it falls back to singing and says so.

## The tools

```
python3 tools/make_demo.py                     # a demo song: 簡譜, MIDI and mp3
python3 tools/midi_to_jianpu.py song.mid       # a MIDI turned into a 簡譜
python3 tools/analyse_audio.py song.mpeg       # a recording turned into a 簡譜
node tools/score_from_midi.mjs                # the MIDI read as a 簡譜
node tools/dump_midi.mjs media/song.mid        # what is in the file
```

`analyse_audio.py` reads the sound itself and works out the melody, the
beats and the key, then writes the score, a MIDI and the exact note
times. So a recording on its own is enough: the page colours the score
from the recording's own clock. The pitches come from the autocorrelation
of each short window of sound; the notes are the runs of windows that
hold the same pitch; two notes of the same pitch in a row are told apart
by the jump in the loudness that comes with a new note; the beat is the
strongest interval between the starts of the notes; and the key is the
one of the twelve that the melody fits best.

`make_demo.py` writes "Twinkle, Twinkle, Little Star" — public domain, so
nothing here belongs to anyone — as the three files the page reads, all
written from one list of notes so they agree with each other.

`midi_to_jianpu.py` writes the numbered score from a MIDI: the melody
becomes the degrees, the lengths become the underlines and the dashes,
and the key is worked out from how the tune fits the scale and where it
ends.

## The keys

Space plays and pauses. ← and → jump five seconds. Click a note to go to
it. The progress bar can be clicked too.

## The files

```
index.html          the page
app.js              the player: the score, the clock, the colours, the scroll
styles.css          the look
lib/jianpu.js       the 簡譜 reader: a numbered score becomes notes with timing
lib/midi.js         a small MIDI reader: the notes and their times
lib/synth.js        the voice, for when there is no recording
player.html         the whole page in one file: no server, no network
tools/              the demo song, the MIDI converter, the recording analyser
                    and the builder for the one-file page
test/               the tests
```

This project stands on its own. It shares no code with the Adult Vocab
podcast project; only the idea — colour the words by the time in the
audio — was carried over.
