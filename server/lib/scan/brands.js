'use strict';
/**
 * Brands scammers impersonate, with every domain each brand really owns.
 * A brand name on any other domain is treated as impersonation, so the
 * official lists need to be complete - including country and short domains.
 * Left out on purpose, though the brand owns them: domains where customers or sellers put up pages of their own
 * (microsoftcrmportals.com, myworkdaysite.com, ebaystores.co.uk). Listing one would vouch for a stranger's page.
 */

const AMAZON_CC = ['com', 'co.uk', 'de', 'fr', 'it', 'es', 'ca', 'co.jp', 'in', 'com.au', 'com.br', 'com.mx', 'nl', 'se', 'pl', 'sg', 'ae', 'sa', 'eg', 'com.tr', 'com.be', 'cn', 'co.za'];
const GOOGLE_CC = ['com', 'co.uk', 'de', 'fr', 'it', 'es', 'ca', 'co.jp', 'co.in', 'com.au', 'com.br', 'com.mx', 'nl', 'se', 'pl', 'ru', 'com.sg', 'ae', 'com.tr', 'be', 'ch', 'at', 'dk', 'no', 'fi', 'ie', 'pt', 'gr', 'cz', 'co.za', 'co.nz', 'com.ar', 'cl', 'co.kr', 'com.hk', 'com.tw', 'co.id', 'com.ph', 'com.vn', 'com.my', 'co.th', 'com.pk', 'com.ng', 'com.sa', 'com.eg', 'co.il', 'hu', 'ro', 'com.ua', 'lk'];
const EBAY_CC = ['com', 'co.uk', 'de', 'fr', 'it', 'es', 'ca', 'com.au', 'nl', 'at', 'ch', 'ie', 'be', 'pl', 'com.sg', 'com.hk', 'com.my', 'ph'];

const cc = (name, list) => list.map((suffix) => `${name}.${suffix}`);

const BRANDS = [
  // Payments and banks
  { token: 'paypal', domains: ['paypal.com', 'paypal.me', 'paypalobjects.com', 'paypal-community.com', 'paypalhere.com', ...cc('paypal', ['co.uk', 'de', 'fr', 'it', 'es', 'nl', 'ca', 'com.au']), 'paypal-corp.com', 'paypal-deutschland.de', 'paypal-engineering.com', 'paypal-status.com', 'paypal.biz', 'paypal-brasil.com.br', 'paypal-france.fr', 'paypal-information.com', 'paypal-knowledge.com', 'paypal-latam.com', 'paypal-marketing.pl', 'paypal-mena.com', 'paypal-nakit.com', 'paypal-prepagata.com', 'paypal-prepaid.com', 'paypal.at', 'paypal.be', 'paypal.ch', 'paypal.cl', 'paypal.cn', 'paypal.co', 'paypal.co.id', 'paypal.co.il', 'paypal.co.in', 'paypal.co.nz', 'paypal.co.th', 'paypal.co.za', 'paypal.com.ar', 'paypal.com.br', 'paypal.com.hk', 'paypal.com.mx', 'paypal.com.my', 'paypal.com.pe', 'paypal.com.sa', 'paypal.com.sg', 'paypal.com.tr', 'paypal.com.tw', 'paypal.com.ve', 'paypal.dk', 'paypal.eu', 'paypal.fi', 'paypal.ie', 'paypal.jp', 'paypal.lu', 'paypal.no', 'paypal.ph', 'paypal.pl', 'paypal.pt', 'paypal.se', 'paypal.vn', 'paypalbenefits.com', 'thepaypalblog.com', 'xoom.com', 'joinhoney.com', 'braintreepayments.com', 'braintreegateway.com', 'hyperwallet.com', 'paidy.com', 'zettle.com', 'izettle.com'] },
  { token: 'venmo', domains: ['venmo.com'] },
  { token: 'zelle', domains: ['zellepay.com', 'zelle.com'] },
  { token: 'cashapp', domains: ['cash.app', 'square.com', 'squareup.com', 'block.xyz'] },
  // A brand's own name on a generic ending (stripe.dev, dropbox.tech, spotify.design) is its developer, design or
  // engineering site. Listed one by one, and only the ones proven the brand's own (scripts/brand-proof.js, run by
  // .github/workflows/brand-proof.yml on every change here): any other stays borrowed.
  { token: 'stripe', domains: ['stripe.com', 'stripe.network', ...cc('stripe', ['dev', 'press']), 'stripe.global', 'stripe.partners', 'link.com'] },
  { token: 'wise', domains: ['wise.com', 'transferwise.com', 'wise.jobs'] },
  { token: 'revolut', domains: ['revolut.com', 'revolut.me'] },
  { token: 'chase', domains: ['chase.com', 'chase.co.uk', 'jpmorganchase.com', 'jpmorgan.com', 'chasepaymentech.com', 'careersatchase.com', 'chase.ca', 'chase.mobi', 'chasebonus.com', 'chasecreditcards.com', 'chasedigitalpayments.com', 'chasemobilepay.com', 'chasepay.com', 'chasepay.mobi', 'chasetravel.com', 'chasetrp.com', 'jpmchase.com', 'jpmorganchasecc.com', 'ultimaterewards.com', 'jpmorganassetmanagement.com', 'nutmeg.com', 'theinfatuation.com'] },
  { token: 'wellsfargo', domains: ['wellsfargo.com', 'wf.com', 'wellsfargoadvisors.com', 'wellsfargorewards.com'] },
  { token: 'bankofamerica', domains: ['bankofamerica.com', 'bofa.com', 'ml.com', 'merrilledge.com', 'merrill.com', 'bofaml.com', 'bofasecurities.com'] },
  { token: 'citibank', domains: ['citi.com', 'citibank.com', 'citibankonline.com', 'accountonline.com', 'banamex.com', 'citibanamex.com', 'citibank.co.in', 'citibank.co.uk', 'citicards.com', 'citigroup.com', 'thankyou.com', 'citiprivatepass.com'] },
  { token: 'capitalone', domains: ['capitalone.com', 'capitalonecareers.com', 'capitaloneshopping.com', 'capitalone.ca', 'capitalone.co.uk', 'capitalone360.com', 'discover.com'] },
  { token: 'americanexpress', domains: ['americanexpress.com', 'amex.com', 'aexp.com', 'americanexpress.co.uk', 'americanexpress.io', 'resy.com', 'kabbage.com'] },
  { token: 'amex', domains: ['americanexpress.com', 'amex.com', 'aexp.com', 'amexgiftcard.com', 'amexmail.com', 'amexglobalbusinesstravel.com', 'amextravel.com', 'resy.com'] },
  { token: 'usaa', domains: ['usaa.com', 'usaa360.com'] },
  { token: 'truist', domains: ['truist.com', 'bbt.com', 'suntrust.com', 'truist.mobi'] },
  // South Africa's Absa: its sign-in pages are copied onto unrelated domains as "absa.<something>.co.za".
  // Absa Bank Kenya is the group's own bank there (found by the false-alarm gate, scripts/fpgate).
  { token: 'absa', initials: true, domains: ['absa.co.za', 'absa.africa', 'absabank.co.ke'] },
  { token: 'santander', domains: ['santander.com', 'santander.co.uk', 'santander.es', 'santanderbank.com', 'farolsantander.com.br', 'gruposantander.es', 'santanderconsumerusa.com', 'santanderrio.com.ar', 'santandersmusic.com', 'santanderuniversidades.com.br', 'santanderx.com', 'bancosantander.es', 'santander.cl', 'santander.com.br', 'santander.com.mx', 'santander.de', 'santander.pl', 'santander.pt', 'openbank.es'] },
  { token: 'hsbc', domains: ['hsbc.com', 'hsbc.co.uk', 'hsbc.com.hk', 'hsbc.fr', 'us.hsbc.com', 'hsbcnet.com', 'hsbcprivatebank.com', 'firstdirect.com', 'hsbc.ae', 'hsbc.co.in', 'hsbc.com.au', 'hsbc.com.mx', 'hsbc.com.sg', 'hsbc.uk'] },
  { token: 'barclays', domains: ['barclays.co.uk', 'barclays.com', 'barclaycard.co.uk', 'barclaycardus.com', 'barclaysus.com', 'barclays.in', 'barclaysbank.com', 'barclayscorp.com'] },
  { token: 'natwest', domains: ['natwest.com', 'natwestgroup.com', 'natwestinternational.com', 'rbs.co.uk', 'ulsterbank.ie', 'coutts.com', 'rbs.com'] },
  { token: 'lloyds', domains: ['lloydsbank.com', 'lloydsbank.co.uk', 'lloydsbankinggroup.com', 'lloydsbank.nl', 'bankofscotland.co.uk', 'halifax.co.uk', 'lloydsbankbusiness.com', 'lloydsbankcommercial.com', 'mbna.co.uk', 'scottishwidows.co.uk', 'lexautolease.co.uk'] },
  { token: 'mastercard', domains: ['mastercard.com', 'mastercard.us', 'mastercardservices.com', 'mastercard.co.uk', 'mastercard.de'] },
  { token: 'interac', domains: ['interac.ca'] },
  { token: 'mercadopago', domains: ['mercadopago.com', 'mercadopago.com.br', 'mercadopago.com.mx', 'mercadopago.com.ar', 'mercadopago.cl', 'mercadopago.com.co', 'mercadopago.com.ec', 'mercadopago.com.pe', 'mercadopago.com.uy', 'mercadolibre.com', 'mercadolivre.com.br', 'mercadolivre.com', 'mercadolibre.com.ar', 'mercadolibre.com.mx', 'mercadolibre.com.co', 'mercadolibre.com.uy', 'mercadolibre.com.pe', 'mercadolibre.com.ec', 'mercadolibre.com.ve', 'mercadolibre.com.bo', 'mercadolibre.com.py', 'mercadolibre.com.do', 'mercadolibre.com.gt', 'mercadolibre.com.ni', 'mercadolibre.com.sv', 'mercadolibre.com.pa', 'mercadolibre.com.hn'] },

  // Big tech and accounts
  { token: 'apple', domains: ['apple.com', 'apple.com.cn', 'apple.news', 'icloud.com', 'me.com', 'apple.co', 'mzstatic.com', 'apple-expo.com', 'cdn-apple.com', 'applecard.apple', 'applemusic.com', 'itunes.com', 'beatsbydre.com', 'claris.com', 'shazam.com'] },
  { token: 'icloud', domains: ['icloud.com', 'apple.com', 'icloud-content.com'] },
  { token: 'microsoft', domains: ['microsoft.com', 'microsoftonline.com', 'microsoft365.com', 'microsoftedge.com', 'live.com', 'outlook.com', 'office.com', 'windows.com', 'windows.net', 'azure.com', 'msn.com', 'bing.com', 'xbox.com', 'sharepoint.com', 'onedrive.com', 'skype.com', 'msauth.net', 'msftauth.net', 'windowsupdate.com', 'update.microsoft.com', 'microsoftedgeinsider.com', 'microsoftelearning.com', 'microsoftemail.com', 'microsoftpdc.com', 'microsoftrnd.co.il', 'microsoftstore.com', 's-microsoft.com', 'xbox360.com', 'microsoftsupport.com', 'cloud.microsoft', 'minecraft.net', 'xboxlive.com'] },
  { token: 'outlook', domains: ['outlook.com', 'live.com', 'office.com', 'microsoft.com', 'office365.com'] },
  { token: 'office365', domains: ['office.com', 'office365.com', 'microsoft.com'] },
  { token: 'onedrive', domains: ['onedrive.com', 'live.com', 'microsoft.com', 'sharepoint.com'] },
  { token: 'sharepoint', domains: ['sharepoint.com', 'microsoft.com'] },
  { token: 'google', domains: [...cc('google', GOOGLE_CC), 'googleapis.com', 'gstatic.com', 'googleusercontent.com', 'googlevideo.com', 'withgoogle.com', 'googlemail.com', 'goo.gl', 'g.co', 'gmail.com', 'youtube.com', 'google', ...cc('google', ['dev', 'org']), 'google-melange.com', 'google.cc', 'google.cf', 'google.ga', 'google.info', 'google.ml', 'google.tk', 'googleadservices.com', 'googleblog.com', 'googlestore.com', 'google.ad', 'google.as', 'google.bg', 'google.cat', 'google.cn', 'google.com.ai', 'google.com.ec', 'google.com.pr', 'google.si', 'googlecommerce.com', 'waze.com', 'fitbit.com', 'nest.com', 'mandiant.com'] },
  { token: 'gmail', domains: ['gmail.com', 'google.com'] },
  { token: 'youtube', domains: ['youtube.com', 'youtu.be', 'ytimg.com', 'youtube-nocookie.com'] },
  { token: 'amazon', domains: [...cc('amazon', AMAZON_CC), 'amazonaws.com', 'amazon.dev', 'a2z.com', 'amzn.to', 'media-amazon.com', 'primevideo.com', 'aboutamazon.com', 'amazonpay.com', 'amazon.jobs', 'amazon.science', 'amazon-adsystem.com', 'amazonappstoredev.com', 'amazonaws-china.com', 'amazoncareerchoice.com', 'amazonsellerservices.com', 'amazonservices.com', 'amazonwebservices.com', 'assoc-amazon.com', 'images-amazon.com', 'amazon.cl', 'amazon.com.co', 'amazon.com.ng', 'amazon.ie', 'amazon.lu', 'amazon.work', 'amazonalexa.com', 'amazonbusiness.com', 'amazonforum.com', 'amazonfresh.com', 'amazonmusic.com', 'amazonvideo.com', 'associates-amazon.com', 'payments-amazon.com', 'audible.com', 'audible.co.uk', 'ring.com', 'blinkforhome.com', 'comixology.com', 'imdb.com', 'shopbop.com', 'woot.com', 'zappos.com'] },
  { token: 'netflix', domains: ['netflix.com', 'nflxext.com', 'nflximg.net', 'netflix.net', 'netflix.shop', 'netflix.ca', 'netflix.cn', 'netflix.co.jp', 'netflix.co.nz', 'netflix.co.uk', 'netflix.com.br', 'netflix.com.mx', 'netflix.de', 'netflix.es', 'netflix.in', 'netflix.nl', 'netflix.pt'] },
  { token: 'spotify', domains: ['spotify.com', 'spotify.link', 'scdn.co', 'spoti.fi', 'spotify.design', 'atspotify.com', 'byspotify.com', 'enspotify.com', 'forspotify.com', 'fromspotify.com', 'spotify.dev', 'spotify.net', 'withspotify.com'] },
  { token: 'adobe', domains: ['adobe.com', 'adobe.io', 'adobelogin.com', 'typekit.net', 'adobesign.com', 'marketo.com', 'workfront.com', 'magento.com', 'fotolia.com'] },
  { token: 'dropbox', domains: ['dropbox.com', 'dropboxmail.com', 'dropboxusercontent.com', 'db.tt', ...cc('dropbox', ['tech', 'design']), 'dropbox.jobs', 'dropboxforum.com', 'dropboxsign.com', 'getdropbox.com', 'hellosign.com', 'hellofax.com'] },
  { token: 'docusign', domains: ['docusign.com', 'docusign.net', 'docusign.co.uk', 'docusign.fr'] },
  // Link shorteners: a page named for one pretends to be a short link you can trust to forward you.
  { token: 'tinyurl', domains: ['tinyurl.com'] },
  { token: 'bitly', domains: ['bitly.com', 'bit.ly'] },
  // More of the most impersonated names (banks, posts, streaming, taxes, games). Brands that are ordinary words
  // (Discover, Target, Citizens, Chime, Vanguard) are left out: their names turn up in honest sites everywhere. So
  // are games with big fan scenes (Minecraft, Fortnite, Twitch): minecraft.wiki and the like are not imitations.
  { token: 'navyfederal', domains: ['navyfederal.org'] },
  { token: 'monzo', domains: ['monzo.com'] },
  { token: 'desjardins', domains: ['desjardins.com', 'desjardinsassurancevie.com', 'desjardinsbank.com'] },
  { token: 'scotiabank', domains: ['scotiabank.com', 'scotiabank.ca', 'scotiabankcolpatria.com', 'scotiabank.com.mx'] },
  { token: 'tdbank', domains: ['td.com', 'tdbank.com', 'tdameritrade.com'] },
  { token: 'commbank', domains: ['commbank.com.au', 'netbank.com.au'] },
  { token: 'westpac', domains: ['westpac.com.au', 'westpac.co.nz'] },
  { token: 'schwab', domains: ['schwab.com', 'aboutschwab.com', 'schwabcharitable.org', 'schwabplan.com', 'thinkorswim.com'] },
  { token: 'etrade', domains: ['etrade.com', 'morganstanley.com', 'etrade.net', 'etradefinancial.com'] },
  { token: 'laposte', domains: ['laposte.fr', 'laposte.net', 'labanquepostale.fr', 'lapostemobile.fr', 'colissimo.fr'] },
  { token: 'correos', domains: ['correos.es', 'correos.com', 'correosexpress.com'] },
  // Argentina's post, not Spain's Correos: its certificate names Correo Oficial de la Republica Argentina S.A.
  { token: 'correoargentino', domains: ['correoargentino.com.ar'] },
  { token: 'postnl', domains: ['postnl.nl', 'postnl.com', 'postnl.post', 'postnl.be'] },
  { token: 'aramex', domains: ['aramex.com', 'aramex.co.za'] },
  { token: 'disney', domains: ['disney.com', 'disneyplus.com', 'go.com', 'disneystore.com', 'disney.co.uk', 'disneyplus.co.uk', 'disney-studio.jp', 'disney100exhibit.com', 'disneycareers.com', 'disneygiftcard.com', 'disneylandparis-news.com', 'disneynow.com', 'disneystore.fr', 'shopdisney.com', 'shopdisney.fr', 'disneycruise.com', 'disneycruiseline.com', 'disneydestinations.com', 'disneyemail.com', 'disneyland.com', 'disneylandparis.com', 'disneymovieinsiders.com', 'disneyparks.com', 'disneyplus.net', 'disneyvacationclub.com', 'disneyworld.com', 'd23.com', 'exploringtwdc.com', 'thewaltdisneycompany.com', 'disneyaulani.com', 'disneyonbroadway.com', 'disneytermsofuse.com', 'disneylive.com', 'moviesanywhere.com', 'pixar.com', 'marvel.com', 'starwars.com', 'abc.com', 'espn.com', 'nationalgeographic.com'] },
  { token: 'disneyplus', domains: ['disneyplus.com', 'disney.com', 'thewaltdisneycompany.com', 'disneyaulani.com', 'disneyonbroadway.com', 'disneytermsofuse.com', 'moviesanywhere.com', 'pixar.com', 'marvel.com', 'starwars.com', 'espn.com', 'nationalgeographic.com'] },
  { token: 'hulu', domains: ['hulu.com', 'huluad.com', 'hulumail.com'] },
  { token: 'hbomax', domains: ['hbomax.com', 'max.com', 'hbo.com', 'wbd.com', 'warnerbros.com'] },
  { token: 'paramountplus', domains: ['paramountplus.com', 'paramount.com', 'cbs.com', 'mtv.com', 'nick.com', 'pluto.tv'] },
  { token: 'intuit', domains: ['intuit.com', 'turbotax.com', 'quickbooks.com', 'creditkarma.com', 'mint.com', 'intuit.ca', 'intuitconnect.com'] },
  { token: 'turbotax', domains: ['turbotax.com', 'intuit.com', 'turbotax.ca'] },
  { token: 'quickbooks', domains: ['quickbooks.com', 'intuit.com', 'quickbooks.co.uk', 'quickbooksonline.com'] },
  { token: 'etsy', domains: ['etsy.com', 'etsy.me', 'etsystudio.com'] },
  { token: 'xbox', domains: ['xbox.com', 'microsoft.com', 'xboxlive.com'] },
  { token: 'battlenet', domains: ['battle.net', 'blizzard.com', 'diablo3.com'] },
  { token: 'riotgames', domains: ['riotgames.com', 'leagueoflegends.com', 'playvalorant.com', 'riotgames.net'] },
  // Password managers: one stolen login opens every other account.
  { token: 'lastpass', domains: ['lastpass.com', 'lastpass.eu', 'lastpass.io'] },
  { token: 'bitwarden', domains: ['bitwarden.com', 'bitwarden.eu', 'bitwarden.net'] },
  { token: 'dashlane', domains: ['dashlane.com'] },
  { token: 'nordpass', domains: ['nordpass.com'] },
  { token: 'tesla', domains: ['tesla.com', 'teslamotors.com', 'tesla.cn'] },
  { token: 'nike', domains: ['nike.com', 'nike.net', 'swoosh.com', 'nikeinc.com', 'nike.com.br', 'nike.com.cn', 'nike.com.hk', 'nike.in', 'converse.com', 'jordan.com'] },
  { token: 'rayban', domains: ['ray-ban.com', 'rayban.com', 'luxottica.com'] },
  { token: 'oakley', domains: ['oakley.com'] },
  { token: 'adidas', domains: ['adidas.com', 'adidas.co.uk', 'adidas.de', 'adidas-group.com', 'adidas.ca', 'adidas.com.au', 'adidas.es', 'adidas.fr', 'adidas.it', 'adidas.nl'] },
  { token: 'adp', domains: ['adp.com', 'adp.ca', 'adp.co.uk', 'adp.fr', 'adp.de', 'adp.es', 'adp.it', 'adp.com.au', 'adpinfo.com'] },
  { token: 'workday', domains: ['workday.com', 'myworkday.com', 'workdaysuite.com'] },
  { token: 'wetransfer', domains: ['wetransfer.com', 'we.tl'] },
  { token: 'zoom', domains: ['zoom.us', 'zoom.com', 'zoomgov.com'] },
  { token: 'openai', domains: ['openai.com', 'chatgpt.com', 'oaistatic.com', 'openai.fund'] },
  { token: 'chatgpt', domains: ['chatgpt.com', 'openai.com'] },
  { token: 'anthropic', domains: ['anthropic.com', 'claude.ai', 'claude.com'] },
  { token: 'deepseek', domains: ['deepseek.com'] },

  // Social
  { token: 'facebook', domains: ['facebook.com', 'fb.com', 'fb.me', 'fbcdn.net', 'messenger.com', 'meta.com', 'facebook.net', 'facebookmail.com', 'facebook.design', 'facebooks.com', 'oculus.com'] },
  { token: 'instagram', domains: ['instagram.com', 'cdninstagram.com', 'ig.me', 'instagram-engineering.com', 'instagram-press.com', 'instagram.co'] },
  { token: 'whatsapp', domains: ['whatsapp.com', 'whatsapp.net', 'wa.me'] },
  { token: 'linkedin', domains: ['linkedin.com', 'lnkd.in', 'licdn.com', 'linkedin.cn'] },
  { token: 'tiktok', domains: ['tiktok.com', 'tiktokcdn.com', 'tiktokv.com', 'tiktokglobalshop.com', 'tiktokshop.com', 'tiktokw.us', 'bytedance.com'] },
  { token: 'discord', domains: ['discord.com', 'discord.gg', 'discordapp.com', 'discord.media', 'discordapp.net', 'discord.gift', 'discord.gifts', 'discord.new', 'discordstatus.com'] },
  // telegra.ph is Telegram's own publishing site; like t.me, its pages are written by users (see PATH_HOSTING).
  { token: 'telegram', domains: ['telegram.org', 't.me', 'telegram.me', 'telegra.ph'] },
  { token: 'snapchat', domains: ['snapchat.com', 'snap.com', 'bitmoji.com'] },

  // Shopping and delivery
  { token: 'ebay', domains: cc('ebay', EBAY_CC).concat(['ebayimg.com', 'ebaystatic.com', 'ebayinc.com', 'ebay-us.com', 'ebay.co.th', 'ebay.com.tw', 'ebay.ru', 'ebay.se', 'ebay.vn', 'ebaymainstreet.com', 'ebaymotors.com', 'tcgplayer.com']) },
  { token: 'walmart', domains: ['walmart.com', 'walmart.ca', 'walmartimages.com', 'walmartmoneycard.com', 'walmartstores.com', 'walmart-jump.com', 'walmart.com.mx', 'walmart.org', 'walmart.pharmacy', 'walmartcanada.ca', 'samsclub.com'] },
  { token: 'shopify', domains: ['shopify.com', 'myshopify.com', 'shopifycdn.com', 'shopify.engineering', 'shopify.ca', 'shopify.co.uk'] },
  { token: 'shopee', domains: ['shopee.com', 'shopee.co.id', 'shopee.com.my', 'shopee.sg', 'shopee.ph', 'shopee.vn', 'shopee.co.th', 'shopee.tw', 'shopee.com.br', 'shopee.com.mx', 'shopeemobile.com'] },
  { token: 'aliexpress', domains: ['aliexpress.com', 'aliexpress.us', 'alicdn.com', 'aliexpress-media.com', 'aliexpress.fr', 'aliexpress.ru'] },
  { token: 'temu', domains: ['temu.com'] },
  { token: 'shein', domains: ['shein.com', 'shein.co.uk', 'sheingroup.com', 'shein.com.mx', 'shein.us', 'sheinemail.com', 'romwe.com'] },
  { token: 'bestbuy', domains: ['bestbuy.com', 'bestbuy.ca', 'geeksquad.com', 'bestbuy-jobs.com', 'bestbuybusiness.com', 'bestbuycanada.ca'] },
  { token: 'geeksquad', domains: ['geeksquad.com', 'bestbuy.com'] },
  { token: 'ticketmaster', domains: ['ticketmaster.com', 'ticketmaster.co.uk', 'ticketmaster.ca', 'ticketmaster.com.au', 'livenation.com', 'ticketmaster.at', 'ticketmaster.be', 'ticketmaster.ch', 'ticketmaster.co.nz', 'ticketmaster.com.mx', 'ticketmaster.de', 'ticketmaster.dk', 'ticketmaster.es', 'ticketmaster.fi', 'ticketmaster.ie', 'ticketmaster.it', 'ticketmaster.nl', 'ticketmaster.no', 'ticketmaster.pl', 'ticketmaster.se', 'ticketweb.com', 'ticketweb.ca', 'ticketweb.ie', 'ticketweb.co.nz', 'ticketweb.com.au'] },
  // Antivirus names: the "your subscription renewed, call for a refund" scam.
  { token: 'norton', domains: ['norton.com', 'nortonlifelock.com', 'gen.digital', 'lifelock.com', 'avast.com', 'avg.com', 'avira.com', 'gendigital.com', 'reputationdefender.com'] },
  { token: 'mcafee', domains: ['mcafee.com', 'mcafeehelp.com', 'mcafeesecure.com', 'mcafeesecurity.com'] },
  { token: 'cloudflare', domains: ['cloudflare.com', 'cloudflare.net', 'cloudflareinsights.com', 'one.one.one.one', 'cloudflare-dns.com'] },
  { token: 'costco', domains: ['costco.com', 'costco.ca', 'costco.co.uk', 'costco.co.jp', 'costco.co.kr', 'costco.com.au', 'costco.com.mx', 'costco.com.tw', 'costcoauto.com', 'costcobusinesscentre.ca', 'costcobusinessdelivery.com', 'costcophotocenter.com', 'costcophotocentre.ca', 'costcotravel.com'] },
  // DPD's parcel-fee pages ("mydpd.<letters>.top/track-ch") are among the commonest delivery lures in Europe.
  { token: 'dpd', initials: true, domains: ['dpd.com', 'dpdgroup.com', 'dpd.co.uk', 'dpdlocal.co.uk', 'dpd.de', 'dpd.fr', 'dpd.nl', 'dpd.be', 'dpd.ch', 'dpd.at', 'dpd.ie', 'dpd.cz', 'dpd.sk', 'dpd.com.pl', 'dpd.pt', 'dpd.ro', 'dpd.hu', 'dpd.hr', 'dpd.si', 'dpd.lt', 'dpd.lv', 'dpd.ee', 'dpd.lu'] },
  { token: 'poshmark', domains: ['poshmark.com', 'poshmark.ca', 'poshmark.com.au'] },
  { token: 'dhl', domains: ['dhl.com', 'dhl.de', 'dhl.co.uk', 'dhl.fr', 'dhlparcel.nl', 'dhl.nl', 'deutschepost.de', 'dhl.at', 'dhl.be', 'dhl.ch', 'dhl.es', 'dhl.it', 'dhl.pl', 'dhlecs.com', 'dhlglobalmail.com', 'dhlparcel.be', 'dhlparcel.co.uk', 'dpdhl.com', 'express.dhl', 'logistics.dhl', 'dhlecommerce.com'] },
  { token: 'fedex', domains: ['fedex.com', 'fedex.co.uk', 'fedexfreight.com', 'fedexoffice.com', 'tnt.com'] },
  { token: 'usps', domains: ['usps.com', 'usps.gov'] },
  // Toll roads: "unpaid toll" messages from look-alike E-ZPass sites are among the most common scams today.
  // Toll agencies: the "unpaid toll" text is among the most sent scams.
  { token: 'sunpass', domains: ['sunpass.com'] },
  { token: 'txtag', domains: ['txtag.org'] },
  { token: 'ezdrivema', domains: ['ezdrivema.com', 'mass.gov'] },
  { token: 'thetollroads', domains: ['thetollroads.com'] },
  { token: 'fastrak', domains: ['bayareafastrak.org', 'fastrak.org'] },
  { token: 'peachpass', domains: ['peachpass.com', 'peachpassgo.com'] },
  { token: 'ezpass', domains: ['e-zpassiag.com', 'e-zpassny.com', 'ezpassnj.com', 'ezpassva.com', 'ezpassmd.com', 'ezpassde.com', 'ezpassma.com', 'ezpassoh.com', 'ezpass.com'] },
  { token: 'ups', domains: ['ups.com', 'theupsstore.com', 'upsemail.com', 'upsfreight.com', 'upsstore.com', 'happyreturns.com', 'mailboxesetc.com'] },
  { token: 'royalmail', domains: ['royalmail.com', 'royalmailgroup.com', 'parcelforce.com'] },
  { token: 'evri', domains: ['evri.com'] },
  { token: 'canadapost', domains: ['canadapost-postescanada.ca', 'canadapost.ca', 'postescanada-canadapost.ca'] },
  { token: 'auspost', domains: ['auspost.com.au'] },

  // Telecom
  { token: 'comcast', domains: ['comcast.com', 'comcast.net', 'xfinity.com', 'comcastbusiness.com', 'comcastcorp.com', 'comcastcorp.net', 'comcastcorp.org', 'comcastcorporate.com', 'comcastcorporate.net', 'comcastcorporation.com', 'comcastcorporation.net', 'comcastcorporation.org', 'comcastvoices.com', 'comcastvoices.net', 'peacocktv.com'] },
  { token: 'xfinity', domains: ['xfinity.com', 'comcast.com', 'comcast.net', 'peacocktv.com', 'xfinitymobile.com'] },
  { token: 'verizon', domains: ['verizon.com', 'verizonwireless.com', 'vzw.com', 'verizon.net', 'totalbyverizon.com', 'verizonenterprise.com', 'visible.com', 'straighttalk.com', 'totalwireless.com', 'simplemobile.com', 'tracfone.com'] },
  { token: 'tmobile', domains: ['t-mobile.com', 'tmobile.com', 'metrobyt-mobile.com', 'metropcs.com', 'sprint.com', 't-mobile.cz', 't-mobile.pl', 'tmobile-digital.com'] },

  // Crypto
  { token: 'binance', domains: ['binance.com', 'binance.us', 'bnbstatic.com', 'binance.vision'] },
  { token: 'coinbase', domains: ['coinbase.com', 'cbhq.net', 'base.org'] },
  { token: 'walletconnect', domains: ['walletconnect.com', 'walletconnect.network', 'walletconnect.org', 'reown.com'] },
  { token: 'metamask', domains: ['metamask.io', 'metamask.com'] },
  { token: 'trezor', domains: ['trezor.io'] },
  { token: 'kraken', domains: ['kraken.com', 'ninjatrader.com'] },
  { token: 'trustwallet', domains: ['trustwallet.com'] },
  { token: 'ledger', domains: ['ledger.com', 'ledgerwallet.com', 'ledger.fr'] },
  { token: 'blockchain', domains: ['blockchain.com', 'blockchain.info'] },
  { token: 'uphold', domains: ['uphold.com'] },
  { token: 'phantom', domains: ['phantom.app', 'phantom.com'] },
  { token: 'exodus', domains: ['exodus.com'] },
  { token: 'opensea', domains: ['opensea.io'] },
  { token: 'robinhood', domains: ['robinhood.com', 'robinhood.engineering', 'robinhood.net', 'bitstamp.net'] },
  { token: 'bybit', domains: ['bybit.com'] },
  { token: 'kucoin', domains: ['kucoin.com'] },

  // Games
  // s.team is Steam's own short address for friend and QR links ("s.team/p/...").
  { token: 'steam', domains: ['s.team', 'steampowered.com', 'steamcommunity.com', 'steamstatic.com', 'steam-chat.com', 'steamgames.com', 'valvesoftware.com'] },
  { token: 'steamcommunity', domains: ['steamcommunity.com', 'valvesoftware.com'] },
  { token: 'roblox', domains: ['roblox.com', 'rbxcdn.com', 'rbx.com'] },
  // imToken's real site is token.im, so its fakes are written both ways round.
  { token: 'imtoken', domains: ['token.im'] },
  { token: 'tokenim', domains: ['token.im'] },
  { token: 'epicgames', domains: ['epicgames.com', 'unrealengine.com', 'epicgames.dev', 'fortnite.com', 'rocketleague.com', 'psyonix.com'] },
  { token: 'playstation', domains: ['playstation.com', 'playstation.net', 'sonyentertainmentnetwork.com', 'sie.com'] },
  { token: 'nintendo', domains: ['nintendo.com', 'nintendo.net', 'nintendo.co.jp', 'nintendo.co.uk', 'nintendo-europe.com', 'nintendowifi.com', 'nintendo.de', 'nintendo.fr'] },

  // Government and tax
  { token: 'irs', domains: ['irs.gov'] },
  { token: 'hmrc', domains: ['gov.uk'] },
  { token: 'medicare', domains: ['medicare.gov', 'cms.gov', 'healthcare.gov', 'medicaid.gov'] },

  // Asia and enterprise sign-in: today's phishing feeds are full of them (naver.<something>.ltd, rakutenid.<...>)
  { token: 'naver', domains: ['naver.com', 'naver.net', 'navercorp.com'] },
  { token: 'kakao', domains: ['kakao.com', 'kakaocorp.com', 'daum.net', 'kakaobank.com', 'kakaopay.com'] },
  { token: 'rakuten', domains: ['rakuten.co.jp', 'rakuten.com', 'rakuten.ne.jp', 'rakuten-card.co.jp', 'rakuten-bank.co.jp', 'rakuten-sec.co.jp', 'rakuten.fr', 'rakuten.de', 'rakuten.tv', 'rakuten.today', 'rakuten-bank.com.tw', 'rakuten-life.co.jp', 'rakuten-wallet.co.jp'] },
  // Web hosting and email accounts: "verify-networksolutions.<ending>/appsuite" copies its webmail sign-in.
  { token: 'networksolutions', domains: ['networksolutions.com'] },
  { token: 'okta', domains: ['okta.com', 'oktacdn.com', 'okta-emea.com', 'oktapreview.com', 'okta.dev'] },
  { token: 'aliyun', domains: ['aliyun.com', 'alibabacloud.com'] },
  { token: 'alibaba', domains: ['alibaba.com', 'alibabacloud.com', 'alibaba-inc.com', 'alibabagroup.com', '1688.com'] },
  { token: 'taobao', domains: ['taobao.com', 'tmall.com'] },
  { token: 'douyin', domains: ['douyin.com'] },
  { token: 'netease', domains: ['netease.com', '163.com', '126.com', 'yeah.net'] },
  { token: 'dingtalk', domains: ['dingtalk.com'] },
  { token: 'wechat', domains: ['wechat.com', 'qq.com', 'weixin.qq.com'] },
  { token: 'yahoo', domains: ['yahoo.com', 'yahoo.co.jp', 'yahoo.net', 'yimg.com', 'yahoo.co.uk', 'ymail.com', 'yahoo.org', 'yahooinc.com', 'yahoomail.com'] },
  { token: 'docomo', domains: ['docomo.ne.jp', 'nttdocomo.co.jp', 'docomo.jp', 'docomo-rugby.jp'] },
  { token: 'mercari', domains: ['mercari.com', 'mercari.jp', 'merpay.com'] },
  { token: 'autoscout24', domains: cc('autoscout24', ['com', 'de', 'be', 'it', 'fr', 'nl', 'at', 'ch', 'es', 'lu', 'pl', 'se', 'ro', 'bg', 'hr', 'cz', 'hu', 'ru', 'com.tr', 'ua', 'eu']) },
  { token: 'axisbank', domains: ['axisbank.com', 'axisbank.co.in', 'axis.bank.in'] }

];

// Banks, payment services and exchanges among the brands above, and big banks with no entry of their own (a brand
// entry also drives lookalike detection, so these are only named here). One list for every place that needs to know
// "this is where money moves": the tech-support scam shield's bank warning in the Windows app.
const MONEY_TOKENS = ['paypal', 'venmo', 'zelle', 'cashapp', 'wise', 'revolut', 'chase', 'wellsfargo', 'bankofamerica', 'citibank',
  'capitalone', 'americanexpress', 'usaa', 'truist', 'santander', 'hsbc', 'barclays', 'natwest', 'lloyds', 'interac', 'mercadopago',
  'navyfederal', 'monzo', 'desjardins', 'scotiabank', 'tdbank', 'commbank', 'westpac', 'schwab', 'etrade', 'axisbank', 'coinbase', 'binance', 'kraken'];
const MONEY_DOMAINS = [...new Set([
  ...BRANDS.filter((b) => MONEY_TOKENS.includes(b.token)).flatMap((b) => b.domains),
  'usbank.com', 'pnc.com', 'citizensbank.com', 'ally.com', 'discover.com', 'regions.com', 'fidelity.com', 'vanguard.com',
  'rbcroyalbank.com', 'bmo.com', 'cibc.com', 'nationwide.co.uk', 'halifax.co.uk', 'starlingbank.com', 'anz.com.au', 'nab.com.au'
])];

module.exports = { BRANDS, MONEY_DOMAINS };
