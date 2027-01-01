'use strict';
// The tables of evidence.js, from the facts alone (no address, no text): node evidence-table.js <evidence.json>
const has = (f, ...k) => f.linkAges.some((a) => k.includes(a));
const n = (f) => (Array.isArray(f.strange) ? f.strange.length : f.strange);
// The kinds of the coordinator's list, in this order; a mail goes to the first it carries.
const KINDS = [['a link to a page on a site strangers build on, or a short link', (f) => f.userPages > 0], ["a link to an unknown site that is not the sender's", (f) => n(f) > 0], ['failed sender proof', (f) => f.proofBad], ['answers go elsewhere', (f) => f.reply],
  ['attachment', (f) => f.files > 0], ['a picture instead of text', (f) => f.picture], ["a link to the sender's own unknown site only", (f) => f.toSender && f.senderKind === 'stranger'], ['links to well-known sites only', (f) => f.links > 0], ['text only', () => true]];
const SIGNS = [['link: page strangers build, short link', (f) => f.userPages > 0], ["link: unknown site, not the sender's", (f) => n(f) > 0], ['link: all to one such site', (f) => f.oneStranger], ['  and sender unknown or free mailbox', (f) => f.oneStranger && /stranger|free/.test(f.senderKind)],
  ["link: reader's address inside", (f) => f.readerInLink], ['link site under 90 days', (f) => has(f, 'young')], ['link site under a year', (f) => has(f, 'young', 'year')], ['link site gone now or registered again', (f) => has(f, 'gone', 'again')], ['link site age unknown', (f) => has(f, 'unknown')], ['link sites all over a year', (f) => f.linkAges.length > 0 && f.linkAges.every((a) => a === 'old')],
  ['sender: known site', (f) => f.senderKind === 'known'], ['sender: unknown site', (f) => f.senderKind === 'stranger'], ['sender: free mailbox', (f) => f.senderKind === 'free mailbox'], ["sender: reader's own domain", (f) => f.senderKind === "reader's own domain"],
  ['sender site under 90 days', (f) => f.senderAge === 'young'], ['sender site under a year', (f) => f.senderAge === 'young' || f.senderAge === 'year'], ['sender site gone now or registered again', (f) => f.senderAge === 'gone' || f.senderAge === 'again'], ['sender site age unknown', (f) => f.senderAge === 'unknown'],
  ['proof headers there', (f) => f.proofSeen], ['proof failed', (f) => f.proofBad], ['bounces go elsewhere', (f) => f.bounce], ['answers go elsewhere', (f) => f.reply], ['answers go to a free mailbox', (f) => f.replyFree],
  ['attachment', (f) => f.files > 0], ['picture instead of text', (f) => f.picture], ['another address in the text', (f) => f.otherAddress], ['a free mailbox in the text', (f) => f.otherFree], ['phone number in the text', (f) => f.phone], ['wallet address', (f) => f.wallet], ['not addressed to the reader', (f) => f.undisclosed], ['under 250 letters', (f) => f.letters < 250]];
exports.print = (mails) => {
  const sets = [['EN open', (m) => m.set === 'live en open' && m.label === 'scam'], ['EN lock', (m) => m.set === 'live en locked' && m.label === 'scam'], ['other', (m) => m.set === 'live other' && m.label === 'scam'],
    ['a', (m) => m.set === 'blind a' && m.label === 'scam'], ['b', (m) => m.set === 'blind b' && m.label === 'scam'], ['c', (m) => m.set === 'blind c' && m.label === 'scam'], ['repo', (m) => m.set === 'repo' && m.label === 'scam']];
  const good = [['300', (m) => m.set === '300'], ['733', (m) => m.set === '733'], ['265', (m) => m.set === '265'], ['live', (m) => m.set === 'live' && m.label === 'honest'], ['a-c', (m) => /^blind/.test(m.set) && m.label === 'honest'], ['handed', (m) => m.set === 'handed in']];
  const row = (t, cells) => console.log(t.padEnd(64) + cells.map((c) => String(c).padStart(9)).join(''));
  const pick = (list, g) => list.map(([, t]) => mails.filter((m) => t(m) && g(m)));
  const head = (t, list) => { console.log(`\n== ${t}`); row('', list.map(([k]) => k)); };
  head('all scams', sets); row('mails', pick(sets, () => true).map((l) => l.length)); row('marked opened', pick(sets, (m) => m.marked).map((l) => l.length)); row('marked with the reply address read too', pick(sets, (m) => m.withReply).map((l) => l.length));
  const miss = pick(sets, (m) => !m.withReply);
  head('missed scams by what they carry, first kind that fits', sets);
  const left = miss.map((l) => [...l]);
  for (const [k, t] of KINDS) row(k, left.map((l, i) => { const g = l.filter((m) => t(m.f)); left[i] = l.filter((m) => !t(m.f)); return g.length; }));
  head('signs on the missed scams, each counted alone', sets); row('missed', miss.map((l) => l.length)); for (const [k, t] of SIGNS) row(k, miss.map((l) => l.filter((m) => t(m.f)).length));
  const fine = pick(good, () => true), free = pick(good, (m) => !m.withReply);
  head('the same signs on honest mail (handed in: unwanted, not told apart), unmarked ones', good); row('mails', fine.map((l) => l.length)); row('marked with the reply address read too', pick(good, (m) => m.withReply).map((l) => l.length)); row('marked', pick(good, (m) => m.marked).map((l) => l.length)); row('unmarked', free.map((l) => l.length)); row('raw facts found', fine.map((l) => l.filter((m) => m.x || m.f.date).length));
  for (const [k, t] of SIGNS) row(k, free.map((l) => l.filter((m) => t(m.f)).length));
  const k = {}; for (const m of miss.slice(0, 3).flat()) for (const e of m.f.fileKinds) k[e] = (k[e] || 0) + 1; console.log('\nattachments of the missed live scams', JSON.stringify(k));
};
if (require.main === module) exports.print(JSON.parse(require('fs').readFileSync(process.argv[2], 'utf8')));
