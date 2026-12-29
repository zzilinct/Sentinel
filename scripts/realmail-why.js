'use strict';
// Throwaway: three facts, how often each is true. Counts only. The locked half is left out and never counted here.
const fs = require('fs');
const { realMail } = require('./evaluate-realmail');
(async () => {
  const all = await realMail(); if (!all) return;
  const L = require('../server/lib/scan/lists'), { analyze, popularSites } = require('../server/lib/scan/url');
  const reg = (h) => (h && analyze('https://' + h) || {}).registrable || h || '';
  const used = ['used-a', 'used-b'].flatMap((f) => { const s = JSON.parse(fs.readFileSync(`../${f}.json`, 'utf8').replace(/^\uFEFF/, '').replace(/\.example\b/g, '.com')); return ['scam', 'legit'].flatMap((k) => s[k].map((m) => ({ ...m, set: 'used sets ' + k, name: (/^(.*?)</.exec(m.from) || ['', ''])[1].replace(/"/g, '').trim(), address: (/<([^>]*)>/.exec(m.from) || ['', m.from])[1], links: (m.links || []).map((l) => (typeof l === 'string' ? { href: l, text: '' } : l)) }))); });
  const engine = require('../server/lib/scan/engine');
  for (const m of used) for (const [k, o] of [['row', { preview: true }], ['opened', {}]]) m[k] = await engine.scanEmail({ fromName: m.name, fromAddress: m.address, subject: m.subject, attachments: m.attachments || [], body: k === 'row' ? m.preview : m.body, links: k === 'row' ? [] : m.links }, { research: false, mode: 'live', detail: 'compact', ...o });
  const mails = [...all.filter((m) => m.half === 'open').map((m) => ({ ...m, set: 'open ' + m.label })), ...all.filter((m) => m.lang !== 'en').map((m) => ({ ...m, set: 'other languages ' + m.label })), ...used];
  const MAIL = /\b(?:mailbox|webmail|e-?mails?|password|account|storage|messages?|mail|has[lł]o|kont[oa]|skrzynk\w+|poczt\w+)\b/iu, PAPER = /\b(?:invoice|document|contract|payment|statement|remittance|proposal|agreement|file|faktur\w*|dokument\w*|umow\w*)\b/iu;
  for (const m of mails) {
    const dom = m.address.trim().toLowerCase().split('@')[1] || '', own = reg(dom), to = reg((/@([\w.-]+)/.exec(m.to) || ['', ''])[1].toLowerCase()), head = `${m.name} ${m.subject}`;
    const popular = (d) => popularSites().has(d), free = L.FREE_MAIL_PROVIDERS;
    const hosts = m.links.map((l) => { try { return new URL(l.href).hostname.toLowerCase(); } catch { return ''; } }).filter(Boolean), sites = [...new Set(hosts.map(reg))];
    const stranger = Boolean(dom) && own !== to && !popular(own) && !free.has(dom), low = head.toLowerCase();
    const hasTo = Boolean(to) && (free.has(to) ? low.includes('@' + to) : low.includes(to));
    const addresses = [...head.matchAll(/@((?:[a-z0-9-]+\.)+[a-z]{2,24})/gi)].map((x) => reg(x[1].toLowerCase())), bare = [...head.matchAll(/(?<![@\w.-])((?:[a-z0-9-]+\.)+(?:com|org|net|edu|pl|eu|de|uk|info|io|co))(?![\w-])/gi)].map((x) => reg(x[1].toLowerCase()));
    const foreign = sites.length === 1 && sites[0] !== own && sites[0] !== to && !popular(sites[0]) && m.links.length <= 3;
    m.f = { 'A  reader\'s address or domain in name/subject, mail word, stranger': stranger && hasTo && MAIL.test(head),
      'A2 the same, link to one unknown third site': stranger && hasTo && MAIL.test(head) && foreign,
      'A3 the same as A without the mail word': stranger && hasTo,
      'B  no reader needed: another\'s ADDRESS in name/subject, mail word, stranger': stranger && MAIL.test(head.replace(/\S+@\S+/g, ' ')) && addresses.some((d) => d !== own),
      'B2 the same, address or bare domain': stranger && MAIL.test(head.replace(/\S+@\S+/g, ' ')) && [...addresses, ...bare].some((d) => d !== own),
      'C  asks for details (E06 fired opened), link to one unknown third site': stranger && foreign && m.opened?.checklist.items.some((c) => c.id === 'E06'),
      'D  paper in subject, link to one unknown third site, stranger': stranger && foreign && PAPER.test(m.subject),
      'D2 the same, own domain allowed too': Boolean(dom) && !popular(own) && foreign && PAPER.test(m.subject),
      'B3 B2, and no link to the sender\'s own site': stranger && MAIL.test(head.replace(/\S+@\S+/g, ' ')) && [...addresses, ...bare].some((d) => d !== own) && !sites.includes(own),
      'B2 or C or D': false };
    const v = Object.values(m.f); m.f['B2 or C or D'] = v[4] || v[5] || v[6];
  }
  for (const k of Object.keys(mails[0].f)) { console.log('\n' + k); for (const s of new Set(mails.map((m) => m.set))) { const a = mails.filter((m) => m.set === s), h = a.filter((m) => m.f[k]); console.log(`   ${s.padEnd(26)} ${h.length} of ${a.length}${a[0].row ? `; not marked by the rules today: row ${h.filter((m) => !m.row.overall.badge).length}, opened ${h.filter((m) => !m.opened.overall.badge).length}` : ''}`); } }
})().catch((e) => { console.error(e.stack); process.exit(1); });
