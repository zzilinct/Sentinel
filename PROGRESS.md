# r1222-numbers (P1, unknown and unsaved numbers) - paused

Branch work/e2e-r1222-numbers, from origin/main 86d1dee (1.22.1). Head 6192d36.

## What existed
- /call (callcheck.js): a tick-list for someone on a call now. Not about numbers.
- Check page (app/check.js): a pasted phone number said "Sentinel cannot look a number up" and did nothing.
- Text scan (texts.js, /api/v1/scan/text): knows only the sender kind (number, short code, name, email). No facts about the number.
- Phone Link reading and the share target pass texts, not number facts.

## What I built
- web/number.html and web/assets/js/numbercheck.js: public page /number, no account, nothing sent. Country from the calling code, kind of line from each country's numbering plan (UK, US/Canada, Australia), premium-rate and made-up numbers, Caribbean numbers that look American, "one ring" advice, advice by how it reached you (call, text, one ring), and where to report. Never says safe.
- The app's Check page hands a pasted number to /number (sessionStorage sentinel:number, removed as read). "Check what it says" brings the number to the text scan's sender box (sentinel:from). A text's result names the sender number's country and adds a reason when the number itself is odd.
- Links: footer, /call page, Windows tray menu ("Check a phone number..."), sitemap, build-static. Nav not changed (the visual list counts 7 nav links).
- Privacy: web/privacy.html (last updated 30 November 2026, new fingerprint in tests/privacy-map.test.js) and docs/privacy-map.md section 3.
- No scam-number list: the only large free one (FTC complaint data) lists spoofed innocent numbers and needs an API key. Nothing bundled; facts typed in from ITU E.164, NANPA, Ofcom and ACMA plans.

## Proven
- tests/numbercheck.test.js (13 tests, in the package.json test script); npm test 1079 pass. Seen failing when the 09 premium rule is broken.
- scripts/verify-web/64-number.js (check name `number`, in the workflow default list): phone and desktop, light and dark, a control with the script blocked, nothing sent while typing, app hand-over and text result. 49-check.js updated for the new number behaviour.
- CI: dispatch run 46571083700 failed (found real issues: browser-language "abroad" guess, long plate, banner on the small phone; 49-check old assertion). Fixed. Dispatch run 46571608618 (number,check) passed, 0 FAIL. Screenshots read.

## Pending
- Full verify-web run 46572060703 on 6192d36 was started before the pause. Not watched to the end. Read its result first on resume (gh run view 46572060703). No new runs were started after the pause message.

## Left / weakest
- Without a + the page cannot read a national number unless the browser language is en-GB/US/CA/AU, then it asks for the country code.
- One ring from a non-NANP country is only orange when the person does not say where they are; red needs another sign.
- No per-number reputation (no list). Carrier cannot be known.
- Line-type rules only for UK, US/Canada, Australia; other countries give country only.
- Not tried: Phone Link desktop alert carrying number facts; share target opening /number directly.

## Changelog
Check a phone number: paste a number you do not know and see its country, kind of line and what to do, on your own device with nothing sent.
The Check page and a text's result now use it instead of saying numbers cannot be looked up.
