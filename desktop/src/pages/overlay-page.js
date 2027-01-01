(function () {
  'use strict';
  var M = window.SentinelMasks;
  var L = window.SentinelLook;
  var look = L.dark(L.fromQuery(location.search));
  M.setMetal(L.metal(look.accent));
  // A verdict on the island is said in its scheme's status colour (dark: the marks' own). The marks keep their dark
  // tile and M.COLORS in every look. Neither ever follows the accent.
  function tone(badge) { return L.STATUS[L.scheme(look.mode)][badge === 'clear' ? 'green' : badge]; }
  var tracing = /[?&]trace=1\b/.test(location.search);   // end-to-end runs only (see overlay.js)
  var corner = document.getElementById('corner');
  var cornerMask = document.getElementById('cornerMask');
  var cornerLabel = document.getElementById('cornerLabel');
  var marksEl = document.getElementById('marks');
  var tip = document.getElementById('tip');
  var pay = document.getElementById('pay');
  document.getElementById('payMask').innerHTML = M.svg('scam');
  // One element per result, kept by the result's key: when scrolling brings new results in and takes others out,
  // the marks that stay are the same elements, untouched, and only newcomers pop in.
  var nodes = new Map();
  // Results whose mark has already popped in. Scrolling re-reads the page, and a mark that left the screen and came
  // back, or whose quick verdict was replaced by the researched one, was popping in again after every scroll.
  var shown = new Set();
  var current = [];
  var marksLevel = 'all';   // which results get a mark: every link, risky links, or warnings and danger (masks.js shows)
  var labelTimer = null;
  var sweepTimer = null;
  var flagged = false;
  var sticky = false;

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  // The island's shape in px. The pointer tests below use the same numbers, so nothing is read from the page.
  var PILL = 34;           // its height, and its width with the mask alone; pages/card.js opens from this
  var REST = 28;           // at rest: the mask alone, smaller, so the page's own corner buttons stay in reach
  var PANEL_W = 340;
  var EDGE = 18;           // in from the page's right edge; main.js islandCorner() has the same two numbers
  // Up from the page's bottom: above the place where pages keep their own buttons (DuckDuckGo's Share Feedback, a chat
  // bubble), and lower in a window too short for the open panel. overlay.html's .corner says the same.
  function rise() { return Math.max(18, Math.min(88, window.innerHeight - 298)); }
  var islandW = PILL;
  var islandH = PILL;
  function island(w, h, r) {
    h = h || PILL;
    corner.classList.toggle('is-folding', w * h < islandW * islandH);
    islandW = w; islandH = h;
    corner.style.setProperty('--w', String(w));
    corner.style.setProperty('--h', String(h));
    corner.style.setProperty('--r', String(r || h / 2));
  }
  var wordsW = PILL;       // the pill's width with its words of the moment
  /** The island in the shape of what it is doing now: its panel, the mask alone at rest, or its words. */
  function fit() {
    if (panelOpen) island(PANEL_W, panel.offsetHeight, 20);
    else if (corner.classList.contains('is-rested') && !flagged) island(REST, REST);
    else island(wordsW);
  }
  function leave(s) {
    s.classList.remove('is-in'); s.classList.add('is-out');
    // Gone once its way out has played.
    setTimeout(function () { s.remove(); }, 260);
  }

  var shownWords = null;
  /** The pill's words: the old line leaves, the new one comes in, and the pill springs to its width. */
  function words(html, color) {
    if (html === shownWords) return;
    shownWords = html;
    cornerLabel.querySelectorAll(':scope > span:not(.is-out)').forEach(leave);
    if (!html) { wordsW = PILL; if (!panelOpen) fit(); return; }
    var s = document.createElement('span');
    if (color) s.style.setProperty('--c', color);
    s.innerHTML = html;
    // Already wide: the new words come in sooner, as the old ones leave (the pill only changes width).
    if (islandW > PILL) s.classList.add('is-swap');
    cornerLabel.appendChild(s);
    // One layout read per message (its width), which also fixes the start state, so the class below transitions.
    wordsW = Math.min(s.offsetWidth, 300) + PILL + 12;
    if (!panelOpen) fit();
    s.classList.add('is-in');
  }
  /** Words of the moment. They leave by themselves unless `keep` (a warning stays while its page does). */
  function say(html, color, keep) {
    clearTimeout(labelTimer);
    labelTimer = null;
    words(html, color);
    sticky = Boolean(keep);
    if (!keep) labelTimer = setTimeout(hush, 4200);
  }
  /** Back to the resting words. */
  function hush() {
    clearTimeout(labelTimer);
    labelTimer = null;
    sticky = false;
    var r = rest();
    words(r.html, r.color);
  }
  // The desktop end-to-end run (scripts/desktop-e2e.ps1) replays the island through these to photograph it mid-spring.
  window.sentinelIsland = { say: say, hush: hush, open: function () { openPanel(false); }, close: closePanel, takesPointer: function () { return interactive; } };

  /*
   * What the island knows about the page in front. All of it comes from the app as it happens (overlay:page,
   * overlay:verdict, overlay:marks), and it starts empty on every page: what is not known is not shown.
   */
  var site = null;         // set on overlay:page: { host, private, search, paused, checking, label, badge, why, unchecked, spent }
  var lockedNote = false;  // the parent lock refused a pause
  var seenLinks = new Map();   // this page's results and links, by their hashed key: what the last read said of each
  function newSite(p) {
    return { host: (p && p.host) || null, private: Boolean(p && p.private), search: Boolean(p && p.search), paused: Boolean(p && p.paused),
      checking: Boolean(p && !p.search && !p.paused), label: '', badge: null, why: '', unchecked: false, spent: '' };
  }
  function linkCounts() {
    var c = { red: 0, orange: 0, yellow: 0, clear: 0, pending: 0 };
    seenLinks.forEach(function (tier) { c[tier]++; });
    return c;
  }
  var WORST = ['red', 'orange', 'yellow'];
  function worstLink(c) { return WORST.filter(function (b) { return c[b]; })[0] || null; }
  var toldFlagged = 0;     // flagged links already said: only one more of them opens a resting pill again
  /** The pill's words at rest: the page's own verdict if it is bad, then the links on it, then what the scanner said. */
  function rest() {
    var c = linkCounts();
    var flaggedLinks = c.red + c.orange + c.yellow;
    if (site && site.badge) return { html: '<b>' + esc(site.label) + '</b>', color: tone(site.badge) };
    if (site && site.paused) return { html: 'Paused here' };
    if (flaggedLinks) {
      return { html: '<b>' + flaggedLinks + ' flagged</b>', color: tone(worstLink(c)) };
    }
    if (current.some(function (m) { return m.row && inView(m); })) {
      if (c.pending) return { html: 'Checking previews' };
      if (c.clear) return { html: c.clear + (c.clear === 1 ? ' preview checked' : ' previews checked') };
    }
    // A results page has no verdict of its own: its links are its news. A hovered link does not unsay a page's verdict.
    if (!site || !site.label || site.search) {
      if (c.pending) return { html: 'Checking links' };
      if (c.clear) return { html: c.clear + (c.clear === 1 ? ' link checked' : ' links checked') };
    }
    if (site && site.checking) return { html: 'Checking' };
    if (site && site.unchecked) return { html: site.spent ? 'Checks paused' : 'Not checked' };
    if (site && site.label && !site.search) return { html: esc(site.label) };
    return { html: 'Watching' };
  }
  /** Would the pill, unfolded to its words, lie over a mark? Then it stays folded: the mask's colour says it, and the mark is seen. */
  function overMark() {
    var left = window.innerWidth - EDGE - wordsW, bottom = window.innerHeight - rise();
    return current.some(function (m) {
      return m._cx != null && !m.pending && m._cx + shiftX + m._hw > left && Math.abs(m._cy + shiftY - (bottom - PILL / 2)) < PILL / 2 + 11;
    });
  }
  /** The app has news: new resting words (unless a message is being said), and the panel if it is open. */
  function refresh() {
    if (!labelTimer && !sticky) { var r = rest(); words(r.html, r.color); }
    var c = linkCounts();
    var n = c.red + c.orange + c.yellow;
    // Folded to its mask, the island still says that something here is flagged, by the mask's colour.
    if (!flagged) setCorner('scam', n ? tone(worstLink(c)) : null);
    if (n > toldFlagged && !overMark()) wake();
    toldFlagged = n;
    if (panelOpen) { fillPanel(); fit(); }
  }

  var panel = document.getElementById('panel');
  var panelPause = document.getElementById('panelPause');
  var panelApp = document.getElementById('panelOpen');
  var panelOpen = false;
  var byKeyboard = false;
  var LINK_ROWS = [['red', null], ['orange', null], ['yellow', null], ['clear', 'No warning'], ['pending', 'Being checked']];
  /** What to do about it, in one short sentence. Nothing to do: nothing said. */
  var ADVICE = { red: 'Leave this page. Do not enter anything on it.', orange: 'Do not enter anything on this page.', yellow: 'Take care on this page.' };
  function fillPanel() {
    var s = site || newSite(null);
    var c = linkCounts();
    var bad = c.red + c.orange + c.yellow;
    if (s.badge) panel.style.setProperty('--c', tone(s.badge)); else panel.style.removeProperty('--c');
    document.getElementById('panelSite').textContent = s.host || (s.private ? 'Private window' : 'This browser');
    document.getElementById('panelVerdict').textContent = s.badge ? (M.SEVERITY[s.badge] || 'Caution') + ': ' + s.label
      : s.search && bad ? bad + (bad === 1 ? ' result needs care' : ' results need care')
      : s.search && c.clear && !c.pending ? 'No warnings'
      : s.paused ? 'Paused here' : s.checking ? 'Checking this site' : s.spent ? 'Not checked' : s.unchecked ? 'Could not check this site' : s.label || 'Watching this browser';
    var why = document.getElementById('panelWhy');
    // A private window's reason can name the site: the panel stays with the verdict.
    why.textContent = s.spent && !s.paused ? s.spent : s.paused ? 'Pages and links here are not checked for up to an hour.'
      : lockedNote ? 'Locked by a parent. Unlock it with the PIN in Sentinel.' : s.private ? '' : s.why;
    why.hidden = !why.textContent;
    var todo = document.getElementById('panelDo');
    todo.textContent = ADVICE[s.badge] || '';
    todo.hidden = !todo.textContent;
    var list = document.getElementById('panelLinks');
    list.textContent = '';
    LINK_ROWS.forEach(function (row) {
      if (!c[row[0]]) return;
      var li = document.createElement('li');
      li.className = 'is-' + row[0];
      li.style.setProperty('--c', row[0] === 'pending' ? '#8d8a82' : tone(row[0]));
      var b = document.createElement('b'); b.textContent = String(c[row[0]]);
      li.appendChild(b);
      li.appendChild(document.createTextNode(' ' + (row[1] || M.SEVERITY[row[0]])));
      list.appendChild(li);
    });
    list.hidden = !(c.red + c.orange + c.yellow + c.clear + c.pending);
    // Only a site checked and found clean can be paused: a flagged page never can, whoever is on the phone asking.
    var pausable = Boolean(s.host && !s.private && !s.search && !s.badge && !s.checking && !s.unchecked && s.label);
    panelPause.hidden = !(pausable || s.paused);
    panelPause.textContent = s.paused ? 'Check this site again' : 'Pause here for an hour';
  }
  function openPanel(keyboard) {
    if (panelOpen || !corner.classList.contains('is-on')) return;
    clearDwell();
    byKeyboard = Boolean(keyboard);
    panelOpen = true;
    fillPanel();
    corner.classList.remove('is-rested', 'is-shy');
    corner.classList.add('is-open');
    fit();
    if (byKeyboard) (panelPause.hidden ? panelApp : panelPause).focus();
  }
  function closePanel() {
    clearTimeout(closeTimer);
    closeTimer = null;
    if (!panelOpen) return;
    panelOpen = false;
    lockedNote = false;
    corner.classList.remove('is-open');
    interact(false);
    if (byKeyboard) { byKeyboard = false; api.act('released'); }
    wake();
    fit();
  }

  // Every click goes through to the page until the panel is open and the pointer is on it: the window only takes the
  // pointer for that long, and the whole page is under this window.
  var interactive = false;
  function interact(on) { if (on !== interactive) { interactive = on; api.interact(on); } }
  var DWELL_MS = 400;      // a pointer passing over, or on its way to a page button under the island, opens nothing
  var DWELL_PX = 12;
  var CLOSE_MS = 600;
  var dwell = null;
  var closeTimer = null;
  function clearDwell() { if (dwell) { clearTimeout(dwell.timer); dwell = null; } }
  function pointer(ev) {
    var x = ev.clientX, y = ev.clientY;
    var left = window.innerWidth - EDGE - islandW, top = window.innerHeight - rise() - islandH;
    var over = x >= left && x <= left + islandW && y >= top && y <= top + islandH;
    if (panelOpen) {
      interact(over);
      if (over) { clearTimeout(closeTimer); closeTimer = null; } else if (!byKeyboard && !closeTimer) closeTimer = setTimeout(closePanel, CLOSE_MS);
      return;
    }
    corner.classList.toggle('is-shy', x > left - 60 && y > top - 60);
    if (!over || !corner.classList.contains('is-on') || (corner.classList.contains('is-quiet') && !flagged)) { clearDwell(); return; }
    if (dwell && Math.abs(x - dwell.x) <= DWELL_PX && Math.abs(y - dwell.y) <= DWELL_PX) return;
    clearDwell();
    dwell = { x: x, y: y, timer: setTimeout(function () { openPanel(false); }, DWELL_MS) };
  }
  // This window can never be activated by the pointer (so the browser keeps the keyboard), and Chromium eats the press
  // on such a window: only the release arrives, so no click ever fires (desktop-e2e). The keyboard still gives a click.
  function press(el, fn) {
    var released = false;
    el.onmouseup = function (ev) {
      if (ev && ev.button) return;
      released = true;
      setTimeout(function () { released = false; }, 0);
      fn();
    };
    el.onclick = function () { if (!released) fn(); };
  }
  press(panelPause, function () { api.act(site && site.paused ? 'resume' : 'pause'); });
  press(panelApp, function () { closePanel(); api.act('open'); });
  press(cornerMask, closePanel);
  press(cornerLabel, closePanel);
  window.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') { ev.preventDefault(); closePanel(); return; }
    // Tab goes round the panel's buttons: out of the last one the window would lose the keyboard (desktop-e2e).
    if (ev.key !== 'Tab' || !panelOpen) return;
    ev.preventDefault();
    var all = [panelPause, panelApp].filter(function (b) { return !b.hidden; });
    all[(all.indexOf(document.activeElement) + (ev.shiftKey ? all.length - 1 : 1)) % all.length].focus();
  });
  window.addEventListener('blur', function () { if (byKeyboard) closePanel(); });

  // No colour: the accent (var(--acc)).
  var cornerIs = null;
  function setCorner(kind, color) {
    var is = kind + color;
    if (is === cornerIs) return;
    cornerIs = is;
    if (color) corner.style.setProperty('--c', color); else corner.style.removeProperty('--c');
    cornerMask.innerHTML = M.svg(kind || 'scam');
  }

  function sweep() {
    clearTimeout(sweepTimer);
    document.body.classList.remove('sweeping');
    void document.body.offsetWidth;   // restart the animation
    document.body.classList.add('sweeping');
    sweepTimer = setTimeout(function () { document.body.classList.remove('sweeping'); }, 1700);
  }

  // Delicate scanning digs in (binary.js): as the gold line finishes, faint digits settle over each result still being
  // checked, in its mask's colour once its verdict is in. Once every result has its verdict they fade, at once, and
  // never after more than five seconds. Verdicts that are all in before the line finishes never see it at all.
  var digging = null;
  var digTimer = null;
  var DIG_COLOR = { yellow: 'yellow', orange: 'orange', red: 'red' };
  function digLinks() {
    return current.filter(function (m) { return !m.row; }).map(function (m) {
      // A verdict whose mark is left out (Marks beside links, in Settings) is not told by the digits either: they stay gold.
      var told = !m.pending && M.shows(marksLevel, m.badge);
      return { x: m.x + shiftX, y: m.y + shiftY, w: m.w, h: m.h, color: !told ? null : m.badge ? DIG_COLOR[m.badge] : 'green' };
    });
  }
  function allChecked() { return current.length && !current.some(function (m) { return m.pending && inView(m); }); }
  function startDig() {
    if (!window.SentinelBinary || digging || allChecked()) return;
    digging = window.SentinelBinary.dig(null, { links: digLinks });
    clearTimeout(digTimer);
    digTimer = setTimeout(endDig, 5000);
  }
  function endDig() {
    clearTimeout(digTimer);
    if (!digging) return;
    var d = digging;
    digging = null;
    d.finish();
  }
  // Everything checked: no result still waiting for its verdict.
  function digCheck() {
    if (digging && allChecked()) endDig();
  }

  function clearMarks() {
    nodes.forEach(function (n) { n.remove(); });
    nodes.clear();
    current = [];
    tip.classList.remove('is-on');
  }

  // Danger and warning marks carry their word beside the mask, where there is room for it: how wide each then is.
  var WORDED = { red: 78, orange: 86 };
  // On the screen's own pixels, not CSS ones: at 125 and 150 percent a whole CSS pixel falls between two of them, and
  // the mark's edges blur.
  function snap(v) { var d = window.devicePixelRatio || 1; return Math.round(v * d) / d; }
  // Where a mark goes for one result, and its size: on the title's line, 8 px after its last word (tw: how far the
  // title reaches, overlay.js titleWidth; else the link's own box). A link covering several lines (Google puts the site
  // name and address above the title, inside the same link) gets its mark level with the last line, which is the title.
  function spot(m, W, list) {
    var h = m.pending ? 8 : m.badge ? 22 : 16;
    if (m.row) {
      h = Math.max(6, Math.min(m.h - 4, h));
      // Leave room for the timestamp. The owner likes this place (2026-12-24): do not move it. The dot, tick and warning
      // share a centre. The sign alone: its word would lie over the end of the subject, and the tip says it.
      return { x: snap(Math.max(4, Math.min(W, m.x + m.w) - 67 - h / 2)), y: snap(m.y + m.h / 2 - h / 2), w: h, h: h };
    }
    // A picture card (Bing's products): in its own top corner, not between it and the next card.
    if (m.h > 90 && m.w <= 260) return { x: snap(m.x + m.w - h - 8), y: snap(m.y + 8), w: h, h: h };
    var end = m.x + (m.tw ? Math.min(m.w, m.tw) : m.w);
    var x = end + 8;
    // One line: centred on the whole line, whatever its height (the link's box is the line's box). Up to about three
    // lines: the last. A taller link is a whole card (a Bing ad with its sitelinks inside): its title is at the top.
    var y = (m.h <= 40 ? m.y + m.h / 2 : m.h <= 90 ? m.y + m.h - 13 : m.y + 15) - h / 2;
    var w = m.pending ? h : WORDED[m.badge] || h;
    // No room for the word before the page's edge or the next result in the row: the sign alone.
    if (w > h && (x + w > W - 6 || list.some(function (o) { return o !== m && o.x > end && o.x < x + w + 4 && o.y < y + h && o.y + o.h > y; }))) w = h;
    if (x + w > W - 6) x = Math.max(4, m.x - w - 6);
    return { x: snap(x), y: snap(y), w: w, h: h };
  }

  // A mark that is no longer wanted (its result scrolled away, or Marks beside links now leaves it out) eases out from
  // wherever it is: shrinking a little as it fades in Full motion, fading only in Calm, gone at once with motion Off.
  function dropMark(n) {
    if (document.documentElement.dataset.motion === 'off') { n.remove(); return; }
    var cs = n._exit;
    n._exit = null;
    n.style.opacity = cs.opacity;
    n.style.scale = cs.scale === 'none' ? '1' : cs.scale;
    n.classList.add('is-out');
    setTimeout(function () { n.remove(); }, 200);
  }

  // Individual translate is applied outside scale. A transform translation
  // would itself be scaled as a marker appears, taking it far off its row.
  function moveTo(n, x, y) {
    if (n._x === x && n._y === y) return;
    n.style.translate = x + 'px ' + y + 'px';
    n._x = x; n._y = y;
  }

  // The island counts every result this page has shown, by its hashed key, not only those on screen now. A message
  // marked ahead, still outside the list, is not counted and says nothing until it has scrolled in.
  function tally() {
    current.forEach(function (m) {
      if (!m.k || !inView(m)) return;
      // Neither clean nor flagged (see place): not a count under "No warning" either.
      if (m.partial && !m.badge) { seenLinks.delete(m.k); return; }
      if (!m.pending) seenLinks.set(m.k, m.badge || 'clear');
      else if (!seenLinks.has(m.k)) seenLinks.set(m.k, 'pending');
    });
    if (current.length) refresh();
  }

  // Every mark stands at its result's own place on the page (screen place less P, see below), so a new read that finds
  // the result where it was moves nothing. A correction of a pixel or two is left alone, a small one glides, and a
  // result that is really somewhere else has its mark put there at once: never a slide across the rows between.
  function place(list, instant) {
    current = list;
    tip.classList.remove('is-on');
    setTimeout(digCheck, 0);
    var seen = {};
    var popped = 0;
    var W = window.innerWidth;
    var glide = [];
    // Snapshot all departures together. Interleaving a style read with each
    // removal forces layout for every row on a fast scroll.
    list.forEach(function (m, i) {
      // A message whose sender's address was not seen (engine.js partial): a warning, or no mark at all, never the tick.
      if (m.partial && !m.badge) { m._cx = null; return; }
      if (!M.shows(marksLevel, m.pending ? null : m.badge)) { m._cx = null; return; }
      seen[m.k || ('#' + i)] = true;
    });
    if (document.documentElement.dataset.motion !== 'off') nodes.forEach(function (n, key) {
      if (seen[key]) return;
      var cs = getComputedStyle(n);
      n._exit = { opacity: cs.opacity, scale: cs.scale };
    });
    list.forEach(function (m, i) {
      // Marks beside links (Settings): every result is still checked and counted above; only its mark is left out.
      var key = m.k || ('#' + i);
      if (!seen[key]) return;
      var state = m.pending ? 'pending' : (m.badge ? m.badge + ':' + m.kind : 'clear');
      var to = spot(m, W, list);
      m._cx = to.x + to.w / 2; m._cy = to.y + to.h / 2; m._hw = to.w / 2;
      var n = nodes.get(key);
      if (!n) {
        // A newcomer appears where it belongs, never flying in from the corner.
        n = document.createElement('div'); n.className = 'mark is-still';
        moveTo(n, to.x, to.y);
        marksEl.appendChild(n); nodes.set(key, n);
      } else {
        var off = Math.max(Math.abs(n._x - to.x), Math.abs(n._y - to.y));
        if (instant || off > 12) { n.classList.add('is-still'); moveTo(n, to.x, to.y); }
        else if (off > 2 || (off && n.dataset.state !== state)) glide.push([n, to.x, to.y]);
      }
      if (m.row) n.style.setProperty('--row-size', to.h + 'px');
      if (n.dataset.state === state) { n.classList.toggle('has-word', to.w > to.h); return; }
      n.dataset.state = state;
      n.className = 'mark is-still' + (m.row ? ' is-mail' : '') + (m.pending ? ' is-pending' : m.badge ? ' is-' + m.badge : ' is-clear') + (to.w > to.h ? ' has-word' : '');
      if (m.pending) { n.innerHTML = ''; n.removeAttribute('role'); n.removeAttribute('aria-label'); return; }
      n.style.setProperty('--c', m.badge ? M.COLORS[m.badge] : M.COLORS.clear);
      n.innerHTML = m.badge ? M.tile(m.kind, m.badge) : M.tick();
      n.dataset.word = m.badge ? M.SEVERITY[m.badge] || '' : '';
      n.setAttribute('role', 'img');
      n.setAttribute('aria-label', 'Sentinel: ' + (m.badge ? (M.SEVERITY[m.badge] || 'Caution') + ', ' + m.label : m.reason ? m.label.toLowerCase() : m.row ? 'no warning signs in this preview' : 'nothing found'));
      if (shown.has(key)) { n.classList.add('is-on'); return; }
      if (shown.size > 2000) shown.clear();
      shown.add(key);
      // A batch arriving together ripples in; a single newcomer during a scroll appears at once.
      if (rolling()) { n.classList.add('is-on'); return; }
      n.style.setProperty('--d', Math.min(popped++, 9) * 32 + 'ms');
      n.classList.add('is-in');
    });
    nodes.forEach(function (n, key) { if (!seen[key]) { dropMark(n); nodes.delete(key); } });
    tally();   // once the marks have their places: the island looks whether it would cover one
    // Arrival keyframes need no forced layout. Only a correction glide needs
    // an initial rendered position, once per batch.
    if (!glide.length) return;
    void marksEl.offsetWidth;
    glide.forEach(function (g) { g[0].classList.remove('is-still'); moveTo(g[0], g[1], g[2]); });
  }

  // Where the tip goes for the mark at (cx, cy): below it, else above, else to its left, the first that covers no
  // other mark (below, it hid the next row's verdict in an inbox); below when none is clear. others: [x, y] centres.
  function tipSpot(cx, cy, tw, th, W, H, others) {
    function clear(l, t) {
      if (l < 4 || t < 4 || l + tw > W - 4 || t + th > H - 4) return false;
      return !others.some(function (o) { return o[0] > l - 14 && o[0] < l + tw + 14 && o[1] > t - 14 && o[1] < t + th + 14; });
    }
    var x = Math.min(W - tw - 12, Math.max(8, cx - tw / 2));
    var spots = [[x, cy + 20], [x, cy - 20 - th], [cx - 24 - tw, cy - th / 2]];
    for (var i = 0; i < spots.length; i++) if (clear(spots[i][0], spots[i][1])) return { left: Math.round(spots[i][0]), top: Math.round(spots[i][1]) };
    return { left: Math.round(x), top: Math.round(cy + 20 + th > H - 4 ? cy - 20 - th : cy + 20) };
  }

  // A mark explains itself when the pointer is over it. Clicks still go to the browser.
  // The reader says where the pointer is (overlay:pointer); the window gets moves of its own only while it takes the
  // pointer (the open panel). Both count: the reader looks once more when the mouse stops, so the last word is right.
  window.addEventListener('mousemove', moved);
  function moved(ev) {
    // The island sits over the page's own corner (a chat button, "back to top", "Share feedback"): it steps aside
    // while the pointer is near, so whatever is under it can be seen and clicked, and opens only for a resting pointer.
    pointer(ev);
    var pr = pay.getBoundingClientRect();
    pay.classList.toggle('is-shy', ev.clientX > pr.left - 40 && ev.clientY < pr.bottom + 40);
    var hit = null;
    for (var i = 0; i < current.length; i++) {
      var m = current[i];
      if (m.pending || m._cx == null) continue;
      if (shows(m._cy + shiftY) && Math.abs(ev.clientX - (m._cx + shiftX)) <= Math.max(15, m._hw + 4) && Math.abs(ev.clientY - (m._cy + shiftY)) <= 15) { hit = m; break; }
    }
    if (!hit) { tip.classList.remove('is-on'); return; }
    var color = hit.badge ? M.COLORS[hit.badge] : M.COLORS.clear;
    tip.style.setProperty('--c', color);
    // The severity in words first, so the tip never relies on its colour either. No badge but a reason: a note, which
    // says what stood out and never "nothing found".
    tip.querySelector('b').textContent = hit.badge ? (M.SEVERITY[hit.badge] || 'Caution') + ': ' + hit.label : hit.reason ? hit.label : 'Nothing found';
    tip.querySelector('span').textContent = hit.badge || hit.reason ? (hit.reason || 'Open it with care.') : hit.row
      ? 'Sentinel read the sender’s name, the subject and the first line. The sender’s address, links and attachments were not checked.'
      : 'Sentinel checked this address and found no warning signs. It did not open the page.';
    // What to do, after what is wrong. A caution without a reason of its own already says "Open it with care."
    var todo = tip.querySelector('em');
    todo.textContent = !hit.badge || !hit.reason || hit.reason === 'Open it with care.' ? '' : hit.badge === 'yellow' ? 'Open it with care.' : hit.row ? 'Do not reply or open its links.' : 'Do not open it.';
    todo.hidden = !todo.textContent;
    var others = [];
    current.forEach(function (o) { if (o !== hit && o._cx != null) others.push([o._cx + shiftX, o._cy + shiftY]); });
    var at = tipSpot(hit._cx + shiftX, hit._cy + shiftY, tip.offsetWidth, tip.offsetHeight, window.innerWidth, window.innerHeight, others);
    tip.style.left = at.left + 'px';
    tip.style.top = at.top + 'px';
    tip.classList.add('is-on');
    if (tracing) console.log('T ' + tip.querySelector('b').textContent + ' | ' + tip.querySelector('span').textContent);
  }
  // Given back to the browser off the panel, the window hears that the pointer left it: the panel then closes in its own time.
  window.addEventListener('mouseleave', function () { if (interactive) pointerLeft(); });
  function pointerLeft() {
    tip.classList.remove('is-on'); corner.classList.remove('is-shy'); pay.classList.remove('is-shy');
    clearDwell();
    if (panelOpen && !byKeyboard) { interact(false); closePanel(); }
  }

  var api = window.sentinelOverlay;
  var restTimer = null;
  function wake() {
    clearTimeout(restTimer);
    corner.classList.remove('is-rested');
    if (!panelOpen) fit();
    restTimer = setTimeout(function () { corner.classList.add('is-rested'); if (!panelOpen) fit(); }, 4200);
  }
  api.on('overlay:watching', function (s) {
    model.browser(s.browser);
    follows = s.browser || ''; notchHere();
    corner.classList.add('is-on');
    wake();
    corner.classList.toggle('is-quiet', Boolean(s.fullscreen));
    if (s.fullscreen && !flagged) closePanel();
    if (s.private) say('<b>Private window.</b> Protected, and nothing is kept.');
    else if (s.appeared) say('<b>Sentinel is scanning</b> this browser.');
    else if (shownWords === null) hush();
  });
  // A new page (or none): everything known about the last one is gone.
  api.on('overlay:page', function (p) {
    site = p ? newSite(p) : null;
    notchHere();
    seenLinks.clear();
    toldFlagged = 0;
    lockedNote = false;
    closePanel();
    refresh();
  });
  // The person paused this site or asked for it to be checked again, or the parent lock refused.
  api.on('overlay:paused', function (p) {
    lockedNote = Boolean(p && p.locked);
    if (site && p && !p.locked) { site.paused = Boolean(p.paused); site.checking = !p.paused; site.label = ''; site.badge = null; site.why = ''; site.unchecked = false; site.spent = ''; }
    refresh();
  });
  api.on('overlay:open', function () { openPanel(true); });
  // The look changed in the app: drawn at once, and the marks on screen are cast again in the new metal.
  api.on('overlay:look', function (l) {
    look = L.paint(document.documentElement, L.dark(l));
    M.setMetal(L.metal(look.accent));
    nodes.forEach(function (n) { var st = (n.dataset.state || '').split(':'); if (st.length === 2) n.innerHTML = M.tile(st[1], st[0]); });
    refresh();
  });
  api.on('overlay:close', closePanel);
  api.on('overlay:sweep', function (p) {
    sweep(); wake();
    // The gold line takes 1 s to cross: the digging starts as it finishes.
    if (p && p.binary) setTimeout(startDig, 850);
  });
  api.on('overlay:verdict', function (v) {
    flagged = Boolean(v && (v.badge === 'red' || v.badge === 'orange' || v.badge === 'yellow'));
    corner.classList.toggle('is-flagged', flagged);
    corner.classList.toggle('is-danger', flagged && v.badge === 'red');
    // What the scanner said about the page in front. No label means there is no verdict (a new page has begun).
    if (site && v && (v.label || v.unchecked)) {
      site.checking = false;
      site.unchecked = Boolean(v.unchecked);
      site.spent = String(v.spent || '');
      site.label = String(v.label || '');
      site.badge = flagged ? v.badge : null;
      site.why = String(v.why || '');
    }
    if (flagged) {
      var color = tone(v.badge);
      setCorner(v.kind, color);
      say('<b>' + esc(v.label) + '.</b> ' + (v.badge === 'yellow' ? 'Take care on this page.' : 'Do not enter anything here.'), color, v.badge !== 'yellow');
      if (panelOpen) refresh();
    } else {
      // A warning about the last page must not hang over this one.
      if (sticky) hush(); else refresh();
    }
  });
  // The page's position, P: one running count the reader keeps while the browser is in front (watch.js Glide), said with
  // everything it sends. A mark's place on the page is where it was read less P at that read, and the whole layer is
  // drawn at P (shiftY). So nothing is ever counted from a new start, and no message can be counted twice.
  var epoch = 0;
  var base = 0;            // P at the last read: only the traces count from it
  var shiftX = 0;
  var shiftY = 0;
  function setShift(dx, dy) {
    if (dx === shiftX && dy === shiftY) return;
    tip.classList.remove('is-on');
    shiftX = dx; shiftY = dy;
    marksEl.style.transform = 'translate3d(' + dx + 'px,' + dy + 'px,0)';
  }

  /*
   * Moving with the page. Where it is comes from the page's own pixels (overlay:px), a frame or two after the screen shows
   * them; the wheel (overlay:wheel) says a moment before that a scroll begins, and the browser's scroll curve is known. The
   * two are put together in scroll-model.js, which says where to draw the marks for the frame about to be shown.
   *   reports      (overlay:shift) where the browser says its links went: only every 150-300 ms while it scrolls, in steps
   *                of hundreds of pixels (scripts/live-e2e.ps1, frames.txt). They settle a page at rest, nothing else.
   *   a full read  (overlay:marks) every mark exactly on its result; made at rest, it also says where the page is.
   * The marks step aside only when the page moved and nobody knows how far: pixels nothing explains (p.lone), or
   * a browser's report the pixels never saw. They are back, in place, with the first word that can be trusted. The
   * reader always sends one once the page rests (watch.js Shifted 'settle'), so they are never left hidden.
   */
  var MOVING_PX = 24;      // unpredicted movement further than this: the marks step aside
  var PX_TRUST_MS = 1500;  // this long after the pixels followed a scroll, a browser's report is only catching up with them
  var VETO_MS = 110;       // the page should have shown a turned wheel this long ago, and did not: it is not scrolling
  var UNSEEN_MS = 450;     // the same where the pixels have not been heard yet, and only the browser's reports can tell
  var model = window.SentinelScroll({ jumps: document.documentElement.dataset.windowsMotion === 'off' });
  var moving = false;
  function setMoving(on) {
    if (on === moving) return;
    moving = on;
    marksEl.classList.toggle('is-moving', on);
    if (tracing) console.log('H ' + Date.now() + (on ? ' 1' : ' 0'));
    if (on) tip.classList.remove('is-on');
  }
  // An inbox that Firefox scrolls fast has no marks for as long. Its pages come 32 ms apart on a runner, and in one run of
  // three or four the marks lay a picture behind: at 1.5 px a ms half a row, and 12 of 14 such pictures of run 52034895320
  // had a scam mark beside an honest row. Edge does not do that. One place to change it: Infinity never hides them.
  var FAST = 1.5, fast = false;
  function gecko() { return follows === 'firefox' || follows === 'librewolf'; }
  function setFast(v) {
    var on = v > (fast ? FAST * 0.7 : FAST) && gecko() && current.some(function (m) { return m.row; });
    if (on === fast) return;
    fast = on;
    marksEl.classList.toggle('is-fast', on);
    if (on) tip.classList.remove('is-on');
  }
  // The page stands at y: marks that stepped aside are put there out of sight, then shown.
  function settle(y) {
    if (moving) { model.jump(y); setShift(shiftX, y); setMoving(false); } else model.rest(y);
    turned = null; held = [];
  }
  function rolling() { return moving || !model.still(performance.now()); }
  // Overlay pixels one wheel notch moves this page in this browser (learned in learn). Firefox goes by the page's own text:
  // 102 px on one, 114 on the next. By site only in memory: what is kept names the browser and no page.
  var perNotch = 100, follows = '', stepOf = '', steps = {}, odd = 0, as5 = false;
  function notchHere() {
    var key = follows + '|' + (site ? site.host + '|' + site.search : ''), saved = 0;
    if (key === stepOf) return;
    stepOf = key; turned = null; odd = 0;
    try { saved = Number(localStorage.getItem('sentinel.perNotch.' + follows)); } catch (e) { /* not stored */ }
    perNotch = steps[key] || (saved >= 30 && saved <= 400 ? saved : 100);
  }
  var frameAt = 0;
  var raf = 0;
  var pxAt = -1e9;         // when the pixels last moved; -1e9: never on this page
  var pxHeard = false;     // the pixels have been heard since the overlay opened, so their silence means something
  var turned = null;       // this scroll by wheel: { notches, mixed, confirmed }
  var held = [];           // notches turned while nobody could say whether the page can scroll: used once it does
  // The page did not move for the wheel last time in this direction (its end, or the pointer over something that
  // does not scroll): until something says otherwise, notches that way are not predicted at all.
  var stuckDir = 0;
  var ends = '';           // from the last read: can the page scroll up, and down ('1'/'0' each; '' unknown)
  // The lowest and highest P the page (or message list) can be at, when the browser said how far it can go. Nothing drawn
  // passes them; a page that does (more results came in) has them forgotten until the next read.
  var limits = null;
  function within(y) { return limits ? Math.min(limits.high, Math.max(limits.low, y)) : y; }
  function heard(y) { if (limits && Math.abs(within(y) - y) > 2) limits = null; }
  // Can the page scroll this way (dir -1: down)? '1', '0', or '' when nobody said.
  function roomFor(dir) {
    if (limits) return (dir < 0 ? model.goal() - limits.low : limits.high - model.goal()) > 2 ? '1' : '0';
    var said = ends.charAt(dir < 0 ? 1 : 0);
    return said === '0' && Math.abs(model.goal() - base) > 2 ? '' : said;
  }
  // The reader's times are Windows' performance counter; this page's clock runs beside it. The quickest message shows by
  // how much they differ.
  var skew = Infinity;
  function here(t) {
    var now = performance.now();
    if (typeof t !== 'number') return now;
    skew = Math.min(skew, now - t);
    return t + skew;
  }
  function kick() { if (!raf) { frameAt = performance.now() - 8; raf = requestAnimationFrame(frame); } }
  function onPixels(p) {
    var now = performance.now(), t = here(p.t);
    // Pixels that moved with nothing behind them yet (a page repainting in place looks like a scroll; so does the
    // keyboard), or further than they can say: the marks step aside, and come back on the browser's word or the
    // reader's settle.
    if (p.lone) { setMoving(true); if (tracing) console.log('P ' + now.toFixed(1) + ' ' + p.dy + ' lone'); return; }
    pxHeard = true;
    heard(p.p);
    if (p.dy) {
      pxAt = now; stuckDir = 0;
      held.splice(0).forEach(function (w) { turn(w.t, w.notches); });
    }
    if (moving) settle(p.p); else model.sample(t, p.p);
    if (tracing && p.dy) console.log('P ' + now.toFixed(1) + ' ' + p.dy + ' ' + (p.p - base).toFixed(1));
    kick();
  }
  function turn(t, notches) {
    if (!turned) turned = { notches: 0, mixed: false, confirmed: false };
    if (turned.notches * notches < 0) turned.mixed = true;
    turned.notches += notches;
    model.wheel(t, notches * perNotch, within);
  }
  function onWheel(p) {
    var now = performance.now(), t = here(p.t);
    var notches = p.delta / 120;
    if (!Number.isFinite(notches) || !notches) return;
    var dir = Math.sign(notches);
    if (tracing) console.log('W ' + now.toFixed(1) + ' ' + p.delta + ' ' + perNotch.toFixed(0));
    if (dir !== stuckDir) stuckDir = 0;
    var s = model.scroll(), room = roomFor(dir);
    if (stuckDir || (room === '0' && !(s && s.px * dir < 0))) return;
    // Nobody can say whether the page scrolls: the first movement tells, and then these notches count from their own time.
    if (!room && !(s && s.moved) && now - pxAt > PX_TRUST_MS) { held = held.filter(function (w) { return t - w.t < 400; }); held.push({ t: t, notches: notches }); return; }
    turn(t, notches);
    kick();
  }
  function onGrab(p) {
    var t = here(p.t);
    model.grab(t, p.x, p.y);
    if (p.up) model.release(t);
    kick();
  }
  function follow(p) {
    var now = performance.now(), t = here(p.t), s = model.scroll();
    heard(p.p);
    // settle: a read made after the pixels moved found every link where it was, so they saw a repaint, not a scroll. That
    // outranks the pixels, however recent (run 44409921454: one 45 ms after them left the marks a row low). sure: the
    // browser and the pixels say the same. Neither knows of a wheel turned since.
    if (p.settle || (p.sure && moving)) { if (!s || t > s.t) settle(p.p); }
    else if (s) { if (turned && Math.abs(p.p - (model.goal() - s.by)) > 2) { turned.confirmed = true; turned.at = p.p; } }
    else if (now - pxAt < PX_TRUST_MS) {
      // The pixels are ahead of this word: it only confirms them, later.
    } else if (!as5 && held.some(function (w) { return w.notches * (p.p - model.goal()) > 0; })) {
      // Notches held back because nobody could say whether the page scrolls (Firefox says it of no page): the browser's first
      // word of it comes before the first picture that shows it.
      held.splice(0).forEach(function (w) { if (w.notches * (p.p - model.goal()) > 0) turn(w.t, w.notches); });
      if (turned) { turned.confirmed = true; turned.at = p.p; }
    } else {
      if (Math.abs(p.dx - shiftX) + Math.abs(p.p - shiftY) > MOVING_PX) setMoving(true);
      setShift(p.dx, shiftY);
      if (Math.abs(p.p - model.goal()) > 2) stuckDir = 0;
      model.rest(p.p);
    }
    if (tracing) console.log('R ' + now.toFixed(1) + ' ' + p.t + ' ' + (p.p - base).toFixed(1));
    kick();
  }
  // A scroll by wheel is over: how far did a notch really move this page? s: the model's account of it.
  function learn(s) {
    var w = turned, each = w && Math.abs(s.by / w.notches);
    turned = null;
    // Never seen by the pixels: the browser's last word is all there is.
    if (w && !s.moved && w.confirmed) model.rest(w.at);
    if (!w || w.mixed || s.cut || !s.moved || Math.abs(w.notches) < 1 || s.by * w.notches < 0 || !(each >= 30 && each <= 400)) return;
    // Far from what is known: another wheel setting, or a scroll whose first notches nobody counted (three taken for one made
    // 139 px of 114, and the marks ran a row and more ahead in runs 52022415283, 52025208619 and 52026807994). Two scrolls that
    // agree say which, and count whole; so does a page's first.
    var far = !as5 && Math.abs(each / perNotch - 1) > 0.2;
    if (far && !(odd && Math.abs(each / odd - 1) <= 0.1)) { odd = each; return; }
    // What an inbox outside Firefox takes in unchecked is kept for the browser's other pages only once two scrolls agree: a wrong
    // one had the next results page start wrong for two scrolls.
    var agreed = !as5 || Boolean(odd) && Math.abs(each / odd - 1) <= 0.1;
    odd = as5 ? each : 0;
    if (far || !as5 && !steps[stepOf]) perNotch = each; else perNotch = perNotch * 0.5 + each * 0.5;
    if (Object.keys(steps).length > 200) steps = {};
    if (!as5) steps[stepOf] = perNotch;
    if (agreed) try { localStorage.setItem('sentinel.perNotch.' + follows, String(Math.round(as5 ? each : perNotch))); } catch (e) { /* not stored */ }
  }
  function frame(ts) {
    var now = performance.now(), s = model.scroll();
    if (s && !s.moved && turned && !turned.confirmed && (pxHeard || roomFor(Math.sign(s.px)) !== '1') && now - s.t > (pxHeard ? model.state().delay + VETO_MS : UNSEEN_MS)) {
      // The page did not move at all (the wheel was over something else): let go at once. Where the pixels have not been
      // heard and the page said it has room, silence only means the browser is slow to say where its links went (seen for
      // almost 3 s on a runner), and the wheel is trusted.
      stuckDir = Math.sign(s.px); turned = null; model.veto();
    }
    var y = within(model.at(ts));
    if (s && !model.scroll()) learn(s);
    // Whole screen pixels, as the page itself is drawn.
    var still = model.still(ts);
    setFast(still ? 0 : model.pace(ts));
    setShift(shiftX, still ? y : snap(y));
    if (tracing) console.log('F ' + ts.toFixed(1) + ' ' + (shiftY - base).toFixed(1) + ' ' + (model.scroll() ? 'wheel' : (model.goal() - base).toFixed(1)));
    raf = 0;
    // At rest, that line is the last: the end-to-end run (scripts/marks-at-rest.js) checks it against the browser's word.
    if (still) { tally(); traceFlagged(); } else raf = requestAnimationFrame(frame);
  }
  // Where the first flagged mark is on the screen, once placed and again whenever the marks come to rest, so the
  // end-to-end run rests the pointer where it is now, not where a read in the middle of a scroll put it.
  function traceFlagged() {
    if (!tracing) return;
    var fl = current.filter(function (m) { return m.badge && m._cx != null && shows(m._cy + shiftY); })[0];
    if (fl) console.log('K ' + Math.round(window.screenX + fl._cx + shiftX) + ' ' + Math.round(window.screenY + fl._cy + shiftY) + ' ' + fl.reason);
  }
  // Marks on a page that had none: they start where the page is, with nothing left of another page's movement.
  function startAt(y) { if (raf) cancelAnimationFrame(raf); raf = 0; setFast(0); pxAt = -1e9; stuckDir = 0; turned = null; held = []; model.jump(y); setShift(0, y); }
  // Where results and messages show: from under the page's bar to its foot. It stays where the screen is while the marks
  // move with the page, so a mark slides under the bar as its result does. The digits are cut by the same edge.
  var clip = null;
  function setClip(c) {
    if (c ? clip && c.top === clip.top && c.bottom === clip.bottom : !clip) return;
    clip = c || null;
    // One pixel under the bar's edge: a mark's round top once showed on the last row of the bar for 32 ms (run 52019548485).
    document.documentElement.style.setProperty('--clip', c ? 'inset(' + (snap(c.top) > 0 ? snap(c.top) + 1 : 0) + 'px 0 ' + Math.max(0, snap(window.innerHeight - c.bottom)) + 'px 0)' : 'none');
  }
  function shows(y) { return !clip || (y >= clip.top && y <= clip.bottom); }
  // A message counts once its row shows, and so does a result that was read before it was in view.
  function inView(m) { return !(m.row || m.ahead) || shows(m.y + m.h / 2 + shiftY); }
  // Marks beside links changed in Settings: the marks on screen now follow it at once, without waiting for a read.
  api.on('overlay:level', function (p) { marksLevel = (p && p.marks) || 'all'; place(current, true); });
  api.on('overlay:marks', function (p) {
    if (p && p.level) marksLevel = p.level;
    setClip(p && p.clip);
    ends = (p && p.ends) || '';
    var list = (p && p.marks) || [];
    var fresh = !p || p.epoch !== epoch;
    var known = p && typeof p.p === 'number';
    // An inbox outside Firefox is followed as in 1.23.5: drawn for 25 ms on, every scroll taken into the notch by half.
    if (list.length) { as5 = !gecko() && Boolean(list[0].row); model.lead(as5 ? 25 : 0); }
    if (fresh) {
      epoch = p ? p.epoch : 0;
      base = known ? p.p : shiftY;
      if (!current.length || !list.length) startAt(base);
      setShift(0, shiftY);
      limits = known && p.room ? { low: base - p.room.down, high: base + p.room.up } : null;
    }
    // None, and not from a read (a read says where the page is): another page is in front, or this one went behind another tab.
    // They do not fade out over it. A read that finds none keeps the fade: the page may only be drawing itself again.
    if (!list.length && !known) clearMarks();
    list.forEach(function (m) { m.y -= base; });   // from the screen to the page
    place(list, moving);
    // Read while the page moved, the marks have their places and the movement goes on; read at rest, it also says where
    // the page is.
    // (Not when the wheel has turned since: the read does not know of that.)
    var s = model.scroll();
    if (fresh && (p && p.rest || !known) && !(s && performance.now() - s.t < 250)) { settle(known ? base : shiftY); kick(); }
    if (tracing) console.log('M ' + performance.now().toFixed(1) + ' marks ' + list.length + (fresh ? ' fresh' : '') + ' ends ' + (ends || '-'));
    // Where the first flagged mark is on the screen, so the end-to-end run can rest the pointer on it.
    traceFlagged();
  });
  api.on('overlay:shift', function (p) {
    // Always eased, even when Windows' animation effects are off (common on gaming PCs): following the page is
    // keeping marks on their results, not a decorative animation, and jumping is what looks broken.
    if (current.length && p && typeof p.p === 'number') follow(p);
  });
  api.on('overlay:grab', function (p) { if (current.length && p) onGrab(p); });
  api.on('overlay:pointer', function (p) {
    if (p) moved({ clientX: p.x, clientY: p.y }); else pointerLeft();
  });
  api.on('overlay:wheel', function (p) { if (current.length && p) onWheel(p); });
  api.on('overlay:px', function (p) {
    if (p && clip && typeof p.top === 'number') setClip({ top: p.top, bottom: clip.bottom });   // the bar came, went or grew; told alone too
    if (current.length && p && typeof p.p === 'number') onPixels(p);
  });
  // Before you pay: the words come from the scanner (plain text), or null when the page in front is not such a checkout.
  api.on('overlay:pay', function (p) {
    document.getElementById('payText').textContent = p && p.text ? String(p.text) : '';
    pay.classList.toggle('is-on', Boolean(p && p.text));
  });
  api.on('overlay:clear', function () { pay.classList.remove('is-on'); endDig(); startAt(0); setMoving(false); clearMarks(); closePanel(); corner.classList.remove('is-on'); site = null; seenLinks.clear(); toldFlagged = 0; flagged = false; corner.classList.remove('is-flagged', 'is-danger'); hush(); });
})();
