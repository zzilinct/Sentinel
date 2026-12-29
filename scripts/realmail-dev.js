'use strict';
// Throwaway: the open half only (--open).
const { realMail } = require('./evaluate-realmail');
(async () => {
  const mails = await realMail({ openOnly: true }), { analyze, popularSites, shownVersusReal } = require('../server/lib/scan/url');
  const show = (h) => { const p = analyze('https://' + h); return p && popularSites().has(p.registrable) ? p.registrable : 'x' + h.length + '.' + h.split('.').pop(); };
  for (const label of ['phishing', 'spam', 'ham']) { const l = mails.filter((m) => m.label === label); console.log(label, l.length, 'row', l.filter((m) => m.row.overall.badge).length, 'opened', l.filter((m) => m.opened.overall.badge).length);
    for (const id of ['E39', 'E40', 'E41']) for (const v of ['row', 'opened']) { const h = l.filter((m) => m[v].checklist.items.some((c) => c.id === id)); console.log('  ', id, v, h.length, h.map((m) => 'f' + m.family).join(' '), JSON.stringify(h.reduce((n, m) => (n[m[v].overall.badge] = (n[m[v].overall.badge] || 0) + 1, n), {}))); } }
  for (const m of mails) if (m.opened.checklist.items.some((c) => c.id === 'E10')) {
    const text = [...m.body.matchAll(/https?:\/\/[^\s<>"']+/gi)].map((x) => { const s = /(\S+)\s*[<[(]$/.exec(m.body.slice(Math.max(0, x.index - 200), x.index)); return { t: s ? s[1] : '', h: x[0], from: 'text' }; });
    for (const l of [...m.links.map((l) => ({ t: l.text, h: l.href, from: 'html' })), ...text]) { const r = shownVersusReal(l.t, l.h); if (r) console.log('E10', m.label, 'f' + m.family, l.from, 'shown', show(r.shown), 'real', show(r.real), 'sender', show(m.address.split('@')[1] || 'x'), 'same start', r.shown.split('.')[0] === r.real.split('.')[0], /@/.test(l.t) ? 'WORDS ARE AN ADDRESS' : '', 'path chars', l.h.length); }
  }
})().catch((e) => { console.error(e.stack); process.exit(1); });
