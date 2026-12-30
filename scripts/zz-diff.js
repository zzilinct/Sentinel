const [a, b] = process.argv.slice(2).map((f) => JSON.parse(require('fs').readFileSync(f)));
const R = { null: 0, warn: 1, yellow: 1, orange: 2, danger: 3, red: 3 };
const up = [], down = [];
for (const k of Object.keys(a)) { const x = R[a[k]] ?? 0, y = R[b[k]] ?? 0; if (y > x) up.push(`${k}: ${a[k]} -> ${b[k]}`); if (y < x) down.push(`${k}: ${a[k]} -> ${b[k]}`); }
console.log(`COMPARED ${Object.keys(a).length}, marked before ${Object.values(a).filter(Boolean).length}, after ${Object.values(b).filter(Boolean).length}, WEAKER ${down.length}`);
down.forEach((x) => console.log('WEAKER ' + x)); up.forEach((x) => console.log('STRONGER ' + x));
