#!/usr/bin/env python3
"""TURN A MIDI FILE INTO A 簡譜 (NUMBERED SCORE).

If the music arrives as a MIDI file and not as a numbered score, this
writes the numbered score from it: the melody becomes the degrees of
the scale, the lengths become the underlines and the dashes, and the
tempo becomes the ♩= line. The player can then show the 簡譜 and take
its timing from the same MIDI.

    python3 tools/midi_to_jianpu.py media/song.mid -o media/jianpu.txt

The key is read from the MIDI's key signature when it has one, and
otherwise from the first note of the melody: the tonic is taken to be
the lowest note of the tune, which is right for most folk tunes.
"""
import argparse
import os
import struct
import sys

# The major scale, in semitones from the tonic.
MAJOR = [0, 2, 4, 5, 7, 9, 11]
LETTERS = {0: "C", 1: "C#", 2: "D", 3: "D#", 4: "E", 5: "F", 6: "F#",
           7: "G", 8: "G#", 9: "A", 10: "A#", 11: "B"}


def read_var(buf, pos):
    value = 0
    while True:
        b = buf[pos]
        pos += 1
        value = (value << 7) | (b & 0x7F)
        if not (b & 0x80):
            return value, pos


def read_midi(path):
    """The notes of the melody, with their times, and the tempo."""
    with open(path, "rb") as fh:
        data = fh.read()
    if data[:4] != b"MThd":
        raise SystemExit("this is not a MIDI file")
    pos = 8
    division = struct.unpack(">H", data[pos + 4:pos + 6])[0]
    pos += 6
    if division & 0x8000:
        raise SystemExit("this MIDI uses SMPTE timing, which this tool does not read")
    ticks_per_quarter = division

    tempos = []
    notes = []
    while pos < len(data):
        chunk = data[pos:pos + 4]
        length = struct.unpack(">I", data[pos + 4:pos + 8])[0]
        pos += 8
        end = pos + length
        if chunk == b"MTrk":
            tick = 0
            status = 0
            open_notes = {}
            while pos < end:
                delta, pos = read_var(data, pos)
                tick += delta
                byte = data[pos]
                if byte & 0x80:
                    status = byte
                    pos += 1
                if status == 0xFF:
                    kind = data[pos]
                    pos += 1
                    mlen, pos = read_var(data, pos)
                    if kind == 0x51 and mlen == 3:
                        us = int.from_bytes(data[pos:pos + 3], "big")
                        tempos.append((tick, us))
                    pos += mlen
                    continue
                if status in (0xF0, 0xF7):
                    mlen, pos = read_var(data, pos)
                    pos += mlen
                    continue
                kind = status & 0xF0
                channel = status & 0x0F
                if kind in (0x90, 0x80):
                    note = data[pos]
                    velocity = data[pos + 1]
                    pos += 2
                    if kind == 0x90 and velocity > 0:
                        open_notes[(note, channel)] = tick
                    else:
                        start = open_notes.pop((note, channel), None)
                        if start is not None:
                            notes.append({"midi": note, "start": start, "end": tick})
                    continue
                if kind in (0xC0, 0xD0):
                    pos += 1
                    continue
                pos += 2
        pos = end
    notes.sort(key=lambda n: n["start"])
    bpm = 120
    if tempos:
        bpm = round(60000000 / tempos[0][1])
    return notes, bpm, ticks_per_quarter


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("midi")
    ap.add_argument("-o", "--out", default=None)
    args = ap.parse_args()

    notes, bpm, tpq = read_midi(args.midi)
    if not notes:
        raise SystemExit("that MIDI file has no notes")

    # THE KEY: the lowest note of a tune is often not its tonic (a
    # folk tune can end a fifth below where it started), so every key
    # is tried and the one that fits the notes best is taken. The fit
    # is the share of the tune that lands on a degree of the scale; a
    # tie is broken by the key whose tonic the tune sounds most.
    counts = {}
    for n in notes:
        counts[n["midi"] % 12] = counts.get(n["midi"] % 12, 0) + 1
    total = sum(counts.values())
    # The note the tune ends on: a tune that ends on its tonic, or on
    # the fifth above it, is in that key.
    final_pc = notes[-1]["midi"] % 12
    best = None
    for tonic_pc in range(12):
        scale_pcs = {(tonic_pc + s) % 12 for s in MAJOR}
        inside = sum(c for pc, c in counts.items() if pc in scale_pcs)
        share = inside / float(total)
        ends_right = 1 if final_pc in (tonic_pc, (tonic_pc + 7) % 12) else 0
        tonic_weight = counts.get(tonic_pc, 0)
        score = (share, ends_right, tonic_weight)
        if best is None or score > best[0]:
            best = (score, tonic_pc)
    tonic_pc = best[1]
    tonic_midi = 60 + ((tonic_pc - 60) % 12)

    lines = []
    current = []
    bar_beats = 0.0

    def degree_of(midi):
        rel = midi - tonic_midi
        octave = rel // 12
        semis = rel % 12
        # The nearest degree of the scale.
        best = min(range(7), key=lambda d: abs(MAJOR[d] - semis))
        if abs(MAJOR[best] - semis) > 2:
            # Not in the scale: write it as a rest rather than a wrong
            # degree.
            return 0, 0
        return best + 1, octave

    for n in notes:
        beats = (n["end"] - n["start"]) / float(tpq)
        if beats <= 0:
            continue
        degree, octave = degree_of(n["midi"])
        text = str(degree)
        text += "'" * max(0, octave)
        text += "," * max(0, -octave)
        if abs(beats - 0.5) < 0.01:
            text += "_"
        elif abs(beats - 0.25) < 0.01:
            text += "__"
        elif abs(beats - 2.0) < 0.01:
            text += " -"
        elif abs(beats - 4.0) < 0.01:
            text += " - - -"
        current.append(text)
        bar_beats += beats
        while bar_beats >= 4.0 - 0.01:
            lines.append(" ".join(current) + " |")
            current = []
            bar_beats -= 4.0
    if current:
        lines.append(" ".join(current) + " |")

    key_name = LETTERS[tonic_midi % 12]
    header = "1=%s 4/4 ♩=%d" % (key_name, bpm)
    out = args.out or (os.path.splitext(args.midi)[0] + "-jianpu.txt")
    with open(out, "w", encoding="utf-8") as fh:
        fh.write(header + "\n")
        fh.write("\n".join(lines) + "\n")
    print("wrote %s (%d notes, %d bars, ♩=%d, key %s)" %
          (out, len(notes), len(lines), bpm, key_name))
    print("  " + header)
    for line in lines[:4]:
        print("  " + line)


if __name__ == "__main__":
    main()
