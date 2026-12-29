'use strict';
// Throwaway: the open half only. Classes and counts; never an address, a name or a text.
const fs = require('fs'), path = require('path');
const { realMail, words } = require('./evaluate-realmail');
(async () => {
  const L = require('../server/lib/scan/lists');
  const all = await realMail(); if (!all) return;
  const { analyze, popularSites } = require('../server/lib/scan/url');
  const old = path.join(__dirname, '../server/lib/scan/tmp-email-before.js'); fs.renameSync(path.join(__dirname, 'tmp-email-before.js'), old);
  const before = require(old);
  const open = all.filter((m) => m.half === 'open');
  const reg = (h) => (h && analyze('https://' + h) || {}).registrable || h || '';
  const slds = new Map([...popularSites()].map((d) => [d.split('.')[0], d]));
  const TOPIC = 'mailbox email password account storage quota verify confirm login document sharepoint onedrive invoice payment contract order quotation guest hotel booking reservation survey reward prize gift crypto wallet bitcoin loan investment fund charity job cv subscription renew deactivated suspended blocked expire delete incoming server webmail click below attached reply whatsapp telegram girl dating porn journal conference seo website parcel delivery'.split(' ');
  const out = [];
  for (const m of open) {
    const dom = (m.address.split('@')[1] || '').toLowerCase(), to = (/@([\w.-]+)/.exec(m.to) || ['', ''])[1].toLowerCase(), local = (/([^\s<@]+)@/.exec(m.to) || ['', ''])[1].toLowerCase();
    const inn = (t) => { t = t.toLowerCase(); const label = reg(to).split('.')[0]; return [to && t.includes('@' + to) ? 'A' : '', to && t.includes(reg(to)) ? 'D' : '', label.length > 2 && words(t).includes(label) ? 'L' : '', local.length > 3 && t.includes(local) ? 'U' : ''].join('') || '-'; };
    const otherAddr = (t) => [...t.matchAll(/@((?:[a-z0-9-]+\.)+[a-z]{2,24})/gi)].map((x) => reg(x[1].toLowerCase()));
    const hosts = m.links.map((l) => { try { return new URL(l.href).hostname.toLowerCase(); } catch { return ''; } }).filter(Boolean), sites = [...new Set(hosts.map(reg))];
    const cls = (h) => (h === reg(dom) ? 'own' : h === reg(to) ? 'reader' : popularSites().has(h) ? 'pop:' + h : 'x.' + h.split('.').pop());
    const co = (t) => [...new Set(words(t).filter((w) => w.length > 3 && slds.has(w)))].filter((w) => !['mail', 'email', 'this', 'your', 'have', 'from', 'that', 'with', 'time', 'here', 'more', 'link', 'file', 'free', 'about', 'code', 'today', 'live', 'website', 'office'].includes(w)).slice(0, 6).join(',');
    const text = `${m.subject} ${m.body}`, odd = (t) => (t.match(/[\u00ad\u034f\u0300-\u036f\u200b-\u200f\u2060-\u2064\ufeff]|[\u{1d400}-\u{1d7ff}\uff21-\uff5a]|(?<=[a-z])[\u0370-\u04ff]|[\u0370-\u04ff](?=[a-z])/giu) || []).length;
    const seen = { fromName: m.name, fromAddress: m.address, subject: m.subject, attachments: m.attachments, reader: to };
    const e38 = (body, o, links = []) => before.analyzeEmail({ ...seen, body, links }, o).checks.some((c) => c.id === 'E38' && c.status === 'fail');
    const f = { m, dom, to, same: reg(dom) === reg(to), e38row: e38(m.preview, { preview: true }), e38open: e38(m.body.slice(0, 6000), {}, m.links),
      rt: m.replyTo && reg((/@([\w.-]+)/.exec(m.replyTo) || ['', ''])[1].toLowerCase()) !== reg(dom),
      named: inn(m.name), subj: inn(m.subject), prev: inn(m.preview), body: inn(m.body), nameCo: co(m.name), subjCo: co(m.subject), bodyCo: co(m.body.slice(0, 1500)), sites, cls: sites.slice(0, 6).map(cls),
      odd: [odd(m.name), odd(m.subject), odd(m.body)], topic: TOPIC.filter((t) => new RegExp(`\\b${t}`, 'i').test(text)), first: TOPIC.filter((t) => new RegExp(`\\b${t}`, 'i').test(`${m.subject} ${m.preview}`)),
      fake: /\b\p{L}+ano\b/iu.test(m.name), addrs: otherAddr(`${m.name} ${m.subject} ${m.preview}`).filter((d) => d !== reg(dom)), hxxp: /hxxps?:|\[\.\]|\[(?:url|link)[^\]]*\]/i.test(m.body), url: /https?:\/\/|www\./i.test(m.body),
      popular: popularSites().has(reg(dom)) || L.FREE_MAIL_PROVIDERS.has(dom) };
    out.push(f);
    if (m.label === 'phishing' || (m.label === 'ham' && f.addrs.length)) console.log([m.label.slice(0, 2), 'f' + m.family, m.row.overall.badge ? 'ROW' : m.opened.overall.badge ? 'OPEN' : 'miss', `name=${m.name ? f.named : 'none'}${f.fake ? ' person' : ''}${f.nameCo ? ' co:' + f.nameCo : ''}`, `subj=${f.subj}${f.subjCo ? ' co:' + f.subjCo : ''}`, `prev=${f.prev}`, `body=${f.body}${f.bodyCo ? ' co:' + f.bodyCo : ''}`,
      f.same ? 'SAME-DOMAIN' : f.popular ? 'known' : '', f.rt ? 'RT' : '', `links ${f.cls.join(',') || (f.hxxp ? 'taken out' : f.url ? 'in text' : 'none')}`, f.odd.some(Boolean) ? 'odd ' + f.odd : '', f.e38row ? 'E38row' : '', f.e38open ? 'E38open' : '', f.topic.join(' ')].join(' | '));
  }
  const show = (title, test) => console.log(title.padEnd(66), ['phishing', 'spam', 'ham'].map((l) => { const a = out.filter((f) => f.m.label === l), h = a.filter((f) => { try { return test(f); } catch { return false; } }); return `${l} ${h.length}/${a.length} (new in row ${h.filter((f) => !f.m.row.overall.badge).length}, new opened ${h.filter((f) => !f.m.opened.overall.badge).length}, families ${new Set(h.map((f) => f.m.family)).size})`; }).join('; '));
  const stranger = (f) => f.dom && !f.same && !f.popular, elsewhere = (f) => f.sites.length > 0 && f.sites.every((s) => s !== reg(f.dom));
  const mentions = (f) => /[AD]/.test(f.named + f.subj), mentionsRow = (f) => /[AD]/.test(f.named + f.subj + f.prev);
  show('the removed rule E38, in the row', (f) => f.e38row); show('the removed rule E38, opened', (f) => f.e38open);
  show('stranger', stranger); show('sender at reader\'s own domain', (f) => f.same); show('free mailbox', (f) => L.FREE_MAIL_PROVIDERS.has(f.dom));
  show('reader\'s address or domain in name or subject', mentions); show('  and a stranger', (f) => mentions(f) && stranger(f)); show('  and a link elsewhere', (f) => mentions(f) && stranger(f) && elsewhere(f));
  show('reader in name, subject or preview, stranger', (f) => mentionsRow(f) && stranger(f)); show('  and a link elsewhere', (f) => mentionsRow(f) && stranger(f) && elsewhere(f));
  show('ANY address not the sender\'s in name/subject/preview, stranger', (f) => f.addrs.length && stranger(f));
  show('sender\'s NAME holds reader\'s domain, label or address, stranger', (f) => f.named !== '-' && stranger(f));
  const about = (f) => /\b(?:mailbox|webmail|e-?mail|password|account|storage)\b/i.test(`${f.m.name} ${f.m.subject}`);
  show('reader named in name/subject + mail/account word there, stranger', (f) => mentions(f) && about(f) && stranger(f)); show('  the same with preview', (f) => mentionsRow(f) && about(f) && stranger(f));
  show('all links elsewhere, one site, not popular, stranger', (f) => stranger(f) && elsewhere(f) && f.sites.length === 1 && !popularSites().has(f.sites[0]) && f.sites[0] !== reg(f.to));
  show('  and at most 2 links', (f) => stranger(f) && elsewhere(f) && f.sites.length === 1 && f.m.links.length <= 2 && !popularSites().has(f.sites[0]));
  show('reply-to at another site', (f) => f.rt); show('reply-to elsewhere, free mailbox', (f) => f.rt && L.FREE_MAIL_PROVIDERS.has((/@([\w.-]+)/.exec(f.m.replyTo) || [])[1]));
  show('odd letters in name or subject', (f) => f.odd[0] + f.odd[1] > 0); show('odd letters 4+', (f) => f.odd[0] + f.odd[1] > 3);
  show('links taken out by the set, or none though it says click', (f) => /click/.test(f.m.facts.interaction_required || '') && !f.m.links.length);
  show('no company in name/subject/first part', (f) => !f.nameCo && !f.subjCo && !f.bodyCo); show('person name replaced', (f) => f.fake);
  const auth = (f) => { const h = f.m.headers; return h.includes('authentication-results'); }; show('has authentication-results', auth);
  for (const id of ['E01', 'E02', 'E04', 'E05', 'E06', 'E09', 'E10', 'E11', 'E18', 'E29', 'EL-scam']) show(`check ${id} fired opened`, (f) => f.m.opened.checklist.items.some((c) => c.id === id));
  console.log('reader domains', new Set(out.map((f) => f.to)).size, 'readers at a free mailbox', out.filter((f) => L.FREE_MAIL_PROVIDERS.has(f.to)).length, 'no reader', out.filter((f) => !f.to).length);
})().catch((e) => { console.error(e.stack); process.exit(1); });
