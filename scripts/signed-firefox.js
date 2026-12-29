'use strict';
/**
 * The newest Firefox add-on on our releases that really is one Mozilla signed: its address on stdout, or nothing.
 *
 *   node scripts/signed-firefox.js addresses.txt > signed.txt     (.github/workflows/pages.yml)
 *
 * A file's name proves nothing, and what this prints is offered on the download page and to every installed copy. So the
 * file is opened: it must hold Mozilla's signature files, and a manifest with our id and the version in its name. One
 * that does not is left out, said in the log, and the next newest is looked at.
 *
 * ponytail: the signature files are looked for, not verified; Firefox verifies them itself before it installs anything.
 */
const fs = require('fs');
const zlib = require('zlib');
const { FIREFOX_ID, newestSigned } = require('./firefox-manifest');

const SIGNATURE = ['META-INF/manifest.mf', 'META-INF/mozilla.sf', 'META-INF/mozilla.rsa'];

/** The files of a zip as { name: () => bytes }, from its own table of contents. Throws when it is not a zip. */
function unzip(buf) {
  const end = buf.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end < 0) throw new Error('it is not a zip file');
  const files = new Map();
  let at = buf.readUInt32LE(end + 16);
  for (let left = buf.readUInt16LE(end + 10); left > 0; left--) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('its table of contents is damaged');
    const [method, size, nameLen, extra, comment, start] = [buf.readUInt16LE(at + 10), buf.readUInt32LE(at + 20), buf.readUInt16LE(at + 28), buf.readUInt16LE(at + 30), buf.readUInt16LE(at + 32), buf.readUInt32LE(at + 42)];
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen);
    files.set(name, () => {
      const from = start + 30 + buf.readUInt16LE(start + 26) + buf.readUInt16LE(start + 28);
      const raw = buf.subarray(from, from + size);
      return method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: 1 << 20 }) : raw;
    });
    at += 46 + nameLen + extra + comment;
  }
  return files;
}

/** Why this file must not be offered as `version`, or '' when it may. */
function notOurs(buf, version) {
  try {
    const files = unzip(buf);
    const missing = SIGNATURE.filter((name) => !files.has(name));
    if (missing.length) return `it is not signed by Mozilla (no ${missing.join(', ')})`;
    if (!files.has('manifest.json')) return 'it has no manifest.json';
    const manifest = JSON.parse(files.get('manifest.json')().toString('utf8'));
    const id = (((manifest.browser_specific_settings || {}).gecko) || {}).id;
    if (id !== FIREFOX_ID) return `its id is ${JSON.stringify(id)}, not ours`;
    if (manifest.version !== version) return `it is version ${JSON.stringify(manifest.version)}, not the ${version} in its name`;
    return '';
  } catch (err) { return `it cannot be read: ${err.message}`; }
}

/** The address of the newest one that holds up, or ''. `load(url)` gives a file's bytes; `say(line)` is the log. */
async function pick(urls, load, say) {
  for (let left = [...urls]; ;) {
    const next = newestSigned(left);
    if (!next) return '';
    let why;
    try { why = notOurs(await load(next.url), next.version); } catch (err) { why = `it could not be downloaded: ${err.message}`; }
    if (!why) return next.url;
    say(`::warning::Not offered: ${next.url}: ${why}`);
    left = left.filter((url) => url !== next.url);
  }
}

module.exports = { notOurs, pick };

if (require.main === module) {
  const load = async (url) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error(`status ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  };
  pick(fs.readFileSync(process.argv[2], 'utf8').split(/\s+/), load, (line) => console.error(line))
    .then((url) => { if (url) console.log(url); });
}
