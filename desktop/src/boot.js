'use strict';
/**
 * Where Sentinel starts. The crash log is set up here, before main.js and its many requires load, so a start that
 * breaks inside a require still leaves its reason in logs/app.log, and the person sees a message instead of nothing.
 */
const path = require('path');
const { app, dialog } = require('electron');
const logs = require('./logs');

// Sentinel works from Windows' own folder, whatever folder it was started in: a folder in use cannot be renamed, deleted
// or its USB stick taken out. First of all, so main.js, its workers, the server and every helper start from the same place.
if (process.platform === 'win32') {
  process.env.NoDefaultCurrentDirectoryInExePath = '1';
  try { process.chdir(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')); } catch { /* the setting above still holds */ }
}

/**
 * The app's own log (logs/app.log, beside the server's). Every startup stage
 * and every error lands here, so a start that goes wrong always leaves a trace.
 */
function appLog(text) {
  logs.say(path.join(app.getPath('userData'), 'logs', 'app.log'), `[${new Date().toISOString()}] ${text}`, { roll: 1024 * 1024 });
}
/** A line about a crash: everything said before it and then the line itself are in the file when this returns. */
function appLogNow(text) {
  logs.flush();
  logs.plainly(() => appLog(text));
}
/** One line for another file in logs/, which is emptied once it has grown past `cap`. */
function appendLog(name, line, cap) { logs.say(path.join(app.getPath('userData'), 'logs', name), line, { cap }); }
// Set before main.js loads: it takes these from here.
module.exports = { appLog, appendLog };

process.on('uncaughtException', (err) => appLogNow(`uncaught exception: ${err && err.stack || err}`));
process.on('unhandledRejection', (err) => appLogNow(`unhandled rejection: ${err && err.stack || err}`));

try {
  require('./main');
  logs.start();
} catch (err) {
  appLog(`could not start: ${err && err.stack || err}`);
  app.whenReady().then(() => {
    dialog.showErrorBox('Sentinel could not start', `Something went wrong while Sentinel was starting. The reason is saved in ${path.join(app.getPath('userData'), 'logs', 'app.log')}.\n\n${err && err.message || err}`);
    app.exit(1);
  });
}
