# Sentinel

**Unmask the internet.** Real-time scam, virus and malware protection for search results, email and downloads.
Website: **[zzilinct.github.io/Sentinel](https://zzilinct.github.io/Sentinel/)** (`site` in [brand.json](brand.json)). The planned domain in that file is not Sentinel's yet: nothing shipped trusts, asks or links it until `launched` is true.

Sentinel marks risky links with three masks, each coloured by severity:

| Mask | Threat | Yellow | Orange | Red |
|---|---|---|---|---|
| Smiling mask | **Scam** | Suspicious | Likely scam | Confirmed scam |
| Mask with spores | **Virus** | Possible virus | Likely virus | Virus detected |
| Horned mask | **Malware** | Possible malware | Likely malware | Malware detected |

Red is only ever shown with **evidence** (a threat-feed match, unmistakable hostile behaviour, or, where a hosted server opens the page, a known scam kit on an impersonating page). Heuristics alone top out at orange.

## How a verdict is made

1. **Knowledge**: 14 live public lists (see Threat lists; each is refreshed on its own interval), a short built-in list, and, on a hosted server only, optional Google Safe Browsing. A report is kept in the database it was made in: on a hosted server, 3 reports from separate confirmed accounts confirm a site; in the desktop app it stays on that computer. **No record anywhere lowers the risk** (scam −20%, virus/malware −15%).
2. **Checklist**: named checks (counted by `server/lib/figures.js`; look-alikes, typosquats, combosquats, abused TLDs, free-hosting throwaways, disguised downloads, bait wording in several languages...). Every check explains itself in the UI.
3. **Compare**: domain skeleton and name-pattern matching against known scam domains. Where pages are opened (a hosted server only): page content against known scam/malware kit families and copies of confirmed scam pages.
4. **Research** (Pro and up): RDAP registration age and status (asked of the registry IANA lists for the ending, with a User-Agent: rdap.org refuses clients without one, and until 1.6.0 that silently cost every verdict its domain age) and DNS. A hosted server also opens the page: TLS certificate, redirect chain, page forms, scripts, hidden frames, miners, ClickFix lures, forced downloads, and full file analysis of anything the link downloads.

## Plans (enforced server-side, reset Mondays 00:00 UTC)

Free, Pro, Max and Ultimate. Prices and entitlements live in [server/lib/plans.js](server/lib/plans.js) and are enforced there; the pricing page and the app's plan page are built from them (web/assets/js/planbook.js), so they are not repeated here. An uncapped allowance is stored as `null`.

## What's in the repo

```
server/            Node API + web server (zero npm dependencies, built-in SQLite)
  lib/scan/        knowledge, checklist, compare, research, netguard (SSRF), filescan, email, feeds, engine
  lib/             auth (scrypt, sessions, 2FA, Google OAuth), security, plans, mailer, db (migrations)
  routes/          auth, account, scan/live, optional AI assistants
web/               marketing site, installable web app (/app), auth pages, partials, service worker
extension/         Browser companion (MV3): search masks, email masks, page warnings
desktop/           Sentinel desktop app (Electron): tray, download protection, unlocks live features
tests/             node:test suites with local scam/malware fixture sites
scripts/           evaluate, admin, icons, fonts, packaging
deploy/            docker-compose + Caddy (automatic HTTPS for www.usesentinel.net)
```

## Run locally

Requires Node 22.13+.

```bash
npm start
```

Open http://localhost:8787. With no `.env`, billing runs in **demo mode** (plans switch instantly, no payment) and emails such as password resets are printed to the console.

```bash
npm test
```

```bash
npm run evaluate
```

`npm run evaluate` measures detection on today's live phishing feed and false alarms on 127 popular sites. At last run: **0 false alarms** on the 127 sites checklist-only and **0/32** with live research; **62%** of live phishing addresses were flagged by the checklist alone, with no list lookup at all, and listed ones are confirmed red. Details under Testing the scanner.

## The desktop app

The app ships the whole Sentinel server inside it and runs it privately on
`127.0.0.1:47821` when it starts. Accounts, scanning, threat feeds and history
all work on a computer with nothing hosted anywhere; the database and logs live
in the user's app-data folder (`%APPDATA%\Sentinel` on Windows). Set
`SENTINEL_ORIGIN=https://your-sentinel.example` before launching to use a hosted
Sentinel instead, and `npm run dev` in `desktop/` to use the dev server.

Beyond running the product, the app protects on its own, with no browser
add-on involved:

- **Live scanning, one button (Windows).** Press **Start scanning**, or **Scan
  with Chrome / Edge / Firefox...** beside a browser in *Your browsers* (it opens
  the browser if it is closed, brings it to the front maximised if it is
  minimised or behind something, and starts). A gold line crosses the screen,
  and when the tint fades Sentinel is ready. It stays on until Stop. There is no
  add-on to install and nothing to pair. `desktop/src/watch.js` asks Windows,
  through the accessibility interface screen readers use, for the address of
  the page in front, where that page is on screen, and on a results page the
  addresses, titles and places of the links on screen and of those the page
  already holds in the same column up to one screen above and below. It reads
  no other page text, no form fields and nothing typed, and it takes no
  screenshots.
- **Two speeds.** *Fast* is the threat lists, the checklist and the comparison
  with known scams: about a millisecond an address, so marks appear about a
  second after a search (most of that second is the browser finishing the page).
  *Delicate* adds research on every result inside a hard 4.5 second budget;
  whatever has not answered by then is left out of that verdict and not cached.
  In the desktop app that research is the domain's age at its registry and its
  DNS, never a request to the site. When delicate is not in the plan or is used
  up for the week, scanning carries on as fast and says so. Measured with
  `npm run evaluate:modes` (every public list loaded except the one the test
  addresses come from): fast flagged 291 of 300 phishing addresses (97.0%) and
  left 127 of 127 legitimate sites alone, 97.9% right overall, median 41 ms an
  address; delicate flagged 97 of 100 where fast flagged 96, with no false
  alarms in 50, 98.0% right overall, median 162 ms. Neither is 99.9%: the
  misses are addresses with nothing wrong in the name, on no list, with an
  unremarkable registration, and only opening the page would tell.
  The hardest case is a scam site on its own new address that no list has yet.
  Counted on 1 January 2027 with every list left out, the checklist alone marked
  192 of 1,280 such sites (15.0%) in fast mode, and 8 of 3,346 honest new sites.
  Fake shops are nearly all missed that way, so the threat lists matter most.
- **Why it used to feel slow.** The scanner was never the slow part (20 ms for a
  page of 20 results). Refreshing the threat lists rewrote 1.2 million rows on
  the same thread that answers scans, so on a fresh install every answer queued
  behind it for minutes. Refreshes now run on their own thread: while all 15
  lists imported, a page of 12 results was answered in a median of 26 ms.
- **Tabs, scrolling, inboxes.** The page Sentinel follows is the one on screen,
  not the first tab in the window. Between full reads the reader follows one
  result's position about 60 times a second and the overlay moves every mark
  with it in the same frame, so marks travel with the page while it scrolls. In
  Gmail and Outlook on the web (Pro and up) the message rows on screen, and those
  the page already holds up to one screen above and below, as the inbox shows
  them, are checked, and the suspicious ones marked, before they are opened;
  nothing is opened, clicked or kept. The list does not show the app a sender's
  address, so a message without a warning gets no tick, only no mark.
- **What you see.** `desktop/src/overlay.js` is one transparent window laid
  exactly over the page area of the browser in front. It draws the gold line and
  tint when scanning starts and whenever a search comes back, the corner island
  in the bottom right for as long as that browser is being watched (the gold
  mask and a few true words; it turns the verdict's colour on a dangerous page;
  a resting pointer or Win+Alt+I opens a panel with the site's verdict, the links
  seen on the page, a one-hour pause for a site found clean, and a way into the
  app; every warning card springs out of it), and a mark beside every search
  result: the threat's mask in gold on a dark
  tile, with a corner seal whose shape says how bad (a red diamond for danger,
  an orange triangle for a warning, a yellow circle for caution), or for a safe
  result only a quiet tick. A mark explains itself on hover. The window cannot take focus,
  and every click and key goes straight through it to the browser.
- **Only while browsing.** Chrome, Edge, Brave, Opera, Vivaldi, DuckDuckGo,
  Firefox and LibreWolf, and only while one of them is the window in front, not
  minimised, with someone at the keyboard in the last two minutes. Otherwise
  nothing is read, nothing is checked, no live time is spent and the overlay is
  gone. An open browser is never a notification.
- **Private windows.** InPrivate, Incognito and Private Browsing windows
  (recognised by their title) are protected the same way and nothing about them
  is kept: no history entry even for a flagged result, no log line, no entry in
  the app's live list, no address held in memory after the check.
- **No sign-up.** The embedded server issues the computer its own account on
  first start (`POST /api/v1/auth/device`, loopback only, enabled only by the
  desktop app and answered only with the key it makes at each start), so download protection and defense are on from the first minute.
- **Run guard.** `desktop/src/runguard.js` checks programs as they start, from
  anywhere: a USB stick, Temp, a chat app's folder, a download opened before its
  scan ends. Windows' own programs, Program Files and signed programs run
  untouched. An unsigned new one from a risky place waits up to 3 seconds while
  it is checked (Windows 11). Proof ends it, with what it started, and
  quarantines its file; a suspicion asks. It has no driver, so it cannot stop
  everything: a program running as administrator, code inside a trusted
  program, or malware nothing recognises gets past it. Keep Windows Security on.
  Measured in CI by `scripts/desktop-runguard-e2e.ps1`.
- **Ransomware guard.** `desktop/src/ransomguard.js` notices a program turning
  documents and pictures into something that cannot be opened, pauses it and
  asks. It runs in the same helper process as the run guard and stops a program
  the same way, so one program gives one window and one line in the Defense log.
  It cannot pause a program running as administrator, and some files are lost
  before it is sure.
- **Defense.** `desktop/src/defense.js` watches Downloads, Desktop, Startup and
  the browsers' save folders, plus the Run keys and, every half hour, the
  scheduled tasks: the program an entry starts, a shortcut's target, and the
  file a script host is told to open (`desktop/src/startupentry.js`). For a
  task only proof is told; a doubt goes in the log. A command that runs out of
  sight and can fetch from the internet has no file to check: it is a doubt,
  told once for a startup entry and only logged for a task. A dangerous new program is quarantined
  at once (a move, reversible) and any process running from it is ended. What
  starts with Windows is changed only when the person says so. No kernel driver: it runs beside
  the system antivirus. Malware-side tests run in the `sentinel-lab`
  VirtualBox VM, never on a developer's machine. Last run there (1.4.4, a
  harmless program carrying the test suite's inert marker, started and given
  a Run key, a Startup shortcut and a scheduled task): process ended, file
  quarantined, and all three ways back removed; an EICAR file was left to the
  system antivirus and its Run key removed.
- **Defense leaves trusted programs alone.** What the on-device scan finds in a
  file is a guess from its contents. A guess never outranks a valid publisher
  signature: Discord's updater contains "DownloadFile" because downloading is
  its job, and 1.4.x removed its startup entry over that. Now a program Windows
  can vouch for is never condemned by such a guess; "possible"
  (yellow) findings are written down and nothing else (no notification, nothing
  ended, nothing removed); and every startup entry defense removes is recorded
  in full, so **Put back** in the defense log restores it exactly.
- **A quiet start.** The list cache is only re-verified when a refresh was really
  cut off; startup programs found clean are remembered instead of re-read on
  every start; defense waits 75 seconds before its first look at startup
  entries; the live-scanning reader keeps its compiled helper and runs below
  normal priority. "Scan with" raises an open browser through the reader that
  is already running, so it is immediate.
- **It keeps going.** A token the server refuses never switches protection
  off: background calls fall back to the computer's own account and ask for a
  fresh token if that is refused too. When the scanner is still starting,
  live scanning and download protection try again every 30 seconds. Why live
  scanning is not watching is always written to `logs/watch.log`.
- **Slow machines and big databases.** The time allowed for the scanner to
  start grows with the size of the database it has to work through, a start
  that failed is never restarted twice, and a new server waits for the old
  one to be gone.
- **Self-updating.** `desktop/src/updater.js` checks GitHub Releases and downloads a
  newer installer quietly (checked against the SHA-512 in `latest.yml`). Sentinel
  runs that exact file itself, checked again just before it runs, into the folder
  the running copy lives in (`/D=`). Until 1.6.5 electron-updater ran whatever its
  cached record named, which on one computer was still the 1.5.0 installer after
  1.6.4 had downloaded, so every "Restart to update" reinstalled 1.5.0. After an
  update Sentinel checks it took; if not, it downloads again and says why in
  `logs/app.log`. The uninstall step removes only Sentinel's own files
  (`desktop/build/installer.nsh`), never the whole folder.

Pre-launch builds run billing in demo mode so every plan can be exercised.

```bash
cd desktop && npm install && npm run dist:win
```

That produces `desktop/dist/Sentinel-Setup-<version>.exe`, with the server,
site and browser companion bundled in.

## Releases

Downloads come from GitHub Releases, built by `.github/workflows/release.yml`
with GitHub's own token. To ship a version, bump `package.json` and
`desktop/package.json`, write `changelog/<version>.md`, and:

```bash
npm run build:note   # the download page's "New in" section, from that changelog
git commit -am "Sentinel 1.5.0"
git tag v1.5.0 && git push origin v1.5.0
```

The workflow runs the tests, builds the installer and both companion builds,
and publishes `Sentinel-Setup.exe`, `sentinel-companion.zip`,
`sentinel-companion-firefox.zip`, `latest.yml` and `SHA256SUMS.txt`.

`latest.yml` is what installed copies read to update themselves, so a release
reaches everyone who already has the app without them downloading anything.
The download page always links to the latest release and shows its real
version, size and SHA-256 from the GitHub API. Nothing about a release is typed
into `web/download.html`: its note is `web/partials/release-note.html`, written
from the changelog by `npm run build:note`. `npm test` and `build:static` fail
if that was not run. The installer is not code-signed, so Windows SmartScreen
warns on first run until a signing certificate is bought; the page says so,
and `tests/download-page.test.js` fails if signing is added and the words stay.

## The browser companion (optional)

On Windows the app needs no add-on: live scanning above does the search marks,
the page warnings and the overlay by itself, in every browser including private
windows and the DuckDuckGo browser. The companion remains for people who are not
on the Windows app. It is no longer bundled with the installer or offered in the
app.

One codebase, two packages, built by `npm run build:ext`:

| Package | Browsers | Background |
| --- | --- | --- |
| `sentinel-companion-latest.zip` | Chrome, Edge, Brave, Opera, Vivaldi | service worker (`src/background.js`) |
| `sentinel-companion-firefox-latest.zip` | Firefox 140+, LibreWolf | event page (`src/background.firefox.js`, generated) |

Every script talks to one `ext` namespace (`browser` where it exists, otherwise
`chrome`) and uses promises, which both engines support; `tests/extension.test.js`
fails the build on a bare `chrome.*` call or a callback. Firefox has no
`externally_connectable`, so pairing runs entirely through the `/connect` page's
content script, and it grants host access on request, so the popup asks for it
the first time. Firefox also runs content scripts in a sandbox where
`globalThis` is not `window`, so shared objects are read from `globalThis`.
Mozilla signs the Firefox build (`.github/workflows/sign-firefox.yml`, once the
keys in `docs/stores/OWNER-STEPS.md` exist) before it can be used outside
the app.

### What the companion's live scanning looks like

Inside the browser, the companion draws the same thing the app draws from
outside: a golden line under a faint golden tint while results are checked,
then a mark on every result (the same gold mask and severity seal as the app,
exactly as the engine returned it, or a quiet tick). Its overlay lives in a closed shadow root with
`pointer-events: none`, respects reduced motion, and only renders: verdicts
come from the background worker, and nothing in the page script can assign red.

Live hours are spent only when Sentinel actually checks something, and only
for a tab that is in use. On Max and Ultimate every result is researched as a
second pass; the plan gate is `server/lib/plans.js`.

### Browser support

| Browser | Companion add-on | Live scanning with no add-on (Windows app) | How the companion was checked |
| --- | --- | --- | --- |
| Chrome | yes | yes | `verify-companion.js`, Chrome 153: 10 of 10 results marked, overlay seen |
| Edge | yes | yes | same, Edge 153 |
| Firefox | yes (temporary add-on until signed) | yes | `verify-companion-firefox.js`, Firefox 156: 10 of 10 marked, overlay seen |
| Brave | yes, the Chromium package | yes | `verify-companion.js` in a Windows 11 virtual machine, Brave 153: 10 of 10 marked, overlay seen |
| Opera | yes, the Chromium package | yes | same, Opera (Chromium 152): 10 of 10 marked, overlay seen |
| Vivaldi | yes, the Chromium package | yes | not run; it takes the same package through the same engine |
| LibreWolf | yes, the Firefox package | yes | not run; same engine and package as Firefox |
| DuckDuckGo browser | **no** | yes (Windows) | it has no extension support at all, on any platform |

`npm run verify:companion` loads the built packages into real browsers,
headless, in throwaway profiles (DevTools pipe and `Extensions.loadUnpacked`
for Chromium, Marionette for Firefox), pairs them with the running desktop app,
and checks a results page end to end. The page is served locally at the search
engine's address; its links are honest sites and made-up scam-style addresses,
and none of them is ever opened.

## The static site

`npm run build:static` exports `web/` to `dist-static/` for hosts with no Node
server (GitHub Pages and the like). It expands the same `@include` partials the
server renders, rewrites root-absolute links so the site works from a subpath,
and bakes today's demo verdicts in, so the search demo, mask explorer and
Spot-the-scam game still run against real scan results. Anything that needs the
API - sign-in, live scans, the app - links back to the full site instead.

The public site is <https://zzilinct.github.io/Sentinel/> (the capital S matters).
`.github/workflows/pages.yml` is the only thing that publishes it: on every push
to `main` that touches the site, it runs the tests, loads the public threat lists,
builds `web/` and deploys the result. Nothing is published if a test fails or the
lists did not load. A release needs no separate step, because its release note is
part of `web/`. To publish again without a change, run **Publish site** from the
Actions tab.

**Settings -> Pages -> Source** must be **GitHub Actions**. With "Deploy from a
branch", GitHub also publishes this repository's own files over the site on every
push, whatever the tests say.

The site used to be served from `wyattbombara/sentinel`. The pages that send
visitors of that address here are in [deploy/old-site](deploy/old-site/README.md).

## Deploy to www.usesentinel.net

```bash
cd deploy && docker compose up -d --build
```

Before that: point DNS for `usesentinel.net` and `www.usesentinel.net` at the server, copy `.env.example` to `.env`, and set `SESSION_SECRET`. Optional: `GOOGLE_CLIENT_ID/SECRET`, `SAFE_BROWSING_API_KEY`, `RESEND_API_KEY` (password-reset emails).

## Accounts and sessions

- **Creating an account does not sign you in.** Sign-up writes the account and
  sends you to the sign-in page. An email registers once: a second sign-up
  with the same address gets a clear "already registered" (409) and the first
  account is untouched. Email is the sign-in identifier, so two accounts on
  one address would make sign-in and password reset ambiguous.
- **Stay signed in** is a box on the sign-in page. Ticked: a persistent cookie,
  and the session ends after **30 days of not using Sentinel**. Expiry is
  rolling: any authenticated request pushes it forward (`last_seen` is written
  at most once a minute), `/auth/me` re-issues the cookie so the browser's
  30 days slide too, and an hourly sweep plus a check on use end sessions that
  have sat idle. Not ticked: a session cookie with no lifetime, dropped when
  the browser closes, and a 12-hour idle limit on the server. Only an explicit
  `true` counts. The paired app and companion use their own tokens, which end
  after 90 idle days.
- **Every session is listed** under Security with how it ends, and each can be
  signed out by itself; the others are not touched.
- **The accounts file is separate and looked after.** `sentinel.db` holds
  accounts, sessions, history and settings. The threat lists, more than a
  million rows rewritten every few hours, live in `sentinel-feeds.db`, a cache
  that is deleted and downloaded again if it is ever damaged. The accounts file
  gets an integrity check on every start: damaged indexes are rebuilt, rows that
  point at accounts which no longer exist are removed, and a file that cannot
  be repaired is set aside (never deleted) while the last verified backup is
  restored. Backups are taken at start and every six hours. One server per
  database: a second one refuses to start rather than share the file. The
  claim (`server/lib/dblock.js`) is taken before the file is opened and
  records when its process and the computer started, so a claim left by a
  killed server is recognised as stale even when Windows has since given its
  process number to another program. A bare process number got that wrong and
  could stop the scanner from ever starting again after a restart. A file
  left far larger than what it holds (the threat lists used to live in it, and
  the desktop app stops its server without a clean close) is shrunk on start.
- The desktop app's device account only powers background protection. It never
  signs the window in and never replaces a person's session.

## Security

scrypt password hashing · account lockout · TOTP two-factor with replay protection · session list with per-session revoke · rolling session expiry · password reset with single-use expiring links · HttpOnly/`__Host-` cookies · CSRF origin checks + JSON-only bodies · strict CSP, HSTS, COOP/CORP, frame denial · per-IP and per-account rate limits · SSRF-safe research fetcher (private/metadata IPs blocked, DNS pinned per hop) · path-traversal-safe static server · AES-256-GCM for stored secrets · audit log · no admin HTTP surface (`npm run admin`) · extension message-origin validation · desktop IPC origin checks, sandboxed renderer.

Operator commands:

```bash
node scripts/admin.js set-plan user@example.com max
```

## Threat lists

Every scan starts by looking the address up in 14 free, keyless public lists
(`server/lib/scan/feeds.js`): OpenPhish, PhishTank, Phishing.Database, the
malware-filter phishing list, malware-filter's copies of the URLhaus address
and host lists, CERT Polska, DurableNapkin, Spam404, MetaMask, ScamSniffer,
Polkadot.js, Feodo Tracker and Blackbook. A hit in any of them is evidence, and evidence means a
confirmed (red) verdict rather than a guess. A hit is: the exact address is
listed, the domain is listed, or the site's own front page is listed.

A *different* page on a host that serves a listed address is an inference, not
a listing, and it is treated as one: the verdict is "Likely" (orange) and says
so in words ("Another page on this site is listed by PhishTank; this address
is not"). It becomes red only when the address also fails checks of its own,
which is what separates a throwaway host from a large service where one tenant
misbehaved. Before 1.4.3 any such page was red, and with the lists loaded that
made `app.hubspot.com/login` a confirmed scam because of one PhishTank entry
elsewhere on the host. Services that carry other people's pages (form
builders, site builders, mail-tracking links, document shares; the lists
themselves show which: `new.express.adobe.com` alone has over a thousand
listed pages) are judged page by page. Each list refreshes on its own interval, and a verdict says how many
of them had loaded when it was made.

When nothing is listed, the name is still compared with at least ten known
scam domains by edit distance and shared distinctive tokens
(`server/lib/scan/compare.js`), and the result reports how many it was
measured against.

## Testing the scanner

Three layers, none of which download or run malware:

- `npm test` runs the fixture suite (`tests/`): a local fixture server serves fake scam kits, disguised files and an `EICAR`-style known-bad sample, so every rule is exercised against pages that never leave this machine.
- `npm run probe` checks that the address rules generalise: 76 made-up scam-style addresses that appear in no feed (fake logins, parcel fees, tech-support alerts, prize bait, crypto giveaways, clearance stores) (`walletconnect-dapp-sync.app`, `portal-hr-payroll.net/adp/login`, `x7k29q.cloudfront.net/login.html`, a login page under `/.well-known/`...) against 110 real sites that use the same words legitimately (support.com, wallet.com, verify.gov, password.com among them) (`walletconnect.com`, `www.adp.com/logins.aspx`, `outlook.live.com/owa/`, `www.dropbox.com/login`...). Research is off, so nothing is fetched. Last run: 75 of 76 flagged, 0 of 110 false alarms, both with the threat lists empty (the worst case, a fresh install) and with them loaded (about 430,000 listed hosts and addresses); the one miss is the bucket case listed under Known limits. Run it both ways: the loaded run is the one that caught the false red described under Threat lists.
- `npm run evaluate` downloads the current OpenPhish list (addresses only; no phishing page is opened) and judges each address by the checklist alone, with no list lookup and no research. Last run: 185 of 300 flagged (61.7%: 136 yellow, 49 orange, 0 red; it was 44.3% before the rules added since 1.4.3, each of which came from reading what that run missed and counting the public lists), 0 of 127 legitimate sites flagged, 0 of 32 when researched. In normal use every one of those 300 is on a list and comes back red; this is what the address rules manage unaided.
- `tests/auth.test.js` proves accounts are durable: sign-in after the server process is killed and restarted, the 30-day rolling window, the session-only cookie, expiry after 30 idle days, duplicate email refused, per-session revoke, and the database repairing itself.
- `npm run verify:companion` drives real browsers (see Browser support).

What was deliberately not done: no confirmed-malicious URL was fetched, no malware sample was downloaded or placed on disk, and no protection was disabled to make a test pass.

## Known limits

- **No hosted server until launch.** The desktop app runs its own copy; the static site cannot sign people up. The add-on has no server until it is paired with the app. Once Sentinel owns its domain and the server answers there, set `launched` to true in `brand.json`, then run `node scripts/build-extension.js`.
- **No payment processing yet.** Production defaults to `BILLING_MODE=disabled` (upgrade buttons explain plans are coming). Stripe or similar must be added before charging.
- **The desktop app never opens a page.** Its embedded server runs with `RESEARCH_ENABLED=0` and `RESEARCH_LITE=1`: a delicate scan asks the site's registry and DNS, and nothing else. For a text you paste, or a box drawn with Check something on screen, it asks the registry only (Pro and up), and a text it reads by itself asks nobody. Reading the page needs the hosted service.
- **Email verification needs a mail provider.** Without `RESEND_API_KEY` the server records the account and tells the person verification is unavailable; it never pretends to have sent anything.
- **The app draws over the browser, not in it.** Marks are placed from what Windows reports about where links are, about twice a second, so while a page is scrolling they trail it by a fraction of a second and come back in beside their links when it settles. They sit beside the link text, not inside the page layout.
- **Live scanning makes the browser do a little extra work.** Asking a browser for its accessibility tree switches that tree on inside the browser, as a screen reader does. It is only asked while the browser is in front and in use.
- **The overlay over a live browser has not yet been watched end to end by its developers.** Its look is checked from offscreen renders of the real overlay page, and the Windows queries behind it were run read-only against real Firefox and Chrome windows (links and positions in 24 to 67 ms). Placement over a moving, scrolling browser is waiting on a virtual-machine run. `logs/watch.log` and the Live panel say what was watched and how many results were marked.
- **Private windows are recognised by their title.** English, German, French, Spanish and Portuguese wording is known. A browser in another language is treated as an ordinary window until its wording is added.
- **Live scanning marks search results, not every link on every page.** Every page you open is checked; links inside ordinary pages are not marked.
- **The DuckDuckGo browser cannot run the companion.** It supports no extensions on any platform, so it gets page warnings from the Windows app and nothing else. (DuckDuckGo *search* in any other browser is fully supported.)
- **Chrome no longer loads extensions from the command line.** `--load-extension` is ignored by branded Chrome, so the app opens `chrome://extensions` for "Load unpacked" instead, and the test harness uses the DevTools pipe.
- **Live scanning is Windows-only.** It uses UI Automation, which macOS and Linux
  do not offer in the same form. Elsewhere the companion add-on does this job.
- **The Firefox companion is unsigned.** Firefox only installs signed add-ons
  permanently, so until it is submitted to addons.mozilla.org it loads as a
  temporary add-on (about:debugging) and goes away when Firefox closes.
- **A plain page in a storage bucket scores "caution", not "suspicious".** `storage.googleapis.com/x/index.html` with no login wording in the address gets 22 points from the address alone; the page has to be fetched (research on) for the form and script checks to add to that.
- The Windows installer is unsigned, so SmartScreen will warn until it's code-signed. macOS/Linux builds are configured but untested.
- **A page on a listed host that is not itself listed is "Likely", not "Confirmed".** That is deliberate (see Threat lists). An ordinary-looking address on a throwaway host therefore shows orange until a list names it or its domain.
- **Accounts lost before 1.4.0 cannot be brought back.** The damaged database had already lost those rows; 1.4.0 repairs the file, keeps what survived and stops it happening again, but anyone affected has to register once more.
- The browser companion loads unpacked until it's published to the Chrome Web Store; Gmail/Outlook selectors may need upkeep when those apps change.
