'use strict';
/**
 * The companion's manifest for Firefox, made from extension/manifest.json: for the archive (build-extension.js) and for
 * the folder the Windows app points Firefox at (desktop/scripts/sync-shared.js).
 *
 * Firefox runs the background as an event page (no service workers yet), has no externally_connectable, needs an add-on
 * id, and declares what the add-on collects.
 */
const brand = require('../server/lib/brand');

const FIREFOX_ID = `companion@${brand.apexDomain || brand.domain.replace(/^www\./, '')}`;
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
      // protection is switched on (lib/store.js askMail). Waiting for the owner: the id above, and no update_url yet.
      strict_min_version: '140.0',
      data_collection_permissions: { required: ['browsingActivity', 'websiteContent'], optional: ['personalCommunications'] }
    }
  };
  return ff;
}

module.exports = { FIREFOX_ID, firefoxManifest };
