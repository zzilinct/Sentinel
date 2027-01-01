# Store texts for the browser add-on

For the Edge and Chrome stores. The Firefox add-on is signed but not listed, so Mozilla needs none of this; its reviewers
get `firefox-review.json`. When the add-on changes, change this page, `web/privacy.html` and `docs/privacy-map.md`
together.

## Name

Sentinel Companion (from `extension/manifest.json`; the stores do not let it be typed)

## Short description

From `extension/manifest.json`, 132 characters at most:

> Warns about scam links in search results, web chats and web pages. Works with the Sentinel app. Email marks need Pro or higher.

## Long description

No other browser is named in it: Edge's rules forbid that.

> Sentinel Companion warns you about scam, virus and malware sites while you browse.
>
> It needs the free Sentinel app for Windows for its full protection. On its own it checks on your device only: it knows a public list of dangerous sites, which it downloads from GitHub, and addresses that copy a well-known brand. Once you sign in through the Sentinel app on the same computer, it also asks the app about each search result, page and link.
>
> What it does
> - Search results: a mark beside each result, so you see a risky one before you open it.
> - Pages: a site on the danger list is stopped before it opens. A page found dangerous after it opened is replaced by a warning. You can go on anyway.
> - Links: rest your pointer on a link to see where it leads and whether it looks safe.
> - Web chats: a quiet hint under a message that asks for a code, gift cards or crypto. The messages are read in the page and never sent.
> - Copied commands: stops pages from copying a command that only a trick would ask you to paste into Windows.
> - Paying: a pause on gift card and crypto pages when something suspicious happened within the last hour.
> - Password alarm, off until you turn it on: stops you typing a protected password into another site.
> - Email marks in Gmail and Outlook on the web, off until you turn them on. They need the Pro plan or higher.
>
> Plans: search and page checks through the app are in the Free plan, within a weekly allowance. Email marks need Pro or higher. Paid plans are not on sale yet: until they are, changing plan in the app is free.
>
> Before it starts, Sentinel shows you what it reads and where that goes, and asks for your yes. Until then it reads no page. You can take the yes back at any time.
>
> Your data: addresses go to the Sentinel app on your own computer, not to us. If you choose Delicate, or ask for a check yourself on Pro or higher, the app also asks a public registry and DNS about the site's name, never for a private window. Nothing is sold, there are no ads and no analytics. The privacy policy lists everything.
>
> No tool catches every scam. A page with no warning can still be a bad one.
>
> For people aged 18 and over. Sentinel is not connected with Microsoft or Google.

## Single purpose

> Warn people about scams and dangerous sites in the browser: on search results, pages, links, web chats and webmail.

## Why each permission is needed

| Permission | Reason to paste |
|---|---|
| Access to all websites (`<all_urls>`) | A scam page can be on any address, so each page and link the person opens has to be checked and a warning has to be shown on that page. A list of sites would leave out the ones that matter. |
| `http://127.0.0.1:47821/*` | The Sentinel app on the same computer answers there. It does the checks the add-on cannot do alone. |
| `storage` | Keeps the settings, the pairing with the Sentinel app and the threat list. |
| `tabs` | Reads the address of the tab in front, to show its result in the popup, and takes a tab with a dangerous page to the warning. |
| `webNavigation` | Tells the add-on that a page is opening, so it can be checked at once. |
| `declarativeNetRequestWithHostAccess` | Stops a known dangerous page before it loads and shows the warning instead. The rules are made in the add-on from a list of site names. |
| `scripting` | Shows the warning in place of a flagged page, reads five facts of a suspect page (such as whether it has a password box), and holds back harmful commands a page tries to copy. Only files in the package are run. |
| `alarms` | Asks for a newer threat list every hour and refreshes the account's allowance every 15 minutes. |
| `notifications` | Says that a page was stopped in a tab the person is not looking at. |
| `contextMenus` | Adds "Scan this link with Sentinel" to the right-click menu of a link. |

Remote code: **No, I am not using remote code.** The daily threat list is a list of site names, never code.

## Data use answers

Chrome counts data that is only read on the device, so the answers do too. The words on the form may differ a little.

| Kind of data | Answer | Why (`web/privacy.html` section 2 and 5, `docs/privacy-map.md` section 2) |
|---|---|---|
| Personally identifiable information | Yes | Account name, email address and plan, as the app shows them, kept in the browser's extension storage. |
| Health information | No | |
| Financial and payment information | No | The add-on notices that a page has a card box. It never reads what is typed there. |
| Authentication information | Yes | The sign-in token for the Sentinel app. With the password alarm on, a salted hash of a protected password and its length, kept on the computer and never sent. |
| Personal communications | Yes | With email protection on: sender, reply-to, subject, text up to 6,000 characters, link addresses and attachment names, sent to the app and not kept. Web chat messages are read in the page and never sent; the addresses of links in them are checked. |
| Location | No | |
| Web history | Yes | Site and path of each page opened, and the addresses of search results and links, sent to the app. The part after `?` only when the address already looks wrong. |
| User activity | Yes | The link the pointer rests on, and text being copied, looked at on the device for harmful commands. |
| Website content | Yes | The words on a link, and for a suspect page four facts about it. Not the page's text. |

The three statements under the table (not sold, not used for anything else, not used for credit) are all true: tick them.

Privacy policy address: `https://zzilinct.github.io/Sentinel/privacy`

## Notes for the reviewer

> The add-on works alone on its own device checks. Everything else needs the Sentinel app for Windows: https://github.com/zzilinct/Sentinel/releases/latest
> 1. Install and open the app, and create an account in it. The account is made on that computer only, so there is no shared test account to give you.
> 2. When the add-on is installed its settings page opens and asks for consent. Press "Yes, turn Sentinel on". Until then it reads nothing and sends nothing about any page.
> 3. If the app's connect page did not open by itself, open the add-on's popup and choose Sign in. The browser is paired with the app.
> 4. Search for anything: marks appear beside the results.
> 5. For email marks, choose the Pro plan in the app (free of charge while paid plans are not on sale), then turn on Email protection in the add-on's settings and open Gmail or Outlook on the web.
> The app's installer is not code-signed yet, so Windows SmartScreen asks first: More info, Run anyway.

## Pictures

| Picture | Edge | Chrome | Have it? |
|---|---|---|---|
| Logo or icon | 1:1, 300 x 300 advised, at least 128 x 128 | 128 x 128 PNG, the drawing 96 x 96 with a clear edge around it | Edge: `extension/icons/icon512.png`. Chrome: `extension/icons/icon128.png`, to be checked for the clear edge |
| Screenshots | optional, up to 6, 1280 x 800 or 640 x 480 | at least 1, up to 5, 1280 x 800 or 640 x 400 | Yes, three of 1280 x 800, so both stores take them (below) |
| Small tile | optional, 440 x 280 | optional, 440 x 280 | No |
| Large tile | optional, 1400 x 560 | optional, 1400 x 560 | No |

The screenshots are taken by GitHub from the real add-on (`scripts/verify-web/80-companion-consent.js`): run **Website, QR and companion in a real browser**
with checks `companion-consent`, then download **verify-web-features** from the run's page. The sites, names and mails in
them are invented.

| File | Shows | Caption |
|---|---|---|
| `store-1-search-results.png` | marks beside search results | See a risky result before you open it |
| `store-2-warning-page.png` | the warning page | A site on the danger list is stopped |
| `store-3-email-marks.png` | marks in an inbox | Email marks, with the Pro plan or higher |

## The question before anything is read

What the stores ask for, read on 29 December 2026:

- **Chrome.** An add-on that handles user data must disclose it prominently and get consent
  ([disclosure requirements](https://developer.chrome.com/docs/webstore/program-policies/disclosure-requirements)). The
  disclosure has to be in the add-on's own screens, closing it is not a yes, and data that is only looked at on the device
  counts too ([user data FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq)).
- **Edge.** It must be clear at installation what data is handled, and why
  ([developer policies](https://learn.microsoft.com/en-us/legal/microsoft-edge/extensions/developer-policies), 1.5.1).
- **Firefox.** Its built-in question is enough when the manifest names the data correctly
  ([add-on policies](https://extensionworkshop.com/documentation/publish/add-on-policies/)).

So the add-on is fully off before the yes, the checks made on the device included: Chrome's rule makes no exception for
them. It asks on the first run, and once after an update from a version that did not ask. Until there is an answer the
toolbar button carries "Yes?", and the popup says that checking has stopped. "Not now" is an answer: the button is plain
again, and the popup keeps the way back.

In Firefox the browser's own question counts only where Mozilla says it is shown: an ordinary first install in Firefox 140
or later, 142 on Android ([built-in data consent](https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/)).
An add-on loaded by hand is given everything silently
([test permission requests](https://extensionworkshop.com/documentation/develop/test-permission-requests/)), so there, and
in every other case, the add-on asks for itself.

## What a reviewer is most likely to refuse

1. **Access to all websites.** It cannot be made smaller without leaving pages unchecked. Expect a longer review.
2. **Single purpose.** Pasted commands, the pay pause, chat hints and the password alarm can look like several products.
   The answer is that each one warns about scams.
3. **Hard to test.** The reviewer has to install an unsigned Windows program. A refusal for "does not work" is likely if
   they skip that step.
4. **The name**, at Edge. See below.
5. **Links in web chats, in Firefox.** Their addresses are sent without the separate question asked for email. Mozilla could
   count them as personal communications.
6. **The privacy policy** calls itself a draft that no lawyer has read, and it covers the whole product, not the add-on.
7. **Other browsers named inside.** The settings page explains private windows for three browsers. Edge's rule is about
   the add-on as a whole.

## The name at Edge (for the owner to decide)

Microsoft sells Microsoft Sentinel, a security product for companies. Edge's policies refuse names that are confusingly like
another product's and names that use someone else's trademark (1.1.2 and 2.2). The people deciding work for the owner of
the other name, so a refusal is possible. This is not legal advice.

**Send it first as Sentinel Companion.** "Sentinel" is an ordinary word for a guard, the description says who the add-on is
for, and the long description already says that Sentinel is not connected with Microsoft. If Edge asks, answer:

> Sentinel Companion is the browser add-on of Sentinel, a free scam warning app for home computers. It is not connected with Microsoft and does not say or suggest that it is. It shares no logo, colour or wording with Microsoft Sentinel, which is a cloud service for company security teams. The long description says so. If you still want another name, we will send a version named "Scam Link Companion".

**One fallback, for Edge only: "Scam Link Companion".** It leaves the word out: any name with "Sentinel" in it would meet the
same objection. The description keeps "Works with the Sentinel app". Whether another add-on has that name was not
checked. The store takes the name from the package, so this needs a second zip with that one line changed. It is not
built: ask for it if Edge refuses.
