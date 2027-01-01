'use strict';
/**
 * What live scanning looks like on screen, with no add-on in the browser.
 *
 * One transparent window that sits exactly over the page area of the browser in
 * front. It draws the gold line and tint when scanning starts and when a search
 * comes back, the gold Sentinel mask in the bottom right corner for as long as
 * Sentinel is watching that browser, and a mask beside every search result.
 *
 * It is never in the way: every click and key goes straight through it to the
 * browser, and it is hidden the moment the browser is not the window in front. The
 * corner island's panel is the one exception, and only while the person is using it:
 * it takes the pointer while the pointer is on it (interact), and the keyboard when
 * the person presses the island's shortcut (keyboard).
 */
const path = require('path');
const { BrowserWindow, screen, ipcMain } = require('electron');

let win = null;
let ready = false;
let queue = [];
let area = null;         // the browser's page area, in physical screen pixels
let scale = 1;           // physical pixels per overlay pixel
let dryRun = null;       // development only: compute everything, show nothing, and say what would have been drawn
let holdingKeys = false; // the island's panel has the keyboard
let giveBack = null;     // how the keyboard goes back to the browser (watch.backToBrowser)
let keyHint = '';        // the island's shortcut in words, when Windows gave it to Sentinel
let look = { mode: 'auto', accent: 'gold' };   // the app's look (main.js applyLook), drawn from the first paint
let marksLevel = 'all';  // Marks beside links, as set in Settings (masks.js shows)
const ACTIONS = new Set(['pause', 'resume', 'open', 'released']);

function send(channel, payload) {
  if (dryRun && channel !== 'overlay:marks') dryRun(`${channel} ${JSON.stringify(payload || {})}`);
  if (!win || win.isDestroyed()) return;
  if (!ready) { queue.push([channel, payload]); return; }
  win.webContents.send(channel, payload);
}

function ensure() {
  if (win && !win.isDestroyed()) return win;
  ready = false;
  win = new BrowserWindow({
    show: false,
    // A tool window: never a taskbar button, never in Alt+Tab. Without this the overlay showed up in the taskbar
    // as a second, icon-less program whenever scanning was on.
    type: 'toolbar',
    icon: path.join(__dirname, '..', 'assets', 'icon256.png'),
    title: 'Sentinel',
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    roundedCorners: false,
    // Not always on top: the reader keeps this window directly above the browser (watch.keepAbove), so the
    // browser's menus and anything opened over the browser cover the marks, the way they cover the page.
    alwaysOnTop: false,
    webPreferences: {
      preload: path.join(__dirname, 'overlay-preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  });
  // Every click and key goes through to the browser. Never with `forward`: that is a mouse hook on this process's thread, and
  // the whole computer's mouse waits for it whenever this process is busy. Where the pointer is, the reader says (pointer).
  win.setIgnoreMouseEvents(true);
  win.setSkipTaskbar(true);
  win.setMenu(null);
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.once('did-finish-load', () => {
    ready = true;
    for (const [channel, payload] of queue) win.webContents.send(channel, payload);
    queue = [];
  });
  win.on('closed', () => { win = null; ready = false; queue = []; holdingKeys = false; });
  // A page that stopped answering must not sit over the browser taking its clicks.
  win.on('unresponsive', () => interact(false));
  // The end-to-end run on a GitHub desktop (scripts/live-e2e.ps1) asks for a frame-by-frame trace of how the marks
  // moved, to measure smoothness; nobody else sets this.
  const trace = process.env.SENTINEL_OVERLAY_TRACE;
  if (trace) {
    win.webContents.on('console-message', (...args) => {
      const message = typeof args[0] === 'object' && args[0] && 'message' in args[0] ? args[0].message : args[2];
      if (/^[FRMKTH] /.test(String(message))) { try { require('fs').appendFileSync(trace, `${message}\n`); } catch { /* best effort */ } }
    });
  }
  win.loadFile(path.join(__dirname, 'pages', 'overlay.html'), { query: { theme: look.mode, accent: look.accent, ...(trace ? { trace: '1' } : {}) } });
  return win;
}

function placeOver(rect) {
  const w = ensure();
  const dip = screen.screenToDipRect(null, { x: rect.x, y: rect.y, width: rect.w, height: rect.h });
  scale = dip.width > 0 ? rect.w / dip.width : 1;
  w.setBounds({ x: Math.round(dip.x), y: Math.round(dip.y), width: Math.max(1, Math.round(dip.width)), height: Math.max(1, Math.round(dip.height)) });
  if (dryRun) { dryRun(`placed over ${rect.browser}: ${Math.round(dip.width)}x${Math.round(dip.height)} at ${Math.round(dip.x)},${Math.round(dip.y)} (scale ${scale.toFixed(2)})`); return; }
  if (!w.isVisible()) w.showInactive();
}

/** The browser in front, or null when there is none: `{ x, y, w, h, private, browser }` in screen pixels. */
let pageFullscreen = false;
/** Does the page in front fill its whole display (a video, or a page that has taken the screen)? */
function isFullscreen() { return Boolean(area) && pageFullscreen; }

function setWindow(rect) {
  if (!rect) {
    area = null;
    pageFullscreen = false;
    letGo();
    interact(false);
    if (win && !win.isDestroyed() && win.isVisible()) win.hide();
    send('overlay:clear');
    return;
  }
  const appeared = !area;
  const moved = area && (area.x !== rect.x || area.y !== rect.y || area.w !== rect.w || area.h !== rect.h);
  area = rect;
  placeOver(rect);
  if (moved) send('overlay:marks', { marks: [] });   // the page moved: old positions are wrong until the next read
  // A page area that fills its whole display is a video or a presentation in fullscreen.
  const display = screen.getDisplayMatching(win.getBounds());
  const b = win.getBounds();
  const fullscreen = b.width >= display.bounds.width && b.height >= display.bounds.height;
  pageFullscreen = fullscreen;
  if (fullscreen) letGo();
  send('overlay:watching', { private: Boolean(rect.private), browser: rect.browser, appeared, fullscreen, key: keyHint });
}

/** The gold line and tint over the page in front. */
function sweep(kind, opts = {}) {
  if (!area) return;
  if (process.env.SENTINEL_OVERLAY_TRACE) { try { require('fs').appendFileSync(process.env.SENTINEL_OVERLAY_TRACE, `Z ${Date.now()} ${kind}\n`); } catch { /* best effort */ } }
  // binary: delicate scanning digs in (binary.js) after the gold line, on the results until they are checked.
  send('overlay:sweep', { kind: kind || 'search', binary: Boolean(opts.binary) });
}

/** The verdict on the page in front, shown by the corner mask. */
function setVerdict(v) { send('overlay:verdict', v || { badge: null }); }

/** A new page in front, or none: what the island knows starts again. An address never goes here, only its host. */
function setPage(p) { send('overlay:page', p ? { host: p.host || null, private: Boolean(p.private), search: Boolean(p.search), paused: Boolean(p.paused) } : null); }

/** The site was paused or will be checked again; `locked` when the parent lock refused. */
function setPaused(p) { send('overlay:paused', p); }

/** The panel's pointer: true while it is under the pointer, so its buttons can be pressed; never otherwise. */
function interact(on) {
  if (win && !win.isDestroyed()) win.setIgnoreMouseEvents(!on);
}

/**
 * The island's shortcut: the panel opens with the keyboard in it, for a person who does not use a mouse or uses a
 * screen reader, or closes if it is open. `front` is watch.front, as for the shield's way out: Windows only lets the
 * program in front hand the keyboard over. The reader treats this window as still being the browser (watch.js).
 */
function keyboard(reader) {
  if (!area || pageFullscreen || !win || win.isDestroyed()) return;
  if (holdingKeys) { send('overlay:close'); return; }
  holdingKeys = true;
  giveBack = reader.backToBrowser;
  win.setFocusable(true);
  win.focus();
  reader.front(handle());
  send('overlay:open');
}

/** The keyboard goes back to the browser, and to nothing else: blur() left it with Sentinel's own window (desktop-e2e). */
function letGo() {
  if (!holdingKeys) return;
  holdingKeys = false;
  if (giveBack) giveBack();
  if (!win || win.isDestroyed()) return;
  win.setFocusable(false);
}

/** The panel's requests, from this window's page and no other, and only the ones it has. */
function init({ onAction }) {
  const mine = (event) => Boolean(win) && !win.isDestroyed() && event.sender === win.webContents;
  ipcMain.on('overlay:interact', (event, on) => { if (mine(event)) interact(on === true); });
  ipcMain.on('overlay:act', (event, action) => {
    if (!mine(event) || !ACTIONS.has(action)) return;
    if (action === 'released') letGo(); else onAction(action);
  });
}

/** The look changed in the app: one message, and the island, the line and the marks are drawn in it. */
function setLook(l) { look = l; send('overlay:look', l); }

/** Before you pay: the card's words for the checkout in front, or null to take it away. */
function setPay(text) { send('overlay:pay', text ? { text: String(text) } : null); }

// How wide Arial (and the grotesques search pages use, within a few percent) sets each character, in thousandths of the
// type size.
const ADVANCE = [[/[ijl'|]/, 222], [/[ ftI.,:;/\\![\]]/, 278], [/[r()\-`"]/, 333], [/[cksvxyzJ]/, 500], [/[FTZ]/, 611],
  [/[ABEKPSVXY&]/, 667], [/[CDHNRUw]/, 722], [/[GOQ]/, 778], [/[mM]/, 833], [/[W%@]/, 944], [/[\u2e80-\uffef]/, 1000]];
/**
 * How far a result's title reaches from the left of its link, in overlay pixels, or 0 when the link's own box is the
 * answer. DuckDuckGo's titles are links as wide as the column, and Google's link is as wide as the address above the
 * title, so a mark beside the box stood far from the words it is about. The reader gives the title's words, not their
 * width: the width is worked out from the words and the height of the line.
 * An estimate, a little wide on purpose (a gap, never a mark on the last letter), for a title the browser's own text
 * boxes said nothing about (watch.js TitleReach).
 */
function titleWidth(title, w, h, column = false) {
  let words = String(title || '').trim();
  // Google: "Title Site name https://address". The site's name is the last words that its address holds too.
  const shown = / https?:\/\/([^\s/]+)/.exec(words);
  if (shown) {
    if (h < 50 || h > 90) return 0;
    const host = shown[1].toLowerCase().replace(/[^a-z0-9]/g, '');
    const all = words.slice(0, shown.index).split(/\s+/);
    let cut = 0;
    for (let n = 1; n <= 4 && n < all.length; n++) {
      const name = all.slice(-n).join('').toLowerCase().replace(/[^a-z0-9]/g, '');
      if (name && host.includes(name)) cut = n;
    }
    if (!cut) return 0;
    words = all.slice(0, -cut).join(' ');
  } else if (h < 20 || h > 36) return 0;   // one line of title type; anything taller holds more than its title
  const em = shown ? h * 0.3 : h * 0.77;
  let sum = 0;
  for (const c of words) { const at = ADVANCE.find(([set]) => set.test(c)); sum += at ? at[1] : 556; }
  const wide = Math.ceil((sum / 1000) * em);
  // A box about as wide as its words is drawn around them (Bing): it is exact, and the estimate is not. Unless it is a
  // column's width, shared by the other results: then a long title only happens to come near it.
  return !shown && !column && wide > w * 0.86 ? 0 : wide;
}

/** Marks beside results. Positions arrive in screen pixels and leave relative to the overlay. */
function setMarks({ marks, checking, epoch, p, rest, clip, ends, room }) {
  if (!area) return;
  const local = marks.map((m) => ({
    x: (m.x - area.x) / scale,
    y: (m.y - area.y) / scale,
    w: m.w / scale,
    h: m.h / scale,
    badge: m.badge || null,
    kind: m.kind || 'scam',
    label: m.label || '',
    reason: m.reason || '',
    pending: Boolean(m.pending),
    partial: Boolean(m.partial),
    row: Boolean(m.row),
    ahead: Boolean(m.ahead),
    tw: m.row ? 0 : m.tw > 0 ? m.tw / scale : titleWidth(m.title, m.w / scale, m.h / scale, marks.some((o) => o !== m && o.x === m.x && o.w === m.w && o.title !== m.title)),
    k: String(m.k || '').slice(0, 24)
  }));
  if (dryRun && local.length) {
    const inside = local.filter((m) => m.x >= 0 && m.y >= 0 && m.x <= area.w / scale && m.y <= area.h / scale).length;
    dryRun(`marks: ${local.length} (${local.filter((m) => m.badge).length} flagged, ${local.filter((m) => m.pending).length} waiting), ${inside} inside the page area; first at ${Math.round(local[0].x)},${Math.round(local[0].y)}`);
  }
  if (process.env.SENTINEL_OVERLAY_TRACE) { try { require('fs').appendFileSync(process.env.SENTINEL_OVERLAY_TRACE, `L ${Date.now()} ${local.length} ${local.filter((m) => m.pending).length}${rest ? ' rest' : ''}\n`); } catch { /* best effort */ } }
  const band = clip ? { top: (clip.top - area.y) / scale, bottom: (clip.bottom - area.y) / scale } : null;
  send('overlay:marks', { marks: local, checking: checking || 0, epoch: epoch || 0, p: place(p), rest: Boolean(rest), clip: band, ends: /^[01]{2}$/.test(ends) ? ends : '', room: room ? { up: room.up / scale, down: room.down / scale } : null, level: marksLevel });
}

/** Marks beside links changed: the marks already on screen follow it at once. */
function setMarksLevel(level) {
  marksLevel = level;
  send('overlay:level', { marks: level });
}

/** A place on the reader's running count of the page's position (watch.js Glide), in overlay pixels; null: not said. */
function place(p) { return typeof p === 'number' ? p / scale : null; }

/** Where the browser itself says the page is (p); dy is how far that is from the last read, for the trace. */
function shift({ dx, dy, p, t, settle, sure }) {
  if (!area || dryRun) return;
  if (process.env.SENTINEL_OVERLAY_TRACE) { try { require('fs').appendFileSync(process.env.SENTINEL_OVERLAY_TRACE, `S ${Date.now()} ${t} ${dy}${settle ? ' settle' : ''}\n`); } catch { /* best effort */ } }
  if (win && !win.isDestroyed() && ready) win.webContents.send('overlay:shift', { dx: dx / scale, p: place(p), t: typeof t === 'number' ? t : null, settle: Boolean(settle), sure: Boolean(sure) });
}

/** The page's pixels moved by dy screen pixels in the last frame and the page is now at p (watch.js Glide). */
function pixels({ dy, p, t, took, lone, top }) {
  if (!area || dryRun) return;
  // dy 0 (the page has stopped) is for the marks alone, not for the trace of its movements.
  if (process.env.SENTINEL_OVERLAY_TRACE && (dy || lone)) { try { require('fs').appendFileSync(process.env.SENTINEL_OVERLAY_TRACE, `P ${Date.now()} ${t} ${dy}${lone ? ' lone' : ''} c${took}\n`); } catch { /* best effort */ } }
  if (process.env.SENTINEL_OVERLAY_TRACE && dy === undefined) { try { require('fs').appendFileSync(process.env.SENTINEL_OVERLAY_TRACE, `C ${Date.now()} ${top}\n`); } catch { /* best effort */ } }
  if (win && !win.isDestroyed() && ready) win.webContents.send('overlay:px', { dy: dy / scale, p: place(p), t: typeof t === 'number' ? t : null, lone: Boolean(lone), top: Number.isFinite(top) ? (top - area.y) / scale : null });
}

/** The overlay window's handle, as a decimal string, or '' when there is none. */
function handle() {
  if (!win || win.isDestroyed()) return '';
  const b = win.getNativeWindowHandle();
  return b.length >= 8 ? b.readBigUInt64LE(0).toString() : String(b.readUInt32LE(0));
}

/** The wheel turned (delta: +120 per notch up), while marks are on screen: they move with the page at once. */
function wheel({ delta, t }) {
  if (!area || dryRun) return;
  if (process.env.SENTINEL_OVERLAY_TRACE) { try { require('fs').appendFileSync(process.env.SENTINEL_OVERLAY_TRACE, `W ${Date.now()} ${t} ${delta}\n`); } catch { /* best effort */ } }
  if (win && !win.isDestroyed() && ready) win.webContents.send('overlay:wheel', { delta, t: typeof t === 'number' ? t : null });
}

/** The left button is held and the pointer is at x, y (screen pixels), or it was let go there (up): a scrollbar may be dragged. */
function grab({ x, y, t, up }) {
  if (!area || dryRun) return;
  if (process.env.SENTINEL_OVERLAY_TRACE) { try { require('fs').appendFileSync(process.env.SENTINEL_OVERLAY_TRACE, `G ${Date.now()} ${t} ${x} ${y}${up ? ' up' : ''}\n`); } catch { /* best effort */ } }
  if (win && !win.isDestroyed() && ready) win.webContents.send('overlay:grab', { x: x / scale, y: y / scale, t: typeof t === 'number' ? t : null, up: Boolean(up) });
}

/** The pointer moved to p (screen pixels) over the page, or left it (null): a mark explains itself, the island steps aside. */
function pointer(p) {
  if (!area || dryRun || !win || win.isDestroyed() || !ready) return;
  win.webContents.send('overlay:pointer', p ? { x: (p.x - area.x) / scale, y: (p.y - area.y) / scale } : null);
}

/** Made again over the page area it was last over (its page process ended). Resolves true when there was one. */
function revive() {
  if (win && !win.isDestroyed()) win.destroy();
  win = null;
  if (!area) return false;
  placeOver(area);
  return true;
}

function destroy() {
  area = null;
  if (win && !win.isDestroyed()) win.destroy();
  win = null;
}

module.exports = { titleWidth, init, handle, revive, setWindow, isFullscreen, sweep, setVerdict, setPage, setPaused, setPay, setLook, setMarks, setMarksLevel, shift, wheel, pixels, grab, pointer, keyboard, destroy, setKeyHint: (words) => { keyHint = words; }, setDryRun: (logger) => { dryRun = logger || null; } };
