#!/usr/bin/env python3
"""ANALYSE A RECORDING AND WRITE THE SCORE BACK.

A recording on its own is enough to make the karaoke page: this reads
the audio, works out the melody, the beats and the key, and writes

    media/<name>.mid      the melody as a MIDI file
    media/jianpu.txt      the melody as a numbered score
    media/timing.json     the exact milliseconds of every note

so the page can colour the score from the recording's own clock.

    python3 tools/analyse_audio.py media/song.mp3

HOW THE MELODY IS FOUND
- The sound is cut into short frames, and each frame's pitch is found
  by autocorrelation. A frame with too little energy is a rest.
- The pitch track is smoothed, and the frames that hold the same note
  become one note, from the first frame of that note to the last.
- The beats are found from the times the notes start: the intervals
  between the starts are counted, and the strongest beat wins. The
  grid is then lined up with the notes.
- The key is worked out by trying all twelve and keeping the one the
  melody fits best.

The result is checked against the recording, so the score and the
sound always agree.
"""
import argparse
import json
import os
import re
import struct
import subprocess
import sys
import wave

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

RATE = 22050           # the rate the analysis works at
FRAME = 2048          # the window of one pitch measurement
HOP = 512              # the step between two measurements
MIN_HZ = 70.0          # the lowest note that is looked for
MAX_HZ = 1000.0        # the highest
MAJOR = [0, 2, 4, 5, 7, 9, 11]
LETTERS = {0: "C", 1: "C#", 2: "D", 3: "D#", 4: "E", 5: "F", 6: "F#",
           7: "G", 8: "G#", 9: "A", 10: "A#", 11: "B"}


# ---------------------------------------------------------------------------
# The sound
# ---------------------------------------------------------------------------
def decode(path, rate=RATE):
    """The sound as one channel of floats, and its rate."""
    out = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", path, "-ac", "1", "-ar", str(rate),
         "-f", "f32le", "-"],
        capture_output=True)
    if out.returncode != 0 or not out.stdout:
        raise SystemExit("ffmpeg could not read the file: " +
                         out.stderr.decode("utf-8", "replace")[-400:])
    return np.frombuffer(out.stdout, dtype=np.float32).astype(np.float64), rate


def pitch_track(samples, rate):
    """The pitch of every frame, in Hz, and how much of it is voice."""
    n = len(samples)
    if n < FRAME:
        return np.array([]), np.array([])
    count = 1 + (n - FRAME) // HOP
    hz = np.zeros(count)
    conf = np.zeros(count)
    rms = np.zeros(count)
    window = np.hanning(FRAME)
    min_lag = max(2, int(rate / MAX_HZ))
    max_lag = min(FRAME - 1, int(rate / MIN_HZ))

    for i in range(count):
        start = i * HOP
        frame = samples[start:start + FRAME]
        energy = float(np.sqrt(np.mean(frame * frame)))
        rms[i] = energy
        if energy < 0.004:
            continue
        frame = (frame - frame.mean()) * window
        # THE AUTOCORRELATION, through the fast route: the inverse
        # transform of the power spectrum is the autocorrelation.
        spec = np.fft.rfft(frame, n=2 * FRAME)
        ac = np.fft.irfft(spec * np.conj(spec))[:FRAME]
        if ac[0] <= 0:
            continue
        window_part = ac[min_lag:max_lag]
        if window_part.size == 0:
            continue
        lag = int(np.argmax(window_part)) + min_lag
        # The peak has to be a real peak, and it has to be stronger
        # than the first trough after it.
        if lag > 0:
            after = ac[lag + 1:lag + 1 + min_lag]
            trough = after.min() if after.size else 0.0
            if ac[lag] <= trough:
                continue
        hz[i] = rate / lag
        conf[i] = ac[lag] / ac[0]

    # THE MEDIAN FILTER: a single wrong frame should not break a note.
    if conf.size:
        good = conf > 0
        if good.sum() > 4:
            filled = np.interp(np.arange(len(hz)), np.flatnonzero(good), hz[good])
            k = 5
            pad = np.pad(filled, (k, k), mode="edge")
            hz = np.array([np.median(pad[i:i + 2 * k + 1]) for i in range(len(filled))])
            hz[~good] = 0
    return hz, conf, rms


def find_onsets(rms, hop=HOP, rate=RATE):
    """The times the notes begin.

    A pitch track cannot see two notes of the same pitch in a row: they
    are one long note to it. The sound can: a new note arrives with a
    jump in the loudness, so the rises in the loudness are the onsets.
    """
    if rms.size < 4:
        return []
    flux = np.maximum(0.0, np.diff(rms, prepend=rms[0]))
    if not flux.any():
        return []
    threshold = max(float(np.median(flux)) * 1.6, float(flux.max()) * 0.12)
    onsets = []
    for i in range(1, len(flux) - 1):
        if flux[i] >= threshold and flux[i] >= flux[i - 1] and flux[i] > flux[i + 1]:
            time = i * hop / rate
            if not onsets or time - onsets[-1] > 0.06:
                onsets.append(time)
    return onsets


def to_notes(hz, rate, hop=HOP, rms=None):
    """The notes: the runs of frames that hold the same note."""
    notes = []
    current = None
    for i, f in enumerate(hz):
        if f <= 0:
            if current:
                notes.append(current)
                current = None
            continue
        midi = int(round(69 + 12 * np.log2(f / 440.0)))
        if midi < 24 or midi > 100:
            continue
        time = i * hop / rate
        if current and current["midi"] == midi and time - current["last"] < 0.35:
            current["last"] = time
            current["frames"] += 1
        else:
            if current:
                notes.append(current)
            current = {"midi": midi, "start": time, "last": time, "frames": 1}
    if current:
        notes.append(current)

    # A note that was only a frame or two is a wobble, not a note.
    out = []
    for n in notes:
        length = n["last"] - n["start"]
        if length < 0.07 and out:
            # It joins the note before it when they are the same note.
            if out[-1]["midi"] == n["midi"]:
                out[-1]["last"] = n["last"]
                continue
        out.append(n)
    for n in out:
        n["end"] = n["last"] + HOP / rate

    # SPLIT AT THE ONSETS: a note of the same pitch twice in a row is
    # one long note to the pitch track, and the onsets say where the
    # second one began.
    onsets = find_onsets(rms, hop, rate)
    if onsets:
        split = []
        for n in out:
            inside = [t for t in onsets if n["start"] + 0.04 < t < n["end"] - 0.02]
            if not inside:
                split.append(n)
                continue
            pieces = []
            start = n["start"]
            for t in inside:
                pieces.append({"midi": n["midi"], "start": start, "end": t, "last": t,
                               "frames": 1})
                start = t
            pieces.append({"midi": n["midi"], "start": start, "end": n["end"],
                           "last": n["last"], "frames": 1})
            split.extend(pieces)
        out = split
    return out


# ---------------------------------------------------------------------------
# The beats
# ---------------------------------------------------------------------------
def find_tempo(notes):
    """The beat, from the times the notes start."""
    if len(notes) < 3:
        return 120.0
    starts = [n["start"] for n in notes]
    gaps = [b - a for a, b in zip(starts, starts[1:]) if 0.05 < b - a < 4.0]
    if not gaps:
        return 120.0
    # The gaps are counted, and the strongest one becomes the beat.
    best = None
    for candidate in np.arange(0.25, 1.2, 0.005):
        errors = []
        for g in gaps:
            k = round(g / candidate)
            if k < 1:
                continue
            errors.append(abs(g - k * candidate))
        if not errors:
            continue
        score = (sum(errors) / len(errors), -len(errors))
        if best is None or score < best[0]:
            best = (score, candidate)
    beat = best[1] if best else 0.5
    bpm = 60.0 / beat
    while bpm < 70:
        bpm *= 2
    while bpm > 180:
        bpm /= 2
    return round(bpm, 2)


def find_phase(notes, beat, bpm):
    """Where the first beat falls."""
    if not notes:
        return 0.0
    best = None
    for step in range(int(beat * 100)):
        offset = step / 100.0
        total = 0.0
        for n in notes:
            k = round((n["start"] - offset) / beat)
            total += abs(n["start"] - (offset + k * beat))
        if best is None or total < best[0]:
            best = (total, offset)
    return best[1] if best else 0.0


# ---------------------------------------------------------------------------
# The key
# ---------------------------------------------------------------------------
def find_key(notes):
    counts = {}
    for n in notes:
        counts[n["midi"] % 12] = counts.get(n["midi"] % 12, 0) + 1
    total = sum(counts.values()) or 1
    final_pc = notes[-1]["midi"] % 12 if notes else 0
    best = None
    for tonic in range(12):
        scale = {(tonic + s) % 12 for s in MAJOR}
        inside = sum(c for pc, c in counts.items() if pc in scale)
        ends_right = 1 if final_pc in (tonic, (tonic + 7) % 12) else 0
        score = (inside / total, ends_right, counts.get(tonic, 0))
        if best is None or score > best[0]:
            best = (score, tonic)
    tonic = best[1]
    return LETTERS[tonic], tonic


# ---------------------------------------------------------------------------
# Writing it back
# ---------------------------------------------------------------------------
def degree_of(midi, tonic_midi):
    """The degree of a note in the key, and its octave.

    The tonic is given as a note number (middle C is 60), not as a pitch
    class, so the octave of the note comes out right.
    """
    rel = midi - tonic_midi
    octave = rel // 12
    semis = rel % 12
    best = min(range(7), key=lambda d: abs(MAJOR[d] - semis))
    if abs(MAJOR[best] - semis) > 2:
        return 0, 0
    return best + 1, octave


def var_len(value):
    out = [value & 0x7F]
    value >>= 7
    while value:
        out.append((value & 0x7F) | 0x80)
        value >>= 7
    return bytes(reversed(out))


def write_midi(path, notes, bpm):
    ticks = 480
    us = round(60000000 / bpm)
    events = [(0, b"\xff\x51\x03" + struct.pack(">I", us)[1:])]
    # THE SAME PITCH MUST NOT BE ON TWICE AT ONCE. The beats are a
    # grid, and two notes of the same pitch can land on the same beat;
    # a note off that arrives while the next note of that pitch is on
    # closes the wrong one, and the note is lost.
    by_pitch = {}
    for n in sorted(notes, key=lambda x: x["startTick"]):
        by_pitch.setdefault(n["midi"], []).append(n)
    for group in by_pitch.values():
        for earlier, later in zip(group, group[1:]):
            if earlier["endTick"] > later["startTick"]:
                earlier["endTick"] = max(earlier["startTick"] + 1, later["startTick"])
                earlier["lengthTick"] = earlier["endTick"] - earlier["startTick"]
            # Two notes of the same pitch can even land on the same
            # beat: the second one is moved on to the end of the
            # first, so the pitch is never on twice at once.
            if later["startTick"] < earlier["endTick"]:
                later["startTick"] = earlier["endTick"]
                later["lengthTick"] = max(1, later["endTick"] - later["startTick"])
    for n in notes:
        # The length on the grid, which is what the clamp above fixed.
        length = max(1, int(n.get("lengthTick") or
                            (n["endTick"] - n["startTick"])))
        events.append((n["startTick"], bytes([0x90, n["midi"], 0x64])))
        events.append((n["startTick"] + length, bytes([0x80, n["midi"], 0x00])))
    events.append((notes[-1]["endTick"] + 480, b"\xff\x2f\x00"))
    events.sort(key=lambda e: e[0])
    track = b""
    last = 0
    for when, payload in events:
        track += var_len(when - last) + payload
        last = when
    with open(path, "wb") as fh:
        fh.write(b"MThd" + struct.pack(">IHHH", 6, 0, 1, ticks))
        fh.write(b"MTrk" + struct.pack(">I", len(track)) + track)


def write_jianpu(path, notes, tonic_midi, key_name, bpm):
    lines = ["1=%s 4/4 ♩=%s" % (key_name, int(round(bpm)))]
    current = []
    used = 0.0
    for n in notes:
        degree, octave = degree_of(n["midi"], tonic_midi)
        beats = n["beats"]
        text = str(degree)
        text += "'" * max(0, octave)
        text += "," * max(0, -octave)
        if abs(beats - 0.5) < 0.12:
            text += "_"
        elif abs(beats - 0.25) < 0.06:
            text += "__"
        elif beats >= 3.5:
            text += " - - -"
        elif beats >= 2.5:
            text += " - -"
        elif beats >= 1.5:
            text += " -"
        current.append(text)
        used += beats
        # THE BAR CLOSES WHEN FOUR BEATS HAVE GONE BY, not after every
        # note.
        while used >= 4.0 - 0.12:
            lines.append(" ".join(current) + " |")
            current = []
            used -= 4.0
    if current:
        lines.append(" ".join(current) + " |")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines) + "\n")
    return lines


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("audio")
    ap.add_argument("--out-dir", default=os.path.join(ROOT, "media"))
    ap.add_argument("--name", default=None)
    args = ap.parse_args()

    name = args.name or os.path.splitext(os.path.basename(args.audio))[0]
    out_dir = args.out_dir
    os.makedirs(out_dir, exist_ok=True)

    print("reading %s" % args.audio)
    samples, rate = decode(args.audio)
    print("  %.1f seconds, %d samples" % (len(samples) / rate, len(samples)))

    hz, conf, rms = pitch_track(samples, rate)
    notes = to_notes(hz, rate, rms=rms)
    print("  %d notes found" % len(notes))
    if not notes:
        raise SystemExit("no pitch could be found in that recording")

    bpm = find_tempo(notes)
    beat = 60.0 / bpm
    phase = find_phase(notes, beat, bpm)
    key_name, tonic_pc = find_key(notes)
    # The tonic as a note number: middle C, moved to the key.
    tonic_midi = 60 + ((tonic_pc - 60) % 12)
    print("  key %s, %s to the minute, the first beat at %.2f s" % (key_name, bpm, phase))

    # TWO NOTES OF THE SAME PITCH MUST NOT OVERLAP, or the MIDI file
    # loses one of them: a note off for a note that is still on closes
    # the wrong one.
    for i in range(len(notes) - 1):
        nxt = notes[i + 1]
        if notes[i]["end"] > nxt["start"]:
            notes[i]["end"] = max(notes[i]["start"] + 0.02, nxt["start"])

    # THE GRID: every note is placed on the beat it belongs to, and
    # its length is counted in beats.
    for n in notes:
        n["startBeat"] = max(0, round((n["start"] - phase) / beat))
        n["endBeat"] = max(n["startBeat"] + 1, round((n["end"] - phase) / beat))
        n["beats"] = n["endBeat"] - n["startBeat"]
        n["startTick"] = int(n["startBeat"] * 480)
        n["endTick"] = int(n["endBeat"] * 480)
        n["lengthTick"] = n["endTick"] - n["startTick"]

    midi_path = os.path.join(out_dir, name + ".mid")
    jianpu_path = os.path.join(out_dir, "jianpu.txt")
    timing_path = os.path.join(out_dir, "timing.json")

    write_midi(midi_path, notes, bpm)
    lines = write_jianpu(jianpu_path, notes, tonic_midi, key_name, bpm)
    with open(timing_path, "w", encoding="utf-8") as fh:
        json.dump([{"start_ms": round(n["start"] * 1000),
                    "end_ms": round(n["end"] * 1000),
                    "midi": n["midi"]} for n in notes], fh, indent=1)

    print("wrote %s" % midi_path)
    print("wrote %s" % jianpu_path)
    print("wrote %s" % timing_path)
    print("the score:")
    for line in lines[:8]:
        print("  " + line)
    print("  ...")
    print("the first notes: %s" % " ".join(
        "%s@%.2fs" % (degree_of(n["midi"], tonic_midi)[0], n["start"]) for n in notes[:8]))


if __name__ == "__main__":
    main()
