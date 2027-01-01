'use strict';
/**
 * False alarms on large honest files nobody tuned anything on: installers and programs of well-known makers (their own
 * GitHub releases) and public reports (NASA and the Federal Library collection at archive.org). Each file goes through
 * the released checks and through these, on the same bytes, and is deleted. Nothing is run.
 *
 *   node scripts/evaluate-large-sample.js <folder of the released code> <work folder> <folder with files already used> ...
 *
 * The rule, written before the first run: at least 200 files over 25 MB, at least 40 of them PDFs, none of them among
 * the large files already on the machine (the earlier sample), and not one with a mark that the released checks do not
 * give it, or with a stronger one. Fewer files, or one new mark: the run fails. Only for GitHub's machines.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const [beforeRoot, work, ...used] = process.argv.slice(2).map((p) => path.resolve(p));
const MB = 1024 * 1024;
const LIMIT = 25 * MB;
const REPOS = `audacity/audacity obsproject/obs-studio ShareX/ShareX keepassxreboot/keepassxc laurent22/joplin obsidianmd/obsidian-releases
logseq/logseq zettlr/zettlr marktext/marktext HandBrake/HandBrake Kong/insomnia usebruno/bruno jgraph/drawio-desktop flameshot-org/flameshot
qbittorrent/qBittorrent rustdesk/rustdesk balena-io/etcher upscayl/upscayl FreeCAD/FreeCAD musescore/MuseScore OpenShot/openshot-qt JabRef/jabref
RocketChat/Rocket.Chat.Electron mattermost/desktop wireapp/wire-desktop streetwriters/notesnook standardnotes/app AppFlowy-IO/AppFlowy
toeverything/AFFiNE siyuan-note/siyuan TriliumNext/Trilium dbeaver/dbeaver beekeeper-studio/beekeeper-studio mongodb-js/compass redis/RedisInsight
portapps/brave-portable brave/brave-browser VSCodium/vscodium zed-industries/zed microsoft/PowerToys microsoft/terminal microsoft/azuredatastudio
desktop/desktop podman-desktop/podman-desktop janhq/jan Mintplex-Labs/anything-llm CherryHQ/cherry-studio jellyfin/jellyfin-media-player
jellyfin/jellyfin-desktop Heroic-Games-Launcher/HeroicGamesLauncher godotengine/godot OpenRCT2/OpenRCT2 stellarium/stellarium darktable-org/darktable
RawTherapee/RawTherapee prusa3d/PrusaSlicer bambulab/BambuStudio SoftFever/OrcaSlicer Ultimaker/Cura arduino/arduino-ide veracrypt/VeraCrypt
cryptomator/cryptomator nextcloud-releases/desktop owncloud/client duplicati/duplicati kopia/kopia rclone/rclone prometheus/prometheus
adoptium/temurin21-binaries adoptium/temurin17-binaries graalvm/graalvm-ce-builds denoland/deno oven-sh/bun electron/electron jgm/pandoc
texstudio-org/texstudio Automattic/simplenote-electron Automattic/wp-desktop ferdium/ferdium-app ramboxapp/download ProtonVPN/win-app
jitsi/jitsi-meet-electron hoppscotch/releases Foundry376/Mailspring gitextensions/gitextensions sqlitebrowser/sqlitebrowser ytmdesktop/ytmdesktop
Sonarr/Sonarr`.split(/\s+/);
// Public domain: works of the United States government. 25 from each, by identifier.
const REPORTS = ['collection:nasa_techdocs AND date:[2005-01-01 TO 2030-01-01] AND item_size:[40000000 TO 300000000]',
  'collection:NASA_NTRS_Archive AND date:[2005-01-01 TO 2030-01-01] AND item_size:[60000000 TO 300000000]',
  'collection:fedlink AND date:[2000-01-01 TO 2030-01-01] AND item_size:[40000000 TO 300000000]'];

const engine = (root) => ({ scanPath: require(path.join(root, 'desktop', 'shared', 'filescan')).scanPath, summarize: require(path.join(root, 'desktop', 'src', 'downloads')).summarize });
const engines = { before: engine(beforeRoot), after: engine(path.join(__dirname, '..')) };
const RANK = { null: 0, yellow: 1, orange: 2, red: 3 };
const rows = [];
const seen = new Set();
const sizes = new Set();
let missed = 0;

function* walk(dir) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory() && !e.isSymbolicLink()) yield* walk(full); else if (e.isFile()) { let size = 0; try { size = fs.statSync(full).size; } catch { /* gone */ } if (size > LIMIT) yield [full, size]; }
  }
}

function look(file, from) {
  const { size } = fs.statSync(file);
  if (size <= LIMIT || sizes.has(size)) return;
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const piece = Buffer.allocUnsafe(4 * MB);
  for (let n; (n = fs.readSync(fd, piece, 0, piece.length, null));) hash.update(piece.subarray(0, n));
  fs.closeSync(fd);
  const key = hash.digest('hex');
  if (seen.has(key)) return;
  seen.add(key);
  const row = { from, name: path.basename(file), mb: Math.round(size / MB) };
  for (const [when, e] of Object.entries(engines)) {
    const at = Date.now();
    const report = e.scanPath(file, row.name, { lookupHash: () => null, whole: true });
    const v = e.summarize(report, null);
    row[when] = { badge: v.badge, part: Boolean(report.part), ms: Date.now() - at, type: report.type, why: report.checks.filter((c) => c.status === 'fail' || c.status === 'warn').map((c) => `${c.id} ${c.points}: ${c.detail}`).join(' | ') };
  }
  rows.push(row);
}

async function get(url, file) {
  const r = await fetch(url, { signal: AbortSignal.timeout(300000), headers: { 'User-Agent': 'file-check-evaluation' } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  await pipeline(Readable.fromWeb(r.body), fs.createWriteStream(file));
}
const json = async (url, headers = {}) => { const r = await fetch(url, { signal: AbortSignal.timeout(60000), headers: { 'User-Agent': 'file-check-evaluation', ...headers } }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); };

async function program(repo) {
  const auth = process.env.GH_TOKEN ? { Authorization: `Bearer ${process.env.GH_TOKEN}` } : {};
  const { assets } = await json(`https://api.github.com/repos/${repo}/releases/latest`, auth);
  const fit = assets.filter((a) => a.size > LIMIT && a.size < 600 * MB && !/arm|aarch|ia32|mac|darwin|linux|symbol|pdb|debug/i.test(a.name));
  return [...fit.filter((a) => /\.(exe|msi)$/i.test(a.name)).slice(0, 2), ...fit.filter((a) => /(win|x64).*\.zip$/i.test(a.name)).slice(0, 1)]
    .map((a) => ({ from: repo, url: a.browser_download_url, name: a.name }));
}
async function report(id) {
  const { files = [] } = await json(`https://archive.org/metadata/${id}`);
  const f = files.filter((x) => /\.pdf$/i.test(x.name) && Number(x.size) > LIMIT && Number(x.size) < 200 * MB && !x.private)[0];
  return f ? [{ from: id, url: `https://archive.org/download/${id}/${encodeURIComponent(f.name)}`, name: f.name }] : [];
}

/** Each job in turn, `n` at a time; one that cannot be fetched is counted and left out. */
async function each(list, n, job) {
  const left = [...list];
  await Promise.all(Array.from({ length: n }, async () => { while (left.length) { const x = left.shift(); try { await job(x); } catch (err) { missed++; console.log(`  left out ${x.name || x}: ${err.message}`); } } }));
}
let turn = 0;
async function fetchAndLook({ from, url, name }) {
  const dir = path.join(work, String(++turn));
  fs.mkdirSync(dir, { recursive: true });
  try {
    const file = path.join(dir, path.basename(name));
    await get(url, file);
    if (!/\.zip$/i.test(name)) return look(file, from);
    const out = path.join(dir, 'in');
    fs.mkdirSync(out);
    execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', file, '-C', out], { stdio: 'ignore' });
    for (const [inner] of [...walk(out)].filter(([f]) => /\.(exe|dll|msi)$/i.test(f)).sort((a, b) => b[1] - a[1]).slice(0, 3)) look(inner, from);
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); }
}

(async () => {
  for (const dir of used) for (const [, size] of walk(dir)) sizes.add(size);
  console.log(`Large files already on this machine, left out by size: ${sizes.size}`);
  const jobs = [];
  await each(REPOS, 8, async (repo) => { jobs.push(...await program(repo)); });
  for (const q of REPORTS) {
    const u = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(q)}&fl%5B%5D=identifier&sort%5B%5D=identifier+asc&rows=60&output=json`;
    let found = [];
    try { found = (await json(u)).response.docs; } catch (err) { console.log(`  a collection did not answer: ${err.message}`); }
    const pdfs = [];
    await each(found.map((d) => d.identifier), 6, async (id) => { if (pdfs.length < 25) pdfs.push(...await report(id)); });
    jobs.push(...pdfs.slice(0, 25));
  }
  console.log(`To fetch: ${jobs.length}`);
  await each(jobs, 6, fetchAndLook);

  const kinds = {};
  for (const r of rows) kinds[r.after.type] = (kinds[r.after.type] || 0) + 1;
  const count = (when) => rows.filter((r) => r[when].badge).length;
  const fresh = rows.filter((r) => RANK[r.after.badge] > RANK[r.before.badge]);
  const pdfs = kinds.pdf || 0;
  const slow = [...rows].sort((a, b) => b.after.ms - a.after.ms)[0];
  console.log(`Fresh honest files over 25 MB: ${rows.length} from ${new Set(rows.map((r) => r.from)).size} sources (${JSON.stringify(kinds)}), ${Math.round(rows.reduce((n, r) => n + r.mb, 0) / 1024)} GB; could not be fetched: ${missed}`);
  console.log(`Marked by the released checks: ${count('before')}   by these: ${count('after')}   new or stronger: ${fresh.length}`);
  console.log(`Read whole by these: ${rows.filter((r) => !r.after.part).length}   slowest: ${slow ? `${slow.after.ms} ms (${slow.name}, ${slow.mb} MB)` : '-'}`);
  for (const r of rows.filter((x) => x.before.badge || x.after.badge)) console.log(`  ${r.before.badge || 'none'} -> ${r.after.badge || 'none'}  ${r.from} ${r.name} (${r.mb} MB)\n         ${r.after.why}`);
  console.log('\nEvery file:');
  for (const r of rows) console.log(`  ${r.after.type} ${r.mb} MB ${r.after.part ? 'part' : 'whole'} ${r.from} ${r.name}`);
  if (fresh.length || rows.length < 200 || pdfs < 40) { console.log('\nThe rule is not met.'); process.exitCode = 1; }
})();
