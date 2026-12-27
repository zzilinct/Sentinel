'use strict';
/**
 * The list of known harmful files: SHA-256 fingerprints published by three research teams whose terms let any product
 * use them, as one small text file the app downloads (server/lib/scan/feeds.js, 'known_files'). Only fingerprints are
 * read; no sample is ever fetched. .github/workflows/threat-list.yml runs this each day.
 *
 *   ESET          github.com/eset/malware-ioc         BSD 2-Clause   the samples.sha256 files
 *   Cisco Talos   github.com/Cisco-Talos/IOCs         CC0 1.0        the indicator files of each article
 *   signature-base github.com/Neo23x0/signature-base  DRL 1.1        iocs/hash-iocs.txt
 *
 * Research lists also name honest files (a signed program an attacker loads its own code with, a remote-help tool), and
 * a listed file can be moved away or stopped. So a fingerprint is left out when its line says the file is honest, and
 * when CIRCL hashlookup (NIST NSRL, Windows and Linux builds; CC-BY, www.circl.lu/services/hashlookup) knows the file
 * as distributed software. No answer from hashlookup, no list: an unchecked one is never written. Nor is one that is
 * half or one and a half times the size of the list before it: a person has to look first.
 *
 *   node scripts/build-known-files.js <folder with the three clones, with history> <out-file> [the list before]
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const SOURCES = [
  { dir: 'malware-ioc', name: 'ESET', repo: 'https://github.com/eset/malware-ioc', files: /(^|\/)samples\.sha256$/i, about: (f) => path.posix.dirname(f) },
  { dir: 'IOCs', name: 'Cisco Talos', repo: 'https://github.com/Cisco-Talos/IOCs', files: /^20\d\d\/.*\.(txt|json|csv)$/i, about: (f) => path.posix.basename(f).replace(/\.\w+$/, '') },
  { dir: 'signature-base', name: 'signature-base', repo: 'https://github.com/Neo23x0/signature-base', files: /^iocs\/hash-iocs\.txt$/, about: (f, line) => line.split(';').slice(1).join(' ') }
];
// Fingerprints that are never a threat, whoever lists them. A false alarm someone reports goes here.
const HONEST = new Set(['e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855']);   // the empty file
// Not part of a longer hex string, and not part of an address.
const HASH = /(?<![\w/=.-])[a-f0-9]{64}(?![\w/])/gi;
const SAID_HONEST = /\b(legit(imate)?|benign|clean|goodware|not malicious|false positive|vulnerable|revocation|revoked|uninstaller|lockhunter\w*|\w*scanner\w*|signed)\b/i;

function hashesIn(source, file, text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.length > 4000 && !file.endsWith('.json')) continue;
    for (const m of line.match(HASH) || []) out.push({ sha256: m.toLowerCase(), honest: SAID_HONEST.test(line.length < 1000 ? line : ''), line, about: source.about(file, line) });
  }
  return out;
}

/** The day each fingerprint first appeared in the repository: "+" lines of its history, oldest first. */
function firstListed(dir) {
  const log = execFileSync('git', ['-C', dir, 'log', '--reverse', '-p', '--no-renames', '--no-ext-diff', '-U0', '--format=@@day %cs'], { maxBuffer: 2 ** 30, encoding: 'latin1' });
  const day = new Map();
  let at = '';
  for (const line of log.split('\n')) {
    if (line.startsWith('@@day ')) at = line.slice(6).trim();
    else if (line[0] === '+') for (const m of line.slice(1).match(HASH) || []) { const h = m.toLowerCase(); if (!day.has(h)) day.set(h, at); }
  }
  return day;
}

function gather(root) {
  const rows = new Map();
  const dropped = [];
  for (const s of SOURCES) {
    const dir = path.join(root, s.dir);
    const files = execFileSync('git', ['-C', dir, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 2 ** 26 }).split('\0').filter((f) => s.files.test(f));
    const days = firstListed(dir);
    let n = 0;
    for (const f of files) for (const h of hashesIn(s, f, fs.readFileSync(path.join(dir, f), 'utf8'))) {
      if (HONEST.has(h.sha256) || h.honest) { dropped.push({ ...h, source: s.name, why: 'its own source' }); continue; }
      if (rows.has(h.sha256)) continue;
      n++;
      rows.set(h.sha256, { sha256: h.sha256, day: days.get(h.sha256) || '', name: `${s.name}: ${h.about}`.replace(/[^\x20-\x7e]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) });
    }
    if (!n) throw new Error(`${s.name}: no fingerprints found, its layout has changed`);
    console.log(`${s.name}: ${files.length} files, ${n} fingerprints`);
  }
  for (const d of dropped) rows.delete(d.sha256);
  return { rows, dropped };
}

/** Is it a file of distributed software? 404: not known there. Anything else unanswered stops the build. */
async function isDistributed(sha256) {
  for (let turn = 0; ; turn++) {
    try {
      const res = await fetch(`https://hashlookup.circl.lu/lookup/sha256/${sha256}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
      if (res.status === 404) return null;
      if (res.ok) return await res.json();
      throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      if (turn === 4) throw new Error(`hashlookup did not answer: ${err.message}`);
      await new Promise((r) => setTimeout(r, 2000 * 2 ** turn));
    }
  }
}

async function main() {
  const [root, out, before] = process.argv.slice(2);
  const { rows, dropped } = gather(root);
  const list = [...rows.values()].sort((a, b) => (a.sha256 < b.sha256 ? -1 : 1));
  // The control: the service has to know a file it must know, or "not known" means nothing.
  const control = await isDistributed('301c9ec7a9aadee4d745e8fd4fa659dafbbcc6b75b9ff491d14cbbdd840814e9').catch(() => null);
  if (!control) throw new Error('hashlookup does not know a file it has to know');
  const queue = [...list];
  await Promise.all(Array.from({ length: 12 }, async () => {
    for (let r; (r = queue.pop());) {
      const hit = await isDistributed(r.sha256);
      // Known there only from a malware collection, with no name and no maker: that is agreement, not an objection.
      if (!hit || (hit.KnownMalicious && !hit.FileName && !(hit['hashlookup:trust'] >= 50))) continue;
      rows.delete(r.sha256);
      dropped.push({ ...r, why: `hashlookup: ${hit.FileName || hit.source || '?'} trust ${hit['hashlookup:trust']}${hit.KnownMalicious ? ' KnownMalicious ' + hit.KnownMalicious : ''}` });
    }
  }));
  const kept = [...rows.values()].sort((a, b) => (a.sha256 < b.sha256 ? -1 : 1));
  const had = before && fs.existsSync(before) ? Number((/^# entries (\d+)$/m.exec(fs.readFileSync(before, 'utf8')) || [])[1]) : 0;
  if (had && (kept.length > had * 1.5 || kept.length < had / 2)) throw new Error(`changed too much at once: ${had} to ${kept.length} entries`);
  const newest = kept.map((r) => r.day).sort().pop();
  const notices = SOURCES.map((s) => `# ${s.name}: ${s.repo}\n${fs.readFileSync(path.join(root, s.dir, fs.readdirSync(path.join(root, s.dir)).find((f) => /^licen[cs]e/i.test(f)) || 'README.adoc'), 'utf8').split('\n').slice(0, 60).map((l) => `#   ${l}`).join('\n')}`);
  fs.writeFileSync(out, `# Sentinel: fingerprints of known harmful files\n# newest ${newest}\n# entries ${kept.length}\n${notices.join('\n')}\n${kept.map((r) => `${r.sha256} ${r.day} ${r.name}`).join('\n')}\n`);
  fs.writeFileSync(`${out}.dropped.json`, JSON.stringify(dropped.map((d) => ({ ...d, line: undefined })), null, 1));
  const byYear = {};
  for (const r of kept) byYear[r.day.slice(0, 4)] = (byYear[r.day.slice(0, 4)] || 0) + 1;
  const ago = (d) => new Date(Date.now() - d * 864e5).toISOString().slice(0, 10);
  console.log(JSON.stringify({ kept: kept.length, dropped: dropped.length, byYear, last30: kept.filter((r) => r.day >= ago(30)).length, last90: kept.filter((r) => r.day >= ago(90)).length, last365: kept.filter((r) => r.day >= ago(365)).length, newest, bytes: fs.statSync(out).size }));
}

if (require.main === module) main().catch((err) => { console.error(err.message); process.exit(1); });
module.exports = { hashesIn, SOURCES };
