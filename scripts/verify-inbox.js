'use strict';
// Optional rendered checks. Requires Playwright and Chromium, no login, real mail,
// extension install or network access. Run desktop/scripts/sync-shared.js first.
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const root = path.join(__dirname, '..');
const out = process.env.SENTINEL_TEST_SHOTS;
const baseline = process.argv.includes('--baseline');
const read = (file) => fs.readFileSync(path.join(root, 'extension/src/content', file), 'utf8');
const errors = [];
const results = {};
const snap = async (page, name) => {
  if (out) { fs.mkdirSync(out, { recursive: true }); await page.screenshot({ path: path.join(out, name + '.png'), animations: 'disabled' }); }
};
const inbox = (count, mode, compact) => {
  const sample = [
    ['Reed Studio', 'Shared designs for Friday', 'I added two proofs to the folder.'],
    ['Account Services', 'Confirm access today', 'Please verify your account to avoid a hold.'],
    ['North Library', 'Your holds are ready', 'Stop by anytime before Saturday.'],
    ['Parcel Desk', 'Delivery update', 'Review this attachment to pay an unexpected fee.'],
    ['Weekend Rides', 'New trail map', 'Meet at the usual entrance at eight.'],
    ['Payments and Statements', 'Statement available', 'Check the sender before sharing payment information.'],
    ['Account Services', 'Confirm access today', 'This message is a copy of your request.'],
    ['Mira Chen', 'Studio key return', 'I will put the spare in the office.']
  ];
  const rows = Array.from({ length: count }, (_, i) => {
    const [sender, subject, snippet] = sample[i % sample.length];
    return `<tr class="zA" data-n="${i}"><td class="tools">□　☆</td><td class="sender"><div class="yW"><span email="box${i === 6 ? 1 : i}@example.test" name="${sender}">${sender}</span></div></td>
      <td class="body"><span class="bog">${subject}${i === 11 ? ' extended'.repeat(35) : ''}</span><span class="y2"> - ${snippet}</span></td><td class="time">${i < 5 ? '10:0' + (9 - i) : 'Dec 15'}</td></tr>`;
  }).join('');
  return `<!doctype html><meta charset="utf-8"><style>
  *{box-sizing:border-box}body{margin:0;background:${mode === 'dark' ? '#17191e' : '#f6f8fc'};color:${mode === 'dark' ? '#eef0f5' : '#202124'};font:14px Arial,sans-serif}
  header{display:flex;align-items:center;justify-content:space-between;padding:0 22px;height:56px}header b{font-size:17px}header span{font-size:12px;opacity:.7}
  main{margin:0 12px;overflow:auto;border-radius:14px;background:${mode === 'dark' ? '#282b30' : '#fff'}}table{border-collapse:collapse;width:100%;table-layout:fixed}
  td{height:${compact ? 32 : 44}px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;border-bottom:1px solid ${mode === 'dark' ? '#383b40' : '#e2e7ee'};vertical-align:middle;padding:0 6px}
  .yW{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.sender{width:24%;font-weight:600}.tools{width:58px;text-align:center;opacity:.6}
  .time{width:78px;text-align:right;padding-right:14px;font-size:12px}.y2{opacity:.64}.bog{font-weight:600}
  tr:nth-child(3n){background:${mode === 'dark' ? '#22252a' : '#f2f6fc'}} tr:nth-child(3n) .sender,tr:nth-child(3n) .bog{font-weight:400}
  </style><header><b>Inbox</b><span>Sample messages</span></header><main><table>${rows}</table></main>`;
};

async function mail(browser, { mode = 'light', compact = false, width = 1000, count = 8, quiet = false } = {}) {
  const page = await browser.newPage({ viewport: { width, height: compact ? 326 : 430 }, colorScheme: mode,
    reducedMotion: compact ? 'reduce' : 'no-preference', serviceWorkers: 'block' });
  page.on('pageerror', (e) => errors.push(e.message));
  // Intercept the document before navigation and abort everything else.
  await page.route('**/*', (route) => route.request().isNavigationRequest()
    ? route.fulfill({ contentType: 'text/html', body: inbox(count, mode, compact) }) : route.abort());
  await page.goto('https://mail.google.com/mail/u/0/#inbox');
  await page.clock.install();
  await page.addStyleTag({ content: read('sentinel.css') });
  await page.addScriptTag({ content: read('masks.js') });
  await page.evaluate((quiet) => {
    window.sent = [];
    window.redraws = 0;
    window.clicks = 0;
    const listeners = [];
    let mailOn = false;
    window.chrome.storage = {
      sync: { get: async () => ({ emailProtection: mailOn }) }, local: { get: async () => ({ agreed: 1 }) },
      onChanged: { addListener: (f) => listeners.push(f) }
    };
    window.toggleMail = (value) => {
      const oldValue = mailOn;
      mailOn = value;
      for (const fn of listeners) fn({ emailProtection: { oldValue, newValue: value } }, 'sync');
    };
    window.initialHeight = document.querySelector('tr').offsetHeight;
    document.querySelector('table').addEventListener('click', () => window.clicks++);
    new MutationObserver((recs) => {
      for (const rec of recs) for (const n of rec.addedNodes) if (n.classList?.contains('sentinel-masks') && n.dataset.level !== 'clear') window.redraws++;
    }).observe(document.body, { subtree: true, childList: true });
    window.chrome.runtime = { getURL: () => 'chrome-extension://me/', sendMessage: async ({ emails }) => {
      window.lastScan = emails;
      window.sent.push(emails.map((m) => m.key));
      return { ok: true, results: emails.map(({ key, body, attachments = [], attachmentsTruncated }) => {
        const multi = body.includes('unexpected');
        const badge = quiet ? null : multi ? 'red' : body.includes('verify') ? 'orange' : body.includes('sender') ? 'yellow' : null;
        const threats = badge ? { scam: { badge: multi ? 'yellow' : badge, label: 'Possible impersonation' } } : {};
        if (multi) threats.malware = { badge, label: 'Dangerous attachment' };
        const reasons = badge ? [{ threat: multi ? 'malware' : 'scam', text: 'Sender check', plain: multi ? 'The attachment matches a known harmful file.' : 'The sender does not match the company named in the message.' }] : [];
        const coverage = window.legacy ? undefined : { attachmentsChecked: attachments.length, attachmentsTruncated };
        return { key: key.slice(0, 200), verdict: { threats, reasons, coverage } };
      }) };
    } };
  }, quiet);
  await page.addScriptTag({ content: read('../lib/store.js') });
  await page.addScriptTag({ content: read('handover.js') });
  await page.addScriptTag({ content: read('mail.js') });
  const advance = async (ms) => {
    for (let t = 0; t < ms; t += 250) {
      await page.clock.runFor(Math.min(ms - t, 250));
      await page.evaluate(() => new Promise((resolve) => { const c = new MessageChannel(); c.port1.onmessage = () => resolve(true); c.port2.postMessage(1); }));
    }
  };
  if (!baseline) {
    await advance(600);
    assert.equal(await page.evaluate(() => sent.length), 0, 'mail checks wait for the opt-in');
    await page.evaluate(() => toggleMail(true));
  }
  await advance(4700);
  const collect = () => page.evaluate(() => ({
    batches: sent.map((b) => b.length), keys: new Set(sent.flat()).size, longestKey: Math.max(...sent.flat().map((s) => s.length)),
    redraws, initialHeight, rows: [...document.querySelectorAll('tr.zA')].filter((r) => r.querySelector('.sentinel-masks:not([data-level="clear"])')).map((r) => +r.dataset.n),
    heights: [...new Set([...document.querySelectorAll('tr')].map((r) => r.offsetHeight))],
    masks: document.querySelectorAll('.sentinel-masks:not([data-level="clear"]) .sentinel-mask').length,
    overflow: [...document.querySelectorAll('tr .sentinel-masks')].filter((el) => {
      const m = el.getBoundingClientRect(), row = el.closest('tr').getBoundingClientRect();
      return m.left < row.left || m.right > row.right || m.top < row.top || m.bottom > row.bottom;
    }).length
  }));
  const before = await collect();
  if (quiet) {
    results.quiet = before;
    if (!baseline) assert.equal(before.keys, count, 'all rows checked even without any new mutations');
  } else {
    results[mode] = before;
    await snap(page, 'inbox-' + mode);
    if (!baseline) {
      assert.deepEqual(before.rows, [1, 3, 5]);
      assert.equal(before.redraws, 3);
      assert.deepEqual(before.heights, [before.initialHeight]);
      assert.equal(before.masks, 3);
      assert.equal(before.overflow, 0);
      assert.ok(before.longestKey < 100);
      const mark = page.locator('tr[data-n="3"] .sentinel-masks');
      assert.match(await mark.getAttribute('aria-description'), /Danger.*Warning|Danger.*Caution/);
      if (compact) assert.equal(await mark.evaluate((el) => el.getAnimations({ subtree: true }).length), 0);
      await mark.focus();
      await advance(400);
      await snap(page, 'inbox-' + mode + '-reason');
      assert.equal(await page.locator('.sentinel-mail-tip').isVisible(), true);
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('.sentinel-mail-tip').isVisible(), false);
      assert.equal(await page.evaluate(() => window.clicks), 0);
      await page.evaluate(() => {
        const snip = document.querySelector('tr[data-n="1"] .y2');
        snip.firstChild.data = snip.firstChild.data.replace('verify', 'review');
      });
      await advance(1600);
      assert.deepEqual((await collect()).rows, [3, 5], 'a recycled row loses its previous warning');
      await page.evaluate(() => document.querySelector('tr[data-n="5"] [email]').removeAttribute('email'));
      await advance(650);
      assert.deepEqual((await collect()).rows, [3], 'a non-message row has no warning');
      await page.evaluate(() => {
        document.querySelector('tr[data-n="0"] .body').insertAdjacentHTML('beforeend',
          '<span aria-label="Attachment: minutes.pdf">minutes.pdf</span><span hidden data-attachment-name="hidden.docx">hidden.docx</span>');
      });
      await advance(800);
      assert.deepEqual(await page.evaluate(() => lastScan[0].attachments), ['minutes.pdf']);
      await page.evaluate(() => {
        document.querySelector('tr[data-n="0"] .body').insertAdjacentHTML('beforeend',
          '<span class="aV3" title="Preview attachment">Summary.pdf.exe</span>' +
          '<span class="aV3" style="visibility:hidden">Other.pdf.exe</span><span class="aV3" style="opacity:0">Invisible.pdf</span>');
      });
      await advance(900);
      assert.deepEqual(await page.evaluate(() => lastScan[0].attachments), ['minutes.pdf', 'Summary.pdf.exe']);
      await page.evaluate(() => { document.querySelector('[data-attachment-name]').hidden = false; });
      await advance(900);
      assert.deepEqual(await page.evaluate(() => lastScan[0].attachments), ['minutes.pdf', 'hidden.docx', 'Summary.pdf.exe']);
      await page.evaluate(() => { document.querySelector('.aV3[style]').style.visibility = 'visible'; });
      await advance(900);
      assert.deepEqual(await page.evaluate(() => lastScan[0].attachments), ['minutes.pdf', 'hidden.docx', 'Summary.pdf.exe', 'Other.pdf.exe']);
      await page.evaluate(() => {
        document.querySelector('[data-attachment-name]').hidden = true;
        document.querySelectorAll('tr[data-n="0"] .aV3').forEach((node) => node.remove());
      });
      await page.evaluate(() => {
        const row = document.querySelector('tr[data-n="0"] .body');
        row.insertAdjacentHTML('beforeend', Array.from({ length: 256 }, (_, i) =>
          `<span class="aV3" title="minutes-${i}.pdf">File ${i}</span>`).join(' '));
      });
      await advance(1000);
      assert.deepEqual(await page.evaluate(() => [lastScan[0].attachments.length, lastScan[0].attachmentsTruncated]), [256, true]);
      const limitedRow = page.locator('tr[data-n="0"] .sentinel-mail-row:not([data-level="clear"])');
      assert.equal(await limitedRow.getAttribute('data-level'), 'partial');
      assert.match(await limitedRow.getAttribute('aria-description'), /256/);
      assert.ok((await limitedRow.boundingBox()).width >= 19);
      assert.equal((await collect()).overflow, 0);
      assert.deepEqual((await collect()).heights, [before.initialHeight]);
      await page.evaluate(() => document.querySelectorAll('tr[data-n="0"] .aV3').forEach((node) => node.remove()));
      await advance(1000);
      assert.equal(await limitedRow.count(), 0);
      await page.evaluate(() => {
        const send = chrome.runtime.sendMessage;
        chrome.runtime.sendMessage = (input) => new Promise((resolve) => {
          window.release = () => { chrome.runtime.sendMessage = send; resolve(send(input)); };
        });
        document.querySelector('tr[data-n="0"] .y2').textContent = 'verify';
      });
      await advance(800);
      const redrawsBefore = (await collect()).redraws;
      await page.evaluate(() => {
        document.querySelector('tr[data-n="0"] .y2').textContent = 'review';
        window.release();
      });
      await advance(1500);
      assert.equal((await collect()).redraws, redrawsBefore, 'late responses never paint onto a reused row');
      await page.evaluate(() => {
        document.querySelector('main').innerHTML = `<article style="padding:22px"><h2 class="hP">Delivery update</h2>
          <div class="adn ads"><div><b class="gD" email="sample@example.test">Parcel Desk</b></div>
          <div class="a3s"><p>Review this attachment to pay an unexpected fee.</p></div></div></article>`;
      });
      await advance(1200);
      const open = page.locator('.sentinel-mail-open');
      assert.equal(await open.getAttribute('data-severity'), 'Danger');
      await open.focus();
      await snap(page, 'message-' + mode);
      await page.evaluate(() => { document.querySelector('.a3s p').textContent = 'Thank you for the update.'; });
      await advance(1200);
      assert.equal(await open.count(), 0);
      assert.equal(await page.locator('.sentinel-mail-tip').count(), 0);
      const showNames = async (count, legacy = false) => {
        await page.evaluate(({ count, legacy }) => {
          window.legacy = legacy;
          const message = document.querySelector('.adn.ads');
          message.querySelector('.aQH')?.remove();
          const box = document.createElement('div');
          box.className = 'aQH';
          box.style.cssText = 'margin-top:16px;line-height:28px;font-size:12px;max-height:132px;overflow:auto';
          box.innerHTML = Array.from({ length: count }, (_, i) => {
            const name = count === 31 && i === 30 ? 'Agenda.pdf.exe' : 'Notes-' + (i + 1) + '.pdf';
            return `<span class="aV3" title="${name}" style="border:1px solid #8191a055;padding:3px 7px;border-radius:6px;white-space:nowrap">${name}</span>`;
          }).join(' ');
          message.appendChild(box);
        }, { count, legacy });
        await advance(1100);
      };
      await showNames(31, true);
      assert.equal(await page.evaluate(() => lastScan[0].attachments.at(-1)), 'Agenda.pdf.exe');
      assert.match(await open.getAttribute('aria-label'), /30 attachment names/);
      await showNames(256);
      assert.deepEqual(await page.evaluate(() => [lastScan[0].attachments.length, lastScan[0].attachmentsTruncated]), [256, false]);
      assert.equal(await open.count(), 0);
      await showNames(257);
      assert.deepEqual(await page.evaluate(() => [lastScan[0].attachments.length, lastScan[0].attachmentsTruncated]), [256, true]);
      assert.equal(await open.getAttribute('data-level'), 'partial');
      assert.match(await open.getAttribute('aria-label'), /256/);
      await open.focus();
      await advance(300);
      await snap(page, 'attachment-limit-' + mode);
      await page.evaluate(() => { document.querySelector('.a3s p').textContent = 'An unexpected fee.'; });
      await advance(1000);
      assert.equal(await open.getAttribute('data-severity'), 'Danger · Partial');
      assert.match(await open.getAttribute('aria-label'), /Danger.*256/);
      await page.evaluate(() => {
        document.querySelector('.a3s p').textContent = 'Thank you for the update.';
        document.querySelector('.aQH').innerHTML = '<span class="aV3">' + 'x'.repeat(300) + '.pdf.exe</span>';
      });
      await advance(1000);
      assert.equal(await page.evaluate(() => lastScan[0].attachments[0].length), 255);
      assert.equal(await page.evaluate(() => lastScan[0].attachments[0].endsWith('.pdf.exe')), true);
      assert.match(await open.getAttribute('aria-label'), /255/);
      await page.evaluate(() => {
        document.querySelector('.aQH').remove();
        const body = document.querySelector('.a3s');
        for (let n = 1; n <= 61; n++) {
          const a = document.createElement('a');
          a.href = 'https://example.test/' + n;
          a.textContent = 'Item ' + n;
          body.appendChild(a);
        }
      });
      await advance(1100);
      const detail = await page.evaluate(() => ({ length: lastScan[0].links.length, partial: lastScan[0].linksTruncated }));
      assert.deepEqual(detail, { length: 60, partial: true });
      assert.equal(await open.getAttribute('data-level'), 'partial');
      assert.match(await open.getAttribute('aria-label'), /every link/);
      await page.evaluate(() => {
        const send = chrome.runtime.sendMessage;
        chrome.runtime.sendMessage = (input) => new Promise((resolve) => {
          window.release = () => { chrome.runtime.sendMessage = send; resolve(send(input)); };
        });
        document.querySelector('.a3s p').textContent = 'An unexpected item.';
      });
      await advance(700);
      await page.evaluate(() => { toggleMail(false); window.release(); });
      await advance(800);
      assert.equal(await open.count(), 0, 'a late response after opt-out is ignored');
      const paused = await page.evaluate(() => sent.length);
      await page.evaluate(() => { document.querySelector('.a3s p').textContent = 'An unexpected fee.'; });
      await advance(700);
      assert.equal(await page.evaluate(() => sent.length), paused);
      await page.evaluate(() => toggleMail(true));
      await advance(1000);
      assert.equal(await open.getAttribute('data-severity'), 'Danger', 'no reload needed');
      await page.evaluate(() => toggleMail(false));
      assert.equal(await open.count(), 0, 'existing marks clear on opt-out');
    }
  }
  await page.close();
}

async function overlay(browser) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 650 } });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route(/^https?:/, (route) => route.abort());
  await page.addInitScript(() => {
    window.handlers = {};
    window.sentinelOverlay = { on: (name, fn) => { handlers[name] = fn; }, act() {}, interact() {} };
    window.reads = 0;
    const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { ...width, get() {
      if (this.classList.contains('mark') || this.id === 'marks') window.reads++;
      return width.get.call(this);
    } });
  });
  await page.goto(pathToFileURL(path.join(root, 'desktop/src/pages/overlay.html')).href);
  const data = await page.evaluate(async () => {
    await document.fonts.ready;
    const frames = (n) => new Promise((resolve) => {
      const step = () => { if (--n) requestAnimationFrame(step); else resolve(true); };
      requestAnimationFrame(step);
    });
    window.batch = (size, epoch) => {
      const marks = Array.from({ length: size }, (_, i) => ({
        k: 'row' + epoch + '-' + i, row: true, badge: i % 4 === 2 ? 'orange' : null, kind: 'scam',
        label: 'Suspicious', reason: 'This message asks for an unexpected payment.', x: 40, y: 50 + 32 * i, w: 920, h: 32
      }));
      handlers['overlay:marks']({ epoch, marks, clip: { top: 50, bottom: 626 } });
    };
    const times = [], readCounts = [];
    for (let i = 1; i <= 14; i++) {
      handlers['overlay:clear']();
      await frames(2);
      window.reads = 0;
      const start = performance.now();
      batch(40, i);
      document.getElementById('marks').getBoundingClientRect();
      times.push(performance.now() - start);
      readCounts.push(window.reads);
    }
    // Inspect the middle of a pending pulse, a title's entrance, and a mail
    // fade. Reading only settled geometry hides translation/scale coupling.
    handlers['overlay:clear']();
    const preview = [
      { k: 'pulse', x: 30, y: 116, w: 460, h: 34, pending: true },
      { k: 'arrive', x: 30, y: 265, w: 710, h: 34, badge: 'orange', kind: 'scam' },
      { k: 'mail', x: 30, y: 322, w: 840, h: 34, row: true, badge: null }
    ];
    handlers['overlay:marks']({ epoch: 71, marks: preview });
    let motionError = 0;
    const markers = [...document.querySelectorAll('#marks .mark:not(.is-out)')];
    for (const ms of [0, 20, 80, 150, 300]) {
      markers.forEach((mark) => mark.getAnimations().forEach((anim) => { anim.pause(); anim.currentTime = ms; }));
      markers.forEach((mark, i) => {
        const rect = mark.getBoundingClientRect();
        if (Number(getComputedStyle(mark).opacity) < 0.05) return;
        motionError = Math.max(motionError, Math.abs(rect.left + rect.width / 2 - preview[i]._cx),
          Math.abs(rect.top + rect.height / 2 - preview[i]._cy));
      });
    }
    handlers['overlay:clear']();
    handlers['overlay:watching']({});
    handlers['overlay:page']({ host: 'mail.google.com' });
    batch(18, 15);
    await frames(3);
    const deltas = [];
    for (let i = 0; i < 40; i++) {
      handlers['overlay:px']({ dy: -3.5, p: -3.5 * (i + 1), t: i * 16 });
      await frames(1);
      const y = new DOMMatrix(getComputedStyle(document.getElementById('marks')).transform).m42;
      deltas.push(y);
    }
    await frames(14);
    const drift = Math.abs(new DOMMatrix(getComputedStyle(document.getElementById('marks')).transform).m42 + 140);
    return { reads: Math.max(...readCounts), medianMs: times.sort((a, b) => a - b)[7], motionError, drift, jumps: deltas.filter((y, i) => i > 0 && y > deltas[i - 1]).length };
  });
  results.overlay = data;
  if (!baseline) {
    assert.ok(data.reads <= 1, 'at most one batch layout read');
    assert.ok(data.motionError < 0.5, 'decorative motion stays on target');
    assert.ok(data.drift < 0.5);
    assert.equal(data.jumps, 0);
  }
  for (const compact of [false, true]) {
    const mode = compact ? 'dark' : 'light';
    await page.setViewportSize({ width: compact ? 622 : 1000, height: compact ? 326 : 430 });
    const view = await page.evaluate((markup) => {
      handlers['overlay:clear']();
      handlers['overlay:page']({ host: 'mail.google.com' });
      const fixture = document.getElementById('fixture') || document.createElement('div');
      fixture.id = 'fixture';
      fixture.style.cssText = 'position:absolute;inset:0;display:block;';
      document.body.prepend(fixture);
      const shadow = fixture.shadowRoot || fixture.attachShadow({ mode: 'open' });
      shadow.innerHTML = markup.slice(markup.indexOf('<style>')).replace('body{', ':host{');
      const rows = [...shadow.querySelectorAll('tr')];
      const marks = rows.map((row, i) => {
        const box = row.getBoundingClientRect();
        return { row: true, k: 'message-' + i, x: box.left, y: box.top, w: box.width, h: box.height,
          badge: ({ 1: 'orange', 3: 'red', 5: 'yellow' })[i] || null, kind: i === 3 ? 'malware' : 'scam',
          label: 'Sender mismatch', reason: 'This sender address does not match the company in the message.' };
      });
      handlers['overlay:marks']({ epoch: 16, marks, clip: { top: marks[0].y, bottom: innerHeight } });
      return marks;
    }, inbox(8, mode, compact));
    await snap(page, 'desktop-' + mode);
    if (!baseline) {
      const boxes = await page.locator('#marks .mark:not(.is-out)').evaluateAll((nodes) => nodes.map((n) => {
        const r = n.getBoundingClientRect();
        return { y: r.y + r.height / 2, left: r.left, right: r.right, height: r.height };
      }));
      assert.equal(boxes.length, view.length);
      boxes.forEach((box, i) => {
        assert.ok(Math.abs(box.y - view[i].y - view[i].h / 2) < 1, 'each marker remains on its own row');
        assert.ok(box.left >= view[i].x + view[i].w - 78, 'preview stays unobscured');
        assert.ok(box.right <= view[i].x + view[i].w - 55, 'timestamp remains visible');
        assert.ok(box.height < view[i].h, 'fits a compact row');
      });
    }
  }
  await page.close();
}

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.SENTINEL_TEST_BROWSER || undefined });
  try {
    await overlay(browser);
    await mail(browser);
    await mail(browser, { mode: 'dark', width: 622, compact: true });
    await mail(browser, { quiet: true, count: 63 });
    assert.deepEqual(errors, []);
  } finally {
    console.log(JSON.stringify({ results, errors }, null, 2));
    await browser.close();
  }
})().catch((e) => { console.error(e); process.exitCode = 1; });
