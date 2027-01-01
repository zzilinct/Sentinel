'use strict';
/**
 * Static virus & malware analysis of a single file.
 *
 * Nothing is ever executed, unpacked to disk or stored: the file is inspected in
 * memory and only its SHA-256 is kept. Archives are listed from their central
 * directory and only small entries are inflated, with a hard ratio cap against
 * zip bombs.
 *
 *   virus   - malicious or disguised program files (signatures, known hashes,
 *             executables pretending to be documents, executables inside archives)
 *   malware - hostile behaviour inside other files (macros, droppers, stealers,
 *             weaponised PDFs, shortcut and HTML payloads)
 */
const crypto = require('crypto');
const fs = require('fs');
const archive = require('./archive');
const L = require('./lists');

const MAX_FILE_BYTES = 25 * 1024 * 1024;   // read whole; a bigger file on this computer is read at both ends (scanPath)
const END_BYTES = 8 * 1024 * 1024;
const WINDOW_BYTES = 4 * 1024 * 1024;      // the middle of a bigger file is read in pieces of this size,
const OVERLAP = 4096;                      // each beginning a little before the last one ended,
const MIDDLE_MS = 20000;                   // for this long at most: what is left then was not read, and the report says so

// SHA-256 of the industry-standard EICAR antivirus test file. The file itself
// is deliberately not embedded in this source, so no scanner quarantines us.
const EICAR_SHA256 = '275a021bbfb6489e54d471899f7db9d1663fc695ec2fe2a2c4538aabf651fd0f';
const EICAR_MARKER = ['EICAR', '-STANDARD-ANTIVIRUS-TEST-FILE!'].join('');

// The server looks hashes up in its database; the desktop app passes its own lookup. A lookup answers with the entry,
// with null when the file is not on the list, and with undefined when nothing was compared (no list, or no hash).
let defaultLookup = null;
function dbLookup(sha) {
  if (!defaultLookup) {
    const { db } = require('../db');
    const stmt = db.prepare('SELECT threat, name, source FROM file_hashes WHERE sha256 = ?');
    const { hasFiles } = require('../scan/feeds');   // the server only, like the database: the app is not shipped with it
    defaultLookup = (h) => stmt.get(h) || (h && hasFiles() ? null : undefined);
  }
  return defaultLookup(sha);
}

const NOT_ON_LIST = 'Not on the list of known harmful files';
const fail = (points, detail) => ({ status: 'fail', points, detail });
const warn = (points, detail) => ({ status: 'warn', points, detail });
const pass = (detail) => ({ status: 'pass', points: 0, detail });
const skip = (detail) => ({ status: 'skip', points: 0, detail });

/* ------------------------------------------------------------ file types */

function sniff(buf) {
  const hex = buf.subarray(0, 8).toString('hex');
  const ascii = buf.subarray(0, 8).toString('latin1');
  if (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) return 'pe';
  if (hex.startsWith('7f454c46')) return 'elf';
  if (['feedface', 'feedfacf', 'cefaedfe', 'cffaedfe', 'cafebabe'].includes(hex.slice(0, 8))) return 'macho';
  if (hex.startsWith('504b0304') || hex.startsWith('504b0506')) return 'zip';
  if (hex.startsWith('d0cf11e0a1b11ae1')) return 'ole';
  if (ascii.startsWith('%PDF')) return 'pdf';
  if (buf.length >= 76 && buf.subarray(0, 20).toString('hex') === '4c0000000114020000000000c000000000000046') return 'lnk';
  if (hex.startsWith('526172211a07')) return 'rar';
  if (hex.startsWith('377abcaf271c')) return '7z';
  if (hex.startsWith('1f8b')) return 'gzip';
  if (buf.length > 0x8006 && buf.subarray(0x8001, 0x8006).toString('latin1') === 'CD001') return 'iso';
  const head = buf.subarray(0, 512).toString('utf8').toLowerCase();
  if (/<!doctype html|<html|<script|<form/.test(head)) return 'html';
  if (/^\s*(\{|\[)/.test(head)) return 'json';
  // Printable enough to be a text/script file?
  const sample = buf.subarray(0, 2048);
  let printable = 0;
  for (const b of sample) if (b === 9 || b === 10 || b === 13 || (b >= 32 && b < 127)) printable++;
  if (sample.length && printable / sample.length > 0.92) return 'text';
  return 'binary';
}

function entropy(buf) {
  if (!buf.length) return 0;
  const counts = new Array(256).fill(0);
  const sample = buf.length > 4 * 1024 * 1024 ? buf.subarray(0, 4 * 1024 * 1024) : buf;
  // Indexed reads avoid iterator overhead across a multi-megabyte sample.
  for (let i = 0; i < sample.length; i++) counts[sample[i]]++;
  let e = 0;
  for (const n of counts) {
    if (!n) continue;
    const p = n / sample.length;
    e -= p * Math.log2(p);
  }
  return e;
}

/* ------------------------------------------------------------------- zip */

// Only the full, hash-verified 68-byte test pattern is evidence. Quoting
// the readable middle of the pattern in a manual is harmless.
function testSignature(bytes) {
  let at = bytes.indexOf(EICAR_MARKER, 0, 'latin1');
  while (at >= 0) {
    const end = at + EICAR_MARKER.length + 5;
    if (end >= 68 && end <= bytes.length && bytes[end - 1] === 42
      && crypto.createHash('sha256').update(bytes.subarray(end - 68, end)).digest('hex') === EICAR_SHA256) return true;
    at = bytes.indexOf(EICAR_MARKER, at + EICAR_MARKER.length, 'latin1');
  }
  return false;
}

// One strong entry matters even in a large collection. Do not add up many
// weak signals from different files or count the same filename warning twice.
function memberRisk(report, best) {
  for (const threat of ['virus', 'malware']) {
    const evidence = report.evidence[threat];
    const points = evidence ? 100 : Math.min(100, report.checks.reduce((sum, c) =>
      sum + (c.threat === threat && c.status !== 'skip' ? c.points : 0), 0));
    if (points && (!best[threat] || (!best[threat].evidence && (evidence || points > best[threat].points)))) {
      best[threat] = { evidence, points };
    }
  }
}

/* ---------------------------------------------------------------- checks */

function extOf(name) {
  const parts = String(name || '').toLowerCase().split('.');
  return parts.length > 1 ? parts.slice(1) : [];
}

const SCRIPT_DROPPER = /(powershell(\.exe)?\s+[^\n]{0,80}-(e|enc|encodedcommand)\b|invoke-expression|\biex\s*\(|downloadstring|downloadfile|frombase64string|wscript\.shell|activexobject|certutil(\.exe)?\s+-urlcache|bitsadmin\s+\/transfer|mshta(\.exe)?\s+http|regsvr32\s+\/s\s+\/n\s+\/u\s+\/i:http|start-bitstransfer|net\.webclient)/gi;
const STEALER = [/\\login data/i, /wallet\.dat/i, /telegram desktop\\tdata/i, /discord\\local storage/i, /\\cookies\b.*chrome/i, /exodus\\exodus\.wallet/i, /metamask/i, /\\mozilla\\firefox\\profiles/i];
const INJECTION = ['VirtualAllocEx', 'WriteProcessMemory', 'CreateRemoteThread'];
const KEYLOG = ['GetAsyncKeyState', 'SetWindowsHookExA', 'SetWindowsHookExW'];
// Keyboard shortcuts need those calls too, and honest programs speak of keystrokes (CMake, a part of Windows). A program
// that keeps what is typed also writes the keys down by name, has a file for them, or a chat address to send them to.
const KEYS_KEPT = /\[(?:enter|return|back(?:space)?|tab|caps ?lock|[lr]?(?:shift|ctrl))\]|key_?(?:log|stroke)s?\.(?:txt|log|dat)|api\.telegram\.org\/bot|\/api\/webhooks\//i;
// .NET and many Windows programs keep their texts as UTF-16, from an even or an odd place in the file. Read that way only
// for the few programs that come this far, one reading at a time: each takes no more memory than the file.
const keysKept = (bytes, latin) => KEYS_KEPT.test(latin)
  || bytes.some((b) => [0, 1].some((from) => KEYS_KEPT.test(b.subarray(from).toString('utf16le'))));

// A JavaScript rule table can *describe* several commands in neighbouring
// regular expressions. Remove only complete, single-line pattern literals in
// declarations, arrays and tests. Keep the rest of each line for analysis.
const JS_PATTERN = /([=[!|&,(?:][\t ]*)\/(?![*/])(?:[^\\/\r\n]|\\[^\r\n])+\/[dgimsuvy]*(?=[\t ]*(?:[,;]|\.(?:test|exec)\s*\())/g;
function scriptText(ext, text) {
  if (ext === 'js') return text.replace(/^[\t ]*\/\/.*$/gm, '')
    .replace(/^[\t ]*\*[\t ]+[^*\n]*$/gm, '') // documentation lines
    .replace(JS_PATTERN, '$1 ');
  if (ext === 'ps1') return text.replace(/^[\t ]*#.*$/gm, '');
  if (ext === 'vbs') return text.replace(/^[\t ]*'.*$/gm, '');
  return text;
}

/**
 * The other computer an internet shortcut (.url) opens a program from: { host, near } (near: a name or address that only
 * exists inside one's own network), or null. Read from the text alone; nothing is asked of that computer. Web addresses
 * and plain folders are not meant: the browser, or Explorer, opens those and runs nothing.
 */
function programElsewhere(text) {
  const runs = (p) => { const x = /\.([a-z0-9]+)[.\s]*$/i.exec(p); return Boolean(x) && (x[1].toLowerCase() === 'url' || L.EXECUTABLE_EXT.has(x[1].toLowerCase())); };
  for (const m of text.matchAll(/^[ \t]*(?:base)?url[ \t]*=(.*)$/gim)) {
    let to = m[1].trim().replace(/^"|"$/g, '');
    try { to = decodeURIComponent(to); } catch { /* as it stands */ }
    to = to.replace(/\\/g, '/').replace(/^(?:url:)?(?:file:)?/i, '').replace(/^\/\/[?.]\/(?:unc\/)?/i, (x) => (/unc/i.test(x) ? '//' : ''));
    const at = /^\/{2,}([^/]+)\/(.+)$/.exec(to);
    if (!at || /^[a-z][:|]$/i.test(at[1]) || !(runs(at[2]) || runs(at[2].replace(/[?#].*$/, '')))) continue;
    const host = at[1].split('@')[0].toLowerCase();
    if (/^(localhost|127\.[\d.]+|\[::1\])$/.test(host)) continue;
    const near = at[1].includes('@') ? false : /^(?!0x)(?=.*[a-z])[\w-]+$/.test(host) || /\.(local|lan|home|internal|home\.arpa)$/.test(host)
      || /^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)[\d.]+$/.test(host);
    return { host: host.slice(0, 100), near };
  }
  return null;
}

/**
 * Is this OLE file an installer package, a patch or a transform for Windows Installer? The file says so itself: in the
 * kind (CLSID) its first directory entry carries. Its name says nothing: an Office file called .msi is still Office.
 */
function isInstaller(buf, part) {
  const size = buf.length >= 512 ? 2 ** buf.readUInt16LE(30) : 0;
  if (size !== 512 && size !== 4096) return false;
  const at = (buf.readUInt32LE(48) + 1) * size + 80;
  const kind = at + 16 <= buf.length ? buf.subarray(at, at + 16) : part && part.at ? part.at(at, 16) : buf.subarray(0, 0);
  return /^8[246]100c0000000000c000000000000046$/.test(kind.toString('hex'));
}
// The part every VBA project has, as an OLE file's own directory writes it.
const VBA_PART = /_\0v\0b\0a\0_\0p\0r\0o\0j\0e\0c\0t\0/i;

/* ------------------------------------------- the middle of a large file */

// Everything the checks below look for in each kind of file. The middle of a large one is not kept: only the words found
// here are, and the checks then read them like the rest. A new word in a check belongs here too (tests/bigfiles.test.js).
const SCRIPT_WORDS = [SCRIPT_DROPPER, /\.(?:run|exec|shellexecute)\s*[( "']/, /(?:xmlhttp|winhttprequest)\b/, /adodb\.stream|savetofile/];
const WORDS = {
  program: STEALER.map((rx) => (rx.source.includes('.*') ? /\\cookies\b.{0,1000}chrome/ : rx)),   // without a limit it can take minutes here
  pdf: [...SCRIPT_WORDS, /\/javascript|\/js\s*[(<]/, /\/S\s*\/Launch\b/, /\/openaction|\/aa\s*<</, /\/embeddedfile/],
  ole: [...SCRIPT_WORDS, /_vba_project|macros\//, VBA_PART, /auto_?(?:open|exec|close|exit|new)|document_(?:open|close|new)|workbook_(?:open|activate|beforeclose)/,
    /urldownloadtofile|shellexecute|powershell/]
};
// Shorter than this, a word turns up by chance in every few hundred megabytes of compressed data ("/js(", "iex(").
const WORD_MIN = 5;
const KEPT_MAX = 8 * 1024 * 1024;

// A large file counts as read to its end only where the checks know what they read: a program, a PDF, an old Office file
// or installer, plain text, and a picture, a film or music that is one by its first bytes and by its name. A disk image
// or an unknown archive can begin like any of them, so its name keeps it in part; an unknown kind of file stays there too.
const HOLDS_FILES = /^(vhdx?|vmdk|vdi|qcow2?|dmg|wim|esd|swm|ffu|img|ima|iso|bin|udf|nrg|mdf|cue|ccd|zst|zstd|tzst|lz4?|lzma|lzh|lha|br|cpio|xar|pkg|deb|rpm|squashfs|sfs|appimage|cab|msix|appx|msixbundle|appxbundle|zipx?|pbix?|one|pst|ost|eml|mbox)$/;
const TEXT_EXT = new Set(['txt', 'csv', 'tsv', 'log', 'json', 'xml', 'md', 'sql', 'srt', 'vtt']);
const MEDIA_EXT = new Set(['mp4', 'm4v', 'm4a', 'm4b', 'mov', '3gp', 'mkv', 'webm', 'mka', 'avi', 'wav', 'webp', 'mp3', 'flac', 'ogg', 'oga', 'ogv', 'opus',
  'wmv', 'wma', 'asf', 'mpg', 'mpeg', 'jpg', 'jpeg', 'png', 'gif', 'tif', 'tiff', 'heic', 'psd']);
const MEDIA = /^(?:........66747970|1a45dfa3|52494646........(?:41564920|57415645|57454250)|494433|fff[23ab]|664c6143|4f676753|3026b2758e66cf11|000001b[3a]|ffd8ff|89504e470d0a1a0a|47494638|49492a00|4d4d002a|38425053)/;
function readable(type, ext, buf) {
  if (HOLDS_FILES.test(ext) || L.ARCHIVE_EXT.has(ext)) return false;
  if (['pe', 'elf', 'macho', 'pdf', 'ole'].includes(type)) return true;
  if (['text', 'json'].includes(type)) return TEXT_EXT.has(ext);
  return type === 'binary' && MEDIA_EXT.has(ext) && MEDIA.test(buf.subarray(0, 12).toString('hex'));
}

/** What the middle holds of the words its kind is checked for: { text, test, all }. all: it was read to its end. */
function readMiddle(middle, type) {
  const list = WORDS[['pe', 'elf', 'macho'].includes(type) ? 'program' : type];
  const words = list && new RegExp(list.map((rx) => rx.source).join('|'), 'gi');
  const found = new Set();
  let kept = 0;
  let test = false;
  let all = true;
  for (const piece of middle()) {
    if (!piece || !all) { all = false; break; }   // what was found before that still counts
    test ||= testSignature(piece);
    if (!words) continue;
    for (const [word] of piece.toString('latin1').matchAll(words)) {
      if (word.length < WORD_MIN || found.has(word)) continue;
      kept += word.length;
      if (kept > KEPT_MAX) { all = false; break; }
      found.add(Buffer.from(word, 'latin1').toString('latin1'));   // a copy: a slice would keep its whole piece in memory
    }
  }
  return { text: [...found].join('\n'), test, all };
}

/**
 * `part` ({ size, tail, middle, at }): buf is only the start of a bigger file, and tail its end (see scanPath). No hash then.
 * middle, when the rest is to be read too, gives it piece by piece; a null piece says that the rest was not read.
 * at(from, length) reads a few bytes of it.
 */
function scanFile(buf, name = 'upload', { lookupHash = dbLookup, lookupEntryHash = lookupHash, part = null,
  depth = 0, budget = archive.budget() } = {}) {
  if (!Buffer.isBuffer(buf)) throw new TypeError('scanFile expects a Buffer');
  const sha256 = part ? null : crypto.createHash('sha256').update(buf).digest('hex');
  const type = sniff(buf);
  const exts = extOf(name);
  const ext = exts[exts.length - 1] || '';
  const scriptFile = ['js', 'jse', 'vbs', 'vbe', 'ps1', 'bat', 'cmd', 'hta', 'wsf', 'lnk'].includes(ext);
  // An archive is judged by what is in it, and a script or a page by how its parts stand together: those stay in part.
  const rest = part && part.middle && !scriptFile && ext !== 'url' && readable(type, ext, buf) ? readMiddle(part.middle, type) : null;
  // Every byte it holds: a file that passes has been read to its end. 25 MB takes about 50 ms.
  let latin = part ? `${buf.toString('latin1')}\n${part.tail.toString('latin1')}` : buf.toString('latin1');
  // Signs that only mean something together (F07, F10) count from the ends alone: far apart in a large file they say
  // little about each other. Chrome and Edge hold every word of a keylogger, in 250 MB (measured: 7 honest files marked).
  const ends = latin;
  if (rest) latin += `\n${rest.text}`;
  // Windows scripts and shortcut strings are commonly stored as UTF-16.
  let text = latin;
  if (buf[0] === 0xff && buf[1] === 0xfe) text = buf.subarray(2).toString('utf16le');
  else if (buf[0] === 0xfe && buf[1] === 0xff) {
    text = Buffer.from(buf.subarray(2, buf.length - buf.length % 2)).swap16().toString('utf16le');
  } else if (type === 'lnk') text += '\n' + buf.toString('utf16le');
  const lower = text.toLowerCase();
  const evidence = { virus: null, malware: null };
  const checks = [];
  const add = (id, threat, title, result) => checks.push({ id, threat, group: 'File analysis', title, ...result });

  // F01 - known hashes
  const known = sha256 === EICAR_SHA256 ? { threat: 'virus', name: 'EICAR-Test-File', source: 'eicar' } : lookupHash(sha256);
  if (known) {
    evidence[known.threat] = `Known ${known.threat}: ${known.name || 'malicious file'}`;
    add('F01', known.threat, 'File is not a known malicious sample', fail(100, `SHA-256 matches ${known.name || 'a known sample'} (${known.source})`));
  } else {
    add('F01', 'virus', 'File is not a known malicious sample', known === null ? pass(NOT_ON_LIST) : skip('Not compared with the list of known harmful files'));
  }

  // F02 - EICAR signature inside the content (e.g. wrapped in another file)
  if (sha256 === EICAR_SHA256 || testSignature(buf) || (part && testSignature(part.tail)) || (rest && rest.test)) {
    evidence.virus = evidence.virus || 'EICAR antivirus test signature';
    add('F02', 'virus', 'No antivirus test signature', fail(100, 'Contains the EICAR test-virus signature'));
  } else {
    add('F02', 'virus', 'No antivirus test signature', pass('Not present'));
  }

  // F03 / F04 - executables and disguise
  const executable = ['pe', 'elf', 'macho'].includes(type);
  const claimsDocument = L.DOC_EXT.has(ext);
  if (executable && claimsDocument) {
    add('F03', 'virus', 'File is what its name says it is', fail(55, `Named ".${ext}" but is actually a ${type.toUpperCase()} program`));
  } else if (!executable && L.EXECUTABLE_EXT.has(ext) && claimsDocument) {
    add('F03', 'virus', 'File is what its name says it is', fail(30, 'Name and contents disagree'));
  } else {
    add('F03', 'virus', 'File is what its name says it is', pass(`Detected type: ${type}`));
  }
  add('F04', 'virus', 'Not a program file', executable
    ? warn(18, `${type.toUpperCase()} executable: only run programs from publishers you trust`)
    : pass('Not an executable'));

  // F05 - double extension
  // Only a type someone would open by double-clicking hides behind a document name ("invoice.pdf.exe"); a library
  // is never opened that way, and Windows names its own that way ("Windows.Data.Pdf.dll").
  // Spaces before the last dot ("invoice.pdf      .exe") push the real ending out of sight and change nothing else.
  const behind = exts.length >= 2 ? exts[exts.length - 2].trim() : '';
  const starts = L.EXECUTABLE_EXT.has(ext) && !['dll', 'sys', 'ocx', 'drv', 'cpl'].includes(ext);
  // One file, compressed, keeps its own ending: "prices.csv.gz" always, "report.pdf.zip" on a Mac (see F11).
  const squeezed = ['gz', 'bz2', 'xz', 'z'].includes(ext) && !executable;
  if (L.DOC_EXT.has(behind) && !squeezed && (starts || L.ARCHIVE_EXT.has(ext))) {
    // With a program inside it is no accident: together with F04 that is a strong suspicion, not a few signs.
    add('F05', 'virus', 'No disguised double extension', fail(executable ? 60 : 45, `"${name}" hides a .${ext} behind .${behind}`));
  } else if (starts && /[\u202d\u202e]|\s{8,}\.[^.]+$/.test(name)) {
    add('F05', 'virus', 'No disguised double extension', fail(executable ? 60 : 45, `The name is written so that its real ending, .${ext}, is not seen`));
  } else {
    add('F05', 'virus', 'No disguised double extension', exts.length ? pass('Single, honest extension') : skip('The file name has no ending'));
  }

  // F06 - packed executable
  if (executable) {
    const e = entropy(buf);
    add('F06', 'malware', 'Program is not packed to hide its code', e > 7.3 ? warn(14, `Very high entropy (${e.toFixed(2)} bits/byte): packed or encrypted`) : pass(`Entropy ${e.toFixed(2)}`));
  } else {
    add('F06', 'malware', 'Program is not packed to hide its code', skip('Not an executable'));
  }

  // F07 - stealer / injection / keylogger strings in programs
  if (executable) {
    const stealer = STEALER.filter((rx) => rx.test(latin)).length;
    const inject = INJECTION.every((s) => ends.includes(s));
    const keylog = KEYLOG.some((s) => ends.includes(s)) && /keylog|keystroke/i.test(ends);
    if (stealer >= 3 || (stealer >= 2 && (inject || keylog))) add('F07', 'malware', 'No password or wallet stealing behaviour', fail(70, `References ${stealer} browser/wallet credential stores with multiple indicators`));
    else if (inject) add('F07', 'malware', 'No password or wallet stealing behaviour', warn(22, 'Contains the classic process-injection API trio'));
    else if (keylog && keysKept(part ? [buf, part.tail] : [buf], ends)) add('F07', 'malware', 'No password or wallet stealing behaviour', fail(40, 'Keylogger behaviour'));
    else if (stealer >= 2 && (!rest || STEALER.filter((rx) => rx.test(ends)).length >= 2)) add('F07', 'malware', 'No password or wallet stealing behaviour', warn(18, 'Mentions two credential stores without other stealing indicators'));
    else add('F07', 'malware', 'No password or wallet stealing behaviour', pass('No stealer indicators'));
  } else {
    add('F07', 'malware', 'No password or wallet stealing behaviour', skip('Not an executable'));
  }

  // F08 - script droppers (text, scripts, HTA, shortcuts, documents)
  // An API name in a guide, a decoder, or a download by itself is not
  // evidence of execution. Ignore whole comment lines in the matching language.
  const active = scriptFile || ['lnk', 'html', 'ole', 'pdf'].includes(type);
  const source = !active || executable ? '' : scriptText(ext, lower);
  const droppers = new Set();
  let oneCommand = false, encoded = false, fetches = false, runs = false;
  for (const [d] of source.matchAll(SCRIPT_DROPPER)) {
    oneCommand ||= /mshta|regsvr32/.test(d);
    encoded ||= /-(e|enc|encodedcommand)\b/.test(d);
    fetches ||= /downloadstring|downloadfile|start-bitstransfer|certutil|bitsadmin/.test(d);
    runs ||= /invoke-expression|iex/.test(d);
    if (droppers.size < 3) droppers.add(d.trim().slice(0, 40));
  }
  if (fetches && /wscript\.shell|activexobject/.test(source) && /\.(run|exec)\s*[( "']/.test(source)) runs = true;
  // The long old form of Windows scripts: ask the web, save the answer as a file, start the file.
  if (/(xmlhttp|winhttprequest)\b/.test(source) && source.includes('adodb.stream') && source.includes('savetofile')
    && /\.(run|exec|shellexecute)\s*[( "']/.test(source)) {
    fetches = runs = true;
    droppers.add('saved from the web and started');
  }
  if (executable) {
    add('F08', 'malware', 'Does not download and run hidden code', skip('A program: judged by the checks for programs'));
  } else if (oneCommand || (fetches && runs)) {
    add('F08', 'malware', 'Does not download and run hidden code', fail(scriptFile ? 65 : 50, `Download-and-execute commands: ${[...droppers].join(', ')}`));
  } else if (encoded) {
    add('F08', 'malware', 'Does not download and run hidden code', fail(40, 'Encoded command without a confirmed download and execution pair'));
  } else if (droppers.size) {
    add('F08', 'malware', 'Does not download and run hidden code', warn(scriptFile ? 12 : 8, 'Script references command or download APIs, but does not do both'));
  } else {
    add('F08', 'malware', 'Does not download and run hidden code', active && source.trim() ? pass('No dropper commands') : skip('Not a script or a file that can carry one'));
  }

  // F09 - Office macros
  const strongest = {};
  let vba = null, manifest = null;
  const zip = type === 'zip' ? archive.inspect(buf, part, depth, budget, (path, bytes, intact) => {
    if (!vba && /vbaproject\.bin$/i.test(path)) vba = bytes;
    if (!manifest && path === 'AndroidManifest.xml') manifest = bytes;
    if (!intact) return null;
    const child = scanFile(bytes, path.split(/[\\/]/).pop(), { lookupHash: lookupEntryHash, depth: depth + 1, budget });
    memberRisk(child, strongest);
    return child.archive;
  }) : null;
  const entries = zip ? zip.entries : [];
  // The first bytes of a damaged archive may be missing. Its name is enough
  // to disclose a coverage gap, never enough to add threat points.
  const expectedArchive = L.ARCHIVE_EXT.has(ext) || ['jar', 'apk', 'iso', 'epub', 'msix'].includes(ext);
  const coverage = zip ? zip.coverage : expectedArchive || ['rar', '7z', 'gzip', 'iso'].includes(type)
    ? { complete: false, checked: 0, skipped: 0 } : null;
  const ooxmlMacro = entries.some((e) => /vbaproject\.bin$/i.test(e.name));
  // An installer package is mostly compressed files, where "vba" and a zero turn up by chance, and its helper library
  // starts programs: in 5 of 31 honest ones that read as a macro. There it takes a VBA project itself, or a macro that
  // runs by itself.
  const macroText = vba ? vba.toString('latin1') : latin;
  const autoRun = /auto_?(?:open|exec|close|exit|new)|document_(?:open|close|new)|workbook_(?:open|activate|beforeclose)/i.test(macroText);
  const oleMacro = type === 'ole' && (/_vba_project/i.test(latin) || (/vba\x00|macros\//i.test(latin) && (autoRun || !isInstaller(buf, part)))
    || (isInstaller(buf, part) && VBA_PART.test(latin)));
  if (ooxmlMacro || oleMacro) {
    const reaches = /urldownloadtofile|wscript\.shell|shellexecute|powershell/i.test(macroText);
    add('F09', 'malware', 'Document has no auto-running macros', autoRun
      ? fail(55, 'Contains macros set to run as soon as the document opens')
      : reaches ? fail(36, 'Contains VBA macros that can start other programs')
      // Gradebooks, timesheets, order forms: a button the person presses. Told, but no mark for it alone.
      : warn(30, 'Contains VBA macros: only enable them for documents you expected'));
  } else {
    add('F09', 'malware', 'Document has no auto-running macros', type === 'ole' || (entries.length && zip.complete) ? pass('No macros')
      : skip(type === 'zip' ? 'The archive directory is incomplete or unreadable' : 'Not an Office document'));
  }

  // F10 - weaponised PDF
  if (type === 'pdf') {
    const script = /\/javascript|\/js\s*[(<]/i;
    const js = script.test(latin);
    // The action itself: a web address that ends in "/launch" starts nothing.
    const launch = /\/S\s*\/Launch\b/.test(latin);
    const openAction = /\/openaction|\/aa\s*<</i.test(ends);
    const embedded = /\/embeddedfile/i.test(latin);
    if (launch || (openAction && script.test(ends))) add('F10', 'malware', 'PDF does not run code when opened', fail(45, launch ? 'PDF tries to launch a program' : 'PDF runs JavaScript on open'));
    else if (js || embedded) add('F10', 'malware', 'PDF does not run code when opened', warn(16, js ? 'PDF contains JavaScript' : 'PDF carries an embedded file'));
    else add('F10', 'malware', 'PDF does not run code when opened', pass('Plain PDF'));
  } else {
    add('F10', 'malware', 'PDF does not run code when opened', skip('Not a PDF'));
  }

  // F11 - archives
  if (type === 'zip') {
    const risky = entries.filter((e) => {
      const x = extOf(e.name);
      return L.EXECUTABLE_EXT.has(x[x.length - 1]) || L.MACRO_DOC_EXT.has(x[x.length - 1]);
    });
    const encrypted = entries.some((e) => e.encrypted);
    const isOffice = entries.some((e) => /^\[content_types\]\.xml$/i.test(e.name));
    // The Android SDK's own android.jar lists every permission there is. Measured on real software: 18 of its copies.
    const isApk = ext !== 'jar' && entries.some((e) => e.name === 'AndroidManifest.xml');
    const disguised = risky.filter((e) => {
      const x = extOf(e.name.split('/').pop());
      return x.length >= 2 && L.DOC_EXT.has(x[x.length - 2]);
    });
    if (!isOffice && !isApk && disguised.length) {
      add('F11', 'virus', 'Archive holds no programs', fail(55, `Hides the program "${disguised[0].name}" behind a document-style name`));
    } else if (!isOffice && !isApk && risky.length) {
      add('F11', 'virus', 'Archive holds no programs', fail(encrypted ? 45 : 32, `Contains ${risky.slice(0, 3).map((e) => e.name).join(', ')}${encrypted ? ' in a password-protected archive' : ''}`));
    } else if (encrypted) {
      add('F11', 'virus', 'Archive holds no programs', warn(20, 'Password-protected archive: a common trick to get past email scanners'));
    } else if (!zip.complete) {
      add('F11', 'virus', 'Archive holds no programs', skip('The archive directory is incomplete or unreadable'));
    } else if (!coverage.complete) {
      add('F11', 'virus', 'Archive holds no programs', skip('Some archive contents could not be checked'));
    } else {
      add('F11', 'virus', 'Archive holds no programs', entries.length ? pass(`${entries.length} entries, none executable`) : skip('The archive is empty'));
    }

    // "report.pdf.zip" with only documents in it says what it is. What the documents hold is judged on its own (F15, F16).
    const held = entries.filter((e) => !e.name.endsWith('/') && !e.name.startsWith('__MACOSX/'));
    if (ext === 'zip' && zip.complete && !encrypted && held.length && held.every((e) => L.DOC_EXT.has(extOf(e.name).pop()))) {
      Object.assign(checks.find((c) => c.id === 'F05'), pass('An archive named after the document in it'));
    }

    // F12 - Android banking-trojan permissions
    if (isApk) {
      const text = manifest ? manifest.toString('utf16le') + manifest.toString('latin1') : '';
      const perms = ['BIND_ACCESSIBILITY_SERVICE', 'RECEIVE_SMS', 'READ_SMS', 'SYSTEM_ALERT_WINDOW', 'BIND_DEVICE_ADMIN', 'REQUEST_INSTALL_PACKAGES'].filter((perm) => text.includes(perm));
      add('F12', 'malware', 'Android app does not request takeover permissions', perms.length >= 3
        ? fail(45, `Requests ${perms.join(', ')}: the banking-trojan combination`)
        : perms.length ? warn(12, `Requests ${perms.join(', ')}`) : manifest ? pass('Ordinary permissions') : skip('Its manifest could not be read'));
    }
  } else {
    add('F11', 'virus', 'Archive holds no programs', ['rar', '7z', 'gzip'].includes(type)
      ? warn(8, `${type.toUpperCase()} archive contents cannot be listed: open with care`)
      : skip(coverage ? 'Archive contents could not be checked' : 'Not an archive'));
  }

  // F13 - shortcut and disk-image delivery tricks
  if (type === 'lnk') {
    add('F13', 'malware', 'Not a shortcut that launches commands', /powershell|cmd\.exe|mshta|wscript|rundll32/i.test(buf.toString('utf16le') + latin)
      ? fail(50, 'Shortcut file that launches a command interpreter')
      : warn(16, 'Shortcut file sent as a download'));
  } else if (ext === 'url') {
    const to = programElsewhere(text);
    add('F13', 'malware', 'Not a shortcut to a program on another computer', !to ? pass('Opens no program on another computer')
      : to.near ? warn(20, 'Shortcut to a program on another computer in your own network')
      : fail(65, `Shortcut that starts a program from another computer (${to.host})`));
  } else if (type === 'iso') {
    add('F13', 'malware', 'Not a disk image used to bypass security warnings', warn(20, 'Disk images skip Windows "downloaded from the internet" protections'));
  } else {
    add('F13', 'malware', 'Not a shortcut or disk-image delivery trick', skip('Not a shortcut or a disk image'));
  }

  // F14 - HTML attachments (phishing pages and smuggled payloads)
  if (type === 'html') {
    const smuggle = /new\s+blob\s*\(/i.test(latin) && /createobjecturl|mssaveoropenblob/i.test(latin) && /(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{2000}/.test(latin);
    const phish = /type\s*=\s*["']?password/i.test(latin);
    add('F14', 'malware', 'Not an HTML file carrying a payload or login form', smuggle
      ? fail(45, 'HTML file that assembles and downloads a hidden file')
      : phish ? fail(35, 'Offline HTML page asking for a password') : pass('Plain HTML'));
  } else {
    add('F14', 'malware', 'Not an HTML file carrying a payload or login form', skip('Not HTML'));
  }

  // F15 / F16: the stronger of the archive's own signals and its most
  // concerning member. A list match inside remains evidence at every level.
  if (zip) for (const threat of ['virus', 'malware']) {
    const best = strongest[threat];
    const prior = checks.reduce((sum, c) => sum + (c.threat === threat ? c.points : 0), 0);
    const points = best ? Math.max(0, best.points - prior) : 0;
    if (best?.evidence) evidence[threat] ||= `Archive member: ${best.evidence}`;
    const result = best?.evidence ? fail(points, `Known threat inside the archive: ${best.evidence}`)
      : points && best.points >= 35 ? fail(points, 'A file inside the archive shows warning signs')
      : points ? warn(points, 'A file inside the archive requires care')
      : !coverage.complete ? skip('Some archive contents could not be checked')
      : coverage.checked ? pass(`Checked ${coverage.checked} files inside the archive`) : skip('No files inside to check');
    if (threat === 'virus') add('F15', threat, 'Files inside the archive show no virus indicators', result);
    else add('F16', threat, 'Files inside the archive show no malware indicators', result);
  }

  // A file with nothing in it was not looked at: only what its name says stands. F01 still knows the empty file's hash.
  if (!buf.length) for (const c of checks) if (c.status === 'pass' && !['F01', 'F05'].includes(c.id)) Object.assign(c, skip('The file is empty'));

  return { sha256, size: part ? part.size : buf.length, type, name, checks, evidence, ...(part && !(rest && rest.all) && { part: true }),
    ...(coverage && { archive: coverage }) };
}

/**
 * A file on this computer. Up to MAX_FILE_BYTES every byte is read. A bigger one is read at both ends, where a program
 * keeps its headers and an archive its list of contents, and the report says so with part: true. Memory stays flat
 * however big the file is. lookupHash is asked without a hash for such a file: the caller has already streamed it.
 * `whole` reads what is between the ends too, for the kinds of file where that says something (scanFile), for at most
 * middleMs. When the time is up, or the file is gone or cannot be read on, what was found until then stands.
 */
function scanPath(file, name, { lookupHash, lookupEntryHash, whole = false, middleMs = MIDDLE_MS } = {}) {
  const fd = fs.openSync(file, 'r');
  try {
    const { size } = fs.fstatSync(fd);
    if (size <= MAX_FILE_BYTES) return scanFile(fs.readFileSync(fd), name, { lookupHash, lookupEntryHash });
    const read = (at) => {
      const slice = Buffer.allocUnsafe(END_BYTES);
      return slice.subarray(0, fs.readSync(fd, slice, 0, END_BYTES, at));
    };
    const at = (from, length) => { const b = Buffer.alloc(length); return b.subarray(0, from < size ? fs.readSync(fd, b, 0, length, from) : 0); };
    const until = Date.now() + middleMs;
    const piece = whole && Buffer.allocUnsafe(WINDOW_BYTES);
    const middle = whole ? function* () {
      const end = size - END_BYTES + OVERLAP;
      for (let at = END_BYTES - OVERLAP; at < end - OVERLAP; at += WINDOW_BYTES - OVERLAP) {
        let n = 0;
        try { if (Date.now() < until && fs.statSync(file)) n = fs.readSync(fd, piece, 0, Math.min(WINDOW_BYTES, end - at), at); } catch { /* gone, or held */ }
        if (!n) { yield null; return; }
        yield piece.subarray(0, n);
      }
    } : null;
    return scanFile(read(0), name, { lookupHash, lookupEntryHash, part: { size, tail: read(size - END_BYTES), middle, at } });
  } finally { fs.closeSync(fd); }
}

module.exports = { NOT_ON_LIST, scanFile, scanPath, MAX_FILE_BYTES, END_BYTES };
