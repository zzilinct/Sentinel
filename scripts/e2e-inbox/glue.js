'use strict';
// Shared by the two scroll-glue pages (search/index.html and mail/glue.html), served only on the test desktop.
// The picture of the screen must say by itself where the page is, so beside every row stands a block of three coloured
// cells that spell the row's number (scripts/glue-check.js reads it), centred on the line its mark belongs to.
var GLUE_COLORS = ['#ff0000', '#00ff00', '#0000ff', '#00ffff', '#ff00ff', '#ffff00'];
function gluePaint(el, id) {
  var c = [Math.floor(id / 36) % 6, Math.floor(id / 6) % 6, id % 6].map(function (n) { return GLUE_COLORS[n]; });
  el.style.background = 'linear-gradient(90deg,' + c[0] + ' 8px,' + c[1] + ' 8px 16px,' + c[2] + ' 16px)';
}
function glueBlock(id) {
  var el = document.createElement('i');
  el.className = 'glue-block';
  el.setAttribute('aria-hidden', 'true');
  gluePaint(el, id);
  return el;
}
// Which of `size` messages row n of the inbox shows. All of them come round again every `size` rows, but never twice in one order:
// a list that repeats looks the same a whole round further on, so a page counted 480 px off had its marks beside scams, and
// passed. Nor in a rhythm: every second row a scam hides 80 px. Read by scripts/glue-check.js too.
function glueMessage(n, size) {
  var round = Math.floor(n / size), seed = round * 7919 + size, keys = [];
  for (var i = 0; i < size; i++) { seed = (seed * 48271 + 11) % 2147483647; keys.push([i + seed / 2147483647 * 12, i]); }
  return keys.sort(function (a, b) { return a[0] - b[0]; })[n % size][1];
}
// A page that is busy for half a second while it scrolls: 300 ms into every scroll, and every 900 ms of a longer one. The browser
// draws the scroll on without it, but what it says of the page's rows can be from before.
function glueJam(target) {
  var last = 0, due = 0;
  target.addEventListener('scroll', function () {
    var now = performance.now();
    if (now - last > 600) due = now + 300;
    last = now;
    if (now < due) return;
    while (performance.now() - now < 500);
    last = performance.now(); due = now + 900;
  }, { passive: true });
}
// The next page in the same tab, as after a search or a link (live-glue.ps1 -Mode open): N with addresses not seen before, B with
// the same ones again.
addEventListener('keydown', function (ev) {
  if (ev.key !== 'n' && ev.key !== 'b') return;
  var q = new URLSearchParams(location.search), what = ev.key === 'n' ? 'fresh' : 'again';
  q.set(what, String(Number(q.get(what) || 0) + 1));
  location.search = q.toString();
});
// A page in a new tab (live-glue.ps1 -Mode tab) says when it was first drawn, and has a title of its own as real pages do.
(function () {
  var q = new URLSearchParams(location.search);
  if (!q.has('tab')) return;
  addEventListener('DOMContentLoaded', function () {
    document.title = 'library page ' + q.get('fresh');
    requestAnimationFrame(function () { requestAnimationFrame(function () { new Image().src = '/drawn?fresh=' + q.get('fresh') + '&at=' + Date.now() + '&seen=' + document.visibilityState + '&focus=' + document.hasFocus(); }); });
  });
})();
// How many frames the page itself drew during each scroll, told to the test's own web server (its log), so the cost of
// recording the screen can be seen: the same burst is made once with the recorder off.
function glueWatch(target) {
  var from = 0, last = 0, frames = 0;
  function tick(now) {
    if (now - last > 300) { new Image().src = 'http://www.google.test/fps?frames=' + frames + '&ms=' + Math.round(last - from); from = 0; return; }
    frames++;
    requestAnimationFrame(tick);
  }
  target.addEventListener('scroll', function () {
    last = performance.now();
    if (!from) { from = last; frames = 0; requestAnimationFrame(tick); }
  }, { passive: true });
}
