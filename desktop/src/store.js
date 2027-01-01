'use strict';
/** Tiny settings store. Secrets are encrypted with the OS keychain via safeStorage. */
const path = require('path');
const { keepFile } = require('./keepfile');

let disk = null;
let data = {};
let crypto = null;

let early = new Set();       // what was changed before the file could be read
let aside = {};              // the account in a file that could only be read late: in the file, not in use until a restart
const ACCOUNT = /^(secret:|pairedUserId$)/;

/** `tell`: 'damaged' when the settings start anew, 'late' when they came only after the app had gone on without them. */
function init(dir, safeStorage, log, tell = () => {}) {
  if (disk) disk.close();
  data = {}; early = new Set(); aside = {};
  crypto = safeStorage;
  disk = keepFile(path.join(dir, 'settings.json'), () => JSON.stringify({ ...data, ...aside }, null, 2), { log, whole: (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v) });
  disk.read((value, late) => {
    const mine = data;
    data = { ...value };
    for (const key of early) if (!(/^parentLock/.test(key) && data.parentLock)) { if (key in mine) data[key] = mine[key]; else delete data[key]; }
    early.clear();
    if (!late || !value) return;
    // The scanner runs with a made-up secret by now: it would refuse the account in the file, and the app would forget it.
    for (const key of new Set([...Object.keys(value), ...Object.keys(mine)])) if (ACCOUNT.test(key)) {
      if (key in value) aside[key] = value[key];
      if (key in mine) data[key] = mine[key]; else delete data[key];
    }
    tell('late');
  }, () => tell('damaged'));
}
/** A change of this setting: see `early` and `aside`. */
function changed(key) { if (!disk.known()) early.add(key); delete aside[key]; }

function get(key, fallback) {
  return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : fallback;
}

/**
 * On the disk when this returns, so that a switch, a PIN or a consent is still as it was left after a crash. `later`: for
 * what may be lost then, such as which notice was said; it waits for nothing.
 */
function set(key, value, { later = false } = {}) {
  if (value === undefined) delete data[key]; else data[key] = value;
  changed(key);
  if (later) disk.later(); else disk.now();
}

function setSecret(key, value) {
  if (value == null) { delete data[`secret:${key}`]; changed(`secret:${key}`); disk.now(); return; }
  if (!crypto.isEncryptionAvailable()) throw new Error('Secure storage is not available on this system');
  data[`secret:${key}`] = crypto.encryptString(value).toString('base64');
  changed(`secret:${key}`);
  disk.now();
}

function getSecret(key) {
  const blob = data[`secret:${key}`];
  if (!blob) return null;
  try { return crypto.decryptString(Buffer.from(blob, 'base64')); } catch { return null; }
}

module.exports = { init, known: () => disk.known(), ready: (ms) => disk.ready(ms), get, set, setSecret, getSecret };
