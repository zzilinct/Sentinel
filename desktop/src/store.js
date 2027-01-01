'use strict';
/** Tiny settings store. Secrets are encrypted with the OS keychain via safeStorage. */
const path = require('path');
const { keepFile } = require('./keepfile');

let disk = null;
let data = {};
let crypto = null;

// Until the file has been read nothing is changed and nothing is carried over: what the app notes meanwhile is only for
// itself and is forgotten then. The account it made up to go on with stays in use until a restart, without being saved:
// the scanner runs with that secret by then, would refuse the account in the file, and the app would forget it.
let borrowed = {};
let late = false;
const ACCOUNT = /^(secret:|pairedUserId$)/;
const mine = (key) => !disk.known() || (late && ACCOUNT.test(key));
const BUSY = 'Another program is keeping your settings busy. Please try again in a moment.';

/**
 * `tell`: 'damaged' when the settings start anew, 'missed' when the last change could not be read, 'held' when the app
 * has to go on without them, and 'late' when they came after that.
 */
function init(dir, safeStorage, log, tell = () => {}, patience) {
  if (disk) disk.close();
  data = {}; borrowed = {}; late = false;
  crypto = safeStorage;
  disk = keepFile(path.join(dir, 'settings.json'), () => JSON.stringify(data, null, 2), { log, patience, whole: (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v) });
  disk.read((value, wasLate) => {
    data = value || {};
    late = wasLate;
  }, tell);
}

function get(key, fallback) {
  const from = mine(key) ? borrowed : data;
  return Object.prototype.hasOwnProperty.call(from, key) ? from[key] : fallback;
}
function put(key, value, later) {
  const to = mine(key) ? borrowed : data;
  if (value === undefined) delete to[key]; else to[key] = value;
  if (to === borrowed) return;
  if (later) disk.later(); else disk.now();
}

/**
 * On the disk when this returns, so that a switch, a PIN or a consent is still as it was left after a crash. `later`: for
 * what may be lost then, such as which notice was said; it waits for nothing.
 */
function set(key, value, { later = false } = {}) { put(key, value, later); }

function setSecret(key, value) {
  if (value == null) { put(`secret:${key}`, undefined); return; }
  if (!crypto.isEncryptionAvailable()) throw new Error('Secure storage is not available on this system');
  put(`secret:${key}`, crypto.encryptString(value).toString('base64'));
}

function getSecret(key) {
  const blob = get(`secret:${key}`);
  if (!blob) return null;
  try { return crypto.decryptString(Buffer.from(blob, 'base64')); } catch { return null; }
}

/** At once and for good: read late, the account in the file is another than the one in use, and it goes as well. */
function signOut() {
  setSecret('token', null);
  set('pairedUserId', null);
  if (!late) return;
  delete data['secret:token']; data.pairedUserId = null;
  disk.now();
}

module.exports = { init, known: () => disk.known(), ready: () => disk.ready(), whenRead: (f) => disk.whenRead(f), late: () => late, BUSY, get, set, setSecret, getSecret, signOut };
