// Proof only: every mail and text in every view, as { "list|name|view": badge }. Arguments: code folder, corpus, output.
const path = require('path'), os = require('os'), fs = require('fs');
const [root, corpusFile, out] = process.argv.slice(2);
process.env.NODE_ENV = 'test'; process.env.FEED_REFRESH_HOURS = '0';
process.env.DB_PATH = path.join(os.tmpdir(), 'levels-' + process.pid + '.db');
const C = JSON.parse(fs.readFileSync(corpusFile, 'utf8'));
(async () => {
  require(path.join(root, 'server/seed')).run({ quiet: true });
  const { scanEmail } = require(path.join(root, 'server/lib/scan/engine'));
  const { judgeText } = require(path.join(root, 'server/lib/scan/texts'));
  const o = { research: false, mode: 'live', detail: 'compact' }, res = {};
  const row = (b) => b.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 140);
  for (const [key, list] of Object.entries(C)) {
    if (!Array.isArray(list)) continue;
    for (const m of list) {
      if (typeof m === 'string' || m.text) { const t = m.text || m; if (/\s/.test(t)) { const { flag } = judgeText({ from: '+1 212 736 5000', text: t }); res[`${key}|${m.name || t.slice(0, 50)}|text`] = flag ? flag.level : null; } continue; }
      if (!m.body) continue;
      const from = m.from || '';
      const n = (/^\s*"?([^"<]*?)"?\s*</.exec(from) || [0, from])[1], a = (/<([^>]*)>\s*$/.exec(from) || [0, ''])[1];
      const base = { fromName: n, subject: m.subject, attachments: m.attachments };
      const views = { full: [{ ...base, fromAddress: a, replyTo: m.replyTo, body: m.body }, false], noaddress: [{ ...base, body: m.body }, false], row: [{ ...base, fromAddress: a, body: row(m.body) }, true],
        rowbare: [{ ...base, attachments: [], fromAddress: a, body: row(m.body) }, true], preview: [{ fromName: n, subject: m.subject, body: row(m.body) }, true] };
      for (const [v, [mail, preview]] of Object.entries(views)) res[`${key}|${m.name}|${v}`] = (await scanEmail(mail, { ...o, preview })).overall.badge || null;
    }
  }
  fs.writeFileSync(out, JSON.stringify(res)); process.exit();
})();
