#!/usr/bin/env python3
"""MAKE THE DEMO SONG.

The demo is "Twinkle, Twinkle, Little Star" - a public-domain tune, so
nothing in the repository is anyone's music. It comes out as three files
that the player reads:

    media/jianpu.txt   the numbered score
    media/song.mid     the same tune as a MIDI file
    media/song.mp3     the same tune as a recording

The three are written from ONE list of notes, so they agree with each
other - which is the point: the player has to colour the score from the
recording's clock, and this is the case where the recording and the
notation are the same thing.

    python3 tools/make_demo.py
"""
import math
import os
import struct
import subprocess
import wave

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
MEDIA = os.path.join(ROOT, "media")

BPM = 96
# (degree, octave, beats) - the tune. A degree of 0 is a rest.
# The score text and the MIDI and the sound are all written from this.
MELODY = [
    (1, 0, 1), (1, 0, 1), (5, 0, 1), (5, 0, 1), (6, 0, 1), (6, 0, 1), (5, 0, 2),
    (4, 0, 1), (4, 0, 1), (3, 0, 1), (3, 0, 1), (2, 0, 1), (2, 0, 1), (1, 0, 2),
    (5, 0, 1), (5, 0, 1), (4, 0, 1), (4, 0, 1), (3, 0, 1), (3, 0, 1), (2, 0, 2),
    (5, 0, 1), (5, 0, 1), (4, 0, 1), (4, 0, 1), (3, 0, 1), (3, 0, 1), (2, 0, 2),
    (1, 0, 1), (1, 0, 1), (5, 0, 1), (5, 0, 1), (6, 0, 1), (6, 0, 1), (5, 0, 2),
    (4, 0, 1), (4, 0, 1), (3, 0, 1), (3, 0, 1), (2, 0, 1), (2, 0, 1), (1, 0, 2),
    (5, -1, 0.5), (5, -1, 0.5), (5, -1, 0.5), (5, -1, 0.5),
    (3, -1, 0.5), (3, -1, 0.5), (5, -1, 0.5), (5, -1, 0.5),
    (1, 0, 0.5), (2, 0, 0.5), (3, 0, 0.5), (4, 0, 0.5), (5, 0, 3),
]

# The major scale of C, in semitones.
MAJOR = [0, 2, 4, 5, 7, 9, 11]


def pitch_of(degree, octave):
    """The MIDI note number of a degree in C major."""
    return 60 + MAJOR[degree - 1] + octave * 12


def bars_of(melody):
    """Cut the melody into bars of four beats."""
    bars, current, used = [], [], 0.0
    for note in melody:
        current.append(note)
        used += note[2]
        if used >= 4.0 - 1e-9:
            bars.append(current)
            current, used = [], 0.0
    if current:
        bars.append(current)
    return bars


def write_jianpu(path, melody, bars):
    """The numbered score."""
    lines = ["1=C 4/4 ♩=%d" % BPM]
    for bar in bars:
        parts = []
        for degree, octave, beats in bar:
            if degree == 0:
                parts.append("0")
                continue
            text = str(degree)
            text += "'" * max(0, octave)
            text += "," * max(0, -octave)
            if abs(beats - 1.0) < 1e-9:
                pass
            elif abs(beats - 0.5) < 1e-9:
                text += "_"
            elif abs(beats - 2.0) < 1e-9:
                text += " -"
            elif abs(beats - 3.0) < 1e-9:
                text += " - -"
            elif abs(beats - 4.0) < 1e-9:
                text += " - - -"
            else:
                raise SystemExit("the demo only knows 0.5, 1, 2, 3 and 4 beats")
            parts.append(text)
        lines.append(" ".join(parts) + " |")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines) + "\n")
    return lines


def var_len(value):
    """A variable-length quantity, the way MIDI writes one."""
    out = [value & 0x7F]
    value >>= 7
    while value:
        out.append((value & 0x7F) | 0x80)
        value >>= 7
    return bytes(reversed(out))


def write_midi(path, melody):
    """The same tune as a Standard MIDI File (format 0, one track)."""
    ticks_per_quarter = 480
    us_per_quarter = round(60000000 / BPM)

    events = []
    events.append((0, b"\xff\x51\x03" + struct.pack(">I", us_per_quarter)[1:]))
    events.append((0, b"\xff\x58\x04\x04\x02\x18\x08"))

    tick = 0
    for degree, octave, beats in melody:
        if degree == 0:
            tick += int(round(beats * ticks_per_quarter))
            continue
        note = pitch_of(degree, octave)
        length = int(round(beats * ticks_per_quarter))
        events.append((tick, bytes([0x90, note, 0x64])))
        events.append((tick + length, bytes([0x80, note, 0x00])))
        tick += length
    events.append((tick, b"\xff\x2f\x00"))

    track = b""
    last = 0
    for when, payload in sorted(events, key=lambda e: e[0]):
        track += var_len(when - last) + payload
        last = when

    with open(path, "wb") as fh:
        fh.write(b"MThd" + struct.pack(">IHHH", 6, 0, 1, ticks_per_quarter))
        fh.write(b"MTrk" + struct.pack(">I", len(track)) + track)


def write_audio(path, melody, rate=44100):
    """The tune as a recording: a soft bell per note."""
    total_beats = sum(n[2] for n in melody)
    seconds = total_beats * (60.0 / BPM)
    frames = int(seconds * rate)
    data = bytearray(frames * 2)

    position = 0.0
    for degree, octave, beats in melody:
        length = beats * (60.0 / BPM)
        if degree != 0:
            freq = 440.0 * (2 ** ((pitch_of(degree, octave) - 69) / 12.0))
            start = int(position * rate)
            count = int(length * rate)
            for i in range(count):
                if i >= count:
                    break
                t = i / rate
                # A quick decay, and a little second harmonic.
                env = math.exp(-2.6 * t / max(0.2, length))
                v = 0.42 * env * (math.sin(2 * math.pi * freq * t)
                                  + 0.25 * math.sin(4 * math.pi * freq * t))
                idx = (start + i) * 2
                if idx + 1 < len(data):
                    s = int(max(-1.0, min(1.0, v)) * 26000)
                    data[idx] = s & 0xFF
                    data[idx + 1] = (s >> 8) & 0xFF
        position += length

    wav = path + ".wav"
    with wave.open(wav, "wb") as fh:
        fh.setnchannels(1)
        fh.setsampwidth(2)
        fh.setframerate(rate)
        fh.writeframes(bytes(data))
    return wav


def main():
    os.makedirs(MEDIA, exist_ok=True)
    bars = bars_of(MELODY)

    lines = write_jianpu(os.path.join(MEDIA, "jianpu.txt"), MELODY, bars)
    print("wrote media/jianpu.txt")
    for line in lines:
        print("   ", line)

    write_midi(os.path.join(MEDIA, "song.mid"), MELODY)
    print("wrote media/song.mid")

    wav = write_audio(os.path.join(MEDIA, "song.wav"), MELODY)
    print("wrote media/song.wav")

    mp3 = os.path.join(MEDIA, "song.mp3")
    try:
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", wav,
                        "-codec:a", "libmp3lame", "-q:a", "4", mp3], check=True)
        os.remove(wav)
        print("wrote media/song.mp3")
    except Exception as exc:  # pragma: no cover - ffmpeg may be absent
        print("ffmpeg did not run (%s); the wav is there instead" % exc)


if __name__ == "__main__":
    main()
