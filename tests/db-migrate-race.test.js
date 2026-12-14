'use strict';
// Test files run side by side, and the server can start twice on one file: two processes meeting a database that is
// not yet migrated must both come out fine, not one of them failing "duplicate column name" in a migration the other did.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const run = (dbPath) => new Promise((resolve) => {
  const child = spawn(process.execPath, ['-e', "require('./server/lib/db')"], {
    cwd: path.join(__dirname, '..'), env: { ...process.env, NODE_ENV: 'test', DB_PATH: dbPath }, stdio: ['ignore', 'ignore', 'pipe']
  });
  let err = '';
  child.stderr.on('data', (c) => { err += c; });
  child.on('close', (code) => resolve({ code, err }));
});

test('several processes opening one fresh database at once all migrate it without a failure', async () => {
  for (let round = 0; round < 6; round++) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-migrate-'));
    try {
      const outcomes = await Promise.all(Array.from({ length: 24 }, () => run(path.join(dir, 'sentinel.db'))));
      assert.deepEqual(outcomes.filter((o) => o.code !== 0).map((o) => o.err.split('\n').find((l) => /migration/.test(l))), [], `round ${round}`);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});
