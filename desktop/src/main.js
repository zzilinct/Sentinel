'use strict';
/**
 * Sentinel for desktop.
 *
 * - Ships the whole Sentinel server and runs it privately on this computer,
 *   so accounts, scanning and threat feeds work with nothing hosted anywhere.
 *   Point SENTINEL_ORIGIN at a hosted Sentinel instead and the app uses that.
 * - Runs the Sentinel web app in its own window, and keeps protecting from the
 *   system tray after the window is closed.
 * - Starts with the computer (user can turn this off).
 * - Download protection: scans every new file in the Downloads folder with
 *   Sentinel's on-device virus & malware scanner.
 * - Live scanning with no add-on: one button, then the browser in front is
 *   watched (page warnings, a mask beside every search result, the gold line),
 *   only while it is really in use. See watch.js and overlay.js.
 * - Updates itself from GitHub Releases, so nobody downloads Sentinel twice.
 * - Unlocks the app-only features in the web app through a narrow, validated bridge.
 */
const path = require('path');
const { pathToFileURL } = require('url');
const { app, BrowserWindow, Tray, Menu, nativeImage, nativeTheme, shell, ipcMain, Notification, safeStorage, session, powerMonitor, screen, globalShortcut } = require('electron');
// The app's own log (logs/app.log), set up in boot.js before anything here loads.
const { appLog, appendLog } = require('./boot');
const downloads = require('./downloads');
const windowsScan = require('./windows-scan');
windowsScan.setLog(appLog);   // only how long and how big when Windows did not answer, never which file
const browsers = require('./browsers');
const addon = require('./addon');
const watch = require('./watch');
const overlay = require('./overlay');
const chatwatch = require('./chatwatch');
const chatoverlay = require('./chatoverlay');
const updater = require('./updater');
const arrival = require('./arrival');
const models = require('./models');
const clipwatch = require('./clipwatch');
const remoteguard = require('./remoteguard');
const ransomguard = require('./ransomguard');
const oddstartup = require('./oddstartup');
const typedcheck = require('./typedcheck');
const paypause = require('./paypause');
const { analyze } = require('../shared/url');
const defense = require('./defense');
const runguard = require('./runguard');
const checkup = require('./checkup');
const snip = require('./snip');
const scanmenu = require('./scanmenu');
const store = require('./store');
const parentlock = require('./parentlock');
const server = require('./server');
// The look (light, dark or Auto, and the accent): the website's own table, copied by scripts/sync-shared.js.
const Look = require('../shared/look');
require('../shared/masks.js');
// Marks beside links and pop-up warnings (Settings): the same words and rules as the overlay and the companion.
const Masks = globalThis.SentinelMasks;
const marksLevel = () => Masks.level('marks', store.get('marksLevel', 'all'));
const warningsLevel = () => Masks.level('warnings', store.get('warningsLevel', 'all'));
// The companion's marks are inside the page in front: the overlay draws none of its own there, and goes on counting.
const handover = require('./handover').create({ level: marksLevel, levels: Masks.LEVELS.marks, onChange: () => showMarks() });
// Where the browser add-on can be had (brand.json): Settings, Browser add-on.
const addonLinks = () => { try { return addon.links(JSON.parse(require('fs').readFileSync(path.join(server.bundleDir(), 'brand.json'), 'utf8')).addon); } catch { return addon.links(); } };
const showMarks = () => overlay.setMarksLevel(handover.standingBack() ? 'page' : marksLevel());

const DEV = process.argv.includes('--dev');
// Windows gets the .ico (every size, so the taskbar and Alt+Tab never show a blank page); elsewhere the PNG.
const ICON = path.join(__dirname, '..', 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon256.png');
const PAGES = pathToFileURL(path.join(__dirname, 'pages') + path.sep).href;

/** Where the Sentinel web app is served from. Set once the server is up. */
let ORIGIN = null;
let win = null;
let tray = null;
let quitting = false;
let warnWin = null;
let warnReal = null;          // the real site the open warning offers (the server's realSite), never one the page names
let guardWin = null;
let menuChecked = null;       // the harmful file that window is about: { file, sha256 }, for "Move to Recycle Bin"
let menuWin = null;           // the right-click scan's own result window, signed out (pages/filescan.html)
let booting = false;
let retryTimer = null;
let retryCount = 0;
let lastUpdateStatus = null;
let browserState = { installed: [], running: [] };
// The page live scanning last judged in front ({ host, badge, at }), for the command shield. A private window's host is not kept.
let pageInFront = null;
let browserWatcher = null;
let lock = null;   // the parent lock (parentlock.js), made once the settings are read
// A file chosen with "Scan with Sentinel" in the right-click menu ({ file, at }), until the app's file scan takes it.
let menuFile = null;

/** Started without a window: from the startup entry, or brought back in the tray after an automatic update. */
const startHidden = (() => {
  if (process.argv.includes('--hidden')) return true;
  try {
    const fsx = require('fs');
    const marker = updater.hiddenMarker();
    const at = Number(fsx.readFileSync(marker, 'utf8'));
    fsx.unlinkSync(marker);
    return Date.now() - at < 10 * 60 * 1000;
  } catch { return false; }
})();

/** "msedge" is a process name; people know it as Microsoft Edge. */
function browserName(processName) {
  const b = browsers.BROWSERS.find((x) => x.process === processName);
  return b ? b.name : processName;
}

/** Run one startup step; a failure is logged and never stops the steps after it. */
function step(name, fn) {
  try { return fn(); } catch (err) { appLog(`startup step "${name}" failed: ${err && err.stack || err}`); return undefined; }
}

/** Tell the web app (if it is open) that something on this computer changed. */
function push(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

/* Chat safety: Roblox and the Discord app, read on this computer only (chatwatch.js). */
function chatSafetyStatus() {
  const enabled = store.get('chatSafety', false);
  return { enabled, running: enabled && chatwatch.running(), reader: enabled ? chatwatch.reader() : 'ok', supported: process.platform === 'win32', seen: chatwatch.stats() };
}
/* Text messages in Phone Link: the same reader, its own switch; links in texts are checked by address only. */
function textSafetyStatus() {
  const enabled = store.get('textSafety', false);
  const s = chatwatch.stats();
  return { enabled, running: enabled && chatwatch.running(), reader: enabled ? chatwatch.reader() : 'ok', supported: process.platform === 'win32', seen: { ...s.phonelink, app: s.app === 'phonelink' ? 'phonelink' : null, reading: s.reading, blind: s.blind === 'phonelink' } };
}
// Roblox, Discord or Phone Link came to the front while its switch is off: say once, for each, that Sentinel can watch it.
const CHAT_APPS = { robloxplayerbeta: 'Roblox', discord: 'Discord' };
const TEXT_APPS = { phoneexperiencehost: 'Phone Link', yourphone: 'Phone Link' };
function offerChatSafety(processName) {
  if (process.platform !== 'win32') return;
  const texts = TEXT_APPS[processName];
  if (texts) {
    if (store.get('textSafety', false) || store.get('textsOffered', false)) return;
    store.set('textsOffered', true, { later: true });
    notify('Phone Link is open. Sentinel can check your texts', 'It points out scam texts beside the message, on this computer only. Click to turn it on.', () => showWindow('/app/settings#text-safety'));
    return;
  }
  const name = CHAT_APPS[processName];
  if (!name || store.get('chatSafety', false) || store.get(`chatOffered:${name}`, false)) return;
  store.set(`chatOffered:${name}`, true, { later: true });
  notify(`${name} is open. Sentinel can watch its chat`, 'Chat safety points out scams and people who may not be safe to talk to, on this computer only. Click to turn it on.', () => showWindow('/app/settings#chat-safety'));
}
/** One reader for both switches: it reads only the apps whose switch is on, and stops when both are off. */
function chatApps() {
  return [...(store.get('chatSafety', false) ? ['discord', 'roblox'] : []), ...(store.get('textSafety', false) ? ['phonelink'] : [])];
}
let toldReaderStopped = false;
function startChatSafety() {
  const apps = chatApps();
  if (!apps.length) { chatwatch.stop(); chatoverlay.show(null); return; }
  if (chatwatch.on()) { chatwatch.setApps(apps); return; }
  chatwatch.start({
    apps,
    // Only that it started or failed: never a message, a name, a game or a link.
    log: (text) => appLog(text),
    onState: (s) => chatoverlay.show(s),
    onSeen: () => { push('sentinel:chat-safety', chatSafetyStatus()); push('sentinel:text-safety', textSafetyStatus()); },
    // The reader died or came back: the switch says on either way, so the page and the tray say which it is, and one
    // quiet note says so when it will not stay up, in case nobody opens either.
    onReader: (state) => {
      push('sentinel:chat-safety', chatSafetyStatus());
      push('sentinel:text-safety', textSafetyStatus());
      refreshTray();
      if (state === 'stopped' && !toldReaderStopped) {
        toldReaderStopped = true;
        notify('Sentinel cannot read chat right now', 'Chat is not being watched. Sentinel keeps trying by itself. Click to see more.', () => showWindow('/app/settings#chat-safety'));
      }
    },
    onCounted: (c) => { tally('chat_checked', c.checked); if (c.flagged && !c.mild) { tally('chat_flagged', c.flagged); pause.sign('chat'); } },
    // Links in texts, by address only. The scanner may still be starting: the words still count without it.
    api: (pathname, body) => (ORIGIN ? apiCall(pathname, body) : Promise.reject(new Error('scanner not ready')))
  });
}
function setChatSafety(enabled) {
  store.set('chatSafety', Boolean(enabled));
  startChatSafety();
  const s = chatSafetyStatus();
  push('sentinel:chat-safety', s);
  return s;
}
function setTextSafety(enabled) {
  store.set('textSafety', Boolean(enabled));
  startChatSafety();
  const s = textSafetyStatus();
  push('sentinel:text-safety', s);
  return s;
}

/*
 * Parent lock (parentlock.js): with a PIN set, switching protection off or quitting needs the PIN. The tray cannot
 * ask for one, so a locked tray click is refused, the menu goes back to how things really are, and the app opens
 * on Parent lock.
 */
function trayGuard(what, weakens) {
  try { lock.guard(what, weakens); return true; } catch {
    refreshTray();
    showWindow('/app/settings#parent-lock');
    return false;
  }
}

/** Pop-up warnings: for warning and danger pages, danger only, or never. Quieter than before needs the parent lock open. */
const WARNINGS_TRAY = { all: 'For warnings and danger', danger: 'For danger only', quiet: 'Never, only mark the page' };
function setWarningsLevel(level) {
  const to = Masks.level('warnings', level);
  const order = Masks.LEVELS.warnings;
  lock.guard('pop-up warnings quieter', order.indexOf(to) > order.indexOf(warningsLevel()));
  store.set('warningsLevel', to);
  refreshTray();
  return to;
}

function runPowerShell(script, timeout = 15000) {
  return new Promise((resolve) => {
    require('child_process').execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true, timeout }, (err, out) => resolve({ ok: !err, out: String(out || '').trim() }));
  });
}

// While the lock is set, a small file says once a minute that Sentinel is running, and on quitting that it quit.
// Found unfinished at the next start, with no Windows restart or shutdown since, Sentinel was ended without
// the PIN (from Task Manager, or a crash), and the parent's record says when. Only times are written.
const runningFile = () => path.join(app.getPath('userData'), 'running');
let lastRunUnclean = false;   // the run before this one ended without quitting (updater.js: a bad update is returned from)
const heartbeatFile = () => path.join(app.getPath('userData'), 'parent-lock-heartbeat.json');
function heartbeat(clean = false) {
  if (!lock || !lock.isSet()) return;
  try { require('fs').writeFileSync(heartbeatFile(), JSON.stringify({ at: Date.now(), clean })); } catch { /* next minute */ }
}
async function checkHeartbeat() {
  let last = null;
  try { last = JSON.parse(require('fs').readFileSync(heartbeatFile(), 'utf8')); } catch { /* none */ }
  if (lock.isSet() && process.platform === 'win32') {
    const bootAt = Date.now() - require('os').uptime() * 1000;
    // A shutdown or restart (1074, 6006; with fast startup the uptime does not reset) or a power loss (6008) since then: Windows ended Sentinel.
    const systemStopAfter = async (at) => {
      const r = await runPowerShell(`try { @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; Id = 1074, 6006, 6008; StartTime = ([DateTimeOffset]::FromUnixTimeMilliseconds(${Number(at)})).LocalDateTime } -MaxEvents 1 -ErrorAction Stop).Count } catch { if ($_.FullyQualifiedErrorId -match 'NoMatchingEventsFound') { 0 } else { -1 } }`);
      if (!r.ok || r.out === '-1') throw new Error('event log not read');
      return Number(r.out) > 0;
    };
    const at = await parentlock.stoppedWithoutPin(last, bootAt, systemStopAfter);
    if (at) lock.note('Sentinel stopped without the PIN (ended from Task Manager, or it crashed)', at);
  }
  heartbeat();
}

// Is this Windows account an administrator? (Then the lock only slows a child down: the app says so.)
let adminAccount = null;
async function isAdminAccount() {
  if (adminAccount === null && process.platform === 'win32') {
    const r = await runPowerShell('whoami /groups');
    adminAccount = r.ok && /S-1-5-32-544/.test(r.out);
  }
  return Boolean(adminAccount);
}

async function lockStatus() {
  return { ...lock.status(), admin: await isAdminAccount(), supported: process.platform === 'win32' };
}

function lockChanged() {
  if (lock.isSet()) heartbeat(); else { try { require('fs').unlinkSync(heartbeatFile()); } catch { /* none */ } }
  refreshTray();
}

/** The signed-in person's pairing if there is one, otherwise this computer's own account. */
function activeToken() {
  return store.getSecret('token') || store.getSecret('deviceToken') || null;
}

/** This computer's own account on the embedded server. Only the embedded server issues one. */
let embedded = false;
async function requestDeviceToken() {
  if (!embedded || !ORIGIN) return null;
  try {
    const res = await fetch(`${ORIGIN}/api/v1/auth/device`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN, 'X-Sentinel-Device': server.deviceKey }, body: '{}', signal: AbortSignal.timeout(15000) });
    const data = await res.json();
    if (res.ok && data.token) { store.setSecret('deviceToken', data.token); appLog('device account ready (background protection only)'); return data.token; }
  } catch { /* protection starts once someone signs in */ }
  return null;
}

async function apiOnce(token, pathname, body) {
  const members = pathname === '/api/v1/live/archive-hashes';
  if (members && (!embedded || !['127.0.0.1', '[::1]'].includes(new URL(ORIGIN).hostname))) throw new Error('Local scanner required');
  const res = await fetch(`${ORIGIN}${pathname}`, {
    ...(members && { redirect: 'error' }),
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Sentinel-Client': 'desktop' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error((data.error && data.error.message) || `HTTP ${res.status}`), { status: res.status, code: data.error && data.error.code, resetsAt: data.error && data.error.resetsAt, known: data.error && data.error.known, left: data.error && data.error.left });
  return data;
}

/**
 * Is someone at this computer with a browser in front? Live minutes are counted only then (server/lib/presence.js), for
 * the browser companion's checks as well: a tab that reloads itself on a locked or abandoned computer, or behind another
 * program, used to spend the week's time.
 */
function someoneThere() {
  if (['idle', 'locked'].includes(powerMonitor.getSystemIdleState(60))) return false;
  return browsers.inFront() !== null;   // undefined: not known, so counted as before
}

/**
 * Calls the Sentinel API for the background services.
 *
 * A token the server refuses must not switch protection off. A person's pairing
 * can lapse (90 idle days) or their account can be gone; the computer's own token
 * can be lost with a rebuilt database. Either way protection carries on: under the
 * computer's own account, with a fresh token if the old one is refused too.
 */
async function apiCall(pathname, body) {
  const personal = store.getSecret('token');
  if (personal) {
    try { return await apiOnce(personal, pathname, body); } catch (err) {
      if (err.status !== 401 || !embedded) throw err;
      appLog("the paired account was refused by the server; protection continues under this computer's own account");
      store.setSecret('token', null);
      store.set('pairedUserId', null);
    }
  }
  let device = store.getSecret('deviceToken') || await requestDeviceToken();
  if (!device) throw Object.assign(new Error('Signed out'), { status: 401 });
  try { return await apiOnce(device, pathname, body); } catch (err) {
    if (err.status !== 401 || !embedded) throw err;
    store.setSecret('deviceToken', null);
    device = await requestDeviceToken();
    if (!device) throw err;
    return apiOnce(device, pathname, body);
  }
}

// Only one Sentinel runs. A second start (Scan with Sentinel in the right-click menu, or the Start menu while Sentinel
// runs) hands its command line to the first one (second-instance) and leaves. app.quit() does not stop the code below
// it: that second start went on to check the file itself, start a scanner of its own and show its error page, so
// what it would do once ready and on its way out is skipped (`primary`).
const primary = app.requestSingleInstanceLock();
if (!primary) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => { if (started) openedAgain(argv); else askedMeanwhile = argv; });
}
let started = false;           // the settings were read, or given up on, and the scanner is starting
let askedMeanwhile = null;     // Sentinel was opened again before that: done then
function openedAgain(argv) {
  const route = askedToScan(argv);
  if (route !== null) showWindow(route);
  if (!ORIGIN && !booting) boot();
}

const APP_ID = 'com.usesentinel.desktop';
app.setAppUserModelId(APP_ID);
// Chromium's own fade of transparent windows runs only while Windows' animation effects are on: switched off while the
// overlay was hidden, it was left at opacity 0 and no mark or warning in it could be seen again.
app.commandLine.appendSwitch('wm-window-animations-disabled');

/* ------------------------------------------------------------- window */

function createWindow() {
  // Never bigger than the screen: at 1366x768 and 125% the work area is 1093x567, below even the smallest size, and
  // the bottom of the window sat under the taskbar out of reach.
  const area = screen.getPrimaryDisplay().workArea;
  // Without Windows' own title bar the window is sized in device pixels and rounds up: at 150% a window as big as the
  // work area came out 2 px wider and 1 px taller than it. Two pixels short of the edge, it fits.
  const edge = process.platform === 'win32' ? 2 : 0;
  win = new BrowserWindow({
    width: Math.min(1280, area.width - edge),
    height: Math.min(840, area.height - edge),
    minWidth: Math.min(960, area.width),
    minHeight: Math.min(640, area.height),
    show: false,
    // The look's own ground (applyLook has set Windows' light or dark by now), so a light look never opens on black.
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0c0d10' : '#f6f4ef',
    title: 'Sentinel',
    icon: windowIcon(look().accent),
    autoHideMenuBar: true,
    // Windows: no white system bar. The page draws its own in the look (sentinel.css .frame, boot.js) and Windows'
    // three buttons sit over it in the look's ink (frameButtons()).
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : process.platform === 'win32' ? 'hidden' : 'default',
    ...(process.platform === 'win32' ? { titleBarOverlay: frameButtons(look()) } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      additionalArguments: process.platform === 'win32' ? ['--sentinel-framed'] : [],
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false
    }
  });

  win.loadFile(path.join(__dirname, 'pages', 'loading.html'), { query: lookQuery() });
  win.once('ready-to-show', () => { if (!startHidden) win.show(); });

  // Only Sentinel itself may load inside the app window.
  win.webContents.on('will-navigate', (event, url) => {
    if (!ORIGIN || new URL(url).origin !== ORIGIN) {
      event.preventDefault();
      if (/^https:\/\//.test(url)) shell.openExternal(url);
      return;
    }
    // The app window is the app. The website's front page ("Download Sentinel") has no place in it: any link
    // there (a logo on the sign-in page, a "home" link) lands on the app instead.
    const { pathname } = new URL(url);
    if (pathname === '/' || /^\/index(\.html)?$/.test(pathname)) {
      event.preventDefault();
      win.loadURL(`${ORIGIN}/app`);
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    // The app's own origin compared as an origin: "http://127.0.0.1:47821@elsewhere/" begins with it too.
    let own = false;
    try { own = Boolean(ORIGIN) && new URL(url).origin === ORIGIN; } catch { /* not an address */ }
    if (/^https:\/\//.test(url) || own) shell.openExternal(url);
    return { action: 'deny' };
  });

  win.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    // Said once, in the app's first-run step (app.js firstChoices), rather than in a notification as the window closes.
    win.hide();
  });
}

function openApp(route = '/app') {
  if (!win) createWindow();
  if (ORIGIN) win.loadURL(`${ORIGIN}${route}`);
}

function showWindow(route) {
  // Started in the tray, the window is only made the first time it is opened: then it needs its page.
  const fresh = !win;
  if (fresh) createWindow();
  if (ORIGIN && (route || fresh)) win.loadURL(`${ORIGIN}${route || '/app'}`);
  win.show();
  win.focus();
}

function showError(message) {
  appLog(`scanner did not start: ${message}`);
  ORIGIN = null;
  // Try again without being asked: 15 s, 30 s, 60 s, then every two minutes.
  const wait = [15, 30, 60][retryCount] || 120;
  const first = retryCount === 0;
  if (first) updater.unhealthy('the scanner did not start');
  retryCount++;
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => boot(), wait * 1000);
  if (!win) createWindow();
  win.loadFile(path.join(__dirname, 'pages', 'error.html'), { query: { message, log: server.logPath(), retryIn: String(wait), ...lookQuery() } });
  // A start that fails while Sentinel is tucked away in the tray should not jump in front of the person, and neither
  // should each retry: the window is shown once, for the first failure of a start the person asked for.
  if (first && !win.isVisible() && !startHidden) win.show();
}

/** A small always-on-top warning for a dangerous page open in a browser. */
function showWarning(item) {
  const v = item.verdict;
  const query = {
    host: item.host,
    url: item.url,
    browser: { chrome: 'Chrome', msedge: 'Microsoft Edge', brave: 'Brave', firefox: 'Firefox' }[item.browser] || item.browser,
    badge: v.overall.badge,
    label: v.overall.label,
    // In plain words (the server sends them beside the detail), each said once.
    reasons: [...new Set((v.reasons || []).map((r) => r.plain || r.text))].slice(0, 4).join('\n'),
    real: ''
  };
  // "Go to the real paypal.com": only the server's realSite (brands.js, or the person's own site), a bare https address.
  warnReal = v.realSite && /^https:\/\/[a-z0-9.-]+\/$/.test(v.realSite.url) ? v.realSite.url : null;
  if (warnReal) query.real = v.realSite.host;
  if (!warnWin || warnWin.isDestroyed()) {
    warnWin = cardWindow({ alwaysOnTop: true });
    warnWin.cardCorner = true;
    warnWin.on('closed', () => { warnWin = null; });
    // Sized to its words and placed over the corner island first, then shown: on top, but without taking the
    // keyboard, so whatever the person is typing (or playing) does not land in the warning.
    warnWin.webContents.on('did-finish-load', () => {
      fitToWords(warnWin).catch(() => {}).finally(() => { if (warnWin && !warnWin.isDestroyed() && !warnWin.isVisible()) warnWin.showInactive(); });
    });
    warnWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    warnWin.webContents.on('will-navigate', (e) => e.preventDefault());
  }
  warnWin.loadFile(path.join(__dirname, 'pages', 'warn.html'), { query: { ...query, ...lookQuery() } });
  if (warnWin.isVisible()) warnWin.moveTop();
}

/* --------------------------------------------- tech-support scam shield */

// A fake virus alert that takes the whole screen gets a way out, and a remote-control program that starts soon after
// a flagged page (or soon after it was downloaded) gets a plain question. See remoteguard.js for what is looked at.
const remote = remoteguard.create();
let guardMode = null;          // what the shield's window shows: 'escape', 'remote', 'bank', 'ransom', 'ran', 'ran-ask', 'typed', 'pause', 'money' (the question at a bank), 'hangup' (its Yes), or 'done' once acted on
let guardPid = 0;              // the browser "Get me out" could not close, for "Close <browser>"
let badPage = null;            // the page in front, while it is a fake virus alert or flagged orange or red
let escapeOfferedFor = null;
const bankWarned = new Map();

function remoteGuardOn() { return process.platform === 'win32' && store.get('remoteGuard', true); }
function trustedRemote() {
  const t = store.get('remoteTrusted', []);
  return Array.isArray(t) ? t.filter((id) => remoteguard.byId[id]) : [];
}
function remoteGuardStatus() {
  return { supported: process.platform === 'win32', enabled: store.get('remoteGuard', true), trusted: trustedRemote().map((id) => remoteguard.byId[id].name) };
}

/* Every desktop warning (the live-scan warning, the shield's questions, the right-click answer) is one card: a frameless,
   transparent window whose page draws the card (pages/card.js) CARD_PAD px in from its edges, as tall as its words. */
const CARD_PAD = 14;   // pages/card.js PAD
function cardWindow(extra = {}) {
  return new BrowserWindow({
    width: 480 + 2 * CARD_PAD, height: 320, frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false, thickFrame: false,
    resizable: false, minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: false, show: false, title: 'Sentinel', icon: ICON,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: false },
    ...extra
  });
}
/**
 * The corner island (overlay.html .corner: 18 px in from the bottom right of the browser's page area), in DIP: a card
 * that springs out of it has its bottom right corner there, over the island's own mask. With no browser in front, the
 * bottom right of the screen the pointer is on.
 */
function islandCorner() {
  const p = watch.status().window;
  if (p) {
    const d = screen.screenToDipRect(null, { x: p.x, y: p.y, width: p.w, height: p.h });
    return { x: d.x + d.width - 18, y: d.y + d.height - Math.max(18, Math.min(88, d.height - 298)) };
  }
  const a = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  return { x: a.x + a.width - 18, y: a.y + a.height - 18 };
}
/**
 * A card window made the size of what it says (pages/card.js measure: wider before it would be taller than the
 * screen, never a scrollbar inside) and kept on its screen. A card with `cardCorner` sits on the corner island; the
 * others keep their place and are centred by their callers. Resolves false when the window closed meanwhile.
 */
async function fitToWords(w) {
  if (!w || w.isDestroyed()) return false;
  const corner = w.cardCorner ? islandCorner() : null;
  const area = (corner ? screen.getDisplayNearestPoint(corner) : screen.getDisplayMatching(w.getBounds())).workArea;
  const s = await w.webContents.executeJavaScript(`window.SentinelCard ? window.SentinelCard.measure(${Math.floor(area.height)}) : null`);
  if (!w || w.isDestroyed() || !s) return false;
  const width = Math.min(s.width, area.width);
  const height = Math.min(s.height, area.height);
  const b = w.getBounds();
  const x = corner ? corner.x + CARD_PAD - width : b.x;
  const y = corner ? corner.y + CARD_PAD - height : b.y;
  w.setBounds({
    x: Math.round(Math.max(area.x, Math.min(x, area.x + area.width - width))),
    y: Math.round(Math.max(area.y, Math.min(y, area.y + area.height - height))),
    width, height
  });
  return true;
}
/** The shield's own small window. Above everything, a page that has taken the whole screen included. */
function showGuard(mode, data = {}) {
  if (guardMode === 'ransom' && mode !== 'ransom') return;   // files being scrambled comes before every other question
  if (mode !== 'money') bankNotes.gone();   // the question at a bank, if it was up, is replaced
  if (!guardWin || guardWin.isDestroyed()) {
    guardWin = cardWindow({ alwaysOnTop: true });
    const own = guardWin;
    // An ordinary always-on-top window sits under a browser in full screen.
    guardWin.setAlwaysOnTop(true, 'screen-saver');
    guardWin.on('closed', () => { if (guardWin === own) { guardGone(); if (!quitting) resumePause(); } });
    // On top, but without taking the keyboard: nothing being typed lands in it by accident. The way out of a
    // full-screen page is the exception: that page holds the keyboard and nobody is typing into it, so the shield
    // takes the keyboard there, and Tab and Escape reach it.
    // As tall as what it says, then shown: the way out in the middle of the full-screen page, every other question
    // springing out of the corner island.
    guardWin.webContents.on('did-finish-load', async () => {
      try {
        if (guardWin !== own) return;
        guardWin.cardCorner = guardMode !== 'escape';
        if (!(await fitToWords(guardWin))) return;
        if (guardMode === 'escape') placeOnPage();
      } catch { /* closed while loading */ }
      if (guardWin !== own || guardWin.isDestroyed() || guardWin.isVisible()) return;
      if (guardMode === 'escape') takeKeyboard(); else guardWin.showInactive();
    });
    guardWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    guardWin.webContents.on('will-navigate', (e) => e.preventDefault());
  }
  guardMode = mode;
  if (mode === 'escape') placeOnPage();
  guardWin.loadFile(path.join(__dirname, 'pages', 'guard.html'), { query: { mode, ...data, ...lookQuery() } });
  if (guardWin.isVisible()) { guardWin.moveTop(); if (mode === 'escape') takeKeyboard(); }
}
/** The shield's window in front with the keyboard. focus() alone loses to a full-screen browser: the reader asks. */
function takeKeyboard() {
  guardWin.show();
  guardWin.focus();
  const b = guardWin.getNativeWindowHandle();
  watch.front(b.length >= 8 ? b.readBigUInt64LE(0).toString() : String(b.readUInt32LE(0)));
}
/** The shield's window in the middle of the display the browser in front is on, where the full-screen page is. */
function placeOnPage() {
  const w = watch.status().window;
  if (!w || !guardWin) return;
  const area = screen.getDisplayMatching(screen.screenToDipRect(null, { x: w.x, y: w.y, width: w.w, height: w.h })).workArea;
  const [gw, gh] = guardWin.getSize();
  guardWin.setPosition(Math.round(area.x + (area.width - gw) / 2), Math.round(area.y + (area.height - gh) / 2));
}
function guardGone() {
  guardWin = null;
  guardMode = null;
  guardPid = 0;
  bankNotes.gone();
  if (ranAsked) answerRan(false);
}
/** Windows may finish closing later: what is shown next gets a window of its own, not the one going away. */
function closeGuard() {
  const w = guardWin;
  guardGone();
  if (w && !w.isDestroyed()) w.close();
}
/** Is the shield asking, or saying, something a calmer card must not take the place of? */
function guardAsking() { return Boolean(guardWin && !guardWin.isDestroyed() && ['remote', 'bank', 'money', 'hangup'].includes(guardMode)); }

/* ------------------------------------------------------------ run guard's window */

// Programs stopped as they ran, and questions about suspicious ones (runguard.js), one at a time in the shield's window.
let ranAsked = null;           // the question on screen: { answer, timer }
const ranWaiting = [];
let ranTimer = null;
const runGuardOn = () => process.platform === 'win32' && store.get('defense', true) && store.get('runGuard', true);
function runGuardStatus() { return { ...runguard.status(), enabled: store.get('runGuard', true) }; }
/** Told once Defense has stopped a program that was running, or that had run and finished before it was recognised. */
function tellStopped(item) {
  const s = item.stopped || { ended: [], failed: [], left: [], ranMs: 0 };
  ranWaiting.push({ mode: 'ran', file: item.path, data: {
    name: item.name, why: String(item.plain || item.reason || item.label || ''), stopped: String(s.ended.length), failed: s.failed.length ? '1' : '',
    away: item.quarantined ? '1' : '', left: s.left.map((p) => p.name).join(', ').slice(0, 80), ran: String(s.ranMs), ...(s.ranMs < 0 && !s.failed.length ? { finished: '1' } : {}), ...(item.asked ? { asked: '1' } : {})
  } });
  nextRan();
}
/** The ransomware guard has more to say about this program: its window takes the place of anything the run guard had. */
function dropRan(file) {
  const same = (w) => Boolean(file && w.file && w.file.toLowerCase() === file.toLowerCase());
  for (let i = ranWaiting.length - 1; i >= 0; i--) if (same(ranWaiting[i])) { const [w] = ranWaiting.splice(i, 1); if (w.ask) w.ask.unanswered(); }
  // A question on screen is about to be covered: it counts as not answered, never as "let it run".
  const a = ranAsked;
  ranAsked = null;
  if (a) { clearTimeout(a.timer); a.unanswered(); }
}
async function nextRan() {
  clearTimeout(ranTimer);
  if (!ranWaiting.length) return;
  const showing = guardWin && !guardWin.isDestroyed() && ['remote', 'bank', 'escape', 'ransom', 'ran', 'ran-ask'].includes(guardMode);
  // Never over a game: what had to be stopped is stopped already, and a question that cannot be shown is not asked.
  const full = !watch.status().window && await fullscreenInFront();
  if (showing || full) {
    for (let i = ranWaiting.length - 1; full && i >= 0; i--) if (ranWaiting[i].ask) ranWaiting.splice(i, 1)[0].ask.unanswered();
    ranTimer = setTimeout(nextRan, showing ? 3000 : 20000);
    return;
  }
  const next = ranWaiting.shift();
  if (!next) return;
  if (next.ask && Date.now() > next.until) { next.ask.unanswered(); return nextRan(); }
  if (next.ask) ranAsked = { answer: next.ask.answer, unanswered: next.ask.unanswered, timer: setTimeout(() => { const a = ranAsked; ranAsked = null; if (a) a.unanswered(); if (guardMode === 'ran-ask') closeGuard(); }, Math.max(1000, next.until - Date.now())) };
  showGuard(next.mode, next.data);
  if (ranWaiting.length) ranTimer = setTimeout(nextRan, 3000);
}
function answerRan(stopIt) {
  const a = ranAsked;
  ranAsked = null;
  if (!a) return null;
  clearTimeout(a.timer);
  return a.answer(stopIt);
}

/** A flagged page in front that fills the screen: offer the way out, once for that page. */
function offerEscape() {
  if (!remoteGuardOn() || !badPage || !overlay.isFullscreen() || escapeOfferedFor === badPage.key) return;
  escapeOfferedFor = badPage.key;
  appLog('tech-support scam shield: a flagged page took the whole screen; offered a way out');
  // The scare-page words only for a page that is one; anything else flagged (a video in full screen) gets plain ones.
  showGuard('escape', { browser: browserName(badPage.browser), ...(badPage.support ? { support: '1' } : {}) });
}
/** Which page an offer is for: its site, so a page that keeps rewriting its address stays the same page. */
function escapeKey(page) {
  if (!page) return null;
  if (page.private) return 'private';
  try { return new URL(page.url).hostname; } catch { return String(page.url || ''); }
}
/** The same for the pay pause: a bank's www. and its secure. are one site. */
function siteOf(page) {
  const p = page && !page.private ? analyze(page.url) : null;
  return p ? p.registrable : escapeKey(page);
}

/** When each tool's connection log last changed (0: none), from the file's time alone. See remoteguard.js. */
function remoteTraces() {
  const out = {};
  for (const t of remoteguard.TOOLS) {
    if (!t.trace) continue;
    out[t.id] = Math.max(0, ...[process.env.ProgramData, process.env.APPDATA].filter(Boolean).map((dir) => {
      try { return require('fs').statSync(path.join(dir, t.trace)).mtimeMs; } catch { return 0; }
    }));
  }
  return out;
}
let counting = false;
async function remoteLook() {
  if (counting) return;
  counting = true;
  let busy;
  try {
    if (remote.wantsCounts({ downloads: downloads.recent(), trusted: trustedRemote() })) {
      const ask = (cmd, args) => new Promise((resolve, reject) => require('child_process').execFile(cmd, args, { windowsHide: true, timeout: 12000, maxBuffer: 8 * 1024 * 1024 }, (err, out) => (err ? reject(err) : resolve(out))));
      busy = remoteguard.counts(...await Promise.all([ask('tasklist', ['/FO', 'CSV', '/NH']), ask('netstat', ['-ano'])]));
    }
  } catch { /* no answer: nothing is counted this time */ } finally { counting = false; }
  if (traceTimer) remoteSeen(remoteNames, busy);
}
/** The remote-control programs running changed (the running-browsers helper's report), or it is time to look at a log. */
let remoteNames = [];
let traceTimer = null;
function remoteSeen(names, busy) {
  remoteNames = names;
  const alarms = remote.update(names, { downloads: downloads.recent(), trusted: trustedRemote(), traces: remoteTraces(), busy, callAt: pause.callAt() });
  // A connection in an always-running tool can start no new process: while one runs, it is looked at every 15 seconds
  // (AnyDesk's log by its time; the others counted, and only while there is a reason to ask about them).
  const tracing = remoteGuardOn() && [...remoteguard.toolsRunning(names)].some((id) => !trustedRemote().includes(id) && !remoteguard.byId[id].session);
  if (tracing && !traceTimer) traceTimer = setInterval(remoteLook, 15000);
  if (!tracing && traceTimer) { clearInterval(traceTimer); traceTimer = null; }
  if (!remoteGuardOn() || !alarms.length) return;
  pause.sign('remote');
  const a = alarms[0];
  // The program's name and why, never a page or a file name.
  appLog(`tech-support scam shield: ${a.session ? `someone ${a.maybe ? 'may have connected' : 'connected'} to ${a.tool.name}` : `${a.tool.name} started`} ${{ page: 'soon after a flagged page', call: 'after the call check said hang up' }[a.reason] || 'soon after it was downloaded'}`);
  askAboutRemote(a, Date.now());
}
async function askAboutRemote(a, since) {
  // Never over a game: while something other than a browser is full screen, the question waits (half an hour at most).
  if (!watch.status().window && await fullscreenInFront()) {
    if (Date.now() - since < 30 * 60 * 1000) setTimeout(() => askAboutRemote(a, since), 20000);
    return;
  }
  if (!remote.running(trustedRemote()).some((t) => t.id === a.tool.id)) return;   // closed in the meantime
  if (a.reason === 'call' && !pause.called()) return;   // it waited until the call was more than an hour ago
  showGuard('remote', { tool: a.tool.id, toolName: a.tool.name, reason: a.reason, ...(a.session ? { session: a.maybe ? 'maybe' : '1' } : {}) });
}

/**
 * A bank or payment site in front while a remote-control program runs: say so, once per site in half an hour. With none
 * running, the bank question (askBank). Never both: someone may be connected at this moment, and the warning has the
 * button that ends it and already says not to move money.
 */
function checkMoneyPage(page) {
  if (!page || page.search || !remoteGuardOn() || !remoteguard.moneySite(page.url)) return;
  const tool = remote.running(trustedRemote())[0];
  if (!tool) { askBank(page); return; }
  // A private window's site is not kept, even here.
  let key = 'private';
  if (!page.private) { try { key = new URL(page.url).hostname; } catch { return; } }
  const at = bankWarned.get(key);
  if (at && Date.now() - at < 30 * 60 * 1000) return;
  if (bankWarned.size > 100) bankWarned.clear();
  bankWarned.set(key, Date.now());
  showGuard('bank', { tool: tool.id, toolName: tool.name });
}

/** End a process and its children, as Task Manager's End task does. Resolves true when Windows did it. */
function endTask(args) {
  return new Promise((resolve) => {
    require('child_process').execFile('taskkill', [...args, '/T', '/F'], { windowsHide: true, timeout: 15000 }, (err) => resolve(!err));
  });
}

/** Is any of this program's processes still running, another account's included? */
function toolStillRunning(tool) {
  return new Promise((resolve) => {
    require('child_process').execFile('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 15000 },
      (err, out) => resolve(!err && remoteguard.toolsRunning(remoteguard.namesFromTasklist(out)).has(tool.id)));
  });
}
/**
 * "Did you type anything?": a flagged page with a password or card box was closed or left (watch.js onTyped). Asked
 * once per site, in the shield's window, never over a game or over a question the shield is asking (guardAsking). The log says
 * that it was asked, never where.
 */
const typed = typedcheck.create();
function askTyped(t) {
  const happened = typed.ask(t.host, t);
  if (!happened) return;
  appLog(`typed check: a flagged page with a ${happened.replace(',', ' and ')} box was ${t.how === 'closed' ? 'closed' : 'left'}; asking once`);
  showTyped({ happened, ...(t.private ? {} : { site: t.host }) }, Date.now());
}
async function showTyped(data, since) {
  // A way out of the page (escape) is moot once the page is gone; a question about a remote-control program or a call is not.
  if (guardAsking() || (!watch.status().window && await fullscreenInFront())) {
    if (Date.now() - since < 30 * 60 * 1000) setTimeout(() => showTyped(data, since), 20000);
    return;
  }
  showGuard('typed', data);
}

/**
 * Pay pause: a page that sells gift cards or sends crypto, soon after something scam-shaped (paypause.js). Shown once
 * per site in the shield's window, never over a question the shield is asking. The log says which kind of page and
 * which sign, never where.
 */
const pause = paypause.create();
const payNotes = paypause.notes();
const bankNotes = paypause.notes();
let pauseFor = null;   // the site (siteOf) the pay pause is about: it closes once another site is in front
const PAUSE_SIGNS = { remote: 'a remote-control program', page: 'a flagged page', chat: 'a chat warning', call: 'the call check said hang up' };
let pauseSkipped = null;   // { page, kind } the pay pause gave way on, while that page is in front (onPage and onWindow forget it)
/** The card it gave way to was answered or closed, and the person is still on that page: now it is shown. */
function resumePause() { if (pauseSkipped) askPause(pauseSkipped); }
function askPause({ page, kind }) {
  pauseSkipped = guardAsking() ? { page, kind } : null;
  if (pauseSkipped) return;   // before it is counted as shown
  const { sign, again } = pause.ask(escapeKey(page), { remoteNow: remoteGuardOn() && remote.running(trustedRemote()).length > 0 });
  const what = kind === 'crypto' ? 'a crypto page' : 'a gift card page';
  appLog(`pay pause: ${what}, ${!sign ? 'no recent sign; nothing shown' : again ? 'already shown for this site' : `after ${PAUSE_SIGNS[sign]}; shown`}`);
  if (!sign || again) return;
  pauseFor = siteOf(page);
  showGuard('pause', { kind, sign });
}
/**
 * The same window at a bank or payment site, soon after the call check said "Hang up": did someone on the phone say to
 * move money? Never over anything else the shield shows; then it is not counted, and the next page there asks. Nor is one
 * that went with its page before it could be read (bankNotes).
 */
function askBank(page) {
  if (guardWin && !guardWin.isDestroyed()) return;
  if (!pause.called() || !bankNotes.show(siteOf(page))) return;
  appLog(`pay pause: a bank page, after ${PAUSE_SIGNS.call}; asked`);
  pauseFor = siteOf(page);
  showGuard('money');
}

// What a warning may tick in the recovery guide (web/assets/js/recover.js reads ?happened=).
const RECOVER_HAPPENED = new Set(['remote', 'password', 'card', 'password,card', 'virus', 'locked']);
/** The recovery guide inside the app when the app is signed in; otherwise the website's, which needs no account. */
function recoverRoute(happened, fallback) {
  let inApp = false;
  try { inApp = Boolean(win && ORIGIN && new URL(win.webContents.getURL()).pathname.startsWith('/app')); } catch { /* no page yet */ }
  return `${inApp ? '/app/recover' : '/recover'}?happened=${RECOVER_HAPPENED.has(happened) ? happened : fallback}`;
}

/** What the shield's window asks for. Every action follows a button the person pressed there. */
async function guardAction(action, arg) {
  if (action === 'close-page') {
    guardMode = 'done';
    const r = await watch.closeBrowser();
    guardPid = r && !r.closed ? r.pid : 0;
    appLog(`tech-support scam shield: asking the browser window to close ${r && r.closed ? 'worked' : 'did not work'}`);
    return { closed: Boolean(r && r.closed) };
  }
  if (action === 'end-browser') {
    const pid = guardPid;
    guardPid = 0;
    if (!Number.isInteger(pid) || pid <= 4) return { ok: false };
    const ok = await endTask(['/PID', String(pid)]);
    appLog(`tech-support scam shield: closing the browser ${ok ? 'worked' : 'did not work'}`);
    return { ok };
  }
  if (action === 'end-tool') {
    const tool = remoteguard.byId[arg];
    if (!tool) return { ok: false };
    guardMode = 'done';
    for (const p of tool.processes) await endTask(['/IM', `${p}.exe`]);
    // An installed copy runs as a Windows service, which the person's own account cannot end: check, do not assume.
    const ok = !(await toolStillRunning(tool));
    appLog(`tech-support scam shield: ending ${tool.name} at the person's request ${ok ? 'worked' : 'did not work'}`);
    return { ok };
  }
  if (action === 'end-tool-admin') {
    // Only offered after "End the connection" did not work, and it needs the person's yes in Windows' own prompt.
    const tool = remoteguard.byId[arg];
    if (!tool) return { ok: false };
    const r = await runPowerShell(remoteguard.adminStopScript(tool), 3 * 60 * 1000);
    const cancelled = r.out === 'cancelled';
    const ok = !cancelled && !(await toolStillRunning(tool));
    appLog(`tech-support scam shield: ending ${tool.name} as administrator ${cancelled ? 'was refused' : ok ? 'worked' : 'did not work'}`);
    return { ok, cancelled };
  }
  if (action === 'ransom-stop' || action === 'ransom-allow') {
    const r = await answerRansom(action.slice(7), arg);
    if (r.ok && guardMode === 'ransom') guardMode = 'done';
    return r;
  }
  if (action === 'trust-tool') {
    const tool = remoteguard.byId[arg];
    if (!tool) return { ok: false };
    // Never asking about a program again weakens the shield: with a parent lock on, that needs the PIN.
    try { lock.guard(`asking about ${tool.name} off`, true); } catch { return { ok: false, locked: true }; }
    store.set('remoteTrusted', [...new Set([...trustedRemote(), arg])]);
    return { ok: true };
  }
  if (action === 'recover') {
    // The recovery guide in the app, with what happened already ticked.
    closeGuard();
    showWindow(recoverRoute(arg, 'remote'));
    return { ok: true };
  }
  if (action === 'typed-yes') {
    // "Did you type anything?" answered yes: the recovery guide, with the password or the card ticked.
    closeGuard();
    showWindow(recoverRoute(arg, 'password'));
    return { ok: true };
  }
  if (action === 'ran-stop') { guardMode = 'done'; await answerRan(true); return { ok: true }; }   // what was done comes in its own words (tellStopped)
  if (action === 'pause-yes') {
    // "Yes" at the bank: what to do stays up when the page changes, and no calmer card takes its place (guardAsking). A
    // remote-control program, ransomware, the run guard and the way out of a full-screen flagged page (escape) still do:
    // each is happening now, and a held program must be asked about.
    bankNotes.answered();
    guardMode = 'hangup';
    if (guardWin && !guardWin.isDestroyed()) guardWin.setAlwaysOnTop(true, 'screen-saver');
    return { ok: true };
  }
  if (action === 'dismiss') {
    if (guardMode === 'money') bankNotes.answered();
    closeGuard();
    resumePause();
  }
  return { ok: true };
}

/* ------------------------------------------------- ransomware guard */

// A program scrambling the person's files is paused, and they are asked (ransomguard.js).
let ransom = null;
let lastStop = null;           // the program the run guard stopped last: { path, name, at }
function startRansomGuard() {
  if (process.platform !== 'win32') return;
  const dir = (name) => { try { return app.getPath(name); } catch { return null; } };
  ransom = ransomguard.create({
    helper: browsers, store, me: process.execPath, log: appLog,
    dirs: () => ({ watch: ['documents', 'pictures', 'desktop', 'downloads', 'videos', 'music'].map(dir), decoys: ['documents', 'pictures', 'desktop'].map(dir) }),
    signedBy: (file) => defense.signedBy(file),
    stopProgram: (file, about) => defense.stopProgram(file, about),
    alive: (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } },
    stoppedNow: (file) => (lastStop && Date.now() - lastStop.at < 10000 && (!file || lastStop.path.toLowerCase() === file.toLowerCase()) ? lastStop : null),
    endTree: (pid) => endTask(['/PID', String(pid)]),
    ask: (mode, data, file) => { dropRan(file); showGuard(mode, data); },
    onChange: () => push('sentinel:settings')
  });
  const begin = () => ransom.begin().catch((err) => appLog(`ransomware guard: ${err.message}`));
  begin();
  // Started without the settings: once more with the programs it had paused before, or they would stay paused unseen.
  if (!store.known()) store.whenRead(() => { if (!ransom.status().held.length) begin(); });
}
function ransomStatus() { return { supported: process.platform === 'win32', enabled: false, ...(ransom ? ransom.status() : {}) }; }
async function setRansomGuard(enabled) {
  store.set('ransomGuard', enabled);
  if (ransom) await (enabled ? ransom.start() : ransom.off());
  return ransomStatus();
}
/** The person's answer about a paused program: 'stop' or 'allow'. Letting one go on needs the parent's PIN when there is one. */
async function answerRansom(answer, pid) {
  if (!ransom) return { ok: false };
  if (answer === 'stop') return ransom.stop(pid);
  try { lock.guard('a paused program on', true, ['let', 'Let']); } catch { return { ok: false, locked: true }; }
  return ransom.allow(pid);
}

/* --------------------------------------------------------------- tray */

function buildTray() {
  tray = new Tray(trayImage(look().accent));
  tray.on('click', () => showWindow());
  refreshTray();
}

/**
 * The tray at a glance, without opening its menu: the tooltip says whether live scanning is on, off or has stopped,
 * and the mask is dimmed whenever it is not watching. Losing protection silently is the worst thing a guard can do.
 */
function trayGlance(pw, up) {
  const wanted = store.get('liveScanning', false);
  const on = Boolean(pw.supported && wanted && pw.active && !pw.spent);
  const line = !pw.supported ? '' : wanted && pw.spent ? pw.spent.tray : on ? 'live scanning on' : wanted && store.late() ? 'restart Sentinel to start live scanning' : wanted ? 'live scanning stopped, starting again' : 'live scanning off';
  return { on: on || !pw.supported, tip: `Sentinel ${app.getVersion()}${line ? `: ${line}` : ''}${up.status === 'ready' ? `. Update ${up.version} ready` : ''}` };
}
let trayShown = '';
function showTrayGlance(pw, up) {
  const g = trayGlance(pw, up);
  const key = `${look().accent}|${g.on}|${g.tip}`;
  if (key === trayShown) return;
  trayShown = key;
  tray.setToolTip(g.tip);
  tray.setImage(trayImage(look().accent, !g.on));
}

/* ---------------------------------------------------------------- look */

/** The look chosen in the app (look.js): light, dark or Auto, and the accent. One setting for every surface. */
function look() { return Look.record(store.get('look')); }
/** The query every page main.js opens is given, so it is drawn in the look before its first paint. */
function lookQuery() { const l = look(); return { theme: l.mode, accent: l.accent }; }
const trayImages = new Map();
/**
 * The tray's mask cast in the accent: the gold picture's own pixels turned to it, made once per accent. `dim`: at
 * 40% opacity, while live scanning is not watching (trayGlance).
 */
function trayImage(accent, dim = false) {
  const id = `${accent}${dim ? '|dim' : ''}`;
  if (!trayImages.has(id)) {
    const file = (name) => nativeImage.createFromPath(path.join(__dirname, '..', 'assets', name));
    // The menu bar on a Mac draws its icons in its own colours.
    if (process.platform === 'darwin') { trayImages.set(id, file('icon16.png')); return trayImages.get(id); }
    // The hand-drawn 16 px mark at 100%, the 32 px one at 200%: Windows picks the one for the screen instead of
    // shrinking the large one into a blur. Each is cast in the accent the same way.
    const image = nativeImage.createEmpty();
    for (const [name, scaleFactor] of [['icon16.png', 1], ['icon32.png', 2]]) {
      const base = file(name);
      if (base.isEmpty()) continue;
      const size = base.getSize();
      let cast = base;
      if (accent !== 'gold' || dim) {
        const bitmap = accent === 'gold' ? base.toBitmap() : Look.tintBitmap(base.toBitmap(), accent);
        // Premultiplied pixels: colour and alpha fade together.
        if (dim) for (let i = 0; i < bitmap.length; i++) bitmap[i] = Math.round(bitmap[i] * 0.4);
        cast = nativeImage.createFromBitmap(bitmap, size);
      }
      image.addRepresentation({ scaleFactor, width: size.width, height: size.height, dataURL: cast.toDataURL() });
    }
    trayImages.set(id, image.isEmpty() ? file('icon32.png') : image);
  }
  return trayImages.get(id);
}
/**
 * Draws a look everywhere at once: Windows' light or dark for the app's own pages (each follows it through
 * prefers-color-scheme), the island and its marks, the tray icon, and the file the companion's popup asks the app's
 * server for (GET /api/v1/look), and Sentinel's own shortcuts, which the taskbar's button is drawn from
 * (shortcutIcons: a window's own relaunch icon was tried in 1.21.1, and Windows kept the shortcut's).
 */
const windowIcons = new Map();
/** The window's mark, cast in the accent like the tray's. Gold is the installer's own file. */
function windowIcon(accent) {
  if (accent === 'gold' || process.platform === 'darwin') return ICON;
  if (!windowIcons.has(accent)) {
    const image = nativeImage.createEmpty();
    for (const [name, scaleFactor] of [['icon32.png', 1], ['icon48.png', 1.5], ['icon128.png', 4]]) {
      const base = nativeImage.createFromPath(path.join(__dirname, '..', 'assets', name));
      if (base.isEmpty()) continue;
      const size = base.getSize();
      image.addRepresentation({ scaleFactor, width: size.width, height: size.height, dataURL: nativeImage.createFromBitmap(Look.tintBitmap(base.toBitmap(), accent), size).toDataURL() });
    }
    windowIcons.set(accent, image.isEmpty() ? ICON : image);
  }
  return windowIcons.get(accent);
}
/** Windows' minimise, maximise and close over the page's own title bar: on nothing (the page's ground shows through), in its ink. */
const FRAME_H = 36;
function frameButtons(l) {
  const scheme = l.mode === 'auto' ? (nativeTheme.shouldUseDarkColors ? 'dark' : 'light') : l.mode;
  return { color: '#00000000', symbolColor: Look.ramp(l.accent, scheme)['--text'] || Look.PAGE[scheme].text, height: FRAME_H };
}
/**
 * The taskbar's button, the Start menu's and the desktop's Sentinel: Windows draws all three from Sentinel's own
 * shortcuts, and an open window's button keeps the icon it was made with (remakeButton). When the accent changes, only those shortcuts that open this very Sentinel (their
 * target is this program) are given an icon in it: an .ico cast like the window's mark, one file per accent in the
 * app's folder (a new name, so Windows' icon cache cannot keep the old one). Gold points them back at the program's
 * own icon. Target, arguments and the app's ID are left as they are; a shortcut that is missing, someone else's, or
 * cannot be written is passed over without a word. Nothing runs unless the accent changed; true when the shortcuts were done.
 */
function shortcutPaths() {
  const env = process.env, name = 'Sentinel.lnk';
  return [
    path.join(env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', name),
    path.join(env.PROGRAMDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', name),
    path.join(app.getPath('desktop'), name),
    path.join(env.PUBLIC || '', 'Desktop', name),
    path.join(env.APPDATA || '', 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar', name)
  ];
}
function shortcutIcons(accent) {
  if (process.platform !== 'win32' || !app.isPackaged || store.get('shortcutAccent', 'gold') === accent) return false;
  const fs = require('fs'), dir = app.getPath('userData');
  let icon = process.execPath;
  try {
    if (accent !== 'gold') {
      const images = [['icon16.png', 16], ['icon32.png', 32], ['icon48.png', 48], ['icon256.png', 256]].map(([file, size]) => {
        const base = nativeImage.createFromPath(path.join(__dirname, '..', 'assets', file));
        return base.isEmpty() ? null : { size, png: nativeImage.createFromBitmap(Look.tintBitmap(base.toBitmap(), accent), base.getSize()).toPNG() };
      }).filter(Boolean);
      if (!images.length) return false;
      icon = path.join(dir, `shortcut-${accent}.ico`);
      fs.writeFileSync(icon, require('./ico').ico(images));
    }
    const exe = process.execPath.toLowerCase();
    for (const lnk of shortcutPaths()) {
      try {
        if (shell.readShortcutLink(lnk).target.toLowerCase() !== exe) continue;
        shell.writeShortcutLink(lnk, 'update', { icon, iconIndex: 0 });
      } catch { /* missing, someone else's or read-only: left as it is */ }
    }
    // The other accents' files go: only the one in use is kept.
    for (const f of fs.readdirSync(dir)) if (/^shortcut-[a-z]+\.ico$/.test(f) && path.join(dir, f) !== icon) try { fs.unlinkSync(path.join(dir, f)); } catch { /* in use */ }
    store.set('shortcutAccent', accent, { later: true });
    return true;
  } catch (err) { appLog(`shortcut icons: ${err.message}`); return false; }
}
/**
 * Windows reads the shortcut's icon when it makes a window's taskbar button, and not again while the button stands: the
 * open window kept the old colour until Sentinel was restarted. So a few seconds after the shortcut is written, the
 * window goes under an ID no shortcut has and straight back: its button is made again, from the new icon. The window
 * never moves or loses the front. The wait is Windows' own: on the first change after a start, going at once or after
 * 1 s brought the old icon back every time, after 3 s never (runs 52012739425, 52012742416).
 * Pinned, the button is the pin's: Windows would show a second one meanwhile and keep the pin's icon all the same, so
 * it is left alone.
 */
const REMAKE_MS = 6000, SWAP_MS = 200;
let remakeTimer = null;
function pinnedToTaskbar() {
  const dir = path.join(process.env.APPDATA || '', 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar');
  let names = [];
  try { names = require('fs').readdirSync(dir); } catch { /* nothing was ever pinned */ }
  return names.some((f) => {
    try { return /\.lnk$/i.test(f) && shell.readShortcutLink(path.join(dir, f)).target.toLowerCase() === process.execPath.toLowerCase(); } catch { return false; }
  });
}
function remakeButton() {
  const id = (appId) => { if (win && !win.isDestroyed()) win.setAppDetails({ appId }); };
  clearTimeout(remakeTimer);
  remakeTimer = setTimeout(() => {
    if (pinnedToTaskbar()) return;
    id(`${APP_ID}.recolour`);
    setTimeout(() => id(APP_ID), SWAP_MS);   // never cancelled: the window always ends under Sentinel's own ID
  }, REMAKE_MS);
}
function applyLook(l) {
  const recast = shortcutIcons(l.accent);
  nativeTheme.themeSource = l.mode === 'auto' ? 'system' : l.mode;
  overlay.setLook(l);
  if (tray) refreshTray();
  if (win && !win.isDestroyed()) {
    win.setIcon(windowIcon(l.accent));
    if (recast) remakeButton();
    if (process.platform === 'win32') win.setTitleBarOverlay(frameButtons(l));
  }
  try { require('fs').writeFileSync(path.join(app.getPath('userData'), 'look.json'), JSON.stringify(l)); } catch { /* the companion keeps the look it has */ }
}

/** The update asked for from the tray or its notification. In the app's pages the page says what went wrong. */
function updateNow() {
  updater.installNow().catch((err) => notify('Sentinel was not updated', err.message));
}

/** The tray's update line: what is happening, not just a button that goes grey. */
function updateItem(up) {
  const v = app.getVersion();
  if (!up.supported) return { label: `Sentinel ${v}`, enabled: false };
  if (up.status === 'ready') return { label: `Restart to update to ${up.version}`, click: updateNow };
  if (up.status === 'downloading') return { label: `Downloading update${up.version ? ` ${up.version}` : ''}${Number.isFinite(up.progress) ? ` (${up.progress}%)` : ''}...`, enabled: false };
  if (up.status === 'checking') return { label: 'Checking for updates...', enabled: false };
  if (up.status === 'current' && up.skipped) return { label: `Sentinel ${v} is up to date (${up.skipped} did not run well here and is skipped)`, click: () => updater.check() };
  if (up.status === 'current') return { label: `Sentinel ${v} is up to date (check again)`, click: () => updater.check() };
  if (up.status === 'error') return { label: `Check for updates (the last check did not finish)`, click: () => updater.check() };
  return { label: `Check for updates (Sentinel ${v})`, click: () => updater.check() };
}

/** The settings came late: no PIN is asked for, since the same protection, and more of it, runs afterwards. */
function restartApp() {
  const restart = () => { app.relaunch(); quitting = true; app.quit(); };
  if (updater.status().status !== 'ready') { restart(); return; }
  // Quitting installs a waiting update (updater.js): started again beside it, the old version would run in the folder the
  // installer is writing to. The installer starts the new one itself. One that is under way already is left to it.
  quitting = true;
  updater.install({ once: true }).then((r) => { if (!r.ok && !r.busy) restart(); }, restart);
}

function refreshTray() {
  if (!tray) return;
  const status = downloads.status();
  const pw = watch.status();
  const up = updater.status();
  if (!store.known()) {
    showTrayGlance(pw, up);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open Sentinel', click: () => showWindow() },
      { label: store.BUSY, enabled: false },
      { label: 'Open log folder', click: () => shell.showItemInFolder(server.logPath()) },
      { type: 'separator' },
      { label: 'Quit Sentinel', click: () => { quitting = true; app.quit(); } }
    ]));
    return;
  }
  showTrayGlance(pw, up);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Sentinel', click: () => showWindow() },
    ...(store.late() ? [{ label: 'Restart Sentinel', click: restartApp }] : []),
    { type: 'separator' },
    { label: status.compareOnly ? (status.noList ? 'New downloads: waiting for the list of harmful files' : 'New downloads: compared with known harmful files') : status.active ? 'Download protection: on' : status.reason || 'Download protection: off', enabled: false },
    { label: pw.spent ? `Live scanning: ${pw.spent.tray}` : pw.active ? (pw.window ? 'Live scanning: watching the browser in front' : 'Live scanning: ready') : pw.reason || 'Live scanning is off', enabled: false },
    { label: 'Check a link or file...', click: () => showWindow('/app/check') },
    { label: 'Is this call a scam?', click: () => showWindow('/call') },
    { label: 'Check a phone number...', click: () => showWindow('/number') },
    { type: 'separator' },
    { label: store.get('liveScanning', false) ? 'Stop scanning' : 'Start scanning', enabled: pw.supported, click: () => (store.get('liveScanning', false) ? trayGuard('live scanning off', true) && setLiveScanning(false, { byPerson: true }) : (setAutoSession(false), startScanning())) },
    ...(pw.supported && browserState.installed.length ? [{ label: 'Scan with', submenu: browserState.installed.map((b) => ({ label: b.name, click: () => scanWith(b.id).catch((err) => appLog(`scan with ${b.id} failed: ${err.message}`)) })) }] : []),
    ...(pw.supported ? [{ label: 'Auto scanning (when a browser opens)', type: 'checkbox', checked: store.get('autoScan', false), click: (item) => { if (trayGuard('auto scanning off', !item.checked)) setAutoScan(item.checked).catch(() => {}); } }] : []),
    ...(pw.supported ? [{ label: 'Pop-up warnings', submenu: Masks.LEVELS.warnings.map((l) => ({ label: WARNINGS_TRAY[l], type: 'radio', checked: warningsLevel() === l, click: () => { try { setWarningsLevel(l); } catch { trayGuard('pop-up warnings quieter', true); } } })) }] : []),
    ...(process.platform === 'win32' ? [{ label: chatwatch.reader() === 'stopped' ? 'Chat safety: cannot read chat right now' : 'Chat safety (Roblox and Discord)', type: 'checkbox', checked: store.get('chatSafety', false), click: (item) => { if (trayGuard('chat safety off', !item.checked)) { setChatSafety(item.checked); refreshTray(); } } }] : []),
    { label: 'Start with my computer', type: 'checkbox', checked: store.get('openAtLogin', true), click: (item) => { if (trayGuard('starting with the computer off', !item.checked)) setOpenAtLogin(item.checked); } },
    ...(snipOn() ? [{ label: 'Check something on screen', click: () => snip.open(300) }] : []),
    ...(process.platform === 'win32' ? [{ label: 'Check my texts', type: 'checkbox', checked: store.get('textSafety', false), click: (item) => { if (trayGuard('Check my texts off', !item.checked)) { setTextSafety(item.checked); refreshTray(); } } }] : []),
    { type: 'separator' },
    updateItem(up),
    { label: 'Open log folder', click: () => shell.showItemInFolder(server.logPath()) },
    { type: 'separator' },
    ...(lock && lock.isSet() ? [{ label: lock.locked() ? 'Parent lock: on' : 'Parent lock: open for a few minutes', enabled: false }] : []),
    { label: 'Quit Sentinel', click: () => { if (trayGuard('Sentinel off', true)) { quitting = true; app.quit(); } } }
  ]));
}

/**
 * Live scanning is one switch. On: whenever a browser is the window in front and
 * in use, Sentinel watches it. It stays on across restarts until it is stopped.
 * `sweep` plays the gold line down the screen: "scanning is ready".
 */
let sweepOnNextWindow = false;
let sweepExpiry = null;
let watchingWindow = false;
async function setLiveScanning(enabled, { byPerson = false, auto = false } = {}) {
  if (byPerson) setAutoSession(false);
  store.set('liveScanning', Boolean(enabled), { later: auto });   // auto scanning finds out again by itself
  if (enabled) {
    await watch.restart();
  } else {
    watch.stop();
    overlay.setWindow(null);
  }
  refreshTray();
  return { ...watch.status(), enabled: store.get('liveScanning', false) };
}

/**
 * "Start scanning": the browser the person uses is brought to the front and maximised (opened if it is closed), and
 * the gold line crosses it once it is there. It used to sweep the whole screen at once, over the desktop or a game,
 * whether or not a browser was open.
 */
async function startScanning() {
  const id = await browsers.preferred(store.get('liveBrowser', null)).catch(() => null);
  if (id) return scanWith(id);
  // No browser on this computer: scanning is on, and waits quietly for one.
  return setLiveScanning(true);
}

/**
 * Install a downloaded update without being asked, when it cannot interrupt anything: nobody at the keyboard or mouse
 * for five minutes, and no game, video or presentation full screen. Windows' idle time is the whole computer's, so a
 * browser left in front while someone walks away counts as away; which window is in front and which browsers are open
 * are not asked. Quitting Sentinel installs it too (updater.js), and the tray and the notice offer it at once.
 * Sentinel comes back in the tray afterwards, never in front, with live scanning as it was. Looked at once a minute
 * only while an update waits: one question to Windows for the idle time.
 */
let autoInstalling = false;
let autoInstallTimer = null;

/**
 * Auto scanning (a switch in Settings): fast live scanning starts by itself when a browser is opened, and
 * switches off when the last browser is closed. A minimised browser is not being used: the reader rests, nothing is
 * checked and no time is counted, as always. `autoSession` marks scanning that auto scanning started, so closing
 * the browsers never switches off scanning the person started themselves.
 */
// Kept across restarts: an automatic update restarts Sentinel in the middle of an auto session.
let autoSession = false;
function setAutoSession(v) {
  autoSession = Boolean(v);
  if (store.get('autoSession', false) !== autoSession) store.set('autoSession', autoSession, { later: true });
}
async function autoScanFollow(running) {
  if (!store.get('autoScan', false)) return;
  const on = store.get('liveScanning', false);
  if (running.length && !on) {
    setAutoSession(true);
    await setLiveScanning(true, { auto: true });
    // The gold line crosses the browser as soon as it is in front.
    sweepOnNextWindow = true;
    clearTimeout(sweepExpiry);
    sweepExpiry = setTimeout(() => { sweepOnNextWindow = false; }, 60000);
    appLog('auto scanning: a browser opened, fast scanning on');
  } else if (!running.length && on && autoSession) {
    setAutoSession(false);
    await setLiveScanning(false, { auto: true });
    appLog('auto scanning: every browser closed, scanning off');
  }
}

async function setAutoScan(enabled) {
  store.set('autoScan', Boolean(enabled));
  if (enabled) await autoScanFollow(browserState.running || []);
  else if (autoSession) { setAutoSession(false); await setLiveScanning(false); }
  refreshTray();
  push('sentinel:settings', { autoScan: Boolean(enabled) });
  return { autoScan: Boolean(enabled), live: { ...watch.status(), enabled: store.get('liveScanning', false) } };
}
/**
 * Is a fullscreen game, video or presentation in front? (SHQueryUserNotificationState: busy, Direct3D fullscreen,
 * presentation), asked of the helper that already runs (browsers.js), not of a new PowerShell each time. `unknown`
 * is the answer when the helper cannot say.
 */
async function fullscreenInFront(unknown = false) {
  const s = await browsers.busy();
  return s === null ? unknown : [2, 3, 4].includes(s);
}

async function autoInstallSoon() {
  const stopLooking = () => { clearInterval(autoInstallTimer); autoInstallTimer = null; };
  if (updater.status().status !== 'ready') { stopLooking(); return; }
  if (!autoInstallTimer) autoInstallTimer = setInterval(() => autoInstallSoon(), 60 * 1000).unref();
  if (autoInstalling) return;
  const version = updater.status().version;
  // An update that failed to install twice is left for the person to install: trying again and again would
  // restart Sentinel over and over.
  const tries = store.get('autoInstallTries', {});
  if ((tries[version] || 0) >= 2) { stopLooking(); return; }
  const idleSeconds = powerMonitor.getSystemIdleTime();
  if (idleSeconds < 5 * 60) return;
  // A game played with a controller leaves the keyboard and mouse idle, so fullscreen is asked of Windows itself; there,
  // not knowing counts as busy.
  if (await fullscreenInFront(process.platform === 'win32')) return;
  store.set('autoInstallTries', { [version]: (tries[version] || 0) + 1 });
  autoInstalling = true;
  appLog(`updating to ${version} by itself (nobody at the computer for ${Math.round(idleSeconds / 60)} min)`);
  const r = await updater.install({ relaunch: true, hidden: true }).catch((err) => ({ ok: false, error: err.message }));
  if (!r.ok) { autoInstalling = false; appLog(`automatic update did not start: ${r.error || 'unknown'}`); }
}

/** "Scan with <browser>": scanning on, that browser open, in front and maximised, the gold line over it. */
async function scanWith(id) {
  // Already scanning: nothing to restart. Restarting would stop the reader that is about to raise the browser.
  const status = watch.status().active && store.get('liveScanning', false)
    ? { ...watch.status(), enabled: true }
    : await setLiveScanning(true);
  if (!status.active) return { ok: false, reason: status.reason || 'Live scanning could not start', ...status };
  sweepOnNextWindow = true;
  clearTimeout(sweepExpiry);   // an earlier click's timer must not cancel this one's sweep
  sweepExpiry = setTimeout(() => { sweepOnNextWindow = false; }, 20000);
  const raised = await browsers.bringForward(id, { raise: watch.raise });
  // Already in front and watched: no new window will arrive to trigger the line, so it crosses the browser now.
  if (!raised.launched && watch.status().window) {
    setTimeout(() => { if (sweepOnNextWindow && watch.status().window) { sweepOnNextWindow = false; overlay.sweep('start'); } }, 400);
  }
  return { ok: true, ...raised, ...status };
}

/**
 * Where the installer put Sentinel, as Windows has it on record. A second copy somewhere else (an old one, or one
 * started from a download) must not take over the startup entry: two copies used to rewrite it in turn, and the
 * older one then started with the computer.
 */
function installedDir() {
  if (process.platform !== 'win32') return null;
  try {
    const out = require('child_process').execFileSync('reg', ['query', 'HKCU\\Software\\6c1efe81-ac4e-5850-af10-e878d40485b6', '/v', 'InstallLocation'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    const m = /InstallLocation\s+REG_\w+\s+(.+)/.exec(out);
    return m ? m[1].trim() : null;
  } catch { return null; }
}

/** True for a packaged copy that is the installed one (or when no install is recorded). */
function installedCopy(what) {
  if (!app.isPackaged) return false;
  const installed = installedDir();
  const here = path.dirname(process.execPath);
  if (installed && path.resolve(installed).toLowerCase() !== path.resolve(here).toLowerCase()) {
    appLog(`not the installed copy (installed in ${installed}); leaving ${what} alone`);
    return false;
  }
  return true;
}

function setOpenAtLogin(enabled) {
  store.set('openAtLogin', enabled);
  if (installedCopy('the startup entry')) app.setLoginItemSettings({ openAtLogin: enabled, args: ['--hidden'] });
  refreshTray();
  // Changed from the tray, the app's switch went on showing the old state.
  push('sentinel:settings', { openAtLogin: enabled });
}

/* "Scan with Sentinel" in the right-click menu for files (scanmenu.js). */
function scanMenuStatus() { return { supported: process.platform === 'win32', enabled: store.get('scanMenu', true) }; }
async function setScanMenu(enabled) {
  store.set('scanMenu', enabled);
  if (process.platform === 'win32' && installedCopy('the right-click menu')) {
    const ok = await (enabled ? scanmenu.register(process.execPath) : scanmenu.unregister());
    appLog(`right-click menu: ${enabled ? (ok ? 'registered' : 'could not be registered') : 'removed'}`);
  }
  return scanMenuStatus();
}
/**
 * A command line from the right-click menu: signed in, keeps its file for the app's file scan and says where to open.
 * Signed out, checks the file on this computer and shows the verdict in its own window: returns null (nothing to open).
 */
function askedToScan(argv) {
  const file = scanmenu.fileFrom(argv);
  if (!file) return undefined;
  if (!store.getSecret('token') || tooBigToSend(file)) { scanHere(file).catch(() => {}); return null; }
  menuFile = { file, at: Date.now() };
  appLog('right-click menu: a file was handed over for a scan');
  return '/app/threats';
}
/** Over what the account scan takes: the answer comes from this computer, in the small window, with no app opened behind it. */
function tooBigToSend(file) {
  try { return require('fs').statSync(file).size > require('../shared/filescan').MAX_FILE_BYTES; } catch { return false; }
}
/** The file from the right-click menu, once, for the file scan page: { name, size, data }. Too big to send: checked here. */
async function takeMenuFile() {
  const m = menuFile;
  menuFile = null;
  if (!m || Date.now() - m.at > 10 * 60 * 1000) return null;
  const fs = require('fs');
  const stat = await fs.promises.stat(m.file);
  if (!stat.isFile()) return null;
  const name = path.basename(m.file);
  if (tooBigToSend(m.file)) { scanHere(m.file).catch(() => {}); return null; }
  return { name, size: stat.size, data: await fs.promises.readFile(m.file) };
}
/**
 * The file is checked by download protection's on-device scanner and compared with the list of known harmful files on
 * this computer, signed in or not (scanmenu.look). Windows uses its configured antimalware provider.
 * The log says only the verdict, never the file.
 */
async function scanHere(file) {
  const signedIn = Boolean(store.getSecret('token'));
  appLog(`right-click menu: a file was checked on this computer (signed ${signedIn ? 'in' : 'out'})`);
  // Started by this very right-click, the scanner that holds the list is still coming up: it is waited for, briefly. One
  // that did not come up answers nothing, and the result says the file was not compared.
  await new Promise((r) => setImmediate(r));
  for (const until = Date.now() + 8000; booting && Date.now() < until;) await new Promise((r) => setTimeout(r, 100));
  const { size, sha256, report, summary, asked } = await scanmenu.look(file, { signedIn, embedded: embedded || !ORIGIN, api: apiCall, systemScan: windowsScan.check });
  appLog(`right-click menu: ${summary.label}`);
  menuChecked = sha256 && ['red', 'orange'].includes(summary.badge) ? { file, sha256 } : null;
  const query = { ...scanmenu.offlineResult(file, size, summary, report), asked: asked ? '1' : '', ...lookQuery() };
  if (!menuWin || menuWin.isDestroyed()) {
    menuWin = cardWindow();
    menuWin.on('closed', () => { menuWin = null; menuChecked = null; });
    menuWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    menuWin.webContents.on('will-navigate', (e) => e.preventDefault());
    // As tall as the answer, in the middle of the screen. Asked for with a right-click, so it comes to the front with
    // the keyboard.
    menuWin.webContents.on('did-finish-load', () => {
      fitToWords(menuWin).then((ok) => { if (ok) menuWin.center(); }).catch(() => {}).finally(() => {
        if (menuWin && !menuWin.isDestroyed() && !menuWin.isVisible()) { menuWin.show(); menuWin.focus(); }
      });
    });
  }
  menuWin.loadFile(path.join(__dirname, 'pages', 'filescan.html'), { query });
  if (menuWin.isVisible()) { menuWin.moveTop(); menuWin.focus(); }
}
/** The result window's buttons: Done, and Move to Recycle Bin. The page never names the file: it is the one checked here. */
async function menuResultAction(action) {
  if (action === 'trash') {
    const checked = menuChecked;
    menuChecked = null;
    const r = await scanmenu.trashChecked(checked, (file) => shell.trashItem(file));
    appLog(`right-click menu: the checked file ${r.ok ? 'was moved to the Recycle Bin' : r.changed ? 'had changed since the check and was left alone' : 'could not be moved to the Recycle Bin'}`);
    return r;
  }
  if (menuWin && !menuWin.isDestroyed()) menuWin.close();
  return { ok: true };
}

/**
 * Sentinel works in the background and must never compete with what the person is doing (a game, above all):
 * every one of its processes runs below normal priority. Chromium starts its helpers at normal (the graphics
 * process even above), so they are lowered as they appear.
 */
function stayInBackground() {
  const os = require('os');
  const low = os.constants.priority.PRIORITY_BELOW_NORMAL;
  const pids = new Set([process.pid]);
  try { for (const m of app.getAppMetrics()) pids.add(m.pid); } catch { /* not ready */ }
  for (const pid of pids) { try { if (os.getPriority(pid) < low) os.setPriority(pid, low); } catch { /* gone */ } }
}

/**
 * The end-to-end run on a GitHub desktop (scripts/live-e2e.ps1) measures what Sentinel costs at rest. When it sets
 * SENTINEL_CPU_PROFILE to a file and later creates that file, the main process records sixty seconds of where its
 * processor time goes, next to it (<file>.cpuprofile). Nobody else sets this; nothing runs without it.
 */
function cpuProfileOnRequest() {
  const trigger = process.env.SENTINEL_CPU_PROFILE;
  if (!trigger) return;
  const fsx = require('fs');
  let started = false;
  const begin = () => {
    if (started || !fsx.existsSync(trigger)) return;
    started = true;
    const inspector = require('inspector');
    const s = new inspector.Session();
    s.connect();
    s.post('Profiler.enable', () => s.post('Profiler.start', () => {
      appLog('cpu profile: recording 60 s');
      setTimeout(() => s.post('Profiler.stop', (err, res) => {
        try { fsx.writeFileSync(`${trigger}.cpuprofile`, JSON.stringify(res.profile)); appLog('cpu profile: written'); } catch (e) { appLog(`cpu profile: ${e.message}`); }
        s.disconnect();
      }), 60000);
    }));
  };
  try { fsx.watch(require('path').dirname(trigger), () => begin()); } catch { /* no folder */ }
}

/**
 * "Check links I copy" and "Stop pasted commands" share one look at the clipboard (clipwatch.js), running while
 * either switch is on. Links are off until the person turns them on; the command shield is on unless they turn it
 * off, because the people a fake "I am not a robot" page catches are not the ones who go looking for a switch.
 */
function syncClipboard() {
  const links = () => store.get('clipboardCheck', false);
  const commands = () => process.platform === 'win32' && store.get('commandShield', true);
  const wallets = () => process.platform === 'win32' && store.get('walletGuard', true);
  if (!ORIGIN || (!links() && !commands() && !wallets())) { clipwatch.stop(); return; }
  clipwatch.start({
    api: apiCall,
    log: appLog,
    links,
    commands,
    wallets,
    clipOwner: () => browsers.clipOwner(),
    listen: (handler, words) => browsers.clipListen(handler, words),
    listening: () => browsers.clipListening(),
    browserOpen: () => (browserState.running || []).length > 0,
    browserInFront: () => browsers.inFront(),
    // The page is named only when live scanning is watching the browser in front now: then it is where the copy came from.
    page: () => (watch.status().window && pageInFront && Date.now() - pageInFront.at < 10 * 60 * 1000 ? pageInFront : undefined),
    onDanger: (d) => notify(`Careful: the link you copied is a ${d.label.toLowerCase()}`, `${d.host}${d.reason ? ` - ${d.reason}` : ''}. Click to see why.`, () => showWindow(`/app/scan?url=${encodeURIComponent(d.url)}`)),
    onCommand: (c) => {
      const from = c.host ? `From ${c.host}. ` : c.from === 'program' ? 'Copied in a program, not a web page. ' : '';
      if (c.action === 'stop') tally('commands_stopped');
      if (c.action === 'stop') notify('Sentinel stopped a copied command', `${from}${c.reason}. Never paste a command a website gives you into Windows. Click to put it back if you trust it.`, () => putBackCommand().then((r) => notify(r.ok ? 'The command is back on your clipboard' : 'The command was not put back', r.message)));
      else notify('Careful with the command you copied', `${from}${c.reason}. Only run it if you know exactly what it does and who it came from.`);
      push('sentinel:command', clipwatch.heldCommand());
    },
    // The look-alike check's memory: ends and scrambled codes only, never an address (clipwatch.js recall).
    memory: { read: () => store.get('walletSeen', null), write: (m) => store.set('walletSeen', m, { later: true }) },
    // Wallet guard: an address swapped on the clipboard. The addresses themselves never leave clipwatch.
    onWallet: (w) => {
      // A vanity address of the person's own can share both ends with another of theirs: "compare", never "scam".
      if (w.reason === 'lookalike') {
        notify('Compare this wallet address before you send',
          'This address looks like one you copied before, but it is a different address. Compare the middle before you send.', null, true);
        return;
      }
      tally('wallet_swaps');
      notify(
      w.putBack ? 'Sentinel put back the wallet address you copied' : 'The wallet address you copied was replaced',
      `${w.putBack ? 'Something on this PC replaced the wallet address you copied. Sentinel put yours back. Check every character before you send.' : 'Something on this PC replaced the wallet address you copied, and Windows did not let Sentinel put it back. Copy it again and check every character before you send.'}${w.program ? ` It looks like ${w.program} did it.` : ''} Click to check this PC with Defense.`,
      () => showWindow('/app/protection#defense'));
    }
  });
}

/** "Put it back", from the notification or the app. Answers { ok, message }; the parent lock covers it. */
async function putBackCommand() {
  try { if (lock) lock.guard('a stopped command back on the clipboard', true); } catch (err) { return { ok: false, message: err.message }; }
  const r = await clipwatch.putBack();
  push('sentinel:command', clipwatch.heldCommand());
  return {
    ok: r.ok,
    message: r.ok ? 'Only run it if you know exactly what it does.'
      : r.why === 'newer' ? 'You copied something else since, so Sentinel left your clipboard alone. Copy the command again and Sentinel will not stop it.'
        : r.why === 'failed' ? 'Windows did not let Sentinel change the clipboard. Copy the command again and Sentinel will not stop it.'
          : 'Sentinel holds a stopped command for two minutes only, and that time is up. Copy it again and choose Put it back straight away.'
  };
}

/** "Check links I copy": its switch. */
function setClipboardCheck(enabled) {
  store.set('clipboardCheck', Boolean(enabled));
  syncClipboard();
  return { clipboardCheck: Boolean(enabled) };
}

/** The copied addresses wallet guard remembers (ends and codes only), erased. Answers { forgotten }. */
function forgetWallets() {
  const n = (store.get('walletSeen', null) || { seen: [] }).seen.length;
  store.set('walletSeen', undefined);
  return { forgotten: n };
}

/** Wallet guard: its switch. */
function setWalletGuard(enabled) {
  store.set('walletGuard', Boolean(enabled));
  // Off means forgotten: the look-alike check's memory goes with it.
  if (!enabled) forgetWallets();
  syncClipboard();
  return { walletGuard: Boolean(enabled) };
}

/**
 * The corner island's panel (overlay.html). Pausing is for one site, for an hour, and only held in memory, so nothing
 * here writes a site's name to disk and a restart ends it. Only a site checked and found clean can be paused: a flagged
 * page never, because "turn it off for this site" is exactly what a scammer on the phone would ask for. The parent lock
 * covers it, as it covers switching live scanning off.
 */
const SITE_PAUSE_MS = 60 * 60 * 1000;
const sitePauses = new Map();   // host: when the pause ends
let islandHost = null;          // the site in front, never from a private window
function sitePaused(host) {
  const until = sitePauses.get(host);
  if (!until) return false;
  if (Date.now() < until) return true;
  sitePauses.delete(host);
  return false;
}
function resumeSite(host) {
  sitePauses.delete(host);
  if (host !== islandHost) return;
  overlay.setPaused({ paused: false });
  watch.pauseChanged();
}
function islandAction(action) {
  if (action === 'open') { showWindow('/app/protection'); return; }
  if (action === 'resume') { if (islandHost) resumeSite(islandHost); return; }
  // The panel only offers this on a clean page; the panel's word is not taken for it.
  const page = pageInFront;
  if (action !== 'pause' || !page || !page.host || page.host !== islandHost || page.badge) return;
  try { lock.guard(`live checks on ${page.host} off`, true); } catch { overlay.setPaused({ locked: true }); return; }
  sitePauses.set(page.host, Date.now() + SITE_PAUSE_MS);
  // The hour is up with the page still in front: the island must not go on saying "Paused".
  setTimeout(() => { if (sitePauses.has(page.host) && !sitePaused(page.host)) resumeSite(page.host); }, SITE_PAUSE_MS + 1000).unref();
  overlay.setMarks({ marks: [] });
  overlay.setPaused({ paused: true });
  watch.pauseChanged();
}
/**
 * The island's shortcut: Win+Alt+I, held only while a browser is in front, so it takes no key from any other program
 * or from a game. Without it the panel could not be reached from the keyboard at all: the overlay never has the focus.
 */
const ISLAND_KEY = 'Super+Alt+I';
let islandKeyWanted = false;
let islandKeyHeld = false;
function syncIslandKey(want) {
  if (want === islandKeyWanted) return;
  islandKeyWanted = want;
  if (islandKeyHeld) { globalShortcut.unregister(ISLAND_KEY); islandKeyHeld = false; }
  if (want) {
    try { islandKeyHeld = globalShortcut.register(ISLAND_KEY, () => overlay.keyboard(watch)); } catch { /* refused */ }
    if (!islandKeyHeld) appLog(`corner island: the shortcut ${ISLAND_KEY} is taken by another program`);
  }
  overlay.setKeyHint(islandKeyHeld ? 'Win+Alt+I' : '');
}

/**
 * "Check something on screen" (snip.js): a shortcut, and a line in the tray. On unless turned off; the parent lock does
 * not cover it, because it only adds a check the person asks for. The shortcut is registered while it is on, so it
 * takes no key from other programs once it is off.
 */
function snipOn() { return process.platform === 'win32' && store.get('snipCheck', true); }
function snipKey() { const k = store.get('snipKey', snip.DEFAULT_KEY); return snip.KEYS[k] ? k : snip.DEFAULT_KEY; }
let snipRegistered = null;   // the shortcut Windows gave Sentinel, or null
function syncSnip() {
  if (snipRegistered) { globalShortcut.unregister(snipRegistered); snipRegistered = null; }
  if (snipOn()) {
    let ok = false;
    try { ok = globalShortcut.register(snipKey(), () => snip.open()); } catch { /* refused */ }
    if (ok) snipRegistered = snipKey();
    else appLog(`check on screen: the shortcut ${snipKey()} is taken by another program`);
  }
  refreshTray();
  return snipStatus();
}
function snipStatus() {
  return { supported: process.platform === 'win32', enabled: snipOn(), key: snipKey(), registered: snipRegistered === snipKey(), keys: Object.entries(snip.KEYS).map(([id, label]) => ({ id, label })) };
}

/** "Stop pasted commands": its switch. */
function setCommandShield(enabled) {
  store.set('commandShield', Boolean(enabled));
  syncClipboard();
  return { commandShield: Boolean(enabled) };
}

/*
 * Exposure alerts: a site visited in the last 14 days that a threat list names afterwards. The embedded server keeps
 * the keyed marks and does the matching when its lists refresh (server/lib/scan/exposure.js); here the app asks for
 * new matches once an hour, and says so at most once a day.
 */
const EXPOSURE_EVERY_MS = 60 * 60 * 1000;
const EXPOSURE_FIRST_MS = 2 * 60 * 1000;
const EXPOSURE_NOTIFY_GAP_MS = 20 * 60 * 60 * 1000;
let exposureTimer = null;
let exposureFirst = null;

/** Plain words for what a list says a site is. */
function exposureWhat(e) {
  return e.kind === 'malware' ? 'spreading malware' : e.kind === 'phishing' ? 'a fake sign-in page' : e.kind === 'crypto' ? 'a crypto scam' : 'a scam';
}

async function checkExposures() {
  if (!store.get('exposureAlerts', false) || !ORIGIN) return;
  let items;
  try { items = (await apiCall('/api/v1/live/exposures')).items || []; } catch { return; }
  const fresh = items.filter((e) => !e.notified);
  if (!fresh.length) return;
  push('sentinel:exposures', items);
  if (Date.now() - store.get('exposureNotifiedAt', 0) < EXPOSURE_NOTIFY_GAP_MS) return;
  store.set('exposureNotifiedAt', Date.now(), { later: true });
  const one = fresh.length === 1;
  notify(one ? `${fresh[0].page ? 'A page on a site you visited' : 'A site you visited'} is now listed as ${exposureWhat(fresh[0])}` : `${fresh.length} sites you visited are now on threat lists`,
    one ? `${fresh[0].host}. Click to see what to do.` : 'Click to see which ones, and what to do about each.',
    () => showWindow('/app/protection#exposures'));
  // Only the hosts it named: anything a list adds after this is told about tomorrow.
  try { await apiCall('/api/v1/live/exposures/notified', { hosts: fresh.map((e) => e.host) }); } catch { /* told again next time */ }
}

function setExposureAlerts(enabled) {
  store.set('exposureAlerts', Boolean(enabled));
  clearInterval(exposureTimer);
  clearTimeout(exposureFirst);
  exposureTimer = exposureFirst = null;
  if (enabled) {
    // Marks an earlier "off" could not erase go now, before new ones are made.
    forgetExposures().catch(() => {});
    exposureTimer = setInterval(() => checkExposures().catch(() => {}), EXPOSURE_EVERY_MS);
    exposureFirst = setTimeout(() => checkExposures().catch(() => {}), EXPOSURE_FIRST_MS);
    exposureTimer.unref();
    exposureFirst.unref();
  } else {
    // Off means forgotten: every remembered visit is removed from the server at once. If the server cannot be reached
    // yet, the erasing waits in the store and is tried again at every start until it goes through.
    store.set('exposureForgetPending', true);
    return forgetExposures().then((erased) => ({ exposureAlerts: false, erased }));
  }
  return { exposureAlerts: Boolean(enabled) };
}

/*
 * Your week with Sentinel (server/lib/week.js). What the app sees on this computer is counted here as numbers (files
 * checked, a command stopped, a wallet swap caught, chat messages checked) and handed to the app's own server every
 * few minutes: never a file name, a command, an address or a message. Counts not yet handed over when the app is
 * ended are lost, never guessed at.
 */
const weekPending = {};
const WEEK_FLUSH_MS = 5 * 60 * 1000;
const WEEK_RECAP_EVERY_MS = 60 * 60 * 1000;
let weekTimers = null;
function tally(metric, n = 1) {
  if (n > 0) weekPending[metric] = (weekPending[metric] || 0) + n;
}
// A file in Downloads is checked by download protection and by Defense: counted once.
const checkedFiles = new Map();
function fileChecked(item) {
  if (!item.badge && item.looked !== 'all') return;   // "Files checked" counts only those that were
  const key = String(item.path || '').toLowerCase();
  const t = Date.now();
  for (const [k, at] of checkedFiles) if (t - at > 10 * 60 * 1000) checkedFiles.delete(k);
  if (checkedFiles.has(key)) return;
  checkedFiles.set(key, t);
  tally('files_checked');
}
async function flushWeek() {
  if (!ORIGIN || !Object.keys(weekPending).length) return;
  const counts = { ...weekPending };
  for (const k of Object.keys(counts)) delete weekPending[k];
  try { await apiCall('/api/v1/week/count', { counts }); } catch (err) {
    // A server that will never take them (one this computer does not run) is not asked again with the same numbers.
    if (err.status !== 403) for (const [k, n] of Object.entries(counts)) tally(k, n);
  }
}

/** The weekly note, when the person turned it on: last week in one line, once, and never over a game. */
async function weekRecap() {
  if (!store.get('weekRecap', false) || !ORIGIN) return;
  let s;
  try { s = await apiCall('/api/v1/week'); } catch { return; }
  const w = s.weeks[s.weeks.length - 2];
  if (!w || w.startsAt <= store.get('weekRecapFor', 0)) return;
  // A week with nothing in it is not news.
  if (!w.checked && !w.caught) { store.set('weekRecapFor', w.startsAt, { later: true }); return; }
  if (await fullscreenInFront()) return;   // asked again in an hour
  store.set('weekRecapFor', w.startsAt, { later: true });
  notify(`Your week with Sentinel: ${w.headline}`,
    `${w.biggest || `Sentinel checked ${w.checked.toLocaleString()} links, files and messages, and gave no warning.`} Click to see your week.`,
    () => showWindow('/app/week'));
}

function startWeek() {
  if (weekTimers) return;
  weekTimers = [setInterval(() => flushWeek().catch(() => {}), WEEK_FLUSH_MS), setInterval(() => weekRecap().catch(() => {}), WEEK_RECAP_EVERY_MS)];
  weekTimers.forEach((t) => t.unref());
}

function setWeekRecap(enabled) {
  // Turned on: the first note is about the week now running, once it is over. Never one straight away.
  if (enabled && !store.get('weekRecap', false)) store.set('weekRecapFor', Date.now() - 7 * 24 * 60 * 60 * 1000);
  store.set('weekRecap', Boolean(enabled));
  return { weekRecap: Boolean(enabled) };
}

/**
 * Your sites: look-alikes of the sites the person uses (server/lib/scan/mysites.js). On unless switched off; off means
 * forgotten, as with exposure alerts, and an erase the server could not take yet is tried again at every start.
 */
async function forgetMySites() {
  if (!store.get('mySitesForgetPending', false)) return true;
  if (!ORIGIN) return false;
  try {
    await apiCall('/api/v1/my-sites/forget', {});
    store.set('mySitesForgetPending', false);
    return true;
  } catch { return false; }
}

async function setMySites(enabled) {
  if (enabled) {
    await forgetMySites();
    store.set('mySites', true);
    return { mySites: true };
  }
  store.set('mySites', false);
  store.set('mySitesForgetPending', true);
  return { mySites: false, erased: await forgetMySites() };
}

async function forgetExposures() {
  if (!store.get('exposureForgetPending', false)) return true;
  if (!ORIGIN) return false;
  try {
    await apiCall('/api/v1/live/exposures/forget', {});
    store.set('exposureForgetPending', false);
    return true;
  } catch { return false; }
}

/**
 * "Check that day's downloads", for a site a list says spreads malware: the files that arrived in Downloads around the
 * day of the visit go through Defense, exactly as a new download would.
 */
async function checkDownloadsFrom(day) {
  const DAY = 24 * 60 * 60 * 1000;
  const at = Number(day);
  if (!Number.isFinite(at) || at <= 0) throw new Error('Unknown day');
  // Half a day either side: the day is counted in UTC, and the person's evening may be the next day there.
  const files = await arrival.changedBetween(app.getPath('downloads'), at - DAY / 2, at + DAY + DAY / 2);
  let flagged = 0;
  for (const full of files) {
    try { const item = await defense.inspect(full, 'exposure check'); if (item && item.badge) flagged++; } catch { /* unreadable: skipped */ }
  }
  return { checked: files.length, flagged };
}

/**
 * Browser checkup: every browser's add-ons, notification permissions, search engine and startup pages, read from its
 * settings files on this computer (checkup.js, read only) and judged there. The site addresses it finds get the fast
 * scan by address, as a private window's would (nothing goes into history); no site is opened. Nothing in a browser
 * is changed: the person removes what they choose, in the browser.
 */
async function runCheckup() {
  const result = await checkup.collectAside();
  const urls = checkup.addressesOf(result);
  const byUrl = {};
  let sitesWhy = null;
  for (let i = 0; i < urls.length; i += 60) {
    try {
      // `purpose`: a checkup is not browsing, so it spends no live-scanning minutes.
      Object.assign(byUrl, (await apiCall('/api/v1/live/batch', { urls: urls.slice(i, i + 60), private: true, mode: 'fast', purpose: 'checkup' })).byUrl || {});
    } catch (err) {
      // Said in the app as it is: signed out, the server's own words (a limit), or no connection.
      sitesWhy = err.status === 401 ? 'Sentinel is not signed in.' : err.status ? String(err.message) : 'Sentinel could not reach its scanner just now.';
      appLog(`checkup: site addresses could not be checked: ${err.status || ''} ${err.code || err.message}`);
      break;
    }
  }
  const addons = result.browsers.reduce((n, b) => n + b.profiles.reduce((m, p) => m + p.addons.length, 0), 0);
  // Counts only: no add-on, site or address is written to the log.
  appLog(`checkup: ${result.browsers.length} browser(s), ${addons} add-on(s), ${urls.length} site address(es) read`);
  return { ...checkup.attach(result, byUrl), sitesChecked: !sitesWhy, sitesWhy, at: Date.now() };
}

// A file in Downloads is checked by download protection and by Defense: one notification about it, not two.
const notifiedFiles = new Map();
function notifyAboutFile(file, title, body, onClick) {
  const key = String(file || '').toLowerCase();
  const now = Date.now();
  for (const [k, at] of notifiedFiles) if (now - at > 60000) notifiedFiles.delete(k);
  if (key && notifiedFiles.has(key)) return;
  if (key) notifiedFiles.set(key, now);
  notify(title, body, onClick);
}

// A notification nothing refers to can be garbage-collected while it is still on screen, and its click then does
// nothing ("Put it back" among them). Each is kept until it is clicked or closed, ten minutes at most.
const shownNotes = new Set();
function notify(title, body, onClick, silent = false) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, icon: ICON, silent });
  shownNotes.add(n);
  const release = () => shownNotes.delete(n);
  setTimeout(release, 10 * 60 * 1000).unref();
  n.on('close', release);
  n.on('failed', release);
  n.on('click', () => { release(); if (onClick) onClick(); });
  n.show();
}

/* ---------------------------------------------------------------- bridge */

/** Every IPC call must come from Sentinel's own page in our own window. */
function trusted(event) {
  try {
    return Boolean(ORIGIN) && event.senderFrame && new URL(event.senderFrame.url).origin === ORIGIN
      && BrowserWindow.fromWebContents(event.sender) === win;
  } catch {
    return false;
  }
}

/** The app's own loading and error pages, served from disk. */
function trustedLocal(event) {
  try {
    const from = BrowserWindow.fromWebContents(event.sender);
    return event.senderFrame && event.senderFrame.url.startsWith(PAGES) && (from === win || (warnWin && from === warnWin) || (guardWin && from === guardWin) || (menuWin && from === menuWin));
  } catch {
    return false;
  }
}

function handle(channel, fn, check = trusted) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!check(event)) throw new Error('Not allowed');
    if (!store.known() && !WHILE_BUSY.has(channel.slice('sentinel:'.length))) throw new Error(store.BUSY);
    return fn(...args);
  });
}
// What a page may ask for while the settings are held by another program (store.js): looking, checking, starting live
// scanning and quitting.
// Whatever changes a setting or depends on the PIN waits, for it is not known whether there is one.
const WHILE_BUSY = new Set(['live-start', 'look', 'info', 'checkup', 'checkup-open', 'addon-open', 'check-updates', 'defense', 'take-menu-file', 'my-sites',
  'exposures', 'exposure-downloads', 'defense-act', 'week', 'read-screenshot', 'plan-changed', 'recent-downloads', 'quarantine', 'ransom-answer',
  'retry-server', 'open-logs', 'quit', 'warn-action', 'guard-action', 'menu-result-action', 'call-hangup']);

/** On unless the person switched it off, which is not known before the settings are read. */
const mySitesOn = () => store.known() && store.get('mySites', true);

function registerBridge() {
  // The look: asked by the app's pages as they load (look.js), and set from its picker. Anything sent is made a known
  // look first, so a page can never hand the island or the companion something else.
  handle('sentinel:look', () => look());
  handle('sentinel:set-look', (l) => {
    // Each setting from whichever choice was made last (look.js merge), so an older page cannot undo a newer one.
    const next = Look.merge(look(), l);
    store.set('look', next);
    applyLook(next);
    return next;
  });
  handle('sentinel:info', () => ({
    version: app.getVersion(),
    origin: ORIGIN,
    embeddedServer: Boolean(server.port),
    openAtLogin: store.get('openAtLogin', true),
    clipboardCheck: store.get('clipboardCheck', false),
    commandShield: process.platform === 'win32' && store.get('commandShield', true),
    commandHeld: clipwatch.heldCommand(),
    walletGuard: process.platform === 'win32' && store.get('walletGuard', true),
    snip: snipStatus(),
    scanMenu: scanMenuStatus(),
    exposureAlerts: store.get('exposureAlerts', false),
    mySites: mySitesOn(),
    weekRecap: store.get('weekRecap', false),
    pairedUserId: store.getSecret('token') ? store.get('pairedUserId', null) : null,
    downloads: downloads.status(),
    live: { ...watch.status(), enabled: store.get('liveScanning', false) },
    chatSafety: chatSafetyStatus(),
    parentLock: lock.status(),
    remoteGuard: remoteGuardStatus(),
    ransomGuard: ransomStatus(),
    textSafety: textSafetyStatus(),
    liveMode: store.get('liveMode', 'fast'),
    marksLevel: marksLevel(),
    warningsLevel: warningsLevel(),
    autoScan: store.get('autoScan', false),
    defense: { ...defense.status(), enabled: store.get('defense', true) },
    runGuard: runGuardStatus(),
    deviceProtection: Boolean(store.getSecret('deviceToken')) && !store.getSecret('token'),
    browsers: browserState,
    addon: { links: addonLinks(), heard: handover.heard() },
    update: updater.status(),
    taskbarPinned: process.platform === 'win32' && pinnedToTaskbar(),
    platform: process.platform
  }));


  handle('sentinel:chat-safety', (enabled) => { lock.guard('chat safety off', !enabled); return setChatSafety(Boolean(enabled)); });
  handle('sentinel:set-remote-guard', (enabled) => { lock.guard('the tech-support scam shield off', !enabled); store.set('remoteGuard', Boolean(enabled)); if (!enabled) closeGuard(); return remoteGuardStatus(); });
  handle('sentinel:set-ransom-guard', (enabled) => { lock.guard('the ransomware guard off', !enabled); return setRansomGuard(Boolean(enabled)); });
  handle('sentinel:ransom-answer', (answer, pid) => {
    if (answer !== 'stop' && !store.known()) throw new Error(store.BUSY);
    return answerRansom(answer === 'stop' ? 'stop' : 'allow', pid);
  });
  handle('sentinel:ransom-forget', () => { if (ransom) ransom.forget(); return ransomStatus(); });
  handle('sentinel:forget-trusted-remote', () => { store.set('remoteTrusted', []); return remoteGuardStatus(); });
  handle('sentinel:text-safety', (enabled) => { lock.guard('Check my texts off', !enabled); return setTextSafety(Boolean(enabled)); });
  handle('sentinel:live-start', () => { setAutoSession(false); return startScanning(); });
  handle('sentinel:live-stop', () => { lock.guard('live scanning off', true); return setLiveScanning(false, { byPerson: true }); });
  handle('sentinel:auto-scan', (enabled) => { lock.guard('auto scanning off', !enabled); return setAutoScan(Boolean(enabled)); });

  // Parent lock. Setting, changing or removing the PIN needs the lock open (or no PIN yet); a forgotten PIN is
  // removed only with a Windows administrator's approval, asked for by Windows itself.
  let relockTimer = null;
  handle('sentinel:lock-status', () => lockStatus());
  handle('sentinel:lock-set', (pin) => { lock.set(String(pin)); lockChanged(); return lockStatus(); });
  handle('sentinel:lock-unlock', (pin) => {
    lock.unlock(String(pin));
    refreshTray();
    clearTimeout(relockTimer);
    relockTimer = setTimeout(refreshTray, parentlock.UNLOCK_MS + 500);
    return lockStatus();
  });
  handle('sentinel:lock-relock', () => { lock.relock(); refreshTray(); return lockStatus(); });
  handle('sentinel:lock-remove', () => { lock.remove(); lockChanged(); return lockStatus(); });
  handle('sentinel:lock-reset', async () => {
    if (process.platform !== 'win32' || !lock.isSet()) return lockStatus();
    // Windows shows its own administrator prompt; cancelled or refused, nothing changes.
    const r = await runPowerShell("try { Start-Process -FilePath cmd.exe -ArgumentList '/c','exit' -Verb RunAs -WindowStyle Hidden -Wait -ErrorAction Stop; 'yes' } catch { 'no' }", 5 * 60 * 1000);
    if (!r.ok || r.out !== 'yes') throw new Error('Windows did not approve it, so the PIN was kept.');
    lock.reset();
    lockChanged();
    return lockStatus();
  });
  handle('sentinel:marks-level', (level) => {
    store.set('marksLevel', Masks.level('marks', level));
    handover.update();
    showMarks();
    return marksLevel();
  });
  handle('sentinel:warnings-level', (level) => setWarningsLevel(level));
  handle('sentinel:live-mode', (mode) => {
    store.set('liveMode', mode === 'delicate' ? 'delicate' : 'fast');
    // Chosen because time ran out: it holds for auto scanning too until the week is over.
    const { spent } = watch.status();
    if (spent) store.set('modeChosenUntil', spent.until);
    watch.modeChanged().catch((err) => appLog(`scanning mode: ${err.message}`));
    refreshTray();
    return { ...watch.status(), enabled: store.get('liveScanning', false) };
  });
  // Motion (full, calm or off) and the scan effect: chosen in the app (boot.js), kept here for Sentinel's own windows
  // (the overlay, the cards, the chat cards, the screen check), which are not web pages and cannot read the app's
  // storage. Written only when it changed (every app page says it), and then told to every open window at once.
  handle('sentinel:motion', (m) => {
    const next = { motion: ['calm', 'off'].includes(m && m.motion) ? m.motion : 'full', scanEffect: !(m && m.scanEffect === false) };
    const was = motionLevel();
    if (was.motion === next.motion && was.scanEffect === next.scanEffect) return next;
    store.set('motion', next.motion);
    store.set('scanEffect', next.scanEffect);
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('sentinel:motion-level', next);
    return next;
  });
  handle('sentinel:scan-with', (id) => {
    if (typeof id !== 'string' || !browsers.BROWSERS.some((b) => b.id === id)) throw new Error('Unknown browser');
    return scanWith(id);
  });

  // Text size and spacing: chosen in the app's Settings (boot.js), kept here for Sentinel's own windows (the live
  // scanning card, the warnings), which cannot read the app's storage. Written only when it changed, then told to
  // every open window at once.
  handle('sentinel:type', (t) => {
    const next = typeLevel(t);
    const was = typeLevel(store.get('type'));
    if (was.text === next.text && was.density === next.density && was.simple === next.simple) return next;
    store.set('type', next);
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('sentinel:type-level', next);
    return next;
  });

  handle('sentinel:checkup', () => runCheckup());
  // "Open <browser>" beside a finding: brings it to the front, where the person removes what they choose.
  handle('sentinel:checkup-open', (id) => {
    if (typeof id !== 'string' || !browsers.BROWSERS.some((b) => b.id === id)) throw new Error('Unknown browser');
    return browsers.bringForward(id, { raise: watch.raise });
  });
  // "Add to <browser>": the page names the browser, the address is the app's own.
  handle('sentinel:addon-open', (id) => {
    const all = addonLinks();
    if (typeof id !== 'string' || !Object.hasOwn(all, id) || !all[id]) throw new Error('The add-on is not ready for that browser yet.');
    return browsers.openIn(id, all[id]);
  });
  handle('sentinel:check-updates', () => updater.check());
  handle('sentinel:defense', () => ({ ...defense.status(), enabled: store.get('defense', true), ledger: defense.ledger() }));
  handle('sentinel:set-clipboard-check', (enabled) => { lock.guard('checking copied links off', !enabled); return setClipboardCheck(Boolean(enabled)); });
  handle('sentinel:set-wallet-guard', (enabled) => { lock.guard('wallet guard off', !enabled); return setWalletGuard(Boolean(enabled)); });
  handle('sentinel:wallet-forget', () => { lock.guard('the copied wallet addresses Sentinel remembers', true, ['erase', 'Erased']); return forgetWallets(); });
  // Not behind the parent lock: turning it off takes no protection away that was not asked for each time.
  handle('sentinel:set-snip', (enabled, key) => {
    store.set('snipCheck', Boolean(enabled));
    if (snip.KEYS[key]) store.set('snipKey', key);
    return syncSnip();
  });
  // Not behind the parent lock either: like the screen check, it only scans what the person picks, when they pick it.
  handle('sentinel:set-scan-menu', (enabled) => setScanMenu(Boolean(enabled)));
  handle('sentinel:take-menu-file', () => takeMenuFile());
  handle('sentinel:set-command-shield', (enabled) => { lock.guard('Stop pasted commands off', !enabled); return setCommandShield(Boolean(enabled)); });
  handle('sentinel:command-put-back', () => putBackCommand());
  handle('sentinel:set-defense', (enabled) => { lock.guard('defense off', !enabled); store.set('defense', Boolean(enabled)); if (enabled) defense.restart(); else defense.stop('Turned off'); runguard.restart(); return { ...defense.status(), enabled: Boolean(enabled) }; });
  handle('sentinel:set-run-guard', (enabled) => { lock.guard('checking programs as they start off', !enabled); store.set('runGuard', Boolean(enabled)); runguard.restart(); return runGuardStatus(); });
  handle('sentinel:set-exposure-alerts', (enabled) => { lock.guard('exposure alerts off', !enabled); return setExposureAlerts(Boolean(enabled)); });
  handle('sentinel:set-my-sites', (enabled) => { lock.guard('Your sites off', !enabled); return setMySites(Boolean(enabled)); });
  handle('sentinel:my-sites', async () => (ORIGIN && mySitesOn() ? (await apiCall('/api/v1/my-sites')).items || [] : []));
  handle('sentinel:my-sites-add', async (host) => (await apiCall('/api/v1/my-sites/add', { host: String(host).slice(0, 300) })).items);
  handle('sentinel:my-sites-remove', async (host) => {
    lock.guard(`${String(host).slice(0, 253)} off Your sites`, true, ['take', 'Took']);
    return (await apiCall('/api/v1/my-sites/remove', { host: String(host).slice(0, 300) })).items;
  });
  handle('sentinel:my-sites-forget', async () => {
    lock.guard('every site off Your sites', true, ['take', 'Took']);
    store.set('mySitesForgetPending', true);
    return { erased: await forgetMySites() };
  });
  handle('sentinel:exposures', async () => (ORIGIN ? (await apiCall('/api/v1/live/exposures')).items || [] : []));
  handle('sentinel:exposure-dismiss', async (host) => (await apiCall('/api/v1/live/exposures/dismiss', { host: String(host).slice(0, 253) })).ok);
  handle('sentinel:exposure-downloads', (day) => checkDownloadsFrom(day));
  handle('sentinel:defense-restore', (id) => { lock.guard('a quarantined file back', true, ['put', 'Put']); return defense.restore(String(id)); });
  handle('sentinel:defense-act', async (id) => { const r = await defense.act(String(id)); if (r.quarantined) tally('files_quarantined'); return r; });
  handle('sentinel:set-week-recap', (enabled) => setWeekRecap(Boolean(enabled)));
  // The week as the app's own account has it, with what the app counted since the last hand-over handed over first.
  handle('sentinel:week', async () => { await flushWeek(); return apiCall('/api/v1/week'); });
  handle('sentinel:install-update', () => updater.installNow());
  // The text of an email screenshot, read on this computer by Windows (ocr.js); the images are not kept.
  handle('sentinel:read-screenshot', (images) => require('./ocr').read(Array.isArray(images) ? images : []));
  // Switch to a chosen model (a released version): downloaded from GitHub and checked there, never from the page.
  // An older model may not have chat safety at all: choosing one is switching protection off, as far as the lock goes.
  handle('sentinel:install-model', (version) => {
    lock.guard('to another Sentinel version', true);
    return models.install({
      version: String(version), dir: path.join(updater.cacheDir(), 'models'), updater, store, log: appLog,
      onProgress: (progress) => push('sentinel:update', { ...updater.status(), status: 'switching', version: String(version), progress })
    });
  });

  handle('sentinel:set-token', (token, userId) => {
    if (typeof token !== 'string' || token.length < 20 || token.length > 200) throw new Error('Invalid token');
    if (typeof userId !== 'string' || !/^usr_[a-f0-9]{24}$/.test(userId)) throw new Error('Invalid account');
    // Another account may have a smaller plan (no Pro download protection, fewer live minutes).
    lock.guard('to another account', Boolean(store.getSecret('token')) && store.get('pairedUserId', null) !== userId);
    if (store.late()) throw new Error('Please restart Sentinel first.');   // it would be forgotten then
    store.setSecret('token', token);
    store.set('pairedUserId', userId);
    downloads.restart();
    watch.restart();
    refreshTray();
    return { ok: true };
  });

  handle('sentinel:clear-token', () => {
    lock.guard('to this computer\'s own account', Boolean(store.getSecret('token')) || store.late());
    store.signOut();
    // Protection carries on under this computer's own account.
    downloads.restart();
    watch.restart();
    refreshTray();
    return { ok: true };
  });

  handle('sentinel:set-download-protection', (enabled) => {
    lock.guard('download protection off', !enabled);
    store.set('downloadProtection', Boolean(enabled));
    if (enabled) downloads.restart(); else downloads.stop('Turned off');
    refreshTray();
    return downloads.status();
  });

  handle('sentinel:set-open-at-login', (enabled) => { lock.guard('starting with the computer off', !enabled); setOpenAtLogin(Boolean(enabled)); return { ok: true }; });

  // The plan was changed on the Plan page: what a new download gets follows at once.
  handle('sentinel:plan-changed', () => downloads.checkPlan());

  handle('sentinel:recent-downloads', () => downloads.recent());

  handle('sentinel:quarantine', async (id) => { const r = await downloads.quarantine(String(id)); if (!r.already) tally('files_quarantined'); return r; });

  handle('sentinel:retry-server', () => { retryCount = 0; boot(); return { ok: true }; }, trustedLocal);
  handle('sentinel:open-logs', () => { shell.showItemInFolder(server.logPath()); return { ok: true }; }, trustedLocal);
  handle('sentinel:quit', () => { if (store.known()) lock.guard('Sentinel off', true); quitting = true; app.quit(); return { ok: true }; }, trustedLocal);
  handle('sentinel:warn-action', (action, url) => {
    if (warnWin && !warnWin.isDestroyed()) warnWin.close();
    // Signed out, the app's scan asked for an account first: the guest scan says why without one.
    if (action === 'open' && typeof url === 'string' && /^https?:\/\//.test(url) && url.length < 2000) showWindow(`${store.getSecret('token') ? '/app/scan' : '/guest'}?url=${encodeURIComponent(url)}`);
    if (action === 'recover') showWindow(recoverRoute(url, 'password'));
    // The real site: the address kept when the warning was made, opened fresh in the browser. What the page sends is ignored.
    if (action === 'real' && warnReal) { appLog('warning: opened the real site'); shell.openExternal(warnReal); }
    return { ok: true };
  }, trustedLocal);
  // A warning card's words changed (the shield's next step): its window fits them again. Only the card windows.
  ipcMain.handle('sentinel:card-fit', async (event) => {
    if (!trustedLocal(event)) throw new Error('Not allowed');
    const w = BrowserWindow.fromWebContents(event.sender);
    if (!w || w === win || !(await fitToWords(w))) return { ok: false };
    if (w === guardWin && guardMode === 'escape') placeOnPage();
    if (w === menuWin) w.center();
    return { ok: true };
  });
  handle('sentinel:guard-action', (action, arg) => guardAction(String(action), String(arg || '')), trustedLocal);
  handle('sentinel:menu-result-action', (action) => menuResultAction(action), trustedLocal);
  // The call check answered "Hang up" (only that, never what was ticked): a sign for the pay pause.
  handle('sentinel:call-hangup', () => { pause.sign('call'); return { ok: true }; });
}

/* --------------------------------------------------------------- startup */

/**
 * Decide where the web app comes from, bring it up, then load it. A hosted
 * Sentinel (SENTINEL_ORIGIN, the dev server, or a saved server address) is
 * used as-is; otherwise the bundled server is started on this computer.
 */
async function boot() {
  if (booting) return;
  booting = true;
  clearTimeout(retryTimer);
  // Not "remote": that name is the tech-support scam shield (remoteguard.create()), which onVerdict below calls.
  const serverOrigin = process.env.SENTINEL_ORIGIN || (DEV ? 'http://localhost:8787' : store.get('serverOrigin', null));
  if (win) win.loadFile(path.join(__dirname, 'pages', 'loading.html'), { query: lookQuery() });
  appLog(`boot: ${serverOrigin ? `using ${serverOrigin}` : 'starting the embedded scanner'} (app ${app.getVersion()})`);

  try {
    ORIGIN = serverOrigin
      ? serverOrigin.replace(/\/$/, '')
      : await server.start(store, {
        onDown: (reason) => showError(reason),
        onRestart: (origin) => { ORIGIN = origin; if (win && win.isVisible()) openApp(); },
        onDrawn: (msg) => handover.drawn(msg),
        onSiteMarked: () => chatwatch.forgetLinks(),
        someoneThere
      });
  } catch (err) {
    booting = false;
    showError(err.message);
    return;
  }
  booting = false;
  retryCount = 0;
  appLog(`boot: scanner ready at ${ORIGIN}`);

  // Background protection needs an identity even before anyone has an account, so
  // the embedded server issues this computer its own. That token is ONLY for the
  // background services. It never signs the app window in and never replaces a
  // person's session: whoever signs in here stays signed in as themselves.
  embedded = !serverOrigin;
  if (!serverOrigin) {
    // Older builds kept the device token where the person's pairing belongs.
    if (store.get('deviceAccount')) {
      try {
        const me = await apiCall('/api/v1/auth/me');
        if (me.user && me.user.email === 'this-computer@sentinel.local') {
          store.setSecret('deviceToken', store.getSecret('token'));
          store.setSecret('token', null);
          store.set('pairedUserId', null);
        }
      } catch { /* that token is dead; a fresh device token is issued below */ }
      store.set('deviceAccount', undefined);
    }
    if (!store.getSecret('deviceToken')) await requestDeviceToken();
    // An older build also put the device token in the window's cookie jar. Take it out.
    try {
      const jar = session.defaultSession.cookies;
      for (const c of await jar.get({ url: ORIGIN, name: 'sentinel_session' })) {
        if (c.value === store.getSecret('deviceToken')) await jar.remove(ORIGIN, 'sentinel_session');
      }
    } catch { /* nothing to clean */ }
  }

  // Where the browsers are set to save, when it is not Downloads: read once from their own settings, on this computer
  // (arrival.js). Downloads, Desktop and these are watched with their subfolders, so an unpacked archive is looked at.
  const saveFolders = await Promise.race([arrival.saveFolders({ exclude: [app.getPath('downloads'), app.getPath('desktop')] }), new Promise((r) => setTimeout(() => r([]), 3000).unref())]);
  appLog(`arrival: ${saveFolders.length} browser save folder(s) besides Downloads and Desktop`);

  defense.init({
    api: apiCall,
    embedded,
    systemScan: windowsScan.check,
    extraFolders: () => saveFolders,
    downloads: app.getPath('downloads'),
    desktop: app.getPath('desktop'),
    quarantineDir: path.join(app.getPath('userData'), 'quarantine'),
    dataDir: app.getPath('userData'),
    enabled: () => store.get('defense', true),
    log: appLog,
    // Run key changes, heard as they happen by the running-browsers helper instead of reg.exe every minute.
    runKeys: (handler) => browsers.runKeysListen(handler),
    readShortcut: (file) => shell.readShortcutLink(file),
    onChange: () => { refreshTray(); push('sentinel:defense', defense.status()); },
    onLogLost: () => notify('The list of what Defense found was reset', 'The file it is kept in was damaged. Files in quarantine stay there and cannot run, but Sentinel can no longer put them back from the list.'),
    onChecked: (item) => {
      fileChecked(item);
      oddstartup.look(item, { signedBy: (file) => defense.signedBy(file) }).then((odd) => { if (odd) defense.suspectStartup(odd); }).catch(() => {});
    },
    // Doubts about what starts with Windows that need no answer now (it was there before, or it is a command and no
    // file): one message for all of them.
    onOldDoubts: (items) => notify(items.length === 1 ? 'Sentinel: something that starts with Windows is worth a look' : `Sentinel: ${items.length} things that start with Windows are worth a look`,
      `${items.slice(0, 3).map((i) => i.name).join(', ')}${items.length > 3 ? ' and others' : ''}\n${items.every((i) => i.already) ? 'Not new, and only warning signs' : 'Only warning signs, no proof'}. Nothing was changed. Open Sentinel to see why.`, () => showWindow('/app/protection')),
    // A program that is running is ended through the run guard, in milliseconds.
    endRunning: runguard.end,
    handling: runguard.handling,
    onThreat: (item) => {
      if (item.quarantined) tally('files_quarantined');
      const did = item.actions.map((a) => a.did).filter((d, i, arr) => arr.indexOf(d) === i).join(', ');
      // It ran: one window for it. The ransomware guard speaks for a program it stopped or had paused; the run guard for the rest.
      if (item.how === 'what it did') { /* said in the ransomware guard's window */ }
      else if (item.stopped && (item.how === 'started' || item.stopped.ended.length + item.stopped.failed.length)) {
        lastStop = { path: item.path, name: item.name, at: Date.now() };
        if (!ransom || !ransom.ended(item)) tellStopped(item);
      }
      else if (item.suspect && item.signedBy) notifyAboutFile(item.path, 'Sentinel: a new program is on a list of harmful files', `${item.name}\nIt is signed by ${item.signedBy}, so nothing was changed. Open Sentinel to quarantine it if you did not expect it.`, () => showWindow('/app/protection'));
      else if (item.suspect && !/^startup entry/.test(item.how)) notifyAboutFile(item.path, 'Sentinel: a new file has warning signs', `${item.name}\n${item.plain || item.reason} Nothing was changed. Open Sentinel to quarantine it if you do not recognise it.`, () => showWindow('/app/protection'));
      else if (item.suspect) notify(item.badge === 'red' ? `Sentinel: a ${/^startup entry Task /.test(item.how) ? 'program in a scheduled task' : 'startup program'} is dangerous` : 'Sentinel: a startup program looks suspicious', `${item.name}\nNothing was changed. Open Sentinel to quarantine it if you do not recognise it.`, () => showWindow('/app/protection'));
      else notifyAboutFile(item.path, `Sentinel stopped ${item.label}`, `${item.name}\n${did || 'Flagged'}`, () => showWindow('/app/protection'));
      push('sentinel:defense-threat', item);
    }
  });

  runguard.init({
    enabled: runGuardOn,
    listen: (handler) => browsers.guardListen(handler),
    tell: (line) => browsers.guardTell(line),
    check: (file, publisher) => defense.checkRunning(file, publisher),
    stop: (item) => defense.stopAndQuarantine(item),
    moving: (file) => defense.responding(file),
    note: (entry) => defense.note(entry),
    folders: () => [app.getPath('downloads'), app.getPath('desktop'), app.getPath('temp'), ...saveFolders],
    ownFiles: () => [process.execPath].filter(defense.ours),
    dataDir: app.getPath('userData'),
    log: appLog,
    onChange: () => push('sentinel:defense', defense.status()),
    onAsk: ({ item, seconds, answer, unanswered }) => {
      ranWaiting.push({ mode: 'ran-ask', file: item.path, until: Date.now() + seconds * 1000, ask: { answer, unanswered },
        data: { name: item.name, why: String(item.plain || item.reason || ''), folder: path.basename(path.dirname(item.path)), ...(item.held ? { held: '1' } : {}), ...(item.signedBy ? { by: item.signedBy } : {}) } });
      nextRan();
    }
  });

  downloads.init({
    origin: ORIGIN,
    embedded,
    systemScan: windowsScan.check,
    extraFolders: () => saveFolders,
    api: apiCall,
    folder: app.getPath('downloads'),
    quarantineDir: path.join(app.getPath('userData'), 'quarantine'),
    getToken: () => activeToken(),
    enabled: () => store.get('downloadProtection', true),
    // A program named for a product but from another site: its maker's signature still vouches for it.
    signedBy: (file) => defense.signedBy(file),
    log: appLog,
    onChange: () => { refreshTray(); push('sentinel:settings'); },
    onChecked: fileChecked,
    onThreat: (item) => {
      // To the list of recent downloads, where the file's Quarantine button is (not the file scanner's drop zone).
      notifyAboutFile(item.path, `Sentinel: ${item.label}`, `${item.name}\n${item.plain || item.reason} Do not open it. Click here to see what you can do.`, () => showWindow('/app/protection#downloads'));
      push('sentinel:download-threat', item);
    }
  });

  if (!app.isPackaged && process.env.SENTINEL_OVERLAY_DRYRUN) overlay.setDryRun((text) => appLog(`overlay (dry run): ${text}`));
  overlay.init({ onAction: islandAction });
  showMarks();

  // Chat safety (Roblox and the Discord app) and texts in Phone Link: each off until turned on in Settings;
  // nothing about a chat or a text is logged.
  if (!app.isPackaged && process.env.SENTINEL_OVERLAY_DRYRUN) chatoverlay.setDryRun((text) => appLog(`chat overlay (dry run): ${text}`));
  // One fact, heard once: which window is in front. The chat reader sleeps until it matters, the live reader is woken
  // for a browser, and the offer to watch a chat app is made, whether or not live scanning is on.
  browsers.frontListen((name, handle) => {
    chatwatch.front(name, handle);
    if (!name) return;
    if (browsers.inFront()) watch.wake();
    else offerChatSafety(name);
  });
  if (store.get('chatSafety', false) || store.get('textSafety', false)) startChatSafety();

  watch.init({
    origin: ORIGIN,
    api: apiCall,
    getToken: () => activeToken(),
    enabled: () => store.get('liveScanning', false),
    // Exposure alerts: clean pages are remembered (as keyed hashes, 14 days) only while this is switched on.
    remember: () => store.get('exposureAlerts', false),
    // Your sites: clean pages count towards learning the sites the person uses, unless switched off.
    learn: mySitesOn,
    // Auto scanning starts fast scanning; scanning the person started uses the mode they chose, and so does either once
    // they chose one while time was used up.
    mode: () => (autoSession && Date.now() >= store.get('modeChosenUntil', 0) ? 'fast' : store.get('liveMode', 'fast')),
    // The reader's helper types are compiled once into here and loaded from then on.
    helperDll: path.join(app.getPath('userData'), 'reader-helper-2.dll'),
    // Development runs only: never honoured by an installed build.
    testProcess: app.isPackaged ? null : process.env.SENTINEL_TEST_PROCESS,
    onChange: (s) => { refreshTray(); push('sentinel:live', { ...s, enabled: store.get('liveScanning', false) }); },
    // The browser in front (or none): the overlay follows it, and leaves with it.
    onWindow: (rect) => {
      syncIslandKey(Boolean(rect));
      overlay.setWindow(rect);
      handover.window();
      if (!rect) { payNotes.gone(); pauseSkipped = null; }
      if (rect) watch.keepAbove(overlay.handle());
      if (rect) offerEscape();
      // A warning about a dangerous page stays on top only while a browser is in front: switch to a game or any other
      // program and it waits behind it like an ordinary window, instead of floating over everything.
      if (warnWin && !warnWin.isDestroyed()) warnWin.setAlwaysOnTop(Boolean(rect));
      // The same for the pay pause: above the shop's page, never above a game or a chat once the browser is left.
      if (guardWin && !guardWin.isDestroyed() && (guardMode === 'pause' || guardMode === 'money')) guardWin.setAlwaysOnTop(Boolean(rect), 'screen-saver');
      if (rect && sweepOnNextWindow) { sweepOnNextWindow = false; overlay.sweep('start'); }
      // Tell the tray and the app only when a browser arrives or leaves, not every time its window moves.
      if (Boolean(rect) !== watchingWindow) {
        watchingWindow = Boolean(rect);
        refreshTray();
        push('sentinel:live', { ...watch.status(), enabled: store.get('liveScanning', false) });
      }
    },
    // A new page: last page's verdict and marks are gone; a search gets the gold line.
    onPage: (page) => {
      pageInFront = null;
      pauseSkipped = null;
      handover.page(page);
      islandHost = page && !page.private ? escapeKey(page) : null;
      overlay.setPage(page ? { host: islandHost, private: page.private, search: page.search, paused: sitePaused(islandHost) } : null);
      overlay.setVerdict(null);
      overlay.setPay(null);
      payNotes.gone();
      overlay.setMarks({ marks: [] });
      // A new page: an escape still on offer was for the page before. If that page comes back, it is offered again.
      badPage = null;
      if (guardMode === 'escape' && escapeKey(page) !== escapeOfferedFor) { closeGuard(); escapeOfferedFor = null; }
      // The pay pause is about one shop: another site in front, and it has nothing left to say. It used to stay up, on
      // top of every program, over Discord or the next page.
      if ((guardMode === 'pause' || guardMode === 'money') && page && siteOf(page) !== pauseFor) closeGuard();
      checkMoneyPage(page);
      // Delicate scanning (the person's choice, not auto scanning's fast) digs into the results in binary.
      if (page && page.search && !watch.status().spent) overlay.sweep('search', { binary: watch.status().mode === 'delicate' });
    },
    onVerdict: (v) => {
      let host = null;
      try { host = v.page.private ? null : new URL(v.page.url).hostname; } catch { /* no address */ }
      if (!v.page.search) pageInFront = { host, badge: v.badge || null, at: Date.now() };
      overlay.setVerdict({ badge: v.badge, label: v.label, kind: v.kind, why: v.page.private ? '' : v.why });
      // A fake virus alert, or any page flagged orange or red: both moments of the shield start from here.
      if (v.support || v.badge === 'orange' || v.badge === 'red') {
        badPage = { key: escapeKey(v.page), browser: v.page.browser, support: Boolean(v.support) };
        remote.flaggedPage();
        pause.sign('page');
        offerEscape();
      }
    },
    // The scanner could not be asked: the island says so, rather than "Checking" for as long as the page stays.
    onUnchecked: (spent) => overlay.setVerdict({ badge: null, unchecked: true, ...(spent ? { spent: spent.says } : {}) }),
    // The week's live time is used up: said once for that week, a restart included. Fast time alone is news of its own,
    // so the day the rest is gone as well is said too.
    onSpent: (spent) => {
      const told = spent.left ? `${spent.until}:fast` : spent.until;
      if (store.get('weekSpentTold', 0) === told) return;
      store.set('weekSpentTold', told, { later: true });
      notify(spent.title, spent.says, () => showWindow(spent.left ? '/app/settings#live-mode' : '/app/protection'));
    },
    // Paused from the island: nothing about that site is checked until the hour is up or the person asks.
    paused: (host) => sitePaused(host),
    // Before you pay: a shop's checkout whose address is young or unknown (server/lib/scan/paycheck.js).
    // Once per shop an hour (paypause.js notes); false when it was said there already.
    onPay: (pay, page) => payNotes.show(escapeKey(page)) && (overlay.setPay(pay.text), true),
    onTyped: (t) => askTyped(t),
    // Pay pause: gift cards or crypto, soon after something scam-shaped.
    onPayPage: (p) => askPause(p),
    onMarks: (m) => { handover.marks(m.marks); overlay.setMarks(m); },
    onShift: (s) => overlay.shift(s),
    onWheel: (w) => overlay.wheel(w),
    onGrab: (g) => overlay.grab(g),
    onPointer: (p) => overlay.pointer(p),
    onPixels: (p) => overlay.pixels(p),
    onLog: (text) => appendLog('watch.log', `${new Date().toISOString()} # ${text}`),
    // A short on-disk trail of what live scanning checked, for the person to read. Private windows never reach here.
    // The address without what follows ? or #: a search, a sign-in link's token or an email address can sit there.
    onChecked: (item) => {
      push('sentinel:page-checked', { ...item, browser: browserName(item.browser) });
      appendLog('watch.log', `${new Date(item.at).toISOString()} ${item.browser} ${item.badge || 'clean'} ${item.label} ${String(item.url).replace(/[?#].*$/, '')}`, 512 * 1024);
    },
    onThreat: (item) => {
      const first = item.verdict.reasons && item.verdict.reasons[0];
      // A private window is warned like any other, and nothing about it is kept: the notification (which
      // Windows stores in its notification centre) names no site, and the app's lists are not told.
      // Pop-up warnings (Settings) decide the notification and the card. The mark and the island say it either way.
      if (Masks.warns(warningsLevel(), item.verdict.overall.badge)) {
        notify(`Sentinel: ${item.verdict.overall.label}`, `${item.private ? 'The page in your private window' : item.host}\n${first ? first.plain || first.text : 'Leave this site.'}`, () => showWarning(item));
        showWarning(item);
      }
      if (!item.private) push('sentinel:page-threat', { browser: browserName(item.browser), host: item.host, url: item.url, label: item.verdict.overall.label, badge: item.verdict.overall.badge, at: Date.now() });
    }
  });

  if (!browserWatcher) {
    browserWatcher = browsers.watch({
      // Which browsers are open is shown in the app. It is never a notification:
      // a browser running somewhere in the background is not an event.
      onChange: (s) => { browserState = s; refreshTray(); push('sentinel:browsers', s); autoScanFollow(s.running).catch(() => {}); },
      // The same helper looks for remote-control programs (the tech-support scam shield): no extra process.
      others: { names: remoteguard.PROCESS_NAMES, onChange: (names) => remoteSeen(names) },
      // With auto scanning on, a browser that opens is noticed within a few seconds.
      everyMs: () => (store.get('autoScan', false) ? 4000 : 15000)
    });
  }

  step('ransomware guard', () => { if (!ransom) startRansomGuard(); });
  step('copied links and commands', () => syncClipboard());
  step('check on screen', () => { snip.init({ api: (pathname, body) => (ORIGIN ? apiCall(pathname, body) : Promise.reject(new Error('scanner not ready'))), log: appLog }); syncSnip(); });
  step('exposure alerts', () => { if (store.get('exposureAlerts', false)) setExposureAlerts(true); else forgetExposures().catch(() => {}); });
  step('your sites', () => { forgetMySites().catch(() => {}); });
  step('your week', () => startWeek());
  step('tray refresh', () => refreshTray());
  // In the tray (started with Windows, or after an update) there is no window until someone opens one.
  if (win) openApp(menuFile ? '/app/threats' : undefined);
}

app.whenReady().then(async () => {
  if (!primary) return;
  // Deny every browser permission request (microphone, notifications, etc.) from web content. The one exception is
  // the camera alone, for Sentinel's own page in Sentinel's own window: holding a QR code up to it on the link scan.
  // The picture is read in that page and never leaves it.
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
    try {
      const types = (details && details.mediaTypes) || [];
      const own = Boolean(ORIGIN) && win && wc === win.webContents && new URL((details && details.requestingUrl) || wc.getURL()).origin === ORIGIN;
      callback(permission === 'media' && own && types.length > 0 && types.every((t) => t === 'video'));
    } catch {
      callback(false);
    }
  });

  appLog(`starting Sentinel ${app.getVersion()}${startHidden ? ' (hidden)' : ''}`);
  cpuProfileOnRequest();
  if (process.env.SENTINEL_OVERLAY_TRACE) require('./stallwatch').start(process.env.SENTINEL_OVERLAY_TRACE);
  store.init(app.getPath('userData'), safeStorage, appLog, (what) => {
    if (what === 'damaged') notify('Your Sentinel settings were reset', 'The file they are kept in was damaged. Please look through Settings, and set your parent PIN again if you had one.', () => showWindow('/app/settings'));
    if (what === 'missed') notify('Please check your Sentinel settings', 'Your last change may be missing: the file it was saved in could not be read.', () => showWindow('/app/settings'));
    if (what === 'held') notify('Your settings are busy', 'Another program is keeping them open. They are safe. Until Sentinel can read them it uses its usual settings, and nothing can be changed.');
    if (what === 'late') {
      // Started by hand meanwhile, and switched off in the settings: what they say counts.
      if (watch.status().active && !store.get('liveScanning', false)) setLiveScanning(false, { auto: true }).catch(() => {});
      refreshTray(); push('sentinel:settings');
      notify('Please restart Sentinel', 'Your settings could be read again. Click here to restart, and all of them count.', restartApp);
    }
  });
  // Held by another program, a virus scanner most often: nothing is decided without them, but not for ever.
  if (!store.known()) await store.ready();
  // Before any window: the first one is drawn in the chosen look.
  step('look', () => applyLook(look()));
  // Auto: Windows turning light or dark repaints the pages by themselves; the title bar's buttons follow here.
  nativeTheme.on('updated', () => { if (win && !win.isDestroyed() && process.platform === 'win32' && look().mode === 'auto') win.setTitleBarOverlay(frameButtons(look())); });
  lock = parentlock.create(store);
  // A run that ended without quitting (Windows shutting down, Task Manager, or a crash) left nothing in the log at all.
  step('last run', () => {
    const fsx = require('fs');
    lastRunUnclean = fsx.existsSync(runningFile());
    if (lastRunUnclean) appLog('the last run did not quit normally (Windows shut down, it was ended from Task Manager, or it crashed)');
    fsx.writeFileSync(runningFile(), String(Date.now()));
  });
  step('parent lock', () => { store.whenRead(() => checkHeartbeat().catch(() => {})); setInterval(() => heartbeat(), 60 * 1000).unref(); });
  // Scanning that auto scanning had started before a restart is still its to switch off.
  autoSession = Boolean(store.get('autoScan', false) && store.get('autoSession', false));
  step('bridge', () => registerBridge());
  // Started by a right-click scan while signed out, the answer has its own small window: the app's window is not
  // opened behind it (a full-size sign-in page nobody asked for).
  const scanOnly = step('right-click file', () => askedToScan(process.argv)) === null;
  // Started in the tray, no window is made: a hidden window still loaded the whole app and kept a process for it
  // all day, for someone who may never open it.
  step('window', () => { if (!startHidden && !scanOnly) createWindow(); });
  // The scanner starts before anything decorative, and nothing below can stop it.
  boot().catch((err) => { booting = false; showError(String(err && err.message || err)); });
  started = true;
  step('opened meanwhile', () => { if (askedMeanwhile) openedAgain(askedMeanwhile); });

  step('tray', () => buildTray());
  // It reads from the settings how the last update went, and clears up after it.
  step('updater', () => store.whenRead(() => updater.init({
    store,
    log: appLog,
    unclean: lastRunUnclean,
    healthy: () => Boolean(tray && ORIGIN),
    busy: () => fullscreenInFront(process.platform === 'win32'),
    onRolledBack: (r) => (r.refused
      ? appLog(`notice: ${r.from} did not run well here and Sentinel could not safely go back; it will not install ${r.from} again`) || notify(`Sentinel ${r.from} did not run well`, `Sentinel could not safely go back to ${r.to}, so it stays on ${r.from} and will not install it again. A newer version will be installed as usual.`)
      : appLog(`notice: Sentinel went back to ${r.to}; ${r.from} did not run well here`) || notify(`Sentinel went back to ${r.to}`, `${r.from} did not run well on this computer, so Sentinel returned to ${r.to} and will not install ${r.from}. A newer version will be installed as usual.`)),
    onChange: (s) => {
      // One line per change of state, so an update that never arrives can be explained.
      if (s.status !== lastUpdateStatus) { lastUpdateStatus = s.status; appLog(`updater: ${s.status}${s.version ? ` ${s.version}` : ''}${s.error ? ` (${s.error})` : ''}`); }
      refreshTray(); push('sentinel:update', s);
    },
    onReady: (version) => {
      notify(`Sentinel ${version} is ready`, 'It installs by itself when you step away from the computer, or when you quit Sentinel. Click to update now.', updateNow);
      // Updates install themselves (see autoInstallSoon): looked at every minute while one is waiting.
      autoInstallSoon();
    }
  })));

  // Installed builds start with the computer by default; development runs never
  // touch the system's startup items.
  // Re-registered on every start, so the entry always points at the copy that is
  // actually installed (an update or a move must not leave it aimed at an old one).
  // CI only (update-e2e.ps1 writes this file): the version it names ends at once, as a build that cannot start would,
  // unless it is about to return to the last good version. The file never exists on a person's computer.
  step('test build', () => {
    let bad = '';
    try { bad = require('fs').readFileSync(path.join(app.getPath('userData'), 'test-fail-boot'), 'utf8').trim(); } catch { /* the usual case */ }
    if (bad === app.getVersion() && !updater.rollingBack()) app.exit(3);
  });
  step('login item', () => store.whenRead(() => { if (app.isPackaged) setOpenAtLogin(store.get('openAtLogin', true)); }));
  step('right-click menu', () => store.whenRead(() => { if (app.isPackaged) setScanMenu(store.get('scanMenu', true)); }));
  step('background priority', () => {
    stayInBackground();
    // Helpers (the scanner, a window's renderer) start later and restart: lower them too.
    setInterval(stayInBackground, 30000).unref();
    app.on('child-process-gone', () => setTimeout(stayInBackground, 2000));
  });
});

app.on('before-quit', () => { if (!primary) return; quitting = true; heartbeat(true); try { require('fs').unlinkSync(runningFile()); } catch { /* none */ } snip.close(); globalShortcut.unregisterAll(); clipwatch.stop(); defense.stop(null, true); runguard.stop(); downloads.stop(null, true); windowsScan.close(); watch.stop(null, true); overlay.destroy(); if (browserWatcher) browserWatcher.stop(); server.stop(); });
// A file on its way to or from quarantine on another drive is still being copied: it arrives first.
app.on('will-quit', (event) => {
  const moving = downloads.moving();
  if (!moving) return;
  event.preventDefault();
  moving.then(() => setImmediate(() => app.quit()));
});
app.on('window-all-closed', (event) => event.preventDefault());
app.on('activate', () => { if (started) showWindow(); else askedMeanwhile = []; });

/** Text size, spacing and Simple view as the app last chose them (sentinel:type), never anything but the known steps. */
function typeLevel(t) {
  return { text: ['large', 'larger'].includes(t && t.text) ? t.text : 'standard', density: t && t.density === 'compact' ? 'compact' : 'comfortable', simple: Boolean(t && t.simple === true) };
}
// Every window's page learns them as it loads (pages/type.js); the app's own pages read their own storage instead.
app.on('web-contents-created', (_event, contents) => {
  contents.on('did-finish-load', () => { if (!contents.isDestroyed()) contents.send('sentinel:type-level', typeLevel(store.get('type'))); });
});
/** Motion (full, calm or off) and the scan effect, as the app last chose them (boot.js, sentinel:motion). */
function motionLevel() {
  const m = store.get('motion', 'full');
  return { motion: ['calm', 'off'].includes(m) ? m : 'full', scanEffect: store.get('scanEffect', true) !== false };
}

// Refuse to attach webviews or navigate any other contents to foreign origins.
app.on('web-contents-created', (event, contents) => {
  contents.on('will-attach-webview', (e) => e.preventDefault());
  // Every window's page learns the Motion setting as it loads (pages/motion.js); the app's own pages ignore it.
  contents.on('did-finish-load', () => { if (!contents.isDestroyed()) contents.send('sentinel:motion-level', motionLevel()); });
  // A window's page process ended (out of memory, a graphics driver): the app's window was left blank, and the live
  // scanning overlay drew nothing more until Sentinel restarted. The app's page loads again; any other window goes,
  // and the overlay is made again over the browser in front.
  contents.on('render-process-gone', (_e, details) => {
    if (!details || details.reason === 'clean-exit') return;
    const w = BrowserWindow.fromWebContents(contents);
    if (!w || w.isDestroyed()) return;
    const isOverlay = /\/overlay\.html/.test(contents.getURL());
    appLog(`a window's page stopped (${details.reason}); ${w === win ? 'loading it again' : isOverlay ? 'making the overlay again' : 'closing that window'}`);
    if (w === win) { contents.reload(); return; }
    if (isOverlay) { setTimeout(() => { if (overlay.revive()) watch.keepAbove(overlay.handle()); }, 500); return; }
    w.destroy();
  });
});
