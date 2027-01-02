'use strict';
/** Static intelligence the scoring engine reads from. */

// Multi-label public suffixes we care about, so "bbc.co.uk" isn't read as "co.uk".
const MULTI_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'net.uk', 'sch.uk',
  'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au',
  'co.nz', 'net.nz', 'org.nz', 'co.za', 'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'go.jp',
  'com.br', 'com.mx', 'com.ar', 'com.tr', 'com.cn', 'net.cn', 'org.cn', 'gov.cn',
  'co.in', 'net.in', 'org.in', 'gov.in', 'co.kr', 'or.kr', 'com.sg', 'com.hk',
  'com.tw', 'co.il', 'com.pl', 'com.ua', 'com.ph', 'com.my', 'co.id', 'com.vn', 'gov.sg'
]);

// TLDs with a persistently high abuse ratio in public phishing feeds.
const RISKY_TLDS = {
  tk: 26, ml: 26, ga: 26, cf: 26, gq: 26,
  zip: 24, mov: 24, cyou: 24, sbs: 22, cfd: 22, rest: 20, quest: 22,
  top: 20, xyz: 16, icu: 20, buzz: 18, click: 20, link: 14, live: 12,
  work: 18, country: 20, kim: 18, loan: 22, download: 22, review: 16,
  shop: 12, store: 12, online: 14, site: 14, website: 14, space: 16,
  fit: 16, monster: 20, bar: 16, autos: 18, boats: 16, christmas: 16,
  lol: 16, mom: 16, pics: 16, wiki: 12, su: 20, cc: 12, pw: 20, am: 12,
  // Added by counting listed hosts per ending in the threat lists (each has more than most endings above).
  vip: 16, help: 16, lat: 16, bond: 18, qpon: 18, skin: 16, hair: 16, ink: 14, casa: 12, club: 12
};

// Page file names that recur across many unrelated domains in the public phishing lists (counted 2026-09-20 over
// about 77,000 listed addresses; the number of distinct domains is in the comment). A kit is copied from host to host
// with its file names intact.
const KIT_FILES = {
  // fingerprint 31, authen 27, isignesp 15, login-check 11, login-code 10, corr 7, the rest 4 to 5
  // Names nothing else uses: enough to flag a page by themselves.
  signature: ['isignesp.php', 'areautenti_lang.php', 'acesso-seguro.php', 'infospage.php', 'buykorea.html', 'login-check.html', 'login-code.html', 'capcha.php'],
  // Distinctive, but a real application could have one.
  strong: ['fingerprint.php', 'authen.php', 'corr.php'],
  // captcha 185, loading 65, as 41, card 11, connexion 8, roundcube 6, owa/webm/gate 4 to 5: common in kits, and not unknown elsewhere
  weak: ['captcha.php', 'loading.php', 'as.php', 'card.php', 'connexion.php', 'roundcube.html', 'owa.html', 'webm.html', 'gate.php']
};

// Brands most often impersonated, with every domain they really own.
const PROTECTED_BRANDS = require('./brands').BRANDS;

// Words that carry real signal inside a hostname (in a path they are far more common).
const HOST_KEYWORDS = {
  // credential theft
  verify: 14, verification: 14, validate: 12, secure: 10, security: 10,
  account: 10, signin: 12, login: 12, logon: 12, auth: 8, update: 8,
  unlock: 14, suspended: 16, recovery: 12, recover: 12, confirm: 12,
  support: 10, helpdesk: 14, billing: 10, invoice: 10, password: 14,
  // money bait
  free: 12, robux: 20, vbucks: 20, gift: 14, giftcard: 18, giveaway: 18, bonus: 14, prize: 16,
  winner: 18, reward: 14, claim: 16, refund: 16, cashback: 14, lottery: 18,
  // crypto drainers
  airdrop: 20, presale: 16, wallet: 14, walletconnect: 24,
  restore: 12, seed: 12, staking: 12, doubler: 18, elon: 16,
  // shopping fraud
  outlet: 10, clearance: 12, liquidation: 14, closingdown: 16,
  // the same bait in the languages scam campaigns use most
  gratis: 12, premio: 16, premios: 16, ganador: 16, sorteo: 16, regalo: 14, cadeau: 14, gagnant: 16,
  gewinn: 16, gewinnspiel: 18, hadiah: 16, undian: 18, pemenang: 18, bonusan: 14, promo: 8,
  premiado: 16, sorteio: 16, brinde: 14, resgate: 14,
  // banking and mailbox lures
  bank: 12, banking: 12, onlinebanking: 16, webmail: 12, mailbox: 12, quota: 10, owa: 12, outlook: 8,
  reactivate: 14, deactivate: 14, deactivation: 14, expired: 10, session: 8, urgent: 12, notice: 8, hold: 6, online: 6, required: 8, action: 8, immediately: 10, attention: 8, important: 6,
  // payroll and HR lures
  payroll: 14, salary: 10, benefits: 8, w2: 12, hr: 6, enrollment: 8, enroll: 8, office365: 14, o365: 12, m365: 12,
  // document-share lures
  docs: 8, document: 8, documents: 8, share: 6, shared: 6, fileshare: 14, sharefile: 14, sharepoint: 12, onedrive: 12, dropbox: 12,
  // more crypto-drainer wording
  dapp: 16, defi: 12, sync: 8, rectify: 14, mint: 10, nft: 8, swap: 8, bridge: 8, kyc: 10, ledger: 10, trezor: 12, metamask: 14, phantom: 10,
  // single sign-on and portal wording that phishing kits copy
  portal: 6, sso: 10, adfs: 14, authenticate: 12, authentication: 12,
  btc: 14, eth: 12, bitcoin: 14, ethereum: 12, crypto: 10, survey: 10, loyalty: 10, win: 8, sale: 8, off: 6, discount: 8, cheap: 8, wholesale: 6
};

const PATH_KEYWORDS = {
  'secure-login': 14,
  'account-verify': 14,
  'confirm-identity': 16,
  'connect-wallet': 18,
  'validate-seed': 22,
  'claim-reward': 16,
  'wp-admin/verify': 14,
  'signin/verify': 12,
  'webscr': 12,
  'cmd=_login': 14,
  'recovery-phrase': 22,
  'update-billing': 14,
  'unlock-account': 14,
  '/viewer/': 8,
  'docusign': 12,
  'shared-document': 12,
  'onedrive': 10,
  'sharepoint': 10,
  '/authen': 10,
  'wp-includes/secure': 16,
  'login.php': 14, 'signin.php': 14, 'verify.php': 16, 'validate.php': 14, 'confirm.php': 14,
  'update.php': 12, 'secure.php': 14, 'auth.php': 12, 'session.php': 12, 'identity.php': 14,
  '/owa/': 10, '/adfs/': 12, '/sso/': 8, '/office365/': 12, '/o365/': 12, '/m365/': 12,
  '/webmail/': 10, '/dropbox/': 10, '/wetransfer/': 10, '/docusign/': 12,
  '/index.php?': 4
};

const TECH_SUPPORT_WORDS = ['helpline', 'tollfree', 'techsupport', 'errorcode', 'alert', 'virusalert', 'defender', 'firewall', 'infected', 'warning'];
const DELIVERY_WORDS = ['parcel', 'redelivery', 'delivery', 'shipment', 'customs', 'tracking', 'package', 'postage'];
const GOV_WORDS = ['irs', 'hmrc', 'taxrefund', 'gov', 'medicare', 'socialsecurity', 'dmv', 'tolls', 'ezpass', 'fastrak'];

/**
 * Everyday words one or two letters away from a brand. Spelled like this, they are the word, not a disguised
 * brand: "cloud-hosting.com" is not iCloud, "family-trust.org" is not Truist, "codebase.io" is not Coinbase. Each
 * used to earn the look-alike check's full weight, and any second small signal then marked a real site.
 * (A domain that uses the brand itself is still caught by the brand-name checks.)
 */
const NOT_LOOKALIKES = new Set([
  'cloud', 'clouds', 'mobile', 'mobiles', 'email', 'emails', 'mail', 'mails', 'trust', 'trusts', 'trusty',
  'telegraf', 'interact', 'interacts', 'revolt', 'revolts', 'revolute', 'codebase', 'discard', 'discards', 'team', 'teams',
  'stream', 'streams', 'steal', 'steel', 'steak', 'steep', 'steer', 'stem', 'seam', 'stead', 'belle',
  'paypay', 'goggle', 'goggles', 'googly', 'strike', 'strip', 'stripes', 'striped', 'phase', 'phases',
  'chaste', 'chaser', 'chose', 'case', 'chased', 'chases', 'apply', 'ample', 'apples', 'adore',
  'amazons', 'lloyd', 'floyds', 'token', 'tokens', 'ledgers', 'phantoms', 'upholds', 'workdays',
  'outlooks', 'shoppe', 'discords', 'amazin', 'infinity', 'horizon', 'venom', 'adobo'
]);

/**
 * Real words in Spanish, German, French, Portuguese, Italian and Dutch that the look-alike test would take for a
 * misspelled brand ("welle" is German for wave, not wells; "correo" is Spanish for mail). Read like English words
 * (url.js, brandInfo): a small note, not a disguise. Never part of the English word list, which also decides U22's
 * brand-plus-word rule and what counts as a typed mash.
 *
 * Made by scripts/foreign-words.js on GitHub's machines from hermitdave/FrequencyWords, 2018 (the 50,000 most frequent
 * words of OpenSubtitles2018 per language; https://github.com/hermitdave/FrequencyWords, content CC BY-SA 4.0), then
 * read through by hand: first names and words built on a brand ("googlen", "amazone", "tresor") taken out, and
 * "telegramm" (German) put in, which the script leaves out for its doubled letter. This
 * list is an adaptation of that content and is shared under the same licence, CC BY-SA 4.0.
 */
const FOREIGN_WORDS = new Set([
  'aanrander', 'akuten', 'amaron', 'aposte', 'apostelen', 'apostemos', 'appele', 'appli', 'arame', 'arames', 'armazon', 'auskosten',
  'auslost', 'ausloste', 'auspusten', 'battent', 'baver', 'bercario', 'braken', 'bruist', 'calmarte', 'calmarti', 'capitaine', 'capitale',
  'celle', 'chale', 'chame', 'chave', 'chopee', 'clase', 'correas', 'correios', 'corremos', 'correo', 'correrse', 'corres',
  'corresponda', 'correspondaient', 'correspondait', 'correspondance', 'correspondances', 'correspondant', 'corresponde', 'correspondem', 'corresponden', 'correspondencia', 'correspondencias', 'correspondente',
  'correspondentes', 'correspondentie', 'corresponder', 'correspondeu', 'correspondia', 'correspondido', 'correspondiente', 'correspondientes', 'correspondrait', 'correspondre', 'corresponsal', 'corresponsales',
  'corresse', 'correste', 'corretos', 'corrosao', 'corrosif', 'corrosivo', 'cosaco', 'costo', 'dedicare', 'delle', 'discorda', 'discordam',
  'discordamos', 'discordar', 'discorde', 'discordia', 'discorsetto', 'discorsi', 'discorso', 'disordinata', 'disordinato', 'disordine', 'disordini', 'draken',
  'druist', 'estrade', 'etripe', 'evolutie', 'evolutionaire', 'evolutiva', 'evolutivo', 'extrade', 'feder', 'fedes', 'felle', 'financee',
  'financeira', 'financeiramente', 'financeiras', 'financeiro', 'financeiros', 'financement', 'financements', 'financent', 'financer', 'gaver', 'helle', 'induit',
  'instalaram', 'integracao', 'integracion', 'intendo', 'intendono', 'intera', 'interacao', 'interaccao', 'interaccion', 'interacciones', 'interaccoes', 'interactie',
  'interactief', 'interacties', 'interactieve', 'interactivo', 'interactuar', 'interagieren', 'interagir', 'interagire', 'interaktion', 'interamente', 'interazione', 'interazioni',
  'intercambiado', 'intercambiamos', 'intercambian', 'intercambiando', 'intercambiar', 'intercambiaron', 'intercepcao', 'intercepcion', 'interceptacao', 'interceptada', 'interceptado', 'interceptamos',
  'interceptar', 'interceptarlo', 'intercepte', 'interceptes', 'intercepto', 'interceptou', 'intercetta', 'intercettando', 'intercettare', 'intercettarlo', 'intercettata', 'intercettati',
  'intercettato', 'intercettazione', 'intercettazioni', 'intercomunicador', 'interfaccia', 'internacionais', 'internacional', 'internacionales', 'internacionalmente', 'intracraneal', 'intracraniana', 'intracranica',
  'intracranienne', 'intuito', 'inuit', 'kaken', 'kelle', 'kragen', 'krahen', 'krake', 'kraker', 'kralen', 'kramen', 'kranen',
  'kranken', 'kruist', 'kwaken', 'leder', 'manzo', 'mediare', 'medicale', 'medicalement', 'medicamente', 'medicamento', 'medicamentos', 'meditare',
  'mendicare', 'mercadillo', 'mercati', 'mercatini', 'mercatino', 'mercearia', 'mercearias', 'mercerie', 'mercurio', 'mercurius', 'mobiletto', 'monto',
  'monzon', 'mozzo', 'nacer', 'nader', 'nager', 'naher', 'navet', 'navre', 'nelle', 'openstaan', 'openstaande', 'openstaat',
  'operai', 'pantomima', 'pelle', 'phanomen', 'phanomenal', 'phanomene', 'phantombild', 'phantome', 'porton', 'raken', 'raketenwerfer', 'resolutie',
  'revoloteando', 'revoltada', 'revoltado', 'revoltant', 'revoltar', 'revoltas', 'revoltes', 'revolu', 'revolucao', 'revolucion', 'revolucionar', 'revolucionaria',
  'revolucionarias', 'revolucionario', 'revolucionarios', 'revoluciones', 'revolucoes', 'revolue', 'revolutie', 'revoluties', 'revolutionaire', 'revolutionairen', 'revolutionar', 'revolutionare',
  'revolutionaren', 'revolutionen', 'revolutionieren', 'revolutionnaire', 'revolutionnaires', 'revolutionne', 'revolutionner', 'rhein', 'schein', 'schwan', 'stirpe', 'strade',
  'stram', 'surpasse', 'surpassee', 'surpassent', 'surpasser', 'tecla', 'telegraaf', 'telegrafieren', 'telegrafiert', 'telegrafo', 'telegrafos',
  'telegramm', 'telegramma', 'telegrammi', 'telegraphe', 'telegraphie', 'telle', 'trist', 'trugst', 'unhold', 'unpassend', 'unpasslich', 'venco',
  'vendo', 'vengo', 'venho', 'vento', 'verzon', 'verzonden', 'verzonken', 'verzonnen', 'welle', 'zellen', 'zelte',
  'zelve', 'zonzo'
]);

const URL_SHORTENERS = new Set([
  'bit.ly', 'tinyurl.com', 'goo.gl', 't.co', 'ow.ly', 'is.gd', 'buff.ly', 'cutt.ly',
  'rb.gy', 'shorturl.at', 'rebrand.ly', 'tiny.cc', 'bl.ink', 'lnkd.in', 't.ly', 's.id',
  'v.gd', 'qrco.de', 'shorturl.gg', 'bitly.ws', 'bitly.com', 'u.to', 'clck.ru', 'x.gd', 'bit.do', 'surl.li', 'urlz.fr'
]);

// Email services' and mail filters' click counters: the address the reader will reach is not in the link, so the
// link's words cannot be held against it (url.js shownVersusReal). Shorteners hide it the same way. Among them
// Iterable, Postmark, Customer.io, Pardot, Brevo (sendibt) and Campaign Monitor (createsend, cmail1 to cmail30).
const CLICK_TRACKERS = [
  'list-manage.com', 'mailchi.mp', 'rs6.net', 'sendgrid.net', 'awstrack.me', 'mandrillapp.com', 'hubspotlinks.com',
  'klclick.com', 'klclick1.com', 'klclick2.com', 'klclick3.com', 'sparkpostmail.com', 'exct.net', 'mlsend.com',
  'createsend1.com', 'mailgun.org', 'convertkit-mail.com', 'convertkit-mail2.com',
  'urldefense.com', 'urldefense.proofpoint.com', 'mimecast.com', 'substack.com', 'beehiiv.com', 'app.link',
  'iterable.com', 'pstmrk.it', 'customeriomail.com', 'pardot.com', 'sendibt2.com', 'sendibt3.com',
  'createsend.com', ...Array.from({ length: 30 }, (_, i) => `cmail${i + 1}.com`)
];

// Free site builders and hosting subdomains: legitimate, but a favourite home for phishing kits.
const FREE_HOSTING = [
  '000webhostapp.com', 'weebly.com', 'wixsite.com', 'firebaseapp.com', 'web.app', 'github.io',
  'netlify.app', 'vercel.app', 'pages.dev', 'workers.dev', 'glitch.me', 'repl.co', 'replit.app',
  'blogspot.com', 'wordpress.com', 'square.site', 'webflow.io', 'framer.website', 'godaddysites.com',
  'myshopify.com', 'herokuapp.com', 'onrender.com', 'fly.dev', 'surge.sh', 'ngrok.io', 'ngrok-free.app',
  'trycloudflare.com', 'azurewebsites.net', 'appspot.com', 'r2.dev', 'ipfs.io', 'dweb.link', 'mystrikingly.com',
  'jimdosite.com', 'typedream.app', 'canva.site', 'notion.site', 'gitbook.io', 'weeblysite.com', 'framer.app',
  'bolt.host', 'webnode.page', 'carrd.co', 'glide.page', 'softr.app', 'bubbleapps.io', 'wixstudio.io', 'tilda.ws',
  'site123.me', 'yolasite.com', 'ucoz.net', 'blob.core.windows.net', 'web.core.windows.net', 'lovable.app',
  'webcindario.com', 'wcomhost.com', 'hpage.com', 'mozello.com', 'odoo.com', 'teachable.com', 'deno.dev', 'val.run',
  'gitlab.io', 'infinityfreeapp.com', 'rf.gd', 'epizy.com', 'great-site.net', 'hostingerapp.com', 'loca.lt', 'serveo.net',
  'amazonaws.com', 'cloudfront.net', 'digitaloceanspaces.com', 'backblazeb2.com', 'sharepoint.com', 'nyc3.cdn.digitaloceanspaces.com',
  // Found by counting the threat lists: each of these carries dozens to thousands of unrelated tenants.
  'wixstudio.com', 'ukit.me', 'start.page', 'webwave.dev', 'myportfolio.com', 'hsforms.com', 'hubspotdocuments.com', 'w3spaces.com',
  'm-pages.com', 'zapier.app', 'teemill.com', 'edgeone.dev', 'framer.media', 'framer.ai', 'framer.wiki', 'ghost.io', 'boxmode.io',
  'wasmer.app', 'replit.dev', 'translate.goog', 'plutio.com', 'mybluehost.me', 'forms.app', 'systeme.io', 'daftpage.com',
  'myclickfunnels.com', 'pory.app', 'twil.io', 'mytemp.website', 'wpenginepowered.com', 'cloudwaysapps.com', 'plesk.page',
  'webadorsite.com', 'craftum.io', 'onepage.me', 'activehosted.com', 'railway.app', 'mystagingwebsite.com', 'typeform.com',
  'csb.app', 'created.app', 'myfreesites.net', 'temporary.site', 'sibforms.com', 'durablesites.com', 'myqcloud.com',
  'formstack.com', 'zeabur.app', 'paperform.co', 'squarespace.com', 'mdbgo.io', 'ondigitalocean.app', 'liveblog365.com',
  'run.app', 'company.site', 'formaloo.co', 'surveysparrow.com', 'ac-page.com', 'jotform.com', 'studio.site', 'kobotoolbox.org',
  'eu.cc', 'us.cc', 'iceiy.com', 'zya.me', 'hstn.me', 'free.nf', 'xo.je', 'fwh.is', 'campaign-archive.com', 'list-manage.com',
  'rs6.net', 'sendgrid.net', 'awstrack.me', 'app.link', 'mockplus.com',
  // GoDaddy's temporary addresses for WordPress sites that have no name of their own yet.
  'myftpupload.com'
];

// Web archives. Their paths are other sites' addresses, and they hold copies of pages that are on the lists.
const ARCHIVES = ['web.archive.org', 'archive.org', 'archive.ph', 'archive.is', 'archive.today', 'webcache.googleusercontent.com'];

// Path-based free hosting (the attacker controls the path, not a subdomain).
const PATH_HOSTING = [
  'sites.google.com', 'forms.gle', 'docs.google.com', 'drive.google.com', 'storage.googleapis.com', 'storage.cloud.google.com',
  'firebasestorage.googleapis.com', 's3.amazonaws.com', 'dl.dropboxusercontent.com',
  'onedrive.live.com', '1drv.ms', 'linktr.ee', 'telegra.ph', 'ipfs.io', 'dweb.link',
  'new.express.adobe.com', 'express.adobe.com', 'indd.adobe.com', 'acrobat.adobe.com', 'app.hubspot.com', 'forms.office.com',
  'teams.live.com', 'app.box.com', 'airtable.com', 'padlet.com', 't.me', 'vk.com', 'away.vk.com', 'script.google.com',
  'lookerstudio.google.com', 'raw.githubusercontent.com', 'gist.githubusercontent.com',
  // Archives hold copies of pages that are on the lists. The archive is not the scam; only the exact archived address counts.
  ...ARCHIVES
];
// Object storage: a web page served from here was uploaded by whoever owns the bucket.
const OBJECT_STORAGE = /(^|\.)(storage\.googleapis\.com|storage\.cloud\.google\.com|firebasestorage\.googleapis\.com|s3[.-][a-z0-9-]*\.?amazonaws\.com|s3\.amazonaws\.com|blob\.core\.windows\.net|digitaloceanspaces\.com|backblazeb2\.com|r2\.dev)$/;

// Dynamic DNS: throwaway hostnames that point at home or rented machines.
const DYNAMIC_DNS = [
  'duckdns.org', 'no-ip.com', 'ddns.net', 'hopto.org', 'zapto.org', 'sytes.net', 'serveftp.com',
  'myftp.biz', 'dynu.net', 'freedns.afraid.org', 'mooo.com', 'chickenkiller.com', 'ignorelist.com',
  'servehttp.com', 'redirectme.net', 'dyndns.org', 'linkpc.net', 'publicvm.com',
  // More free dynamic-DNS services, each a name anyone can point at any machine in a minute.
  'freemyip.com', 'dynv6.net', 'ydns.eu', 'dedyn.io', 'myftp.org', 'myvnc.com', 'bounceme.net', 'servebeer.com', 'ddnsking.com', 'mywire.org',
  'servecounterstrike.com', 'serveminecraft.net', 'servegame.com', 'servehalflife.com', 'servequake.com', 'webhop.me'
];

// Browser cryptominer script hosts.
const CRYPTOMINER_HOSTS = [
  'coinhive.com', 'coin-hive.com', 'authedmine.com', 'crypto-loot.com', 'cryptoloot.pro', 'webminepool.com',
  'minero.cc', 'jsecoin.com', 'coinimp.com', 'webmine.cz', 'monerominer.rocks', 'coinerra.com', 'ppoi.org',
  'cryptonight.pro', 'deepminer.co', 'minr.pw'
];

// Extensions that execute code when opened.
const EXECUTABLE_EXT = new Set([
  'exe', 'scr', 'msi', 'msix', 'bat', 'cmd', 'com', 'pif', 'cpl', 'hta', 'jar', 'js', 'jse',
  'vbs', 'vbe', 'wsf', 'wsh', 'ps1', 'psm1', 'lnk', 'reg', 'dll', 'apk', 'xapk', 'dmg', 'pkg',
  'app', 'deb', 'rpm', 'sh', 'appimage', 'iso', 'img', 'vhd', 'vhdx', 'chm', 'msc', 'xll', 'one'
]);
const MACRO_DOC_EXT = new Set(['docm', 'xlsm', 'pptm', 'dotm', 'xltm', 'xlam', 'ppam']);
const ARCHIVE_EXT = new Set(['zip', 'rar', '7z', 'gz', 'tgz', 'tar', 'cab', 'arj', 'ace', 'bz2', 'xz', 'z']);
const DOC_EXT = new Set(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'jpg', 'jpeg', 'png', 'gif', 'mp3', 'mp4', 'csv', 'rtf']);

const FREE_MAIL_PROVIDERS = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com',
  'ymail.com', 'aol.com', 'icloud.com', 'me.com', 'mail.com', 'gmx.com', 'gmx.net', 'proton.me',
  'protonmail.com', 'zoho.com', 'yandex.com', 'yandex.ru', 'mail.ru', 'qq.com', '163.com', 'tutanota.com'
]);

// Sites the badge never appears on: search engines, top destinations, infrastructure.
// Business platforms that give every customer company its own subdomain (sign-in, help desk, intranet): a brand's
// name in front of these is that brand's own space, not a costume.
const TENANT_PLATFORMS = [
  // Fandom gives each game, film or show its own wiki: "roblox.fandom.com" is the Roblox wiki.
  'fandom.com', 'wikia.org', 'okta.com', 'oktapreview.com', 'onelogin.com', 'auth0.com', 'zendesk.com', 'freshdesk.com', 'atlassian.net',
  'service-now.com', 'servicenowservices.com', 'my.salesforce.com', 'force.com', 'salesforce.com', 'my.site.com',
  'slack.com', 'zoom.us', 'webex.com', 'box.com', 'sharepoint.com', 'workday.com', 'myworkdayjobs.com',
  'greenhouse.io', 'lever.co', 'bamboohr.com', 'status.io', 'statuspage.io', 'helpscoutdocs.com', 'intercom.help',
  'gitbook.io', 'readme.io', 'docebosaas.com', 'thinkific.com', 'teachable.com', 'kajabi.com', 'ukg.net',
  'successfactors.com', 'sapsf.com', 'oraclecloud.com', 'custhelp.com', 'desk.com', 'hubspotpagebuilder.com'
];

const DEFAULT_ALLOWLIST = [
  'google.com', 'bing.com', 'duckduckgo.com', 'yahoo.com', 'search.brave.com',
  'ecosia.org', 'startpage.com', 'baidu.com', 'yandex.com',
  'wikipedia.org', 'youtube.com', 'github.com', 'stackoverflow.com', 'reddit.com',
  'x.com', 'twitter.com', 'facebook.com', 'instagram.com', 'linkedin.com', 'tiktok.com',
  'amazon.com', 'apple.com', 'icloud.com', 'microsoft.com', 'live.com', 'office.com',
  'openai.com', 'chatgpt.com', 'claude.ai', 'anthropic.com', 'deepseek.com',
  'netflix.com', 'paypal.com', 'ebay.com', 'walmart.com', 'target.com', 'bestbuy.com',
  'nytimes.com', 'bbc.co.uk', 'bbc.com', 'cnn.com', 'theguardian.com', 'imdb.com', 'spotify.com',
  'dropbox.com', 'zoom.us', 'slack.com', 'notion.so', 'figma.com', 'stripe.com',
  'cloudflare.com', 'mozilla.org', 'w3.org', 'npmjs.com', 'python.org', 'nodejs.org',
  'developer.mozilla.org', 'gov.uk', 'usa.gov', 'irs.gov', 'nhs.uk', 'who.int', 'europa.eu'
];

// Seed threat data so every mask works on day one, before feeds are refreshed.
const SEED_BLOCKLIST = [
  { host: 'paypa1-secure-login.com', category: 'phishing', threat: 'scam' },
  { host: 'apple-id-verify-support.xyz', category: 'phishing', threat: 'scam' },
  { host: 'netflix-billing-update.top', category: 'phishing', threat: 'scam' },
  { host: 'metamask-wallet-restore.cfd', category: 'crypto_drainer', threat: 'scam' },
  { host: 'usps-redelivery-fee.sbs', category: 'smishing', threat: 'scam' },
  { host: 'amazon-refund-center.icu', category: 'phishing', threat: 'scam' },
  { host: 'crypto-doubler-elon.live', category: 'crypto_scam', threat: 'scam' },
  { host: 'nike-outlet-clearance90.top', category: 'fake_store', threat: 'scam' },
  { host: 'microsoft-support-alert.click', category: 'tech_support_scam', threat: 'scam' },
  { host: 'steamcommunlty.com', category: 'phishing', threat: 'scam' },
  { host: 'chrome-update-required.top', category: 'fake_update', threat: 'malware' },
  { host: 'flashplayer-update-now.xyz', category: 'fake_update', threat: 'malware' },
  { host: 'free-crack-downloads.icu', category: 'trojan_distribution', threat: 'virus' }
];

/**
 * Phrase sets that recur across phishing kits and scam templates. A page that
 * contains most of one set is compared to that known scam family.
 */
const SCAM_KITS = [
  { id: 'kit_m365', threat: 'scam', label: 'Microsoft 365 credential phishing kit', min: 3,
    phrases: ['sign in to your account', 'loginfmt', 'passwd', 'keep me signed in', 'microsoft', 'forgot my password'] },
  { id: 'kit_seed', threat: 'scam', label: 'Crypto wallet seed-phrase drainer', min: 2,
    phrases: ['recovery phrase', 'seed phrase', '12-word', '24-word', 'secret phrase', 'import wallet', 'private key', 'connect wallet'] },
  { id: 'kit_parcel', threat: 'scam', label: 'Parcel redelivery fee scam', min: 2,
    phrases: ['could not be delivered', 'incomplete address', 'redelivery', 'delivery fee', 'your package', 'update your address'] },
  { id: 'kit_bank', threat: 'scam', label: 'Bank account suspension phishing', min: 3,
    phrases: ['account has been suspended', 'unusual activity', 'verify your identity', 'restore access', 'online banking', 'card number'] },
  { id: 'kit_giveaway', threat: 'scam', label: 'Crypto giveaway / doubling scam', min: 2,
    phrases: ['send any amount', 'double your', 'giveaway', 'will be sent back', 'limited time', 'participate'] },
  { id: 'kit_techsupport', threat: 'scam', label: 'Tech-support scare page', min: 2,
    phrases: ['your computer has been blocked', 'call microsoft', 'toll free', 'do not close this window', 'virus detected', 'windows defender'] },
  { id: 'kit_store', threat: 'scam', label: 'Fake clearance store', min: 3,
    phrases: ['closing down sale', 'up to 90% off', 'limited stock', 'free shipping worldwide', 'last day', 'clearance'] },
  { id: 'kit_docshare', threat: 'scam', label: 'Shared-document login lure', min: 2,
    phrases: ['shared a document', 'view document', 'sign in to view', 'docusign', 'onedrive', 'secure file'] },
  { id: 'kit_fakeupdate', threat: 'malware', label: 'Fake browser update', min: 2,
    phrases: ['update your browser', 'browser is out of date', 'critical update', 'chrome update', 'download update', 'install now'] },
  { id: 'kit_clickfix', threat: 'malware', label: 'Fake CAPTCHA "ClickFix" command lure', min: 2,
    phrases: ['press windows', 'win + r', 'ctrl + v', 'verify you are human', 'powershell', 'mshta', 'i am not a robot'] },
  { id: 'kit_pushbait', threat: 'malware', label: 'Notification-permission bait', min: 2,
    phrases: ['click allow', 'to confirm you are not a robot', 'press allow', 'allow notifications', 'to watch the video'] }
];

// A company's own page on a free platform, named by exact address and read to be the company's: Google's official blog is
// a blogspot page. A name pattern would let anyone claim it, so each is listed whole. Brand token, by host.
/**
 * Long-standing organisations whose own longer name holds a brand's: ZoomCare is a clinic, not Zoom; Norton Healthcare a
 * hospital group, not the antivirus. The joined word ("care", "bank", "stores") is one that lures use too ("nortoncare"),
 * so no rule about the word can tell them apart; only knowing the organisation can.
 *
 * Made by scripts/local-model/longer.js (wip/r1245-localmodel) on GitHub's machines: on the Majestic Million list, the
 * name in one piece, registered in 2012 or earlier, still read as borrowed by U22. Then read by hand: only those whose own
 * site answers under that name (Apple Bank's refuses machines; the FDIC's bank register gives its address). Whole
 * domains only, so "zoomcare-login.com", "zoomcares.com" and "nortoncare.com" stay borrowed names.
 *
 * Also banks and phone companies whose own name is a letter or two from a brand's (Commercial Bank of Ceylon is combank.lk).
 * No rule can tell them from a copy: every letter that frees one of them frees a page of copies. Each is proven by other
 * organisations' pages or its own reports. "combank.com" and "combank-login.com" stay near spellings.
 */
const LONGER_NAMES = new Set([
  'zoomcare.com', 'nortonhealthcare.com', 'applebank.com', 'appleseeds.com', 'appleseeds.org', 'usapple.org', 'amazonteam.org',
  'portalamazonia.com', 'stripesstores.com', 'bridgewise.com', 'anthropics.com', 'steampunkworkshop.com', 'securityledger.com',
  'theoutlookonline.com', 'thetelegram.com', 'columbustelegram.com', 'gctelegram.com', 'torringtontelegram.com',
  'combank.lk', 'combanketh.et', 'citicbank.com', 'cotabank.com.tw', 'idbank.am', 'gmobile.vn', 'interracu.com'
]);

const OFFICIAL_ON_PLATFORMS = { 'googleblog.blogspot.com': 'google' };

module.exports = {
  OFFICIAL_ON_PLATFORMS, LONGER_NAMES, MULTI_SUFFIXES, RISKY_TLDS, KIT_FILES, ARCHIVES, PROTECTED_BRANDS, HOST_KEYWORDS, PATH_KEYWORDS, NOT_LOOKALIKES, FOREIGN_WORDS,
  TECH_SUPPORT_WORDS, DELIVERY_WORDS, GOV_WORDS, URL_SHORTENERS, CLICK_TRACKERS, FREE_HOSTING, DYNAMIC_DNS, OBJECT_STORAGE,
  CRYPTOMINER_HOSTS, EXECUTABLE_EXT, MACRO_DOC_EXT, ARCHIVE_EXT, DOC_EXT, FREE_MAIL_PROVIDERS,
  DEFAULT_ALLOWLIST, SEED_BLOCKLIST, SCAM_KITS, PATH_HOSTING, TENANT_PLATFORMS
};
