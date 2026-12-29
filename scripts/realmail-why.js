'use strict';
// Throwaway: the open half only. Subjects are printed; names and domains as classes, never an address.
const { realMail, words } = require('./evaluate-realmail');
(async () => {
  const L = require('../server/lib/scan/lists');
  const all = await realMail(); if (!all) return;
  const { analyze, popularSites } = require('../server/lib/scan/url');
  const open = all.filter((m) => m.half === 'open');
  const n = {}, inc = (k) => { n[k] = (n[k] || 0) + 1; };
  for (const m of open) {
    for (const h of m.headers) inc('header ' + h);
    for (const t of new Set((m.name + ' ' + m.address + ' ' + m.subject + ' ' + m.body).match(/[\[<{(][A-Z][A-Z_ -]{2,24}\d*[\]>})]|\b[A-Z]{3,}_[A-Z_]+\b|\b\w*(?:anonym|redact|sanitiz|removed|placeholder)\w*\b/gi) || [])) inc('token ' + (/^[\[<{(]/.test(t) ? t.toUpperCase() : t));
    const d = m.address.split('@')[1] || ''; if (/example|test|anon|redact|invalid|local|uni/.test(d)) inc('from-domain class ' + d.replace(/\d+/g, 'N'));
    for (const l of m.links) { try { const h = new URL(l.href).hostname; if (/example|anon|redact|removed|invalid|phish|malicious|sanit/.test(h)) inc('link host ' + h.replace(/\d+/g, 'N')); } catch { inc('link unreadable'); } }
  }
  for (const [k, v] of Object.entries(n).filter(([, v]) => v > 1).sort((a, b) => b[1] - a[1]).slice(0, 130)) console.log(v, k);
  const mask = (s) => s.replace(/https?:\/\/\S+|\S+@\S+|\b[\w-]+(?:\.[\w-]+)+\b/g, '<addr>').slice(0, 110);
  const GEN = new Set('mail email webmail mailbox message voicemail fax admin administrator support help helpdesk desk service services center team dept department it system security account accounts billing invoice payment payroll hr human resources office notification notifications alert notice server portal cloud storage delivery post bank university student library director dean professor prof dr mr mrs docusign the of and for from via info no reply noreply'.split(' '));
  for (const m of open.sort((a, b) => a.label.localeCompare(b.label) || a.family - b.family)) {
    const d = m.address.split('@')[1] || '', s = d && analyze('https://' + d), brand = (t) => (L.PROTECTED_BRANDS.find((b) => words(t).includes(b.token)) || {}).token;
    const domain = !d ? 'none' : L.FREE_MAIL_PROVIDERS.has(d) ? 'free' : s && popularSites().has(s.registrable) ? 'popular:' + s.registrable : /example|anon|redact/.test(d) ? 'SET:' + d : 'other.' + d.split('.').pop();
    const fired = (v) => `${v.overall.badge || '-'}${v.threats.scam.score}[${v.checklist.items.map((c) => `${c.id}${c.status === 'fail' ? '!' : ''}${c.points}`).join(' ')}]`;
    console.log([m.label, 'f' + m.family, m.year, m.name ? words(m.name).map((w) => (GEN.has(w) || brand(w) ? w : 'x')).join(' ') || '?' : 'NONAME', domain, `L${m.links.length}`, `A${m.attachments.map((a) => a.split('.').pop()).join('+')}`, `B${m.body.length}`, m.replyTo && !m.replyTo.includes(d || '~') ? 'RT' : '', 'row' + fired(m.row), 'open' + fired(m.opened), m.facts.impersonation_likelihood + '/' + m.facts.interaction_required, mask(m.subject)].join(' | '));
  }
})();
