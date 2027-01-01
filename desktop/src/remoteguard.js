'use strict';
/**
 * Tech-support scam shield: the two moments of a tech-support scam that Sentinel can see from outside the browser.
 *
 * 1. A fake virus alert holds the browser full screen ("your computer is blocked, call Microsoft"). main.js offers
 *    a way out: Sentinel asks Windows to close that browser window (see watch.js, the reader's "close").
 * 2. The "agent" on the phone has the person install a remote-control program and connects. A remote-control
 *    program that starts soon after a flagged page, or soon after it was downloaded, gets a plain question. So does a
 *    new connection in one that is always running (installed with its service): see `session` and `trace` below.
 *
 * What it looks at: process names (the running-browsers helper's list in browsers.js, so no new polling), the
 * file names download protection already lists, and, while AnyDesk runs, the time its connection log last changed.
 * It reads no screen, window, page or file's contents, and it never stops a program by itself: only the person's
 * "End the connection" does that.
 *
 * What it cannot see: a connection in an always-running RustDesk, UltraViewer, Supremo or AeroAdmin, which start no
 * process of their own for one and keep no log Sentinel knows. Those are noticed only when the program starts.
 */
const { PROGRAM } = require('./arrival');
const { MONEY_DOMAINS } = require('../shared/brands');
const { analyze } = require('../shared/url');

// The programs these scams ask people to install. Process names as Windows reports them, without ".exe", lower case.
// `service`: the Windows service an installed copy runs as (a name pattern), which only an administrator can stop.
// `session`: a process that runs only while someone is connected. `trace`: the log a connection is written to, under
// ProgramData (installed) or the person's AppData (run without installing); only its time is looked at.
// `agent`: sits on many work and school computers all day, put there by the people who look after them. It counts at a
// bank's site only after it gave a reason to ask. `builtIn`: part of Windows, so no download brings it.
// Process names checked against the LOLRMM list (https://lolrmm.io, Apache-2.0).
const TOOLS = [
  { id: 'anydesk', name: 'AnyDesk', processes: ['anydesk'], file: /anydesk/i, service: 'AnyDesk*', trace: 'AnyDesk/connection_trace.txt' },
  { id: 'teamviewer', name: 'TeamViewer', processes: ['teamviewer', 'teamviewerqs', 'teamviewer_desktop'], session: ['teamviewer_desktop'], file: /teamviewer/i, service: 'TeamViewer*' },
  { id: 'ultraviewer', name: 'UltraViewer', processes: ['ultraviewer_desktop', 'ultraviewer'], file: /ultra[ _-]?viewer/i, service: 'UltraView*' },
  { id: 'rustdesk', name: 'RustDesk', processes: ['rustdesk'], file: /rustdesk/i, service: 'RustDesk*' },
  { id: 'screenconnect', name: 'ScreenConnect', processes: ['screenconnect.windowsclient', 'screenconnect.clientservice'], session: ['screenconnect.windowsclient'], file: /screenconnect|connectwise/i, service: 'ScreenConnect*' },
  { id: 'supremo', name: 'Supremo', processes: ['supremo', 'supremoservice'], file: /^supremo/i, service: 'Supremo*' },
  { id: 'aeroadmin', name: 'AeroAdmin', processes: ['aeroadmin'], file: /aeroadmin/i },
  { id: 'rescue', name: 'LogMeIn Rescue', processes: ['lmi_rescue'], file: /logmein|lmi[ _-]?rescue/i },
  { id: 'zohoassist', name: 'Zoho Assist', processes: ['za_connect', 'za_access', 'zohours'], file: /zoho[ _-]?assist|^za_(connect|access)|^zohours/i },
  { id: 'hoptodesk', name: 'HopToDesk', processes: ['hoptodesk'], file: /hoptodesk/i, service: 'HopToDesk*' },
  { id: 'ammyy', name: 'Ammyy Admin', processes: ['aa_v3', 'ammyy_admin'], file: /ammyy|^aa_v3/i, service: 'Ammyy*' },
  { id: 'dwservice', name: 'DWService', processes: ['dwagent', 'dwagsvc'], file: /^dwagent/i, service: 'DWAgent*', agent: true },
  { id: 'remoteutilities', name: 'Remote Utilities', processes: ['rutserv'], file: /remote[ _-]?utilities|^rut(serv|view)/i, service: 'RManService*', agent: true },
  { id: 'netsupport', name: 'NetSupport', processes: ['client32'], file: /netsupport|^client32/i, agent: true },
  { id: 'atera', name: 'Atera', processes: ['ateraagent'], file: /atera[ _-]?agent|^atera/i, service: 'AteraAgent*', agent: true },
  { id: 'splashtop', name: 'Splashtop', processes: ['srserver', 'splashtopsos'], file: /splashtop/i, service: 'SplashtopRemoteService*', agent: true },
  { id: 'gotoresolve', name: 'GoTo Resolve', processes: ['gotoresolveunattended', 'gotoresolveremotecontrol'], file: /goto[ _-]?(resolve|assist)/i, service: 'GoToResolve*', agent: true },
  { id: 'quickassist', name: 'Quick Assist', processes: ['quickassist'], file: /quick[ _-]?assist/i, builtIn: true }
];
const PROCESS_NAMES = TOOLS.flatMap((t) => t.processes);
const byId = Object.fromEntries(TOOLS.map((t) => [t.id, t]));

// How close together the steps of the scam have to be for Sentinel to ask.
const PAGE_WINDOW_MS = 30 * 60 * 1000;
const DOWNLOAD_WINDOW_MS = 60 * 60 * 1000;
// A download that does not say what it is (an "invoice" or a "statement" that installs one of these): a shorter time.
const DISGUISED_WINDOW_MS = 10 * 60 * 1000;

/** The tools running, by id, from the process names the helper reported. */
function toolsRunning(names) {
  const set = names instanceof Set ? names : new Set(names || []);
  return new Set(TOOLS.filter((t) => t.processes.some((p) => set.has(p))).map((t) => t.id));
}

/**
 * Why a tool that has just started, or was just connected to (`session`), is worth a question: 'page', 'download',
 * 'after' (a program of another name was downloaded minutes before), or null when it is not.
 */
function reasonFor(tool, { flaggedAt = 0, downloads = [], now = Date.now(), session = false } = {}) {
  if (flaggedAt && now - flaggedAt >= 0 && now - flaggedAt <= PAGE_WINDOW_MS) return 'page';
  const fresh = (downloads || []).some((d) => d && tool.file.test(String(d.name || '')) && now - Number(d.scannedAt || 0) <= DOWNLOAD_WINDOW_MS);
  if (fresh) return 'download';
  // Not for a connection: that program was here before the download.
  const program = !session && !tool.builtIn && (downloads || []).some((d) => d && PROGRAM.test(String(d.name || '')) && now - Number(d.scannedAt || 0) <= DISGUISED_WINDOW_MS);
  return program ? 'after' : null;
}

/**
 * Is this address a bank's or a payment service's own site? A remote-control program running while one of these is
 * open is the moment the money moves. The list is shared (brands.js MONEY_DOMAINS). Banks it does not name count when
 * the site's own name says so as a word of its own (example-bank.com, river-cu.org) or the address ends in .bank or
 * .creditunion, which only banks can register. "bank" inside a longer word (bankrate.com, databank.com) does not.
 */
function moneySite(url) {
  let host;
  try { host = new URL(String(url)).hostname.toLowerCase().replace(/\.$/, ''); } catch { return false; }
  if (MONEY_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`))) return true;
  if (/\.(bank|creditunion)$/.test(host)) return true;
  const p = analyze(`http://${host}/`);
  return Boolean(p) && /^(.+-)?(bank|banking|cu|fcu|creditunion)(-.+)?$/.test(p.sld);
}

/**
 * The PowerShell that ends an installed copy, after the person said yes to Windows' administrator prompt: stop its
 * service, then end its programs. Prints "cancelled" when the prompt was refused. Names come from TOOLS only.
 */
function adminStopScript(tool) {
  const steps = [
    ...(tool.service ? [`Get-Service -Name '${tool.service}' -ErrorAction SilentlyContinue | Stop-Service -Force -ErrorAction SilentlyContinue`] : []),
    ...tool.processes.map((p) => `taskkill.exe /IM '${p}.exe' /T /F`)
  ].join('; ');
  const encoded = Buffer.from(steps, 'utf16le').toString('base64');
  return `try { Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${encoded}' -ErrorAction Stop } catch { 'cancelled' }`;
}

/** The process names in `tasklist /FO CSV /NH` output, lower case and without ".exe", for toolsRunning. */
function namesFromTasklist(out) {
  return String(out || '').split(/\r?\n/).map((l) => (l.match(/^"([^"]+)"/) || [])[1]).filter(Boolean).map((n) => n.toLowerCase().replace(/\.exe$/, ''));
}

/**
 * One per app. `update` is given the process names each time the helper reports, and `traces` (tool id -> the time
 * its connection log last changed, 0 when there is none); it answers with the tools that have just started, or that
 * were already running and have just been connected to (`session`), and deserve a question. The first report is only
 * a starting point: a program that was already running when Sentinel started is someone's own setup, not a new
 * connection.
 */
function create() {
  let prev = null;
  let prevNames = new Set();
  let traced = {};
  let flaggedAt = 0;
  const askedAbout = new Set();   // tools that gave a reason to ask since Sentinel started
  return {
    flaggedPage(at = Date.now()) { flaggedAt = at; },
    update(names, { downloads = [], trusted = [], traces = {}, now = Date.now() } = {}) {
      const set = new Set(names || []);
      const running = toolsRunning(set);
      const fresh = prev ? [...running].filter((id) => !prev.has(id)) : [];
      const connected = prev ? [...running].filter((id) => prev.has(id) && (
        (byId[id].session || []).some((p) => set.has(p) && !prevNames.has(p)) ||
        (id in traces && id in traced && traces[id] > traced[id]))) : [];
      prev = running;
      prevNames = set;
      traced = { ...traces };
      return [...fresh.map((id) => [id, false]), ...connected.map((id) => [id, true])]
        .filter(([id]) => !trusted.includes(id))
        .map(([id, session]) => ({ tool: byId[id], session, reason: reasonFor(byId[id], { flaggedAt, downloads, now, session }) }))
        .filter((a) => a.reason && askedAbout.add(a.tool.id));
    },
    /** Tools running now that the person has not said they use themselves (an `agent` only once there was a reason to ask). */
    running(trusted = []) { return prev ? [...prev].filter((id) => !trusted.includes(id) && (!byId[id].agent || askedAbout.has(id))).map((id) => byId[id]) : []; }
  };
}

module.exports = { TOOLS, PROCESS_NAMES, byId, create, moneySite, reasonFor, toolsRunning, adminStopScript, namesFromTasklist, PAGE_WINDOW_MS, DOWNLOAD_WINDOW_MS };
