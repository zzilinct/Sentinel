# Privacy map

Every way data can leave a person's device, and every place it is kept. `web/privacy.html` says the same in plain
words; when one changes, change the other. `tests/privacy-map.test.js` fails when a new outbound request appears in
the code without a line in the call-site table at the end.

Two set-ups matter:

- **Windows app (default).** The app starts its own copy of the Sentinel server on `127.0.0.1` (ports 47821 to
  47825). The app window, live scanning, download protection and a paired companion all talk to that copy. Anything
  that goes to it stays on the computer. Only the requests marked "internet" below leave it.
- **Hosted service** (not live yet; `launched` in `brand.json`). Once it is, the web app, and a companion that is not
  paired with the Windows app, talk to Sentinel's servers instead. Until then such a companion has no server at all:
  it checks with what is on the device and asks nobody.

## 1. Requests that leave the computer: Windows app

| What is sent | Where | Why | When | Can it be turned off |
|---|---|---|---|---|
| The app's version, your IP address (as for any download) | GitHub Releases (`github.com`, `objects.githubusercontent.com`) | Find and download updates | 20 s after start, then every 2 hours; the installer only when a newer version exists | No switch. Choosing a model in Settings stops downloads; checks go on |
| Your IP address | `api.github.com` releases list | List the versions (models) you can choose | At most every 6 hours, only when Settings or your account asks which versions exist | No switch |
| Your IP address | GitHub Releases | Download an older model's installer | Only when you choose that model in Settings | Do not choose one |
| Nothing about you (a plain download) | Public threat lists: `openphish.com`, `data.phishtank.com`, `feodotracker.abuse.ch`, `hole.cert.pl`, `malware-filter.gitlab.io`, `raw.githubusercontent.com` | Keep the threat lists current | Each list every 6 to 24 hours | No switch |
| A site's name (for example `example.com`), never the full link; your IP address | The domain registry IANA lists for that ending (via `data.iana.org`, once a day), or `rdap.org` | How old the site is | Delicate live scanning, and a link or page you ask to have checked (in the app a delicate scan; from the companion, on Pro and higher, every check you ask for). Never for a private window: the companion then sends `mode: fast` (`deepScan()` in `extension/src/background.js`). Delicate is off until chosen. Also, on Pro and higher, the sites of the links in a text you ask to have checked: pasted on the Check page (`/api/v1/scan/text`) or in the box of Check something on screen (`purpose: 'screen'`, taken only by the app's own server and never from a companion; the box may lie over a private window, which Sentinel cannot tell). For those, `askRegistry` in `server/lib/scan/research.js`: the registrable name only (`example.com` for `shop.example.com`), of links written with `http(s)://` or as a bare address, which two lowercase words joined by a dot with no space can look like (`margaret.family`): that name is then looked up too (`namesOf` in `server/lib/scan/texts.js`), only a registry IANA lists, never `rdap.org`, no DNS, at most 4.5 seconds, and the name is not written to the disk | Choose Fast (the default), and do not ask |
| A site's name | Your own DNS resolver | Does the site exist, does it have mail servers | Delicate live scanning, and a link or page you ask to have checked, as in the row above. Never for the links in a text | As in the row above |
| A game's place number only | `apis.roblox.com`, `games.roblox.com` (public game pages) | Know which game is being played, so ordinary game talk is not mistaken for danger | Chat safety on and a Roblox game in front. Chat safety is off until turned on | Turn chat safety off |
| The first 5 of the 40 characters of a password's SHA-1 hash, never the rest (k-anonymity; the answer is padded) | `api.pwnedpasswords.com` (Have I Been Pwned) | Warn when a new password is in a known breach | At sign-up, a password reset and a password change | No switch |
| The messages you type to an assistant, with your own key | OpenAI, Anthropic, Google or DeepSeek | The optional AI assistants | Only when you connect a key and send a message | Do not connect one, or disconnect it |
| Everything the app's own server would see | A Sentinel server you name in the app | Use a hosted Sentinel instead of the one on your computer | Only if you set a server address | Leave it unset |

Sentinel downloads a list of known harmful files, made from fingerprints published by ESET, Cisco Talos and signature-base, from its own GitHub repository, and the Windows app compares files with it on your computer.

Read on the computer and never sent from it: with live scanning on (Pro and up), in the Gmail or Outlook inbox in front,
each message row as the list shows it (sender, subject, preview). That is the rows on screen and those the page has
already loaded in the same list up to one screen above and below, so their marks are ready when the list scrolls (rows
further away, other folders and other tabs are not read, no message is opened, and the list is never scrolled or made to
load more). The rows go to the app's own server on `127.0.0.1` (`/api/v1/live/email`), are checked and discarded
(`onMail` and `Near` in `desktop/src/watch.js`). If you set a server address of your own, they go to that server.

On a search results page the app reads each result's address, title and place: the ones on screen, and those the page has
already loaded in the same column up to one screen above and below, so their marks are ready when the page scrolls
(those on screen first; results further away are not read, nothing is opened, and the page is never scrolled or made to
load more). The ones off screen get the quick check on `127.0.0.1` only: no registry is asked about them, and they are
not counted or kept in the history until they come on screen (`Next` and `checkAhead` in `desktop/src/watch.js`). They
use no live-scanning minute that a result on screen has not already used.

Also read on the computer and never sent or kept: while a results page or an inbox with marks is in front, a strip of
the page at most 160 pixels wide (the left edge of the results, from the top of the page; in an inbox, the senders' side of the
list), copied about 8 times a second, once a second when nobody touches the mouse or keyboard, and up to about 100 times
a second while the page scrolls or a mouse button is held. Each row of it becomes one brightness number at once, to tell
how far the page moved. The rows the results page's search box stands in are left out of the copy; its place is asked
when the page stands still, so a box that moves with the page can cross the strip during a scroll. Suggestions that open
under the search box are not cut from the strip, and nothing is cut when the browser does not tell Sentinel where the
box is; whatever the strip takes in then is, as above, only compared in memory and never kept or sent (`Glide` in
`desktop/src/watch.js`). When a results page or an inbox has just stopped moving, the browser is also asked what is at
the middle of the page, only so that it says its links' new places sooner: the answer is not used, kept or sent.

Check my texts (off until turned on): while Phone Link is in front with its Messages tab open, the received texts on
screen are read and judged on the computer (`server/lib/scan/texts.js`). Of a text, only the web addresses in it go to the
link check, also those written without `https://`. They are not opened, looked up with a registry or DNS, kept in the history or counted as live-scanning
time (`desktop/src/chatwatch.js`).

Never sent from the Windows app: page contents, what you type, chat messages, texts, emails, screenshots, file
contents, clipboard text, your history, the addresses you visit or have checked (outside the site name of section 1), crash
reports or analytics. There are none of the last two. The app never opens a suspicious page from your computer
(`RESEARCH_ENABLED=0` in `desktop/src/server.js`).

## 2. Requests that leave the browser: companion

Nothing in this table that concerns a page, a search result, a link, an email or the threat list happens before the person
says yes on the companion's settings page (`extension/src/options.html#data`; `agreed()` in `extension/src/lib/store.js`,
checked again in `apiFetch()` and `refreshList()`). Firefox's own question counts as that yes only where Mozilla says it is
shown: an ordinary first install in Firefox 140 or later, 142 on Android (`firefoxAsked()` in `extension/src/background.js`).
Loaded by hand, put there by a policy or updated, the companion asks for itself.
Before the yes only the look, the account and the app's own confirmed list may be asked of a Windows app that is already
connected. The answer is kept in `storage.local`, never synced. `tests/companion-consent.test.js` and
`scripts/verify-web/80-companion-consent.js` prove it.

| What is sent | Where | Why | When | Can it be turned off |
|---|---|---|---|---|
| The site and path of each page you open. The part after `?` only when local signs say the site may not be what it seems (a raw IP, a punycode name, a name and password in the address, another address in the query, or an earlier flagged verdict for the site), never from a private window. The part after `#` never (`sendable()` and `looksOff()` in `extension/src/background.js`) | Your scanner: the Windows app on `127.0.0.1` once paired; before that, nobody (Sentinel's servers once they are live) | Check the page | Signed in, live scanning on | Live scanning switch in the companion |
| The addresses of search results, links in web chats, a link your pointer rests on, trimmed the same way. For the link your pointer rests on, also the words shown on that link (up to 120 characters), never from a private window. On Gmail and Outlook on the web such a link is part of an email, so neither goes unless email protection is on and, in Firefox, allowed (`mayMail()` in `extension/src/background.js`); without that this device alone answers. Other webmail sites are treated like any page. Before Sentinel 1.23.10 the companion sent both from Gmail and Outlook without that switch | Your scanner | Marks beside them; a link whose words name a different site gets a warning | Signed in, live scanning on | Live scanning switch; on Gmail and Outlook also the Email protection switch |
| For a page whose address already looks suspect (on a free hosting service, or scored 8 or more), after it has loaded: four facts read on your computer, namely whether the page has a password box, whether the form holding it sends it to another site, whether the page is one window-sized frame, and the name of the protected brand its title says (one of Sentinel's own list of company names, or none). Only when the page shows at least one of them, never from a private window | Your scanner | A page that asks for a password under another company's name on a free service gets a warning; the server never opens the page | Signed in, live scanning on | Live scanning switch |
| `mode: fast` or `mode: delicate` | Your scanner | Which checks to run | Every check | Fast is the default; Delicate is a choice in Settings |
| Sender, reply-to, subject, a text excerpt (an opened email: up to 6,000 characters), link addresses, attachment names (also the ones the inbox list shows on a row; never the files) | Your scanner | Masks in Gmail and Outlook on the web | Email protection on (off until turned on), Pro and up, also in a private window the companion is allowed in. The scanner keeps nothing from any email it checks this way | Email protection switch |
| A link you choose to scan or report, or a site you trust or block. The link goes as it is, with the part after `?`; a scan from a private window goes without it, as `mode: fast` and `private: true`, and is not written to the history | Your scanner, which on Pro and higher then asks the registry and the DNS about the site's name (section 1), never for a private window | What you asked for | Only when you ask | Do not ask |
| Your sign-in token | Your scanner | Know your plan and allowances | Every 15 minutes while signed in; the threat list every hour | Sign out |
| Nothing about you is sent. The companion downloads one public file, the threat list: every host on the lists Sentinel reads, as a sorted file the same for everybody (`threats.bin` on the `threat-list` branch of Sentinel's repository, made daily by `.github/workflows/threat-list.yml`). The request carries no cookie, no account and nothing about you; it asks again only whether the file changed (an `If-None-Match` header holding the file's own tag) | `raw.githubusercontent.com` (GitHub) | Check a listed site or a copy of a well-known brand on this device, with no scanner. An address found this way is answered there and is not sent to a scanner. A listed site you open by hand can still receive your browser's own request before the block page replaces it, as any site you visit does | The hourly alarm, signed in or not | Live scanning switch |
| Nothing about you beyond what any download shows (your IP address, the browser's name). Firefox itself asks, not the companion's code | `zzilinct.github.io/Sentinel/firefox-updates.json`, then GitHub Releases (`update_url` in `scripts/firefox-manifest.js`) | Offer a newer signed companion | About once a day, only in Firefox and only for a companion installed there for good | Automatic updates in Firefox's add-on settings |
| The companion's settings (switches, marks level, motion level, a server address of your own), never the sign-in token, the account or the password hashes | The browser maker's own sync service, by the browser itself (`storage.sync`) | The same settings on your other computers | Only if you have your browser's sync on | Your browser's sync settings |
| Nothing (asks for the look) | `127.0.0.1:47821` | Use the theme chosen in the Windows app | When one of the companion's own pages opens | No switch, never leaves the computer |
| That its marks are drawn on the results page or inbox list you are looking at: a SHA-256 hash of the page's address, the browser's name, whether the window is private, how many red, orange and yellow marks there are, and your Marks beside links choice | The Windows app on `127.0.0.1`, only when it paired the companion, never Sentinel's servers | The app's own marks stand back, so there is one mark per result | Every 2.5 seconds while a marked results page or inbox is on screen in the window in front. Held in memory for 6 seconds, never written down | Live scanning switch in the companion; never leaves the computer |

Never sent from the companion: page text, the page's title (it is matched on your computer against a list of company names, and only a matched name goes), what you type, passwords (the password alarm keeps a salted hash on the
computer), web chat messages, copied text, your browsing history.

## 3. Requests from the website and web app

Every request goes to the site it was loaded from (`/api/v1/...`, its own fonts, scripts and 3D models), with one
exception: the download page asks `api.github.com` for the newest version number. No analytics, trackers, ads,
crash reporters, third-party fonts or third-party scripts. GitHub Pages, which serves the public site, logs visitors'
IP addresses under GitHub's own policy.

**Check a phone number (`/number`, `web/assets/js/numbercheck.js`).** Sends nothing. The number is read in the page from its own digits and
from tables inside the script (ITU-T E.164 calling codes, the North American area codes of NANPA, the UK numbering plan
of Ofcom, the Australian plan of the ACMA, and the plans of New Zealand (MBIE and the NAD), Ireland (ComReg), India
(DoT, as set out by TRAI), Nigeria (NCC) and the Philippines (ITU lists)): the facts of those plans were typed in, no list or data file was copied, and
no scam-number list is used. `tests/numbercheck.test.js` fails if the script gains a `fetch`, a beacon or a local-storage
write. Two tab-storage hand-overs (`sessionStorage`, removed as read): `sentinel:number` from the app's Check page to
`/number`, and `sentinel:from` from `/number` to the text scan's sender box, only when its link is pressed. A message's
words reach a server only through the existing text scan (section 4), after the person presses Check. On the public site
the link leads to `/text`, which sends nothing. The link to the recovery guide on `/number`, `/call` and `/text` carries
what was ticked behind the `#` (`/recover#happened=card`), which a browser does not send. So does the
companion since 1.7.2; 1.7.1 and older open `/recover?happened=password`, so there that word reaches the site it opens. The
Windows app opens its own copy of the page, and the companion opens that copy when it is paired with the app: both behind a
`?`, to the app's server on the same computer, so nothing leaves it.

**Check a text message (`/text`, `web/assets/js/textcheck.js`, public site only).** Sends nothing. The message and its
sender are judged in the page by the app's own rules (`server/lib/scan/textanswer.js`), built into `assets/js/engine.js`
by `scripts/build-static.js`. That file fetches its two word lists (`words.txt.gz`, `wellknown.txt.gz`) from the same
site, the same for everybody, as "Try a link" does. Links in the message are read by address only: not opened, not
looked up. Nothing is stored. `tests/textpage.test.js` runs the built file and fails if it asks for anything else. Where
there is a server, `/text` leads to the app's Check page instead.

## 4. Requests from the hosted service (Sentinel's servers)

| What is sent | Where | Why | When |
|---|---|---|---|
| The page's address without the part after `?` (live scanning) or as given (a pasted link) | The site being checked | Research: read the page | Delicate scans only. From Sentinel's servers, never from your device. Nothing from your browser session |
| A site's name | Its domain registry, DNS | How old it is, does it resolve | Delicate scans. On Pro and higher also the links of a text you paste into the text scan: the registry only, never DNS, the site or Google Safe Browsing |
| The address being checked | Google Safe Browsing | A second opinion | Delicate scans only, and only if the operator sets a key; capped per day. Never in a fast scan, never in the Windows app |
| Your email address and the message | Resend | Account emails (confirm, reset) | When one is sent |
| A one-time sign-in code | Google | "Continue with Google" | Only when you choose it |
| As in section 1 | Threat lists, Have I Been Pwned, AI providers | As in section 1 | As in section 1 |

## 5. What is kept, where, and for how long

On the person's own computer (Windows app, `%APPDATA%\Sentinel`), never sent:

| What | How long |
|---|---|
| Account, settings, scan history, trusted and blocked sites (the app's own server database) | As in the hosted table below; the database never leaves the computer |
| `settings.damaged.json` and `settings.damaged.2.json`, `defense.damaged.json` and `defense.damaged.2.json`: a settings file or Defense log that could not be read any more, put aside instead of being written over | Until you delete them or remove Sentinel's data |
| `logs/watch.log`: time, browser, verdict and address of each checked page, without the part after `?` or `#`. Never a private window, never a hovered link | Rolling, emptied past 512 KB |
| Defense: its log (`defense.json`: name, path, fingerprint, what was found and done; for a startup command or scheduled task that runs out of sight and can fetch from the internet, its name and the site it names, never the command itself), startup programs it found clean (`defense-vetted.json`: path, size and date), and which startup entries it has seen (`defense-entries.json`: scrambled codes only) | The log: the last 200 lines. The others: the last 400 and 2,000 |
| Ransomware guard: programs you let go on (path, size and date), a program it paused until you answer (path, process number, how many files). Never a file or folder name; the 512 bytes it looks at in a changed file are dropped at once. Never sent | The first until you choose Ask again, the second until you answer |
| Up to three hidden decoy files (`!Sentinel decoy, safe to ignore.rtf`, 331 bytes, the text says what it is), one each in Documents, Pictures and Desktop. None in a folder OneDrive, Dropbox, Google Drive, iCloud or a similar program syncs, and none while Windows' own Controlled folder access is on. A person can see one by showing hidden files, and can delete it | Until the ransomware guard is switched off or Sentinel is uninstalled |
| `logs/app.log` (it also names the startup entries and scheduled tasks Defense looked at), the server's log | Rolling, 1 MB and 2 MB |
| Exposure alerts: a keyed hash of each site and calendar day | 14 days; alerts 30 days. Off until turned on |
| Your sites: a hashed day count per site, then the plain site name after three days in a month | Until removed. On by default, only on the computer's own server, never sent |
| Run guard (`runguard-known.json`): the place, size and dates of each unknown program it checked as it started and found clean. | 60 days after it was last checked. On by default |
| Week counters (numbers only) | 35 days |
| Which minutes live scanning ran (no addresses) | 8 days |
| Accounts file repair copies | 7 days |

On the hosted service (when live), tied to an account:

| What | Why | How long |
|---|---|---|
| Email, name, password hash, theme and accent | The account | Until deleted |
| Scan history (what was checked, when, the result; flagged live results only) | History page | 30 days |
| Which minutes live scanning ran (no addresses) | Weekly allowance | 8 days |
| Weekly usage counters, Your week counters | Allowances, Your week | 35 days |
| Sessions (browser name, IP, last use) | Signed-in devices | Until ended, 12 hours to 90 days idle |
| Security log with IP | Misuse | 180 days |
| Reports | Shared threat confirmation | Linked to you until the account is deleted |
| Exposure alert hashes | Exposure alerts (opt-in) | 14 and 30 days |
| AI keys, encrypted | Assistants | Until disconnected |

Not tied to anyone: research cache by hashed address (3 days), verdict cache by site name, threat
lists.

Server logs: no access log (`deploy/Caddyfile` has none). The server writes only error lines with the method and the
path, never the part after `?`, a request body, an address being checked, a message or an email address
(`server/index.js`, `server/routes/scan.routes.js`, `server/lib/mailer.js`). Docker keeps at most 3 files of 5 MB per
service (`deploy/docker-compose.yml`), oldest dropped first. `SENTINEL_LOG=1` adds one line per request with the path
only; it is off by default.

## 6. Defaults that were changed for 1.21.1

- Companion: live checks are Fast unless Delicate is chosen in its Settings (before: Delicate for every Pro plan).
- Companion: email protection is off until turned on (before: on).
- Companion: sends a page's site and path only; the part after `?` only when local signs say the site may not be what it seems; the part after `#` never.
- Companion: choosing Delicate says, while it is chosen, that the registry is asked how old each site is and that the site is not opened. Before the hosted service goes live the note must also say that its servers open the page and may ask Google Safe Browsing.
- Server: Google Safe Browsing is asked only in a delicate scan (before: every scan, when a key was set).
- Server: a client that names no mode gets Fast (before: Delicate for Pro and up).
- Server: which minutes live scanning ran is kept 8 days (before: 21).
- Hosted: no access log (before: every request's address, IP and browser, kept without limit); logs capped at 15 MB per service.
- Scan history is kept 30 days (before: 90), on the hosted service and on the computer.
- Companion: once, after this update, the popup tells someone who never chose that email checking is now off, with a button to turn it back on.
- Windows app: `watch.log` no longer keeps the part of an address after `?` or `#`.
- The server's "email not configured" log line no longer names the recipient; a failed scan's log line no longer
  carries the query.

## 7. Call sites

Every outbound request in the code, as a fingerprint: the file, the function it sits in, the call, and its target
(the URL constant up to its first variable part, or the expression the address comes from). `tests/lib/request-sites.js`
finds them: `fetch`, `http(s).get`, `.request`, `dns` lookups, `WebSocket`, `sendBeacon`, `XMLHttpRequest` and the
update check. A new request, or one swapped, moved or pointed elsewhere, fails `tests/privacy-map.test.js` until this
table and the tables above say where it goes.

| File | Function | Call | Target | Goes to |
|---|---|---|---|---|
| `desktop/src/chatwatch.js` | `getJson` | `https.get` | `url` | Roblox public game pages, by place number (chat safety on) |
| `desktop/src/main.js` | `apiOnce` | `fetch` | `${ORIGIN}${pathname}` | The app's own server on 127.0.0.1, or a server address you set |
| `desktop/src/main.js` | `requestDeviceToken` | `fetch` | `${ORIGIN}/api/v1/auth/device` | The app's own server on 127.0.0.1 (this computer's account) |
| `desktop/src/models.js` | `getJson` | `fetch` | `url` | GitHub API: the releases list (a model you choose) |
| `desktop/src/models.js` | `install` | `fetch` | `exe.browser_download_url` | GitHub Releases: a model's manifest and installer (a model you choose) |
| `desktop/src/models.js` | `install` | `fetch` | `manifest.browser_download_url` | GitHub Releases: a model's manifest and installer (a model you choose) |
| `desktop/src/updater.js` | `check` | `autoUpdater.checkForUpdates` | `(none)` | GitHub Releases: update checks, every 2 hours |
| `extension/src/background.js` | `appLook` | `fetch` | `${APP_ORIGIN}/api/v1/look` | 127.0.0.1:47821, the Windows app (the look, and whether the app is here for the companion's sign-in links) |
| `extension/src/lib/device.js` | `refreshList` | `fetch` | `listUrl` | `raw.githubusercontent.com`: the public threat list file, hourly, only whether it changed (the companion keeps the file in the browser's cache) |
| `extension/src/lib/api.js` | `apiFetch` | `fetch` | `${apiBase}${path}` | The companion's scanner: 127.0.0.1 once paired; none before that until Sentinel's servers are live |
| `server/lib/auth.js` | `googleExchange` | `fetch` | `https://oauth2.googleapis.com/token` | Google (only "Continue with Google") |
| `server/lib/mailer.js` | `send` | `fetch` | `https://api.resend.com/emails` | Resend (hosted account emails) |
| `server/lib/models.js` | `refresh` | `fetch` | `https://api.github.com/repos/` | GitHub API: releases list, at most every 6 hours |
| `server/lib/scan/feeds.js` | `(top level)` | `fetch` | `url` | Public threat lists |
| `server/lib/scan/netguard.js` | `guardedLookup` | `dns.lookup` | `hostname` | DNS, for the page being researched (hosted only) |
| `server/lib/scan/netguard.js` | `requestOnce` | `lib.request` | `target` | The page being researched (hosted only; off in the Windows app) |
| `server/lib/scan/research.js` | `dnsRecord` | `dns[method]` | `host` | DNS: the site name (delicate only) |
| `server/lib/scan/research.js` | `fetchRdap` | `fetch` | `${base}domain/${encodeURIComponent(regis` | The domain registry for the site name (delicate, and a text you ask about) |
| `server/lib/scan/research.js` | `rdapBase` | `fetch` | `https://data.iana.org/rdap/dns.json` | IANA: which registry answers for each ending (once a day) |
| `server/lib/scan/safebrowsing.js` | `lookup` | `fetch` | `https://safebrowsing.googleapis.com/v4/threatMatches:find` | Google Safe Browsing (hosted, only with a key) |
| `server/lib/security.js` | `breachedPassword` | `fetch` | `https://api.pwnedpasswords.com/range/` | Have I Been Pwned: 5 of the 40 characters of a SHA-1 hash |
| `server/routes/ai.routes.js` | `callUpstream` | `fetch` | `url` | The AI provider you connected |
| `web/assets/js/app.js` | `fetchOnce` | `fetch` | `src` | The site's own scripts (is it offline?) |
| `web/assets/js/app/settings.js` | `whatsNewBlock` | `fetch` | `/assets/release-note.json` | The site's own release note |
| `web/assets/js/download.js` | `(top level)` | `fetch` | `https://api.github.com/repos/` | api.github.com (newest version number) |
| `web/assets/js/home.js` | `(top level)` | `fetch` | `/api/v1/demo/examples` | The site's own /api/v1/demo |
| `web/assets/js/home.js` | `(top level)` | `fetch` | `/api/v1/demo/scan` | The site's own /api/v1/demo |
| `web/assets/js/look-app.js` | `sync` | `fetch` | `/api/v1/account/look` | The site's own /api/v1/account/look |
| `web/assets/js/site.js` | `(top level)` | `fetch` | `/api/v1/auth/me` | The site's own /api/v1 |
| `web/assets/js/ui.js` | `api` | `fetch` | `/api/v1` | The site's own /api/v1 |

Bundles, held by their count of calls (their minified names change with each build):

| Bundle | Calls | Goes to |
|---|---|---|
| `web/assets/js/mask3d.js` | 3 | The site's own 3D models (three.js loaders) |
