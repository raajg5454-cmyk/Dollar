import fs from 'fs';
import path from 'path';
import zlib from 'zlib';

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function computeCrc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function getDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear());
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);

  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  return { dosTime, dosDate };
}

export interface ZipSourceEntry {
  archivePath: string;
  absolutePath: string;
}

const EXCLUDED_NAMES = new Set([
  'node_modules',
  'dist',
  'dev-dist',
  '.git',
  '.aistudio',
  '.data',
  'workspace',
  'bun.lock',
  'package-lock.json',
  '.DS_Store',
]);

function isSafeArchiveFile(name: string): boolean {
  if (EXCLUDED_NAMES.has(name)) return false;
  if (name === '.env' || (name.startsWith('.env.') && name !== '.env.example')) {
    return false;
  }
  if (name.endsWith('.pem') || name.endsWith('.key') || name.endsWith('.jks') || name.endsWith('.keystore')) {
    return false;
  }
  return true;
}

export function collectDirectoryEntries(
  dirPath: string,
  archivePrefix: string,
  results: ZipSourceEntry[] = []
): ZipSourceEntry[] {
  if (!fs.existsSync(dirPath)) return results;
  const items = fs.readdirSync(dirPath, { withFileTypes: true });
  items.sort((a, b) => a.name.localeCompare(b.name));

  for (const item of items) {
    if (!isSafeArchiveFile(item.name)) continue;
    const abs = path.join(dirPath, item.name);
    const rel = archivePrefix ? `${archivePrefix}/${item.name}` : item.name;
    if (item.isDirectory()) {
      collectDirectoryEntries(abs, rel, results);
    } else if (item.isFile()) {
      results.push({ archivePath: rel, absolutePath: abs });
    }
  }
  return results;
}

export function buildZipBuffer(entries: ZipSourceEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const raw = fs.readFileSync(entry.absolutePath);
    const stat = fs.statSync(entry.absolutePath);
    const { dosTime, dosDate } = getDosDateTime(stat.mtime);
    const crc = computeCrc32(raw);
    const compressed = zlib.deflateRawSync(raw);
    const nameBytes = Buffer.from(entry.archivePath.replace(/\\/g, '/'), 'utf8');

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    localParts.push(localHeader, nameBytes, compressed);
    centralParts.push(centralHeader, nameBytes);
    offset += localHeader.length + nameBytes.length + compressed.length;
  }

  const centralDirBuffer = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuffer.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuffer, eocd]);
}
