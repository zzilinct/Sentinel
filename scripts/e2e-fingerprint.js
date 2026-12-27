'use strict';
/**
 * End-to-end runs only (scripts/desktop-runguard-e2e.ps1, on a GitHub test desktop): call harmless programs built there
 * "known bad", by writing their fingerprints into the freshly installed Sentinel's own list of known threats. The app
 * has no switch, file or variable for this: the list is only ever written from outside it. Never run on a real computer.
 *   node scripts/e2e-fingerprint.js <path to sentinel.db> <file> [<file> ...]
 */
const fs = require('fs');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const [db, ...files] = process.argv.slice(2);
if (process.env.GITHUB_ACTIONS !== 'true' || !files.length) { console.error('GitHub test desktops only: e2e-fingerprint.js <sentinel.db> <file> ...'); process.exit(2); }
const list = new DatabaseSync(db);
list.exec('PRAGMA busy_timeout = 10000');
const put = list.prepare("INSERT OR REPLACE INTO file_hashes (sha256, threat, name, source, added_at) VALUES (?, 'malware', 'Test.HarmlessStandIn', 'e2e', ?)");
for (const f of files) put.run(crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'), Date.now());
// Those programs come with a list, as on a computer that has downloaded it (server/lib/scan/feeds.js hasFiles).
list.prepare("INSERT OR IGNORE INTO file_hashes (sha256, threat, name, source, added_at) VALUES (?, 'malware', 'Test.Nothing', 'known_files', ?)").run('0'.repeat(64), Date.now());
list.close();
console.log(`fingerprints written: ${files.length}`);
