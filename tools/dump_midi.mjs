// DUMP THE MIDI FILE, AND FIND WHAT A READER WOULD LOSE.
//
// The point is to see exactly what is in the file, and to name the
// notes that a reader would lose: a note that begins while the same
// pitch is still sounding is swallowed, because the reader keeps only
// one note for that pitch until it is released.
//
//   node tools/dump_midi.mjs            the summary
//   node tools/dump_midi.mjs --full     every event
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = process.argv[2] && !process.argv[2].startsWith('--')
  ? process.argv[2]
  : path.join(ROOT, 'media', 'song.mid');
const full = process.argv.includes('--full');
const buf = fs.readFileSync(file);
let pos = 0;

const str = (n) => { const s = buf.toString('ascii', pos, pos + n); pos += n; return s; };
const u32 = () => { const v = buf.readUInt32BE(pos); pos += 4; return v; };
const u16 = () => { const v = buf.readUInt16BE(pos); pos += 2; return v; };

console.log(`the file: ${file} (${buf.length} bytes)`);
console.log('header:', str(4));
const headerLen = u32();
const format = u16();
const trackCount = u16();
const division = u16();
pos += headerLen - 6;
console.log(`format ${format}, ${trackCount} tracks, ${division} ticks to a quarter`);

const readVarLen = () => {
  let value = 0;
  for (let i = 0; i < 4; i += 1) {
    const b = buf[pos];
    pos += 1;
    value = (value << 7) | (b & 0x7f);
    if (!(b & 0x80)) break;
  }
  return value;
};

for (let t = 0; t < trackCount; t += 1) {
  const name = str(4);
  const len = u32();
  const end = pos + len;
  console.log(`\ntrack ${t} (${name}), ${len} bytes`);

  let tick = 0;
  let status = 0;
  const open = new Map();
  let ons = 0;
  let offs = 0;
  const problems = [];
  while (pos < end) {
    tick += readVarLen();
    let byte = buf[pos];
    if (byte & 0x80) { status = byte; pos += 1; }
    if (status === 0xff) {
      const type = buf[pos]; pos += 1;
      const mlen = readVarLen();
      const dataStart = pos;
      if (full) {
        let extra = '';
        if (type === 0x51 && mlen === 3) extra = ` ${buf.readUIntBE(dataStart, 1, 3) / 1000} ms a quarter`;
        else if (type === 0x58 && mlen >= 2) extra = ` ${buf[dataStart]}/${Math.pow(2, buf[dataStart + 1])}`;
        else if (type === 0x03) extra = ` "${buf.toString('ascii', dataStart, dataStart + mlen)}"`;
        console.log(`  tick ${String(tick).padStart(7)}  meta ${type.toString(16).padStart(2, '0')}${extra}`);
      }
      pos = dataStart + mlen;
      continue;
    }
    if (status === 0xf0 || status === 0xf7) { const mlen = readVarLen(); pos += mlen; continue; }
    const type = status & 0xf0;
    const channel = status & 0xf;
    if (type === 0x90 || type === 0x80) {
      const note = buf[pos]; pos += 1;
      const velocity = buf[pos]; pos += 1;
      const key = `${note}:${channel}`;
      if (type === 0x90 && velocity > 0) {
        ons += 1;
        if (open.has(key)) {
          problems.push(`a note of pitch ${note} (channel ${channel}) begins at tick ${tick}, while the same pitch is still sounding from tick ${open.get(key)} - the reader will lose one of them`);
        }
        open.set(key, tick);
        if (full) console.log(`  tick ${String(tick).padStart(7)}  note-on  ${String(note).padStart(3)} ch${channel}`);
      } else {
        offs += 1;
        if (!open.has(key)) {
          problems.push(`a note-off of pitch ${note} (channel ${channel}) at tick ${tick} releases nothing`);
        }
        open.delete(key);
        if (full) console.log(`  tick ${String(tick).padStart(7)}  note-off ${String(note).padStart(3)} ch${channel}`);
      }
      continue;
    }
    if (type === 0xc0 || type === 0xd0) { pos += 1; continue; }
    pos += 2;
  }
  console.log(`  note-ons ${ons}, note-offs ${offs}`);
  if (problems.length) {
    console.log(`  ${problems.length} problems:`);
    for (const p of problems.slice(0, 12)) console.log('    ' + p);
  } else {
    console.log('  no problems');
  }
  pos = end;
}
