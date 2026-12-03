'use strict';
// The same 3000 small files as desktop-core-qa.ps1's MakeTree: 30 folders of 100 files each, one character each.
const fs = require('fs');
const path = require('path');
const root = process.argv[2];
for (let d = 1; d <= 30; d++) {
  const dir = path.join(root, `d${d}`);
  fs.mkdirSync(dir, { recursive: true });
  for (let f = 1; f <= 100; f++) fs.writeFileSync(path.join(dir, `f${f}.txt`), 'x');
}
