'use strict';
/**
 * A brand new program that set itself to start with Windows, that nobody signed, and that sits where programs do not
 * live. Each of the four on its own is ordinary (a hobby tool is unsigned, every chat app starts with Windows); all
 * of them together are how unwanted programs make themselves at home.
 *
 * Defense already hears every new startup entry and scans the program behind it. This is asked only about the ones it
 * found nothing in (main.js onChecked), from what is already known plus the file's date, so nothing is read twice.
 * What it finds goes into Defense's own list as a doubt: nothing is touched and the person decides.
 */
const fs = require('fs');
const path = require('path').win32;

const NEW_MS = 60 * 60 * 1000;
// Names only Windows itself uses, all of which live in the Windows folder.
const WINDOWS_NAMES = /^(svchost|csrss|lsass|smss|winlogon|services|explorer|dwm|taskhostw|runtimebroker|spoolsv|conhost|dllhost|sihost|wininit|ctfmon)\.(exe|scr)$/i;

/** Why this is an odd place or name for a program, or null. Folders an installer makes for itself are not odd. */
function odd(file, env = process.env) {
  if (WINDOWS_NAMES.test(path.basename(file))) return 'it uses the name of a part of Windows, but is not in the Windows folder';
  const dir = path.normalize(path.dirname(file)).toLowerCase();
  const is = (d) => d && dir === path.normalize(d).toLowerCase().replace(/\\+$/, '');
  const under = (d) => d && `${dir}\\`.startsWith(`${path.normalize(d).toLowerCase().replace(/\\+$/, '')}\\`);
  if (under(env.TEMP) || under(env.TMP)) return 'it runs from the folder for temporary files';
  if (under(env.PUBLIC)) return 'it runs from a folder shared by every account';
  if (is(env.APPDATA) || is(env.LOCALAPPDATA) || is(env.ProgramData)) return 'it sits loose in a hidden system folder, not in a folder of its own';
  return null;
}

const told = new Set();
/** `item`: what Defense just checked. `signedBy(file)`: its publisher or null. Answers what to tell, or null. */
async function look(item, { signedBy, now = Date.now(), env = process.env }) {
  // Not about an entry that was already there, however new its file is (an update replaces it); nor about one that runs
  // once, which is how an ordinary installer finishes after a restart, from the folder for temporary files.
  if (!item || item.already || / RunOnce\\/.test(item.how || '') || item.badge || item.signedBy || !/^startup entry/.test(item.how || '') || !/\.(exe|scr|com|bat|cmd|vbs|vbe|js|jse|wsf|hta|ps1|dll|jar)$/i.test(item.path)) return null;
  const why = odd(item.path, env);
  if (!why || told.has(item.path.toLowerCase())) return null;
  let born;
  try { born = (await fs.promises.stat(item.path)).birthtimeMs; } catch { return null; }
  if (now - born > NEW_MS || await signedBy(item.path)) return null;
  told.add(item.path.toLowerCase());
  return { ...item, badge: 'orange', label: 'New and unsigned', threat: 'startup', reason: `It arrived in the last hour and set itself to start with Windows. Nobody has signed it, and ${why}.` };
}

module.exports = { look, odd, _test: { told } };
