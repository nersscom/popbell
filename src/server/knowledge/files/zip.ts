import { crc32, inflateRawSync } from 'node:zlib';
import { Unreadable } from './unreadable.ts';

/** Reads the parts of an Office file. Nothing is ever written to disk, so names are only keys here. */
export interface Zip {
  /** Null when there is no such part. */
  read(name: string): Uint8Array | null;
}

const END = 0x06054b50;
const ENTRY = 0x02014b50;
const LOCAL = 0x04034b50;
const END_SIZE = 22;
const MAX_COMMENT = 0xffff;
const MAX_ENTRIES = 10_000;
/** A small file can unpack to gigabytes. */
const MAX_PART = 64 * 2 ** 20;
const MAX_TOTAL = 160 * 2 ** 20;

interface Entry {
  encrypted: boolean;
  method: number;
  checksum: number;
  packedSize: number;
  offset: number;
}

/** Stored and deflated entries. Zip64 is for archives beyond 4 GB; files that use it anyway are refused as damaged. */
export function openZip(data: Uint8Array): Zip {
  const file = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const entries = readDirectory(file);
  let left = MAX_TOTAL;

  return {
    read(name) {
      const entry = entries.get(name.toLowerCase());
      if (!entry) return null;
      if (entry.encrypted) throw new Unreadable('encrypted');
      const content = unpack(file, entry, Math.min(MAX_PART, left));
      left -= content.length;
      if (crc32(content) !== entry.checksum) throw new Unreadable('damaged');
      return content;
    },
  };
}

/** Only the directory at the end counts. The headers between the entries can say anything. */
function readDirectory(file: Buffer): Map<string, Entry> {
  const end = findEnd(file);
  const count = file.readUInt16LE(end + 10);
  if (count > MAX_ENTRIES) throw new Unreadable('too_large');
  const entries = new Map<string, Entry>();
  let at = file.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || file.readUInt32LE(at) !== ENTRY) throw new Unreadable('damaged');
    const nameEnd = at + 46 + file.readUInt16LE(at + 28);
    // Part names are not case-sensitive, and some programs write them with backslashes.
    const name = file
      .toString('utf8', at + 46, nameEnd)
      .replaceAll('\\', '/')
      .toLowerCase();
    if (entries.has(name)) throw new Unreadable('damaged');
    entries.set(name, {
      encrypted: (file.readUInt16LE(at + 8) & 1) === 1,
      method: file.readUInt16LE(at + 10),
      checksum: file.readUInt32LE(at + 16),
      packedSize: file.readUInt32LE(at + 20),
      offset: file.readUInt32LE(at + 42),
    });
    at = nameEnd + file.readUInt16LE(at + 30) + file.readUInt16LE(at + 32);
  }
  return entries;
}

function findEnd(file: Buffer): number {
  const first = Math.max(0, file.length - END_SIZE - MAX_COMMENT);
  for (let at = file.length - END_SIZE; at >= first; at--) {
    if (file.readUInt32LE(at) === END && at + END_SIZE + file.readUInt16LE(at + 20) <= file.length) return at;
  }
  throw new Unreadable('damaged');
}

function unpack(file: Buffer, { method, packedSize, offset }: Entry, limit: number): Uint8Array {
  if (offset + 30 > file.length || file.readUInt32LE(offset) !== LOCAL) throw new Unreadable('damaged');
  const start = offset + 30 + file.readUInt16LE(offset + 26) + file.readUInt16LE(offset + 28);
  if (start + packedSize > file.length) throw new Unreadable('damaged');
  const packed = file.subarray(start, start + packedSize);
  if (method === 0) {
    if (packedSize > limit) throw new Unreadable('too_large');
    return packed;
  }
  if (method !== 8) throw new Unreadable('damaged');
  try {
    return inflateRawSync(packed, { maxOutputLength: Math.max(limit, 1) });
  } catch (err) {
    const isTooLarge = (err as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE';
    throw new Unreadable(isTooLarge ? 'too_large' : 'damaged');
  }
}
