'use strict';
/**
 * The Office macro sign (filescan F09) on honest installer packages (.msi), fetched from their makers' own GitHub
 * releases, looked at and deleted. Nothing is run or installed.
 *
 *   node scripts/evaluate-msi.js why <work folder>             where the sign comes from, in the packages known to have it
 *   node scripts/evaluate-msi.js sample <work folder> [<code before>]   the count on a sample nobody has looked at
 *
 * The rule, written before the first count: of at least 60 honest packages, one per project, none among those already
 * looked at, at most 1 is marked by this sign. Only for GitHub's machines.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const [task, work, before] = process.argv.slice(2);
const KNOWN = ['keepassxreboot/keepassxc', 'adoptium/temurin21-binaries', 'adoptium/temurin17-binaries'];
const FRESH = `ArduPilot/MissionPlanner Azure/azure-cli ChatGPTNextWeb/NextChat ClementTsang/bottom Devolutions/devolutions-gateway EpicenterHQ/epicenter
Kitware/CMake OpenSC/OpenSC PowerShell/PowerShell PowerShell/Win32-OpenSSH Velocidex/velociraptor VirtusLab/scala-cli Yubico/yubioath-flutter
alacritty/alacritty aws/aws-sam-cli bell-sw/Liberica canonical/multipass chocolatey/ChocolateyGUI chocolatey/choco cjpais/Handy cli/cli
cloudflare/cloudflared containers/podman cyanfish/naps2 dolthub/dolt espeak-ng/espeak-ng fleetdm/fleet glpi-project/glpi-agent grafana/k6
ibmruntimes/semeru17-binaries ibmruntimes/semeru21-binaries icsharpcode/ILSpy jenkinsci/jenkins kovidgoyal/calibre lencx/ChatGPT lencx/Noi
lookup-foundation/RevitLookup mackerelio/mackerel-agent mickem/nscp microsoft/WSL microsoft/go-sqlcmd mongodb-js/mongosh mozilla-mobile/mozilla-vpn-client
neovim/neovim netbirdio/netbird netdata/netdata newrelic/infrastructure-agent nextcloud-releases/talk-desktop nsacyber/HIRS nushell/nushell
open-telemetry/opentelemetry-collector-releases osquery/osquery postgresql-interfaces/psqlodbc prometheus-community/windows_exporter pyrevitlabs/pyRevit
saltstack/salt sbt/sbt scala/scala spacedriveapp/spacedrive starship/starship stefankueng/CryptSync stefankueng/grepWin torakiki/pdfsam tporadowski/redis
tw93/Pake vectordotdev/vector wixtoolset/wix zellij-org/zellij`.split(/\s+/);

const headers = { 'User-Agent': 'file-check-evaluation', ...(process.env.GH_TOKEN ? { Authorization: `Bearer ${process.env.GH_TOKEN}` } : {}) };
async function packages(repo, most) {
  const r = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=6`, { headers });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const all = (await r.json()).filter((x) => !x.prerelease).flatMap((x) => x.assets).filter((a) => /\.msi$/i.test(a.name) && !/arm|aarch/i.test(a.name) && a.size < 400e6);
  return all.slice(0, most).map((a) => ({ repo, name: a.name, url: a.browser_download_url }));
}
async function fetched({ url, name }, job) {
  const dir = fs.mkdtempSync(path.join(work, 'p-'));
  try {
    const file = path.join(dir, path.basename(name));
    const r = await fetch(url, { headers: { 'User-Agent': headers['User-Agent'] } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    await pipeline(Readable.fromWeb(r.body), fs.createWriteStream(file));
    await job(file);
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
}

/** An OLE file's own list of what is in it: [{ name, type, clsid, size, sectors }], and where a byte belongs. */
function contents(buf) {
  const shift = buf.readUInt16LE(30), size = 1 << shift, at = (s) => (s + 1) * size;
  const fatSectors = [];
  for (let i = 0; i < 109; i++) { const s = buf.readUInt32LE(76 + i * 4); if (s < 0xfffffffa) fatSectors.push(s); }
  for (let d = buf.readUInt32LE(68); d < 0xfffffffa;) { for (let i = 0; i < size / 4 - 1; i++) { const s = buf.readUInt32LE(at(d) + i * 4); if (s < 0xfffffffa) fatSectors.push(s); } d = buf.readUInt32LE(at(d) + size - 4); }
  const next = (s) => buf.readUInt32LE(at(fatSectors[Math.floor(s / (size / 4))]) + (s % (size / 4)) * 4);
  const chain = (s) => { const list = []; while (s < 0xfffffffa && list.length < 1e6) { list.push(s); s = next(s); } return list; };
  const entries = [];
  const owner = new Map();
  const dir = chain(buf.readUInt32LE(48));
  for (const s of dir) { owner.set(s, '(the directory)'); for (let o = at(s); o < at(s) + size; o += 128) {
    const n = buf.readUInt16LE(o + 64);
    if (!n) continue;
    const raw = buf.toString('utf16le', o, o + n - 2);
    // Windows Installer writes two letters into one for the names of its tables.
    const abc = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz._';
    const name = [...raw].map((c) => { const v = c.charCodeAt(0); return v >= 0x3800 && v < 0x4800 ? abc[(v - 0x3800) & 63] + abc[(v - 0x3800) >> 6] : v >= 0x4800 && v < 0x4840 ? abc[v - 0x4800] : v === 0x4840 ? '!' : c; }).join('');
    const e = { name: JSON.stringify(name), type: buf[o + 66], clsid: buf.toString('hex', o + 80, o + 96), size: buf.readUInt32LE(o + 120) };
    entries.push(e);
    if (e.type === 5 || (e.type === 2 && e.size >= buf.readUInt32LE(56))) for (const x of chain(buf.readUInt32LE(o + 116))) owner.set(x, e.type === 5 ? '(the small streams)' : e.name);
  } }
  return { entries, where: (o) => owner.get(Math.floor(o / size) - 1) || '(no stream)' };
}

const SIGNS = { project: /_vba_project|vba\x00|macros\//gi, runs: /auto_?(?:open|exec|close|exit|new)|document_(?:open|close|new)|workbook_(?:open|activate|beforeclose)/gi, reaches: /urldownloadtofile|wscript\.shell|shellexecute|powershell/gi };
const shown = (s) => s.replace(/[^\x20-\x7e]/g, '.');
function why(label, file) {
  const buf = fs.readFileSync(file);
  const { entries, where } = contents(buf);
  const latin = buf.toString('latin1');
  const root = entries.find((e) => e.type === 5);
  console.log(`\n${label}: ${buf.length} bytes, root ${root && root.clsid}, ${entries.length} entries, a part named VBA: ${entries.some((e) => /vba/i.test(e.name))}`);
  for (const [sign, rx] of Object.entries(SIGNS)) {
    const hits = [...latin.matchAll(rx)];
    console.log(`  ${sign}: ${hits.length}`);
    const perWord = {};
    for (const m of hits) {
      const word = shown(m[0].toLowerCase());
      if ((perWord[word] = (perWord[word] || 0) + 1) > 4) continue;
      console.log(`    "${word}" at ${m.index} in ${where(m.index)}: ${shown(latin.slice(Math.max(0, m.index - 48), m.index + 48))}`);
    }
  }
}

(async () => {
  fs.mkdirSync(work, { recursive: true });
  if (task === 'why') {
    for (const repo of KNOWN) for (const p of await packages(repo, 3)) await fetched(p, (file) => why(`${repo} ${p.name}`, file));
    const installed = path.join(process.env.SystemRoot, 'Installer');
    for (const f of fs.readdirSync(installed).filter((x) => /\.msi$/i.test(x))) {
      const file = path.join(installed, f);
      if (fs.statSync(file).size > 500e6) continue;   // longer than a text can be
      const text = fs.readFileSync(file, 'latin1');
      if (/_vba_project|vba\x00|macros\//i.test(text)) why(`installed ${f}`, file);
    }
    return;
  }
  const engine = (root) => ({ scanPath: require(path.join(root, 'desktop', 'shared', 'filescan')).scanPath, summarize: require(path.join(root, 'desktop', 'src', 'downloads')).summarize });
  const engines = { ...(before ? { before: engine(path.resolve(before)) } : {}), now: engine(path.join(__dirname, '..')) };
  const installed = new Set();
  const dir = path.join(process.env.SystemRoot, 'Installer');
  for (const f of fs.readdirSync(dir)) try { installed.add(fs.statSync(path.join(dir, f)).size); } catch { /* gone */ }
  const rows = [];
  const seen = new Set();
  for (const repo of FRESH) {
    try {
      const [p] = await packages(repo, 1);
      if (!p) { console.log(`  no package: ${repo}`); continue; }
      await fetched(p, (file) => {
        const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
        if (seen.has(hash) || installed.has(fs.statSync(file).size)) { console.log(`  looked at before: ${repo} ${p.name}`); return; }
        seen.add(hash);
        const row = { label: `${repo} ${p.name}` };
        for (const [when, e] of Object.entries(engines)) {
          const report = e.scanPath(file, p.name, { lookupHash: () => null, whole: true });
          const f09 = report.checks.find((c) => c.id === 'F09');
          row[when] = { badge: e.summarize(report, null).badge, sign: f09.points, detail: f09.detail, type: report.type };
        }
        rows.push(row);
      });
    } catch (err) { console.log(`  left out ${repo}: ${err.message}`); }
  }
  console.log(`Fresh honest packages: ${rows.length}`);
  for (const when of Object.keys(engines)) console.log(`  ${when}: with the macro sign ${rows.filter((r) => r[when].sign).length}, marked by it ${rows.filter((r) => r[when].badge && r[when].sign).length}, marked at all ${rows.filter((r) => r[when].badge).length}`);
  for (const r of rows) console.log(`  ${r.label}: ${Object.keys(engines).map((w) => `${w} ${r[w].badge || 'none'} ${r[w].sign ? `(${r[w].sign}: ${r[w].detail})` : ''}`).join('; ')}`);
  if (rows.length < 60 || rows.filter((r) => r.now.badge && r.now.sign).length > 1) { console.log('The rule is not met.'); process.exitCode = 1; }
})();
