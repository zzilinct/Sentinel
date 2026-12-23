'use strict';
// TEMPORARY, see import.ps1.
const fs = require('fs');
const config = require('../../server/config');
const feeds = require('../../server/lib/scan/feeds');
const began = Date.now();
feeds._test.refreshInBackground({ log: true }).then((m) => {
  const u = process.resourceUsage();
  const size = fs.statSync(config.dbPath.replace(/\.db$/, '-feeds.db')).size;
  console.log(`RESULT ok ${m.ok} ${m.error || ''} in ${Math.round((Date.now() - began) / 1000)} s, peak memory ${Math.round(u.maxRSS / 1024)} MB, processor ${Math.round((u.userCPUTime + u.systemCPUTime) / 1e6)} s, file ${Math.round(size / 1048576)} MB, writes ${u.fsWrite}`);
  process.exit(0);
});
setInterval(() => {}, 1000);
