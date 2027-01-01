#!/usr/bin/env bash
# Real honest mail under open licences, fetched in the job and never kept: honest-sources.sh <folder>
set -euo pipefail
D=$1; mkdir -p "$D"/{kalantari-be,kalantari-736,flightledger,ha,lunchmoney}
get() { curl -sSfL --retry 4 --retry-delay 20 -A 'Mozilla/5.0 (detection test)' -o "$2" "$1"; }
# S. Kalantari, KU Leuven: mail that sites sent to accounts opened for two studies. CC BY 4.0, doi 10.5281/zenodo.10245873 and 10245932
get https://zenodo.org/api/records/10245873/files/protonmail_BE_newsletters.tgz/content "$D/a.tgz"; echo "101ac5880e4ca87e5dfa4cb933d2b77b  $D/a.tgz" | md5sum -c -
get https://zenodo.org/api/records/10245932/files/shirin.tar.xz/content "$D/b.txz"; echo "ba84d64e4b637c7440c1eaddce5f22fb  $D/b.txz" | md5sum -c -
tar xzf "$D/a.tgz" -C "$D/kalantari-be"; rm "$D/a.tgz"; df -h "$D" | tail -1
tar xJf "$D/b.txz" -C "$D/kalantari-736" shirin/email_tracking/mail; rm "$D/b.txz"
# Receipts, orders, parcels and trips kept as test mails by three programs under the MIT licence, pinned.
gh() { get "https://codeload.github.com/$1/tar.gz/$2" "$D/g.tgz"; tar xzf "$D/g.tgz" -C "$D/$3" --wildcards '*.eml' '*LICENSE*'; rm "$D/g.tgz"; }
gh vlvovch/flight-ledger efca5102917ad6b34fef3264ee2e8274b14ab9ef flightledger
gh moralmunky/Home-Assistant-Mail-And-Packages 8814454da9c59b48de1043cd9b22e68dddd9a6ca ha
gh evanpurkhiser/email-to-lunchmoney afa85d9e23ec69e7d51a21638b1034498755f750 lunchmoney
# Mails of firms, cut down to remove personal data, with which a mail reader is tested. GPL-3.0-or-later, pinned.
mkdir -p "$D/mailsift"; gh jelmer/mailsift-extractors 0d2a8f824b59e8aa115abdb295bba1e2659e2aa2 mailsift
