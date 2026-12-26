'use strict';
/**
 * GitHub test machines only: is any honest program there on the real list of known harmful files, and what does the
 * list cost? Imports the list into a fresh database the way the app does, fingerprints every program and library in the
 * folders given, and measures. Only reads files; starts none of them.
 *   node scripts/known-files-proof.js <known-files.txt> <folder> [<folder> ...]
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
if (process.env.GITHUB_ACTIONS !== 'true') { console.error('GitHub test machines only'); process.exit(2); }
const [list, ...folders] = process.argv.slice(2);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'known-files-'));
Object.assign(process.env, { DB_PATH: path.join(dir, 'sentinel.db'), FEED_REFRESH_HOURS: '0' });
const { db } = require('../server/lib/db');
const feeds = require('../server/lib/scan/feeds');
const { scanFile } = require('../server/lib/scan/filescan');

const onDisk = () => { db.exec('PRAGMA main.wal_checkpoint(TRUNCATE)'); return fs.statSync(process.env.DB_PATH).size; };
const text = fs.readFileSync(list, 'utf8');
const before = { disk: onDisk(), rss: process.memoryUsage().rss };
let t = process.hrtime.bigint();
const { count } = feeds.importFiles(text);
const ms = Number(process.hrtime.bigint() - t) / 1e6;
const rss = process.memoryUsage().rss - before.rss;
const look = db.prepare('SELECT name FROM file_hashes WHERE sha256 = ?');
t = process.hrtime.bigint();
for (let i = 0; i < 10000; i++) look.get(crypto.createHash('sha256').update(String(i)).digest('hex'));
const each = Number(process.hrtime.bigint() - t) / 1e10;
console.log(`entries ${count}, download ${text.length} bytes, import ${ms.toFixed(0)} ms, memory during import +${(rss / 1048576).toFixed(1)} MB, database +${((onDisk() - before.disk) / 1048576).toFixed(2)} MB, one lookup with its hash ${each.toFixed(4)} ms`);

let files = 0;
let unread = 0;
const hits = [];
for (const folder of folders) {
  const start = files;
  const todo = [folder];
  while (todo.length) {
    let names;
    const at = todo.pop();
    try { names = fs.readdirSync(at, { withFileTypes: true }); } catch { continue; }
    for (const e of names) {
      const full = path.join(at, e.name);
      if (e.isDirectory()) { todo.push(full); continue; }
      if (!e.isFile() || !/\.(exe|dll|sys|msi|msix|scr|ocx|ps1|vbs|js|jar|zip)$/i.test(e.name)) continue;
      try {
        const sha = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
        files++;
        const hit = look.get(sha);
        if (hit) hits.push(`${full} | ${hit.name}`);
      } catch { unread++; }
    }
  }
  console.log(`${folder}: ${files - start} files`);
}
console.log(`honest files compared ${files}, unreadable ${unread}, on the list ${hits.length}`);
for (const h of hits) console.log(`  FALSE ALARM ${h}`);

// The control: a harmless file whose fingerprint is added to the same list is caught.
const harmless = Buffer.from('harmless text made for this check');
const rows = text.trimEnd().split('\n');
const plus = rows.map((l) => (/^# entries /.test(l) ? `# entries ${count + 1}` : l)).concat(`${crypto.createHash('sha256').update(harmless).digest('hex')} 2026-01-01 Test: harmless file`).join('\n') + '\n';
const was = scanFile(harmless, 'note.txt').evidence.malware;
feeds.importFiles(plus);
const is = scanFile(harmless, 'note.txt').evidence.malware;
console.log(`harmless file: before ${was}, after its fingerprint was added ${is}`);
db.close();
if (!files || hits.length || was || !is) process.exit(1);
