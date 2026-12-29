'use strict';
/**
 * Can a small word model find scam mails the rules miss? node scripts/mail-model/model.js mails.jsonl
 *
 * FIXED BEFORE ANY NUMBER WAS SEEN
 *  - Threshold: the lowest at which at most 1 in 100 honest mails is marked in EACH of the three honest validation
 *    sources (SpamAssassin's hard ones, Enron owners not trained on, templates not trained on). No test set takes part.
 *  - Six variants (words, words + facts, facts; with and without the spam trap as scams). The one judged is the one
 *    with the best mean catch on validation scams of Nazario 2021 and the unseen templates, row and opened together.
 *  - It helps if, on the 160 + 160 used mails, it alone marks at most 1 honest mail in 100 in both views, and rules +
 *    model catch at least 10 in 100 more scams than the rules in the row; and it marks at most 1 in 100 of the honest
 *    English mails of PhishPLENS (or one mail, there being fewer than 100).
 * Prints counts only.
 */
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
process.env.NODE_ENV = 'test';
process.env.DB_PATH = path.join(os.tmpdir(), `mail-model-${process.pid}.db`);
process.env.FEED_REFRESH_HOURS = '0';
require('../../server/seed').run({ quiet: true });
const engine = require('../../server/lib/scan/engine');

const SIZE = 1 << 16;
const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h ^ (h >>> 16)) & (SIZE - 1); };
// Words that name a collection, not a kind of mail.
const MARKS = /\b(?:bruce|guenter|untroubled|dyndns|enron|ect|hou|taint|spamassassin|ilug|exmh|razor|fork|zzzz|jm|jose|monkey|nazario|phishing|pot|redacted|anonymi[sz]ed|removed)\b/g;
const clean = (s) => s.toLowerCase().replace(/https?:\/\/\S+|www\.\S+/g, ' xurl ').replace(/\S+@\S+/g, ' xaddr ').replace(MARKS, ' ').replace(/\d+/g, '0');
const words = (s) => clean(s).match(/[\p{L}]+|0|[$€£!?%]/gu) || [];
const FREE = /@(?:gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|aol|icloud|me|gmx|proton|protonmail|mail|zoho|yandex)\.[a-z.]+$/;
const base = (h) => h.toLowerCase().split('.').slice(/\.(?:co|com|org|ac|gov|net)\.[a-z]{2}$/.test(h) ? -3 : -2).join('.');

function parts(m) {
  const at = /<([^>]*)>\s*$/.exec(m.from), address = (at ? at[1] : m.from.includes('@') ? m.from : '').trim().toLowerCase();
  return { address, name: (at ? m.from.slice(0, at.index) : m.from.includes('@') ? '' : m.from).replace(/["']/g, '').trim(), domain: address.split('@')[1] || '' };
}
function textFeatures(m, row) {
  const f = new Set(), { name, domain } = parts(m);
  const put = (p, s) => { const w = words(s); for (let i = 0; i < w.length; i++) { f.add(hash(p + w[i])); if (i) f.add(hash(p + w[i - 1] + ' ' + w[i])); } };
  const chars = (p, s) => { const t = ` ${clean(s)} `; for (let i = 0; i + 4 <= t.length; i++) f.add(hash(p + t.slice(i, i + 4))); };
  put('s:', m.subject); put('b:', row ? m.preview : m.body); put('n:', name);
  chars('S:', m.subject); chars('N:', name);
  if (domain) f.add(hash('tld:' + domain.split('.').pop()));
  return Uint32Array.from(f);
}
function factFeatures(m, row, verdict) {
  const f = new Set(), { name, address, domain } = parts(m), put = (s) => f.add(hash('f:' + s));
  for (const c of verdict.checklist.items) if (c.status === 'fail' || c.status === 'warn') put(c.id + c.status);
  if (!address) put('no address');
  if (FREE.test(address)) put(name.split(/\s+/).length > 2 ? 'free mailbox, long name' : 'free mailbox');
  if (name && domain) put(clean(name).match(/\p{L}{3,}/gu)?.some((w) => domain.includes(w)) ? 'name in domain' : 'name not in domain');
  if ((domain.match(/-/g) || []).length) put('dash in domain');
  if (/\d/.test(domain)) put('digit in domain');
  for (const a of m.attachments) put('file ' + (/\.([a-z0-9]{1,5})$/i.exec(a) || ['', 'none'])[1].toLowerCase());
  if (!row) {
    const hosts = m.links.map((l) => { try { return new URL(l.href).hostname; } catch { return ''; } }).filter(Boolean);
    put('links ' + Math.min(hosts.length, 4));
    if (hosts.length && domain) put(hosts.every((h) => base(h) === base(domain)) ? 'links all own' : hosts.some((h) => base(h) === base(domain)) ? 'links some own' : 'links none own');
  }
  return Uint32Array.from(f);
}

/** Logistic regression, AdaGrad, every (source, label) weighing the same within its class. */
function train(rows) {
  const w = new Float32Array(SIZE + 1), g = new Float32Array(SIZE + 1).fill(1e-6), n = {}, groups = [new Set(), new Set()];
  for (const r of rows) { n[r.src + r.label] = (n[r.src + r.label] || 0) + 1; groups[r.label].add(r.src); }
  let seed = 7; const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32;
  const order = rows.map((_, i) => i);
  for (let e = 0; e < 8; e++) {
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    for (const i of order) {
      const r = rows[i], x = 1 / Math.sqrt(r.f.length + 1);
      let z = w[SIZE]; for (const k of r.f) z += w[k] * x;
      const d = (1 / (1 + Math.exp(-z)) - r.label) * rows.length / (2 * groups[r.label].size * n[r.src + r.label]);
      for (const k of r.f) { const q = d * x + 1e-5 * w[k]; g[k] += q * q; w[k] -= 0.3 * q / Math.sqrt(g[k]); }
      g[SIZE] += d * d; w[SIZE] -= 0.3 * d / Math.sqrt(g[SIZE]);
    }
  }
  // As it would ship: one byte a weight.
  let top = 0; for (let k = 0; k < SIZE; k++) top = Math.max(top, Math.abs(w[k]));
  const q = new Int8Array(SIZE); for (let k = 0; k < SIZE; k++) q[k] = Math.round(w[k] / top * 127);
  return { q, scale: top / 127, bias: w[SIZE] };
}
const score = (m, f) => { let z = 0; for (const k of f) z += m.q[k]; return z * m.scale / Math.sqrt(f.length + 1) + m.bias; };
const limit = (scores) => { const s = [...scores].sort((a, b) => b - a); return s[Math.floor(s.length / 100)]; }; // marked when score > limit
{ // self-check
  const m = train([0, 1].flatMap((l) => Array.from({ length: 50 }, (_, i) => ({ src: 'x', label: l, f: Uint32Array.from([l + 1, 10 + i]) }))));
  assert(score(m, [2]) > 0 && score(m, [1]) < 0);
  assert.equal(limit(Array.from({ length: 200 }, (_, i) => i)), 197);
}
const auc = (p, n) => { let s = 0; for (const a of p) for (const b of n) s += a > b ? 1 : a === b ? .5 : 0; return s / p.length / n.length; };

(async () => {
  let mails = fs.readFileSync(process.argv[2], 'utf8').trim().split('\n').map((l) => JSON.parse(l.replace(/\.example\b/g, '.com')));
  // Repeats: the same opening once per set; a later mail half made of word fives the training mails have is no test.
  const opening = new Set(), known = new Set(), dropped = {};
  const fives = (m) => { const w = words(m.body), o = []; for (let i = 0; i + 5 <= w.length; i++) o.push(w.slice(i, i + 5).join(' ')); return o; };
  const rank = { train: 0, val: 1, test: 2, final: 3 };
  mails = mails.sort((a, b) => rank[a.set] - rank[b.set]).filter((m) => {
    const key = m.set + m.label + words(m.body).slice(0, 25).join(' '), five = fives(m), drop = (why) => { const k = `${m.set} ${m.src} ${why}`; dropped[k] = (dropped[k] || 0) + 1; return false; };
    if (m.set !== 'final') {
      if (opening.has(key)) return drop('repeat within set');
      opening.add(key);
      if (m.set !== 'train' && five.length && five.filter((x) => known.has(x)).length / five.length >= 0.5) return drop('close to a training mail');
    }
    if (m.set === 'train') for (const x of five) known.add(x);
    return true;
  });
  console.log('dropped', dropped);
  const n = {}; for (const m of mails) { const k = `${m.set} ${m.src} ${m.label ? 'scam' : 'honest'}`; n[k] = (n[k] || 0) + 1; } console.log('used', n);

  const o = { research: false, mode: 'live', detail: 'compact' };
  let t0 = Date.now();
  for (const m of mails) {
    const { name, address } = parts(m), seen = { fromName: name, fromAddress: address, subject: m.subject, attachments: m.attachments };
    const row = await engine.scanEmail({ ...seen, body: m.preview, links: [] }, { ...o, preview: true });
    const open = await engine.scanEmail({ ...seen, body: m.body, links: m.links }, o);
    m.rules = { row: Boolean(row.overall.badge), open: Boolean(open.overall.badge) };
    m.text = { row: textFeatures(m, true), open: textFeatures(m, false) };
    m.fact = { row: factFeatures(m, true, row), open: factFeatures(m, false, open) };
  }
  console.log(`rules ran on ${mails.length} mails, ${((Date.now() - t0) / mails.length).toFixed(1)} ms each (both views)`);

  const of = (set, src, label) => mails.filter((m) => m.set === set && (!src || m.src === src) && (label === undefined || m.label === label));
  const variants = [];
  for (const trap of [false, true]) for (const what of ['words', 'words+facts', 'facts']) {
    const v = { name: `${what}${trap ? ', trap' : ''}`, view: {} };
    const pick = (m, view) => (what === 'words' ? m.text[view] : what === 'facts' ? m.fact[view] : Uint32Array.from([...m.text[view], ...m.fact[view]]));
    for (const view of ['row', 'open']) {
      const model = train(of('train').filter((m) => trap || m.src !== 'trap').map((m) => ({ src: m.src, label: m.label, f: pick(m, view) })));
      const s = (m) => score(model, pick(m, view));
      const cut = Math.max(...['sa_hard', 'enron', 'made'].map((src) => limit(of('val', src, 0).map(s))));
      v.view[view] = { s, cut, model };
    }
    v.val = ['nazario', 'made'].flatMap((src) => ['row', 'open'].map((view) => { const l = of('val', src, 1); return l.filter((m) => v.view[view].s(m) > v.view[view].cut).length / l.length; })).reduce((a, b) => a + b) / 4;
    console.log(`validation catch ${v.name}: ${(100 * v.val).toFixed(1)}%`);
    variants.push(v);
  }
  const best = variants.reduce((a, b) => (b.val > a.val ? b : a));
  console.log(`\nJUDGED VARIANT: ${best.name}`);

  const line = (v, title, list) => {
    if (!list.length) return;
    for (const view of ['row', 'open']) {
      const { s, cut } = v.view[view], c = { rules: 0, model: 0, both: 0 };
      for (const m of list) { const a = m.rules[view], b = s(m) > cut; c.rules += a; c.model += b; c.both += a || b; }
      console.log(`${title.padEnd(34)} ${view.padEnd(4)} of ${String(list.length).padStart(4)}: rules ${c.rules}, model ${c.model}, rules or model ${c.both}`);
    }
  };
  for (const v of [best, ...variants.filter((x) => x !== best)]) {
    console.log(`\n=== ${v.name}${v === best ? ' (judged)' : ' (for comparison only)'} ===`);
    for (const src of ['sa_hard', 'enron', 'made']) line(v, `val honest ${src}`, of('val', src, 0));
    for (const src of ['trap', 'nazario', 'made']) line(v, `val scam ${src}`, of('val', src, 1));
    for (const [src, label] of [['trap', 1], ['nazario', 1], ['made', 1], ['made', 0], ['made_hand', 1], ['made_hand', 0]]) line(v, `test ${label ? 'scam' : 'honest'} ${src}`, of('test', src, label));
    for (const src of ['plens_en', 'plens_other', 'plens_other_crafted']) for (const kind of ['phishing', 'spam', 'ham']) line(v, `test ${src} ${kind}`, of('test', src).filter((m) => m.kind === kind));
    line(v, 'USED SETS scam', of('final', '', 1)); line(v, 'USED SETS honest', of('final', '', 0));
    for (const [title, p, h] of [['used sets', of('final', '', 1), of('final', '', 0)], ['plens_en', of('test', 'plens_en').filter((m) => m.kind === 'phishing'), of('test', 'plens_en', 0)]]) for (const view of ['row', 'open']) {
      const { s } = v.view[view], a = p.map(s), b = h.map(s), t = limit(b);
      const extra = p.filter((m) => !m.rules[view] && s(m) > t).length;
      console.log(`${title} ${view}: ranking ${auc(a, b).toFixed(3)} (0.5 = coin); cheating, threshold set on these very honest mails: model ${a.filter((x) => x > t).length}, new to the rules ${extra}, of ${p.length}`);
    }
    if (v === best) for (const label of [1, 0]) for (const kind of new Set(of('final').map((m) => m.kind))) line(v, `  used ${label ? 'scam' : 'honest'} ${kind}`, of('final', '', label).filter((m) => m.kind === kind));
  }
  for (const view of ['row', 'open']) {
    const list = of('final'), { model } = best.view[view], t = [];
    for (let r = 0; r < 5; r++) for (const m of list) { const a = process.hrtime.bigint(); score(model, textFeatures(m, view === 'row')); t.push(Number(process.hrtime.bigint() - a) / 1e6); }
    const big = of('test', 'trap').filter((m) => m.body.length > 5000), u = [];
    for (const m of big) { const a = process.hrtime.bigint(); score(model, textFeatures(m, view === 'row')); u.push(Number(process.hrtime.bigint() - a) / 1e6); }
    const p = (l, q) => l.sort((a, b) => a - b)[Math.floor(l.length * q)]?.toFixed(2);
    console.log(`time ${view}: median ${p(t, .5)} ms, 95% ${p(t, .95)} ms; long mails ${big.length}: median ${p(u, .5)}, 95% ${p(u, .95)}`);
  }
  console.log(`size: ${SIZE} bytes a view, gzip ${require('zlib').gzipSync(best.view.open.model.q).length}`);
  process.exit(0);
})().catch((e) => { console.error(e.stack); process.exit(1); });
