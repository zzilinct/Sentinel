'use strict';
/** Tiny settings store. Secrets are encrypted with the OS keychain via safeStorage. */
const path = require('path');
const { keepFile } = require('./keepfile');

let disk = null;
let data = {};
let crypto = null;

function init(dir, safeStorage, log) {
  if (disk) disk.close();
  disk = keepFile(path.join(dir, 'settings.json'), () => JSON.stringify(data, null, 2), log);
  crypto = safeStorage;
  const { value, tidy } = disk.read();
  data = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  tidy();
}

function get(key, fallback) {
  return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : fallback;
}

/**
 * On the disk when this returns, so that a switch, a PIN or a consent is still as it was left after a crash. `later`: for
 * what may be lost then, such as which notice was said; it waits for nothing.
 */
function set(key, value, { later = false } = {}) {
  if (value === undefined) delete data[key]; else data[key] = value;
  if (later) disk.later(); else disk.now();
}

function setSecret(key, value) {
  if (value == null) { delete data[`secret:${key}`]; disk.now(); return; }
  if (!crypto.isEncryptionAvailable()) throw new Error('Secure storage is not available on this system');
  data[`secret:${key}`] = crypto.encryptString(value).toString('base64');
  disk.now();
}

function getSecret(key) {
  const blob = data[`secret:${key}`];
  if (!blob) return null;
  try { return crypto.decryptString(Buffer.from(blob, 'base64')); } catch { return null; }
}

module.exports = { init, get, set, setSecret, getSecret };
