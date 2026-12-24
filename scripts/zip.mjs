import { crc32, deflateRawSync } from 'node:zlib';

/** 1980-01-01, the earliest day the format knows, so that the same files always give the same archive. */
const DATE = 0x21;
const UTF8 = 0x0800;
const DEFLATE = 8;

/** Packs files, given as [path, content], into a zip archive. */
export function zip(files) {
  const parts = [];
  const directory = [];
  let offset = 0;
  for (const [path, content] of files) {
    const name = Buffer.from(path);
    const packed = deflateRawSync(content, { level: 9 });
    const entry = Buffer.alloc(26);
    entry.writeUInt16LE(20, 0);
    entry.writeUInt16LE(UTF8, 2);
    entry.writeUInt16LE(DEFLATE, 4);
    entry.writeUInt16LE(DATE, 8);
    entry.writeUInt32LE(crc32(content), 10);
    entry.writeUInt32LE(packed.length, 14);
    entry.writeUInt32LE(content.length, 18);
    entry.writeUInt16LE(name.length, 22);
    parts.push(Buffer.from('PK\x03\x04'), entry, name, packed);
    const rest = Buffer.alloc(14);
    rest.writeUInt32LE(offset, 10);
    directory.push(Buffer.from('PK\x01\x02\x14\x00'), entry, rest, name);
    offset += 4 + entry.length + name.length + packed.length;
  }
  const index = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 0, 'latin1');
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, index, end]);
}
