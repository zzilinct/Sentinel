'use strict';
/**
 * Defense's read of the Run keys, off the main thread (see checkPersistence in defense.js). Starting reg.exe is a
 * process start, and on the main thread it held up the live scanning overlay, the tray and the window while it ran.
 *
 * reg.exe and schtasks.exe answer in the console's own code page, where a letter outside English arrives damaged: for
 * someone whose Windows name is José or Łukasz, no startup entry in their own folders led to a file, and none of them
 * was ever checked. So the console is set to UTF-8 (65001) first, one console for all the keys.
 *
 * workerData: { keys: ['HKCU\\...\\Run', ...] }; 'tasks' among them asks for the scheduled tasks, which are
 * hundreds of kilobytes of XML and so are read here too. Posts back { outputs: [stdout or '' per key; for 'tasks' what tasksFrom makes of it, or ''] }.
 */
const { parentPort, workerData } = require('worker_threads');
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const { tasksFrom } = require('./startupentry');

function utf8(commands) {
  try {
    return execFileSync('cmd.exe', ['/d', '/s', '/c', `"chcp 65001>nul & ${commands}"`], { windowsVerbatimArguments: true, windowsHide: true, timeout: 15000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (err) { return err.stdout || ''; }   // one damaged task makes schtasks fail after it listed others
}

/** The output for each key. The keys are this app's own constants, never text from elsewhere. */
function read(keys) {
  // Between two keys stands a line nobody can know beforehand: a value with line breaks in it cannot pass for the next key.
  const mark = crypto.randomBytes(12).toString('hex');
  const registry = keys.filter((k) => k !== 'tasks');
  const parts = registry.length ? utf8(registry.map((k) => `reg query "${k}"`).join(` & echo ${mark}& `)).split(mark) : [];
  return keys.map((k) => {
    if (k === 'tasks') { const tasks = tasksFrom(utf8('schtasks /query /xml ONE')); return tasks.length ? tasks : ''; }
    const out = parts[registry.indexOf(k)] || '';
    return out.trim() ? out : '';
  });
}

if (parentPort && workerData && workerData.keys) parentPort.postMessage({ outputs: read(workerData.keys) });

module.exports = { read };
