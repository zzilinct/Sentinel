'use strict';
/**
 * Bounded, in-memory ZIP reader. Names are metadata only. Nothing is written
 * to disk, executed, or looked up by an archive-supplied path. Every level
 * shares the same work budget, including unsuccessful inflation attempts.
 */
const zlib = require('node:zlib');
const MiB = 1024 * 1024;
const LIMITS = Object.freeze({ depth: 2, directory: 5000, members: 128, input: 16 * MiB, output: 16 * MiB,
  member: 8 * MiB, ratio: 200, name: 1024 });

function budget() {
  return { directory: LIMITS.directory, members: LIMITS.members, input: LIMITS.input, output: LIMITS.output };
}

function directory(buf, base, left) {
  const entries = [];
  const incomplete = { entries, complete: false };
  const min = Math.max(0, buf.length - 65557);
  let end = buf.length - 22;
  for (; end >= min; end--) {
    if (buf.readUInt32LE(end) === 0x06054b50 && end + 22 + buf.readUInt16LE(end + 20) === buf.length) break;
  }
  if (end < min) return incomplete;
  let valid = buf.readUInt32LE(end + 4) === 0 && buf.readUInt16LE(end + 8) === buf.readUInt16LE(end + 10);
  let count = buf.readUInt16LE(end + 10);
  let size = buf.readUInt32LE(end + 12);
  let at = buf.readUInt32LE(end + 16);
  if (count === 0xffff || size === 0xffffffff || at === 0xffffffff) {
    if (end < 20 || buf.readUInt32LE(end - 20) !== 0x07064b50) return incomplete;
    const big = Number(buf.readBigUInt64LE(end - 12)) - base;
    if (big < 0 || big + 56 > end - 20 || buf.readUInt32LE(big) !== 0x06064b50) return incomplete;
    valid &&= buf.readUInt32LE(end - 16) === 0 && buf.readUInt32LE(end - 4) === 1
      && buf.readBigUInt64LE(big + 16) === 0n && buf.readBigUInt64LE(big + 24) === buf.readBigUInt64LE(big + 32);
    count = Number(buf.readBigUInt64LE(big + 32));
    size = Number(buf.readBigUInt64LE(big + 40));
    at = Number(buf.readBigUInt64LE(big + 48));
    end = big;
  }
  let ptr = at - base;
  if (ptr < 0 || ptr > end || ![at, size, count].every(Number.isSafeInteger)) return incomplete;
  valid &&= ptr + size === end && (count > 0 || at === 0);
  for (let n = 0; n < count; n++) {
    if (left.directory <= 0 || ptr + 46 > end || buf.readUInt32LE(ptr) !== 0x02014b50) return incomplete;
    left.directory--;
    const nameLen = buf.readUInt16LE(ptr + 28);
    const next = ptr + 46 + nameLen + buf.readUInt16LE(ptr + 30) + buf.readUInt16LE(ptr + 32);
    if (next > end) return incomplete;
    const flags = buf.readUInt16LE(ptr + 8);
    const name = buf.toString('utf8', ptr + 46, ptr + 46 + Math.min(nameLen, LIMITS.name));
    valid &&= nameLen > 0 && nameLen <= LIMITS.name && !name.includes('\0') && buf.readUInt16LE(ptr + 34) === 0;
    entries.push({ name, flags, encrypted: Boolean(flags & 0x41), method: buf.readUInt16LE(ptr + 10),
      crc: buf.readUInt32LE(ptr + 16), compressed: buf.readUInt32LE(ptr + 20), size: buf.readUInt32LE(ptr + 24),
      localOffset: buf.readUInt32LE(ptr + 42), directoryAt: at });
    ptr = next;
  }
  return { entries, complete: valid && ptr === end };
}

function read(buf, part, entry, left) {
  const { size, compressed, flags, method } = entry;
  if (entry.encrypted || (method !== 0 && method !== 8) || (method === 0 && compressed !== size)
    || size > LIMITS.member || size > compressed * LIMITS.ratio || !left.members
    || size > left.output || compressed > left.input) return null;
  let o = entry.localOffset;
  const tailAt = part ? part.size - part.tail.length : Infinity;
  const base = o >= tailAt ? tailAt : 0;
  if (base) { buf = part.tail; o -= base; }
  if (o + 30 > buf.length || buf.readUInt32LE(o) !== 0x04034b50) return null;
  const nameLen = buf.readUInt16LE(o + 26);
  const start = o + 30 + nameLen + buf.readUInt16LE(o + 28);
  if (start + compressed > buf.length || base + start + compressed > entry.directoryAt
    || (buf.readUInt16LE(o + 6) & 0x41) || buf.readUInt16LE(o + 8) !== method) return null;
  const sameHeader = flags === buf.readUInt16LE(o + 6) && nameLen <= LIMITS.name
    && entry.name === buf.toString('utf8', o + 30, o + 30 + nameLen)
    && ((flags & 8) || (buf.readUInt32LE(o + 14) === entry.crc
      && buf.readUInt32LE(o + 18) === compressed && buf.readUInt32LE(o + 22) === size));
  // Charge before inflation. A dishonest uncompressed size cannot make the
  // inflater allocate more than the charged amount, even on failure.
  const charge = Math.max(size, 1);
  if (charge > left.output) return null;
  left.members--;
  left.output -= charge;
  left.input -= compressed;
  const raw = buf.subarray(start, start + compressed);
  try {
    const data = method === 0 ? raw : zlib.inflateRawSync(raw, { maxOutputLength: charge });
    if (data.length !== size) return null;
    return { data, intact: Boolean(sameHeader) && zlib.crc32(data) === entry.crc };
  } catch { return null; }
}

/** Visit the most informative entries first. A locked, unsupported or corrupt
 * member is a coverage gap, never evidence on its own. */
function inspect(buf, part, depth, left, visit) {
  const listing = part ? directory(part.tail, part.size - part.tail.length, left) : directory(buf, 0, left);
  const files = listing.entries.filter((e) => !e.name.endsWith('/') || e.size || e.compressed);
  const priority = (e) => /(?:vbaProject\.bin|AndroidManifest\.xml)$/i.test(e.name) ? 0
    : /\.(?:exe|msi|scr|dll|lnk|url|ps1|vbs|bat|cmd|js|hta|jar|zip|pdf|docm|xlsm)$/i.test(e.name) ? 1 : 2;
  files.sort((a, b) => priority(a) - priority(b));
  const coverage = { complete: listing.complete && !part, checked: 0, skipped: 0 };
  const seen = new Set();
  for (const entry of files) {
    const member = depth < LIMITS.depth && !seen.has(entry.localOffset) ? read(buf, part, entry, left) : null;
    seen.add(entry.localOffset);
    if (!member) { coverage.complete = false; coverage.skipped++; continue; }
    const child = visit(entry.name, member.data, member.intact);
    if (member.intact) coverage.checked++;
    else { coverage.complete = false; coverage.skipped++; }
    if (child) {
      coverage.checked += child.checked;
      coverage.skipped += child.skipped;
      if (!child.complete) coverage.complete = false;
    }
  }
  return { entries: listing.entries, complete: listing.complete, coverage };
}

module.exports = { inspect, budget, LIMITS };
