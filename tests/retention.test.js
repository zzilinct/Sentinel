'use strict';
/** Copies of the accounts file are gone after 7 days, as web/privacy.html says (server/lib/db.js). */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

test('set-aside and dated copies of the accounts file go after 7 days; newer ones, and other files, stay', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-copies-'));
  try {
    const DAY = 24 * 60 * 60 * 1000;
    const at = (days) => Date.now() - days * DAY;
    const dated = (days) => `sentinel-${new Date(at(days)).toISOString().slice(0, 10)}.db`;
    fs.mkdirSync(path.join(dir, 'backups'));
    const old = [`sentinel.db.damaged-${at(8)}`, `sentinel.db.damaged-${at(8)}-wal`, `backups/${dated(8)}`, `backups/${dated(40)}`];
    const kept = [`sentinel.db.damaged-${at(6)}`, `backups/${dated(6)}`, 'notes.txt'];
    for (const f of [...old, ...kept]) fs.writeFileSync(path.join(dir, f), 'x');
    const r = spawnSync(process.execPath, ['-e', "const d = require('./server/lib/db'); if (!d.backupAccounts()) process.exit(2); d.sweep();"], {
      cwd: path.join(__dirname, '..'), encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'development', DB_PATH: path.join(dir, 'sentinel.db'), BACKUP_DIR: '', SESSION_SECRET: 'x'.repeat(40), FEED_REFRESH_HOURS: '0' }
    });
    assert.equal(r.status, 0, r.stderr);
    for (const f of old) assert.ok(!fs.existsSync(path.join(dir, f)), `gone: ${f}`);
    for (const f of [...kept, `backups/${dated(0)}`]) assert.ok(fs.existsSync(path.join(dir, f)), `kept: ${f}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
