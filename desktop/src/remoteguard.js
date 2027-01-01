'use strict';
/**
 * Tech-support scam shield: the two moments of a tech-support scam that Sentinel can see from outside the browser.
 *
 * 1. A fake virus alert holds the browser full screen ("your computer is blocked, call Microsoft"). main.js offers
 *    a way out: Sentinel asks Windows to close that browser window (see watch.js, the reader's "close").
 * 2. The "agent" on the phone has the person install a remote-control program and connects. A remote-control
 *    program that starts soon after a flagged page, or soon after it was downloaded, gets a plain question. So does a
 *    new connection in one that is always running (installed with its service): see `session` and `trace` below, and
 *    `counts` for the programs that have neither.
 *
 * What it looks at: process names (the running-browsers helper's list in browsers.js, so no new polling), the
 * file names download protection already lists, while AnyDesk runs, the time its connection log last changed, and, while
 * there is a reason to ask about one of the others, how many of its programs run and how many connections they hold.
 * It reads no screen, window, page or file's contents, and it never stops a program by itself: only the person's
 * "End the connection" does that.
 *
 * What it cannot see: a connection that adds neither a program nor a lasting TCP connection (one over UDP alone), one
 * made before the reason to ask, and one in a work computer's agent (`agent`) that starts no further program.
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
// The call check in the app answered "Hang up" (paypause.js): Quick Assist, which needs no download, started after that.
const CALL_WINDOW_MS = 60 * 60 * 1000;

/** The tools running, by id, from the process names the helper reported. */
function toolsRunning(names) {
  const set = names instanceof Set ? names : new Set(names || []);
  return new Set(TOOLS.filter((t) => t.processes.some((p) => set.has(p))).map((t) => t.id));
}

/**
 * Why a tool that has just started, or was just connected to (`session`), is worth a question: 'page', 'download',
 * 'after' (a program of another name was downloaded minutes before), 'call' (Windows' own program, after the call check
 * said "Hang up"; first, because its words fit best), or null when it is not.
 */
function reasonFor(tool, { flaggedAt = 0, callAt = 0, downloads = [], now = Date.now(), session = false } = {}) {
  if (tool.builtIn && !session && callAt && now - callAt >= 0 && now - callAt < CALL_WINDOW_MS) return 'call';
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
 * How busy each tool without a `session` or `trace` is, from `tasklist /FO CSV /NH` and `netstat -ano`: { id: { programs,
 * links } }. RustDesk starts one more program of its own for a connection (src/server/connection.rs, start_ipc), and so
 * should HopToDesk, which is made from it; others can hold one more TCP connection. Only the numbers are kept. netstat's
 * words are in Windows' own language and not read: a connection is a TCP line to an address that is not this computer's.
 */
function counts(tasks, connections) {
  const idOf = {};
  const out = {};
  for (const [, name, pid] of String(tasks || '').matchAll(/^"([^"]+)","(\d+)"/gm)) {
    const tool = TOOLS.find((t) => !t.session && !t.trace && t.processes.includes(name.toLowerCase().replace(/\.exe$/, '')));
    if (!tool) continue;
    idOf[pid] = tool;
    (out[tool.id] = out[tool.id] || { programs: 0, links: 0 }).programs++;
  }
  for (const [, to, pid] of String(connections || '').matchAll(/^\s*TCP\s+\S+\s+(\S+)\s.*?(\d+)\s*$/gm)) {
    const tool = idOf[pid];
    // Agents connect all day for their own errands.
    if (tool && !tool.agent && !/^(0\.0\.0\.0|\[::\]|127\.[\d.]+|\[::1\]):/.test(to)) out[tool.id].links++;
  }
  return out;
}
// How many looks in a row (main.js, every 15 seconds) a number has to stay above what it was before: a further program is
// there for the whole connection (or is the tool's own window, opened by the person: hence `maybe` in what update answers); a further TCP connection also comes with a check for updates, which is over sooner.
const STAYS = { programs: 2, links: 6 };
const LOOKS_KEPT = 8;

/**
 * One per app. `update` is given the process names each time the helper reports, and `traces` (tool id -> the time
 * its connection log last changed, 0 when there is none) and, now and then, `busy` (`counts`); it answers with the tools
 * that have just started, or that were already running and have just been connected to (`session`), and deserve a question. The first report is only
 * a starting point: a program that was already running when Sentinel started is someone's own setup, not a new
 * connection.
 */
function create() {
  let prev = null;
  let prevNames = new Set();
  let traced = {};
  let flaggedAt = 0;
  // The "Hang up" Quick Assist was asked about, and when: once for each, and a page flagged before then is no new
  // reason to ask about a start. Somebody connecting is news all the same.
  let asked = { call: 0, at: 0 };
  let usual = {};                 // tool id -> what the last looks counted, and for how long it has been more
  const askedAbout = new Set();   // tools that gave a reason to ask since Sentinel started
  /** Does this tool hold more than it did, for long enough? The first look only learns. */
  function more(id, now) {
    const u = usual[id] = usual[id] || { starting: 1, programs: { was: [], up: 0 }, links: { was: [], up: 0 } };
    const starting = u.starting > 0 && u.starting--;
    let said = false;
    for (const what of Object.keys(STAYS)) {
      const c = u[what];
      c.up = !starting && now[what] > Math.max(...c.was) ? c.up + 1 : 0;
      if (c.up >= STAYS[what]) said = true;
      // No connection where there was one: the network is away. Its own connection coming back later is nothing new.
      const away = what === 'links' && !now.links && c.was.some(Boolean);
      if (!c.up && !away) c.was = [...c.was, now[what]].slice(-LOOKS_KEPT);
    }
    // The same connection is said once, whichever of the two it was noticed by: as it is now is the new usual.
    if (said) for (const what of Object.keys(STAYS)) u[what] = { was: [now[what]], up: 0 };
    return said;
  }
  return {
    flaggedPage(at = Date.now()) { flaggedAt = at; },
    /** Is it worth counting now? Only while a tool that is running could get a question; what was counted before is then old. */
    wantsCounts({ downloads = [], trusted = [], now = Date.now() } = {}) {
      const wanted = Boolean(prev) && [...prev].some((id) => !trusted.includes(id) && !byId[id].session && !byId[id].trace && reasonFor(byId[id], { flaggedAt, downloads, now, session: true }));
      if (!wanted) usual = {};
      return wanted;
    },
    update(names, { downloads = [], trusted = [], traces = {}, busy = {}, callAt = 0, now = Date.now() } = {}) {
      const set = new Set(names || []);
      const running = toolsRunning(set);
      const fresh = prev ? [...running].filter((id) => !prev.has(id)) : [];
      // One that has just started is still opening its own programs and connections: a minute to settle.
      for (const id of fresh) usual[id] = { starting: 4, programs: { was: [], up: 0 }, links: { was: [], up: 0 } };
      const risen = new Set(Object.keys(busy).filter((id) => running.has(id) && more(id, busy[id])));
      const connected = prev ? [...running].filter((id) => prev.has(id) && (risen.has(id) ||
        (byId[id].session || []).some((p) => set.has(p) && !prevNames.has(p)) ||
        (id in traces && id in traced && traces[id] > traced[id]))) : [];
      prev = running;
      prevNames = set;
      traced = { ...traces };
      const alarms = [...fresh.map((id) => [id, false]), ...connected.map((id) => [id, true])]
        .filter(([id]) => !trusted.includes(id))
        .map(([id, session]) => ({ tool: byId[id], session, ...(session && risen.has(id) ? { maybe: true } : {}), reason: reasonFor(byId[id], { flaggedAt: !session && byId[id].builtIn && flaggedAt <= asked.at ? 0 : flaggedAt, callAt: callAt === asked.call ? 0 : callAt, downloads, now, session }) }))
        .filter((a) => a.reason && askedAbout.add(a.tool.id));
      if (alarms.some((a) => a.reason === 'call')) asked = { call: callAt, at: now };
      return alarms;
    },
    /** Tools running now that the person has not said they use themselves (an `agent` only once there was a reason to ask). */
    running(trusted = []) { return prev ? [...prev].filter((id) => !trusted.includes(id) && (!byId[id].agent || askedAbout.has(id))).map((id) => byId[id]) : []; }
  };
}

module.exports = { TOOLS, PROCESS_NAMES, byId, create, moneySite, reasonFor, toolsRunning, counts, adminStopScript, namesFromTasklist, PAGE_WINDOW_MS, DOWNLOAD_WINDOW_MS };
