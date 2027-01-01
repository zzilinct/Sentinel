'use strict';
/**
 * Live scanning's -Mode hold (live-e2e.yml) alone: puts a test switch into the app BEFORE it is built on the runner, one that
 * makes its main process stand still on purpose. It is not in desktop/src, so no released build can have it.
 *
 * The run writes one line into frames.txt.do: "<n> hold <after ms> <ms>" makes the main process busy, "<n> hook" gives the overlay
 * back the mouse hook it had until 1.25.0 (setIgnoreMouseEvents with forward), "<n> asis" puts it as this commit has it.
 */
const fs = require('fs');
const path = require('path');

function testSwitch() {
  const trace = process.env.SENTINEL_OVERLAY_TRACE;
  if (!trace) return;
  const fsx = require('fs');
  const { BrowserWindow } = require('electron');
  const hooked = fsx.readFileSync(require('path').join(__dirname, 'overlay.js'), 'utf8').includes('{ forward: true }');
  const clock = () => Number(process.hrtime.bigint()) / 1e6;   // the reader's own clock (SW.Now)
  let last = '';
  setInterval(() => {
    let line = '';
    try { line = fsx.readFileSync(`${trace}.do`, 'utf8').trim(); } catch { return; }
    if (!line || line === last) return;
    last = line;
    const [, what, after, ms] = line.split(' ');
    if (what === 'hold') {
      setTimeout(function holdMain() {
        const from = clock(), end = Date.now() + Number(ms);
        while (Date.now() < end) { /* standing still */ }
        fsx.appendFileSync(trace, `# held ${from} ${clock()}\n`);
      }, Number(after));
      return;
    }
    for (const w of BrowserWindow.getAllWindows()) {
      if (!/\/overlay\.html/.test(w.webContents.getURL())) continue;
      if (what === 'tell') {   // where the reader says the pointer is
        const send = w.webContents.send.bind(w.webContents);
        w.webContents.send = (channel, p) => { if (channel === 'overlay:pointer') fsx.appendFileSync(trace, `# pointer ${JSON.stringify(p)} over ${JSON.stringify(w.getBounds())}\n`); return send(channel, p); };
      } else w.setIgnoreMouseEvents(true, what === 'hook' || hooked ? { forward: true } : {});
    }
    fsx.appendFileSync(trace, `# did ${line}\n`);
  }, 100);
}

if (require.main === module) {
  fs.appendFileSync(path.join(__dirname, '..', 'desktop', 'src', 'main.js'), `\n// TEST BUILD (scripts/hold-main.js)\n(${testSwitch})();\n`);
  console.log('this build has the test switch');
}
