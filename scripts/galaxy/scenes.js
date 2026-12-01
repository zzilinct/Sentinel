'use strict';
/**
 * The scam examples on the home page's mask field (web/assets/js/momentum.js): small made-up screens, drawn here as SVG and
 * rendered to WebP with ArtCraft's VectorCraft command line.
 *
 *   node scripts/galaxy/scenes.js            write scripts/galaxy/scenes/*.svg
 *   node scripts/galaxy/scenes.js --render   also render web/assets/img/galaxy/*.webp (needs VectorCraft, Windows)
 *
 * Every scene is invented: no real logos, no real people, no live links (a brand name in plain text, as the
 * practice inbox has, is fine). The QR codes are random squares that read as nothing.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const W = 480;
const H = 270;
const SANS = 'Segoe UI, Arial, sans-serif';
const MONO = 'Consolas, monospace';
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/* ---------------------------------------------------------------- pieces */

const text = (x, y, s, o = {}) => `<text x="${x}" y="${y}" font-family="${o.mono ? MONO : SANS}" font-size="${o.size || 13}"${o.bold ? ' font-weight="700"' : ''}${o.anchor ? ` text-anchor="${o.anchor}"` : ''} fill="${o.fill || '#1d2230'}"${o.op ? ` opacity="${o.op}"` : ''}>${esc(s)}</text>`;
const lines = (x, y, list, o = {}) => list.map((s, i) => text(x, y + i * (o.lh || (o.size || 13) * 1.35), s, o)).join('');
const rect = (x, y, w, h, fill, o = {}) => `<rect x="${x}" y="${y}" width="${w}" height="${h}"${o.r ? ` rx="${o.r}"` : ''} fill="${fill}"${o.stroke ? ` stroke="${o.stroke}" stroke-width="${o.sw || 1}"` : ''}${o.op ? ` opacity="${o.op}"` : ''}/>`;
const bars = (x, y, widths, fill, h = 6, gap = 12) => widths.map((w, i) => rect(x, y + i * gap, w, h, fill, { r: 3 })).join('');
const grad = (id, a, b, angle = 'v') => `<linearGradient id="${id}" x1="0" y1="0" x2="${angle === 'h' ? 1 : 0}" y2="${angle === 'h' ? 0 : 1}"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>`;
const svg = (defs, body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><defs>${defs}</defs>${body}</svg>\n`;

// A backdrop for every scene: a soft two-tone wash.
const backdrop = (a, b) => [grad('bg', a, b), rect(0, 0, W, H, 'url(#bg)')];

// A browser window filling most of the card, with its address.
function browser(url, body, o = {}) {
  const [d, bg] = backdrop(o.bg1 || '#2b3242', o.bg2 || '#151922');
  const x = 26, y = 20, w = W - 52, h = H - 40;
  return svg(d, bg + rect(x, y, w, h, o.page || '#ffffff', { r: 9 }) +
    `<path d="M${x} ${y + 9}a9 9 0 0 1 9-9h${w - 18}a9 9 0 0 1 9 9v21H${x}z" fill="${o.bar || '#e6e8ee'}"/>` +
    [0, 1, 2].map((i) => `<circle cx="${x + 14 + i * 12}" cy="${y + 15}" r="3.6" fill="${['#e46a5e', '#e8b84a', '#5fbf6a'][i]}"/>`).join('') +
    rect(x + 56, y + 6, w - 70, 18, '#ffffff', { r: 9, stroke: '#cfd3dc' }) +
    text(x + 68, y + 19, url, { size: 11, mono: true, fill: o.urlFill || '#3b4252' }) +
    `<g transform="translate(${x} ${y + 30})">${body}</g>`);
}

// A phone, upright, on a coloured wash, with a short line of context beside it.
function phone(body, o = {}) {
  const [d, bg] = backdrop(o.bg1 || '#33415c', o.bg2 || '#1a2133');
  const px = o.left ? 46 : 170, py = 14, pw = 140, ph = 242;
  return svg(d, bg + (o.side || '') + rect(px, py, pw, ph, '#0d0f14', { r: 20 }) + rect(px + 6, py + 6, pw - 12, ph - 12, o.screen || '#f3f4f7', { r: 15 }) +
    rect(px + 52, py + 11, 36, 6, '#0d0f14', { r: 3 }) + `<g transform="translate(${px + 6} ${py + 24})">${body}</g>`);
}

// A text message thread on the phone: who sent it, and the message (lines), with a link line in blue.
function sms(from, msg, link, o = {}) {
  return phone(rect(0, 0, 128, 26, '#e8eaf0') + text(64, 17, from, { size: 10, bold: true, anchor: 'middle', fill: '#30364a' }) +
    `<path d="M8 40h104a8 8 0 0 1 8 8v${msg.length * 13 + (link ? 14 : 0) + 6}a8 8 0 0 1-8 8H16a8 8 0 0 1-8-8z" fill="#dfe2ea"/>` +
    lines(16, 56, msg, { size: 9.5, lh: 13, fill: '#1d2230' }) + (link ? text(16, 56 + msg.length * 13, link, { size: 9.5, fill: '#2458d6' }) : '') +
    text(64, 192, o.time || 'Today 9:41', { size: 8, anchor: 'middle', fill: '#8a90a0' }), o);
}

// A chat window (a game or community chat), dark, with bubbles: [who, [lines], colour].
function chat(title, msgs, o = {}) {
  const [d, bg] = backdrop(o.bg1 || '#3a3357', o.bg2 || '#1a1729');
  let y = 66;
  const body = msgs.map(([who, ls, c]) => {
    const out = `<circle cx="58" cy="${y + 4}" r="11" fill="${c}"/>` + text(78, y, who, { size: 11, bold: true, fill: c }) +
      lines(78, y + 16, ls, { size: 12, lh: 15, fill: '#e7e8f0' });
    y += 30 + ls.length * 15;
    return out;
  }).join('');
  return svg(d, bg + rect(26, 20, W - 52, H - 40, o.panel || '#24232f', { r: 10 }) + rect(26, 20, W - 52, 30, o.head || '#2e2c3c', { r: 10 }) +
    rect(26, 40, W - 52, 10, o.head || '#2e2c3c') + text(46, 40, title, { size: 12, bold: true, fill: '#cfd0e0' }) + body +
    rect(46, H - 52, W - 92, 20, '#34323f', { r: 10 }) + text(58, H - 38, 'Message', { size: 10, fill: '#7d7c90' }));
}

// An email: from, subject, a few body lines, and an attachment or button.
function email(from, subject, body, extra, o = {}) {
  const [d, bg] = backdrop(o.bg1 || '#d9dde6', o.bg2 || '#aab2c3');
  return svg(d, bg + rect(30, 18, W - 60, H - 36, '#ffffff', { r: 8 }) + rect(30, 18, 110, H - 36, '#f1f2f6', { r: 8 }) + rect(132, 18, 8, H - 36, '#f1f2f6') +
    bars(44, 44, [70, 56, 64, 48, 60], '#d8dbe4', 7, 22) + rect(40, 36, 90, 18, o.accent || '#2458d6', { r: 4, op: 0.16 }) +
    text(154, 46, from, { size: 11, fill: '#5a6070' }) + text(154, 68, subject, { size: 14, bold: true, fill: '#151a26' }) +
    lines(154, 92, body, { size: 11, lh: 16, fill: '#3a4050' }) + (extra || ''));
}

// A button, centred on x.
const button = (cx, y, w, label, fill = '#2458d6', ink = '#ffffff') => rect(cx - w / 2, y, w, 26, fill, { r: 5 }) + text(cx, y + 17, label, { size: 12, bold: true, anchor: 'middle', fill: ink });

// A file chip: an icon and a name.
const filechip = (x, y, name, c = '#c0392b') => rect(x, y, 196, 34, '#f4f5f8', { r: 6, stroke: '#d4d7e0' }) + rect(x + 8, y + 6, 18, 22, c, { r: 2 }) +
  text(x + 34, y + 21, name, { size: 11, mono: true, fill: '#202530' });

// Random squares in a QR's shape, seeded, that read as nothing.
function fakeqr(x, y, size, seed) {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const n = 21, m = size / n;
  let out = rect(x - m, y - m, size + 2 * m, size + 2 * m, '#ffffff');
  const finder = (fx, fy) => rect(x + fx * m, y + fy * m, 7 * m, 7 * m, '#111') + rect(x + (fx + 1) * m, y + (fy + 1) * m, 5 * m, 5 * m, '#fff') + rect(x + (fx + 2) * m, y + (fy + 2) * m, 3 * m, 3 * m, '#111');
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    if ((r < 8 && c < 8) || (r < 8 && c > 12) || (r > 12 && c < 8)) continue;
    if (rnd() < 0.5) out += rect((x + c * m).toFixed(2), (y + r * m).toFixed(2), m.toFixed(2), m.toFixed(2), '#111');
  }
  return out + finder(0, 0) + finder(14, 0) + finder(0, 14);
}

/* ---------------------------------------------------------------- the scenes */

// id, the mask it earns (kind, tint), the verdict tag, a one-line caption, and the art.
const SCENES = [
  { id: 'signin', kind: 'scam', tint: 'red', tag: 'Look-alike domain', title: 'A fake sign-in page',
    caption: 'A sign-in page on a look-alike address, made to catch a password.',
    svg: () => browser('rnicrosoft-account-verify.com/login', rect(0, 0, 428, 200, '#f6f7fb') + rect(134, 20, 160, 160, '#fff', { r: 6, stroke: '#dde0e8' }) +
      text(214, 50, 'Sign in', { size: 17, bold: true, anchor: 'middle' }) + text(214, 68, 'to continue to your account', { size: 9.5, anchor: 'middle', fill: '#6a7080' }) +
      rect(150, 80, 128, 22, '#fff', { r: 3, stroke: '#c5c9d4' }) + text(158, 95, 'Email or phone', { size: 9.5, fill: '#9aa0ae' }) +
      rect(150, 108, 128, 22, '#fff', { r: 3, stroke: '#c5c9d4' }) + text(158, 123, 'Password', { size: 9.5, fill: '#9aa0ae' }) + button(214, 140, 128, 'Sign in')) },
  { id: 'toll', kind: 'scam', tint: 'orange', tag: 'Unpaid toll bait', title: 'An unpaid toll text',
    caption: 'A text about a small unpaid toll, with a link that is not the toll road\u2019s.',
    svg: () => sms('+1 (205) 555-0143', ['Toll Services: You have', 'an unpaid toll of $4.15.', 'Pay today to avoid a', '$50 late fee:'], 'tolls-pay-now.top/us', { bg1: '#3b4b6b', bg2: '#1b2338',
      side: text(340, 112, 'UNPAID', { size: 24, bold: true, fill: '#ffcf5a', op: 0.85 }) + text(340, 140, '$4.15', { size: 30, bold: true, fill: '#ffffff', op: 0.9 }) }) },
  { id: 'parcel', kind: 'scam', tint: 'orange', tag: 'Parcel fee lure', title: 'A parcel fee text',
    caption: 'A parcel is held for a tiny fee, so a card number can be taken.',
    svg: () => sms('Parcel Desk', ['Your parcel could not be', 'delivered. Pay the $1.99', 'redelivery fee within', '24 hours:'], 'parcel-redeliver.info/p', { bg1: '#5b4a33', bg2: '#2a2117',
      side: `<g transform="translate(330 86)"><path d="M0 30 50 8l50 22v58L50 110 0 88z" fill="#c99a5b"/><path d="M0 30l50 22 50-22M50 52v58" fill="none" stroke="#8a6334" stroke-width="2"/><path d="M22 20l50 22" stroke="#e8d3ad" stroke-width="7"/></g>` }) },
  { id: 'nitro', kind: 'scam', tint: 'orange', tag: 'Nitro gift bait', title: 'A free Discord Nitro gift',
    caption: 'A gift link from a friend\u2019s account, sent to everyone it knows.',
    svg: () => chat('# general', [['kiwi_2009', ['yo free nitro for everyone, claim fast'], '#f5a3c7'], ['kiwi_2009', ['discorcl-gift.com/nitro/claim'], '#f5a3c7']], { bg1: '#3a3d8f', bg2: '#191b45',
      head: '#2b2d3f', panel: '#313338' }).replace('</svg>', rect(78, 150, 260, 52, '#2b2d31', { r: 6, stroke: '#4a4d58' }) + rect(88, 160, 32, 32, '#7a5cff', { r: 8 }) + text(130, 173, 'A gift for you!', { size: 11, bold: true, fill: '#dbdee1' }) + text(130, 189, 'Nitro, 1 month', { size: 9.5, fill: '#9a9eaa' }) + button(296, 163, 64, 'Claim', '#248046') + '</svg>') },
  { id: 'shop', kind: 'scam', tint: 'yellow', tag: 'New shop, too-good prices', title: 'A fake shop checkout',
    caption: 'A shop that opened last week, with every price cut by 90 percent.',
    svg: () => browser('outlet-sneakers-sale.shop/checkout', rect(0, 0, 428, 200, '#fbf7f1') + rect(18, 16, 120, 120, '#e9e1d4', { r: 6 }) +
      `<path d="M38 98c20-2 36-14 46-30l18 6c6 2 14 10 22 12v14H38z" fill="#d2603a"/><path d="M38 104h86v8H38z" fill="#fff"/>` +
      text(154, 34, 'Running shoes, all sizes', { size: 13, bold: true }) + text(154, 56, '$189.00', { size: 12, fill: '#9a9a9a' }) + `<path d="M154 52h52" stroke="#9a9a9a"/>` +
      text(216, 57, '$18.90', { size: 18, bold: true, fill: '#d2283a' }) + rect(154, 66, 60, 16, '#d2283a', { r: 3 }) + text(184, 78, '-90%', { size: 10, bold: true, anchor: 'middle', fill: '#fff' }) +
      text(154, 104, 'Pay by bank transfer for an', { size: 10, fill: '#555' }) + text(154, 118, 'extra 10% off', { size: 10, fill: '#555' }) + button(214, 150, 180, 'Complete order', '#1b1b1b')) },
  { id: 'fakeupdate', kind: 'malware', tint: 'red', tag: 'Fake browser update', title: 'A fake browser update',
    caption: 'A page says the browser is out of date and offers a program to download.',
    svg: () => browser('news-today-daily.site/article', rect(0, 0, 428, 200, '#eef1f6') + bars(24, 20, [380, 340, 360, 300, 370, 320, 350], '#d6dbe4', 7, 16) +
      rect(70, 30, 288, 150, '#ffffff', { r: 8, stroke: '#c8ceda' }) + `<circle cx="214" cy="66" r="20" fill="#4285f4"/><circle cx="214" cy="66" r="8" fill="#fff"/>` +
      text(214, 110, 'Your browser is out of date', { size: 14, bold: true, anchor: 'middle' }) + text(214, 128, 'Update now to keep viewing this page.', { size: 10, anchor: 'middle', fill: '#555' }) + button(214, 140, 130, 'Update', '#1a73e8')) },
  { id: 'doubleext', kind: 'virus', tint: 'red', tag: 'Program dressed as a PDF', title: 'A program named like a PDF',
    caption: 'A file called Statement.pdf.exe: a program wearing a document\u2019s name.',
    svg: () => email('Accounts <accounts@statement-ready-portal.top>', 'Your statement is ready', ['Please open the attached statement', 'and confirm the payment details.'], filechip(154, 140, 'Statement.pdf.exe') + filechip(154, 182, 'Statement.pdf', '#5a6070'), { bg1: '#e6d6d6', bg2: '#b89b9b', accent: '#c0392b' }) },
  { id: 'bankalert', kind: 'scam', tint: 'orange', tag: 'Urgent bank alert', title: 'A text about a blocked bank card',
    caption: 'A text that says a card is blocked, with a link to \u201cverify\u201d it.',
    svg: () => sms('BANK-ALERT', ['A payment of $984.00 was', 'attempted on your card.', 'If this was not you,', 'verify now:'], 'secure-bank-verify.co/id', { bg1: '#22406a', bg2: '#0d1a2e',
      side: rect(318, 92, 136, 86, '#2a5fa8', { r: 10 }) + rect(318, 110, 136, 16, '#14284a') + rect(330, 140, 30, 22, '#e8c46a', { r: 3 }) + text(386, 168, '**** 4417', { size: 11, mono: true, fill: '#dfe8f6' }) }) },
  { id: 'crack', kind: 'virus', tint: 'orange', tag: 'Archive hiding a program', title: 'A cracked game download',
    caption: 'A paid game for free, in a zip with a password and a program inside.',
    svg: () => browser('games-free-full.ru/download', rect(0, 0, 428, 200, '#151515') + rect(18, 16, 140, 168, '#2c4a2a', { r: 6 }) + `<path d="M40 150l28-60 22 30 14-18 34 48z" fill="#5c8f3a"/><rect x="48" y="40" width="44" height="44" fill="#7a5532"/>` +
      text(174, 40, 'Block Builder: Full Game', { size: 14, bold: true, fill: '#fff' }) + text(174, 58, 'Cracked, all items unlocked', { size: 10, fill: '#b0b0b0' }) +
      text(174, 92, 'Archive password: 1234', { size: 10.5, mono: true, fill: '#e8c04a' }) + button(244, 116, 140, 'Free download', '#d13b2e') + text(174, 170, 'block_builder_full.zip  (12 MB)', { size: 9.5, mono: true, fill: '#888' }), { page: '#151515' }) },
  { id: 'macro', kind: 'virus', tint: 'orange', tag: 'Asks to enable macros', title: 'A document asking to enable content',
    caption: 'A blurry document that says to click Enable Content to read it.',
    svg: () => svg(grad('bg', '#2b579a', '#16305a'), rect(0, 0, W, H, 'url(#bg)') + rect(40, 24, 400, 222, '#ffffff', { r: 4 }) + rect(40, 24, 400, 26, '#f3d27a') +
      text(52, 41, 'SECURITY WARNING  Macros have been disabled.', { size: 10, bold: true, fill: '#3a2a00' }) + rect(362, 29, 70, 16, '#fff', { r: 2, stroke: '#a88a2a' }) + text(397, 41, 'Enable Content', { size: 8.5, anchor: 'middle', fill: '#3a2a00' }) +
      bars(70, 72, [300, 260, 320, 240, 280, 300, 200, 260, 290], '#d8dce4', 8, 17) + rect(120, 110, 240, 66, '#ffffff', { r: 4, stroke: '#2b579a', sw: 2 }) +
      lines(240, 136, ['This document is protected.', 'Click Enable Content to view it.'], { size: 11, bold: true, anchor: 'middle', lh: 18, fill: '#2b579a' })) },
  { id: 'player', kind: 'malware', tint: 'orange', tag: 'Install a player to watch', title: 'A stream that needs a player installed',
    caption: 'A free film stream that needs a \u201cplayer\u201d installed first.',
    svg: () => browser('watch-free-movies-hd.to/stream', rect(0, 0, 428, 200, '#000') + rect(0, 0, 428, 170, '#14161c') + `<circle cx="214" cy="80" r="30" fill="none" stroke="#fff" stroke-width="3"/><path d="M204 64v32l26-16z" fill="#fff"/>` +
      rect(104, 120, 220, 40, '#fff', { r: 4 }) + text(214, 136, 'Install HD Player to watch', { size: 11, bold: true, anchor: 'middle' }) + text(214, 152, 'hd-player-setup.exe', { size: 9.5, mono: true, anchor: 'middle', fill: '#c0392b' }) +
      rect(0, 170, 428, 30, '#0a0b0e') + rect(12, 183, 300, 4, '#444', { r: 2 }) + rect(12, 183, 40, 4, '#e50914', { r: 2 }), { page: '#000' }) },
  { id: 'extension', kind: 'malware', tint: 'yellow', tag: 'Add-on with too many rights', title: 'A browser add-on that wants to read every site',
    caption: 'A coupon add-on that asks to read and change everything on every site.',
    svg: () => browser('addons-store.example/coupon-saver', rect(0, 0, 428, 200, '#eef0f4') + rect(60, 20, 308, 160, '#fff', { r: 8, stroke: '#cdd2dc' }) +
      rect(78, 38, 34, 34, '#ff8a3d', { r: 8 }) + text(95, 61, '%', { size: 18, bold: true, anchor: 'middle', fill: '#fff' }) + text(124, 52, 'Add "Coupon Saver"?', { size: 13, bold: true }) +
      text(124, 68, 'It can:', { size: 10, fill: '#555' }) + lines(84, 98, ['Read and change all your data on all websites', 'Read your browsing history', 'Manage your downloads'], { size: 10, lh: 18, fill: '#333' }) +
      button(318, 146, 80, 'Add', '#1a73e8')) },
];

/* -------------------------------------------------------------------- run */

function main() {
  const dir = path.join(__dirname, 'scenes');
  const out = path.join(__dirname, '..', '..', 'web', 'assets', 'img', 'galaxy');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(out, { recursive: true });
  for (const s of SCENES) fs.writeFileSync(path.join(dir, `${s.id}.svg`), s.svg());
  if (process.argv.includes('--render')) {
    const cli = process.env.VECTORCRAFT_CLI || 'D:\\apps\\ArtCraft\\vectorcraft\\vectorcraft-0.11.0-windows-x64-portable\\vectorcraft-cli.exe';
    for (const s of SCENES) execFileSync(cli, ['convert', path.join(dir, `${s.id}.svg`), path.join(out, `${s.id}.webp`), '--scale', '2'], { stdio: 'inherit' });
  }
}

if (require.main === module) main();
module.exports = { SCENES };
