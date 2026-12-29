'use strict';
/**
 * The companion's manifest for Firefox, made from extension/manifest.json: for the archive (build-extension.js) and for
 * the folder the Windows app points Firefox at (desktop/scripts/sync-shared.js).
 *
 * Firefox runs the background as an event page (no service workers yet), has no externally_connectable, needs an add-on
 * id, and declares what the add-on collects.
 */

// Neither of these may ever change once a version is signed. Mozilla knows the add-on by this id for good (it is a name,
// not an address: nothing is asked of that domain), and an installed copy looks for updates only at the address it was
// built with. So both are written out here, not read from brand.json.
const FIREFOX_ID = 'companion@usesentinel.net';
const UPDATE_FILE = 'firefox-updates.json';
const UPDATE_URL = `https://zzilinct.github.io/Sentinel/${UPDATE_FILE}`;
const MIN_FIREFOX = '140.0';

function firefoxManifest(base) {
  const ff = JSON.parse(JSON.stringify(base));
  delete ff.minimum_chrome_version;
  delete ff.externally_connectable;
  delete ff.incognito;   // Chrome needs "split" to show the block page in a private window; Firefox has no such mode
  ff.background = { scripts: ['src/background.firefox.js'] };
  ff.browser_specific_settings = {
    gecko: {
      id: FIREFOX_ID,
      // 140 is the first with Firefox's own question about what an add-on sends. Email is asked for apart, when email
      // protection is switched on (lib/store.js askMail).
      strict_min_version: MIN_FIREFOX,
      update_url: UPDATE_URL,
      data_collection_permissions: { required: ['browsingActivity', 'websiteContent'], optional: ['personalCommunications'] }
    }
  };
  return ff;
}

// A signed add-on on a release, as .github/workflows/sign-firefox.yml names it.
const SIGNED = /^https:\/\/github\.com\/zzilinct\/Sentinel\/releases\/download\/[^/]+\/sentinel-companion-firefox-(\d+\.\d+\.\d+)\.xpi$/;

/** The newest signed add-on among these addresses: { version, url }, or null. */
function newestSigned(urls) {
  return urls.map((url) => ({ url, version: (SIGNED.exec(url) || [])[1] })).filter((s) => s.version)
    .sort((a, b) => b.version.localeCompare(a.version, 'en', { numeric: true }))[0] || null;
}

/** What Firefox reads at UPDATE_URL. With nothing signed it is valid and offers nothing. */
function updateFile(signed) {
  const updates = signed ? [{ version: signed.version, update_link: signed.url, applications: { gecko: { strict_min_version: MIN_FIREFOX } } }] : [];
  return `${JSON.stringify({ addons: { [FIREFOX_ID]: { updates } } }, null, 2)}\n`;
}

module.exports = { FIREFOX_ID, UPDATE_FILE, UPDATE_URL, firefoxManifest, newestSigned, updateFile };
