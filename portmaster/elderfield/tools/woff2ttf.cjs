'use strict';

// Converts WOFF 1.0 (.woff) fonts in a directory into uncompressed SFNT (.ttf)
// files so FreeType / Skia inside pmjs can load every game font natively.
// Pure Node.js standard library (zlib), idempotent, zero external deps.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

function convertWoffBufferToSfnt(woff) {
  if (woff.length < 44 || woff.toString('ascii', 0, 4) !== 'wOFF') {
    throw new Error('Not a WOFF 1.0 file');
  }
  const flavor = woff.readUInt32BE(4);
  const numTables = woff.readUInt16BE(12);
  if (woff.length < 44 + numTables * 20) {
    throw new Error('Truncated WOFF table directory');
  }

  const tables = [];
  for (let i = 0; i < numTables; i++) {
    const off = 44 + i * 20;
    const tag = woff.readUInt32BE(off);
    const offset = woff.readUInt32BE(off + 4);
    const compLength = woff.readUInt32BE(off + 8);
    const origLength = woff.readUInt32BE(off + 12);
    const origChecksum = woff.readUInt32BE(off + 16);
    if (offset + compLength > woff.length) {
      throw new Error('Truncated WOFF table data');
    }
    const raw = woff.subarray(offset, offset + compLength);
    const data = compLength < origLength ? zlib.inflateSync(raw) : Buffer.from(raw);
    if (data.length !== origLength) {
      throw new Error(`Inflated table length mismatch (${data.length} !== ${origLength})`);
    }
    tables.push({ tag, origLength, origChecksum, data });
  }

  // SFNT table records must be sorted in ascending tag order
  tables.sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));

  let maxPow2 = 1;
  let entrySelector = 0;
  while (maxPow2 * 2 <= numTables) {
    maxPow2 *= 2;
    entrySelector++;
  }
  const searchRange = maxPow2 * 16;
  const rangeShift = numTables * 16 - searchRange;

  let dataOffset = 12 + numTables * 16;
  let totalSize = dataOffset;
  for (const t of tables) {
    totalSize += (t.origLength + 3) & ~3;
  }

  const out = Buffer.alloc(totalSize);
  out.writeUInt32BE(flavor, 0);
  out.writeUInt16BE(numTables, 4);
  out.writeUInt16BE(searchRange, 6);
  out.writeUInt16BE(entrySelector, 8);
  out.writeUInt16BE(rangeShift, 10);

  let recordOffset = 12;
  for (const t of tables) {
    out.writeUInt32BE(t.tag, recordOffset);
    out.writeUInt32BE(t.origChecksum, recordOffset + 4);
    out.writeUInt32BE(dataOffset, recordOffset + 8);
    out.writeUInt32BE(t.origLength, recordOffset + 12);
    recordOffset += 16;

    t.data.copy(out, dataOffset);
    dataOffset += (t.origLength + 3) & ~3;
  }

  return out;
}

function main() {
  const dir = process.argv[2];
  if (!dir || !fs.existsSync(dir)) {
    console.error('[woff2ttf] Font directory not found:', dir);
    process.exit(1);
  }
  const entries = fs.readdirSync(dir);
  let converted = 0;
  let skipped = 0;
  for (const name of entries) {
    if (!name.toLowerCase().endsWith('.woff')) continue;
    const src = path.join(dir, name);
    const dst = path.join(dir, name.replace(/\.woff$/i, '.ttf'));
    try {
      if (fs.existsSync(dst) && fs.statSync(dst).size > 0) {
        skipped++;
        continue;
      }
      const woff = fs.readFileSync(src);
      const sfnt = convertWoffBufferToSfnt(woff);
      const tmp = dst + '.tmp';
      fs.writeFileSync(tmp, sfnt);
      fs.renameSync(tmp, dst);
      converted++;
    } catch (err) {
      console.error(`[woff2ttf] Failed converting ${name}: ${err.message}`);
    }
  }
  console.log(`[woff2ttf] Done: ${converted} converted, ${skipped} already present in ${dir}`);
}

main();
