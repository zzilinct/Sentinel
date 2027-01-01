'use strict';
// What the real scam mails carry, before any sorting: counts only. GitHub's machines. node evidence-survey.js
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const dir = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP, 'p-'));
const got = spawnSync('python3', ['-I', path.join(__dirname, 'evidence-read.py'), 'phish', dir], { encoding: 'utf8' });
if (got.status) throw new Error(got.stdout + got.stderr);
const all = fs.readFileSync(path.join(dir, 'mails.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
const count = (l, f) => { const c = {}; for (const m of l) for (const k of [].concat(f(m))) c[k] = (c[k] || 0) + 1; return Object.entries(c).sort((a, b) => b[1] - a[1]); };
console.log('COLUMNS', Object.keys(all[0].facts).join(' | '));
for (const k of Object.keys(all[0].facts)) { const c = count(all, (m) => String(m.facts[k]).slice(0, 40)); if (c.length <= 15) console.log('COLUMN', k, JSON.stringify(c)); else console.log('COLUMN', k, c.length, 'values'); }
for (const [name, f] of [['en scam', (m) => m.lang === 'en' && m.label === 'phishing'], ['other scam', (m) => m.lang !== 'en' && m.label === 'phishing'], ['honest', (m) => m.label === 'ham' && m.group !== 'crafted'], ['honest written', (m) => m.label === 'ham' && m.group === 'crafted']]) {
  const l = all.filter(f); console.log(`== ${name} ${l.length}`);
  console.log('headers', JSON.stringify(count(l, (m) => m.headers).slice(0, 40)));
  const yes = (t, g) => console.log(`  ${t}: ${l.filter(g).length}`);
  yes('a link', (m) => m.links.length); yes('any <a href>', (m) => m.x.hrefs); yes('an emptied or odd href', (m) => m.x.emptied); yes('no html part', (m) => !m.x.html); yes('address in the plain text', (m) => /https?:\/\//.test(m.body));
  yes('proof headers', (m) => /^(Authentication-Results|Received-SPF)/m.test(m.x.proof)); yes('arc results', (m) => m.x.arc); yes('reply-to', (m) => m.x.replyTo); yes('return-path', (m) => m.x.returnPath); yes('attachment', (m) => m.attachments.length);
  yes('inline picture', (m) => m.x.pictures.length); yes('remote picture', (m) => m.x.remotePictures); yes('form', (m) => m.x.form); yes('hidden text', (m) => m.x.hidden); yes('5+ zero-width signs', (m) => m.x.zero >= 5); yes('under 100 letters', (m) => m.body.length < 100); yes('no date', (m) => !m.x.date);
  console.log('  placeholder-like link hosts', JSON.stringify(count(l, (m) => [...new Set(m.links.map((x) => { try { const h = new URL(x.href).hostname; return /example|redact|removed|anonym|localhost|invalid|test/.test(h) ? h : 'a real-looking host'; } catch { return 'not an address'; } }))]).slice(0, 8)).replace(/\./g, '[.]'));
  console.log('  placeholder-like sender sites', JSON.stringify(count(l, (m) => { const d = (/@([\w.-]+)/.exec(m.from) || [])[1] || 'none'; return /example|redact|removed|anonym|localhost|invalid|test|none/.test(d) ? d : 'a real-looking site'; }).slice(0, 8)).replace(/\./g, '[.]'));
}
