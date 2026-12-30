# Getting the browser add-on into Firefox, Edge and Chrome

Only you can do these steps: they make accounts, accept agreements and create keys. Do them in this order. Never send a
key or password to anyone, and never paste one into a chat, a file or an issue.

| | Cost | Your time | Then you wait |
|---|---|---|---|
| 1. Firefox | No fee found on Mozilla's pages | about 20 minutes | up to 24 hours, longer if a person looks at it |
| 2. Edge | Free | about 45 minutes | up to 7 working days |
| 3. Chrome | One fee, shown when you sign up | about 45 minutes | a few days, sometimes a few weeks |

## 1. Firefox (do this first)

Afterwards the add-on stays installed when Firefox closes, and updates itself. It is not listed in Mozilla's store.

**Before you start.** The add-on's id, `companion@usesentinel.net`, becomes permanent with the first signature. It is only
a label tied to your Mozilla account. You do not need to own that domain.

1. Open https://addons.mozilla.org/developers/ and press **Register** (or **Log in**). Make a Mozilla account and confirm
   your email address.
2. Turn on two-step sign-in for that account. Whoever gets in could send an update to everyone who has the add-on.
3. Open https://addons.mozilla.org/en-US/developers/addon/api/key/. Read the agreement it shows and accept it if you agree.
4. Create the credentials. You see two values, an **issuer** and a **secret**. Keep the page open.
5. In a second tab open https://github.com/zzilinct/Sentinel/settings/secrets/actions
6. Press **New repository secret**. Name: `WEB_EXT_API_KEY`. Secret: the issuer. Press **Add secret**.
7. Press **New repository secret** again. Name: `WEB_EXT_API_SECRET`. Secret: the secret. Press **Add secret**. Close the
   Mozilla page.
8. The next release is signed by itself. To sign the newest release now: open
   https://github.com/zzilinct/Sentinel/actions/workflows/sign-firefox.yml, press **Run workflow**, type the release's tag
   (for example `v1.24.0`) and press the green button. Releases made before this page existed cannot be signed.
9. When that run is green, wait for **Publish site** to be green too. Then open the website's download page in Firefox and
   press **Add to Firefox**.

**If the run is red and says "timeout exceeded":** Mozilla is still looking. Nothing is lost and the app is not affected.
1. Wait for Mozilla's email. Follow its link and save the signed file (right-click it, **Save Link As**).
2. Rename it to `sentinel-companion-firefox-1.6.5.xpi`, with the add-on's own version in place of `1.6.5`.
3. Open the release on GitHub, press the pencil, drop the file in, press **Update release**.
4. Open https://github.com/zzilinct/Sentinel/actions/workflows/pages.yml, press **Run workflow**, then the green button.

**To stop signing:** delete the two secrets in GitHub, and revoke the credentials on Mozilla's page.

## Before Edge and Chrome

1. Get the three screenshots: open https://github.com/zzilinct/Sentinel/actions/workflows/verify-web.yml, press **Run
   workflow**, type `companion-consent` in the checks box, press the green button. When the run is green, open it and
   download **verify-web-features**. The files are named `store-1`, `store-2` and `store-3`.
2. Decide what to do if Edge refuses the name (`LISTING.md`, "The name at Edge").
3. Send only a release whose add-on is version 1.6.5 or newer. Older ones do not ask before they read.

## 2. Edge

1. Open https://partner.microsoft.com/dashboard/microsoftedge/public/login and sign in with a personal Microsoft account.
   A work or school account does not work.
2. Fill in the form. Country and account type cannot be changed later. Choose **Individual** unless you have a registered
   company. The display name is shown to everyone.
3. Read the agreement, tick the box if you agree, press **Finish**. Wait for the confirmation email.
4. Download `sentinel-companion.zip` from https://github.com/zzilinct/Sentinel/releases/latest. Do not unzip it.
5. In Partner Center press **Create new extension** and drop the zip in. Press **Continue**.
6. **Availability**: leave Public and all markets. **Save & Continue**.
7. **Properties**: choose the category closest to security or productivity. Website: `https://zzilinct.github.io/Sentinel/`.
   **Save & Continue**.
8. **Privacy**: copy the single purpose, the reasons, the remote code answer, the data answers and the policy address from
   `LISTING.md`. Read them first: your name stands under them. **Save & Continue**.
9. **Store listings**: **Edit details**, paste the long description, add the logo and the pictures. **Save draft**.
10. Press **Publish**, paste "Notes for the reviewer", press **Publish** again.

## 3. Chrome

1. Use a Google account whose email address may stay the add-on's for good: it cannot be changed. Turn on 2-Step
   Verification for it; Chrome's store requires that.
2. Open https://chrome.google.com/webstore/devconsole. Read the agreement and accept it if you agree.
3. Pay the one-time fee. Check the amount on the screen before you pay: Google's page does not name it, and people on
   forums say 5 dollars.
4. Press **Add new item**, **Choose file**, pick the same `sentinel-companion.zip`, press **Upload**.
5. **Store Listing**: paste the long description, add the icon and at least one screenshot.
6. **Privacy**: copy the answers from `LISTING.md`, as for Edge.
7. **Distribution**: all regions. **Test instructions**: paste "Notes for the reviewer".
8. Press **Submit for Review**.

If a store refuses, it writes which rule it was. Keep that email: the answer depends on its exact words.

## Let the Windows app offer it

The app's Settings show an **Add to Firefox** (Chrome, Edge) button only when `brand.json` holds the address, under `addon`:
the store page for Chrome and Edge, the signed `.xpi` on our releases for Firefox. Ask for it once each one is public. The
button comes with the next release of the app.

## Later versions

Firefox: by itself with each release that carries a new add-on version. Edge and Chrome: upload the new
`sentinel-companion.zip` by hand on the same pages.
