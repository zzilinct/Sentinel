'use strict';
/**
 * Web hosts, domain registrars and help-desk services, which honestly write about somebody's mailbox or domain.
 * Made by scripts/mailhosts.js on 2026-12-30; do not edit by hand. Sources: IANA's accredited registrars and
 * Wikidata, both CC0 1.0. Every one has a mail server and refuses mail forged in its name. Left out are those that
 * give a mailbox to anybody who asks, as far as Wikidata and Thunderbird's list of mailbox domains know.
 * 770 found, 263 kept.
 */
module.exports = new Set(`
0.link 007names.net 101domain.com 123-reg.co.uk above.com active.domains adista.fr africloud.com aimi.com.cn
ait.com aitoapp.com alantron.com alastyr.com alldomains.uz anarchdark.com aptum.com archive.org atakdomain.com
atlascloud.is auda.org.au barbero.co.uk bizcn.com biznetgio.com blacknight.com blumhost.net bolster.ai
brandsight.com brightsconsulting.com by-hoster.net cdmon.services cdnvideo.ru certping.com cityhost.ua
coolhost.co.za cortexgrip.com costrar.com cps-datensysteme.de croustycloud.fr cscglobal.com cyberfolks.pl
dade2.net ddns.com.au deno.com dilmune.com directnic.com dma.mil dns.business dnsexit.com dnsimpleregistrar.com
dnx.com domaine.fr domainium.fr domainoo.com domains.co.za domains.lt domains.microsoft domeneshop.no
domrobot.com donweb.com dotalliance.com dotology.com dotroll.com dotwee.com doumaitech.cn drop.com.au dynu.com
edoms.com encirca.com entorno.es epik.com eternyx.cz eurodns.com euronodes.com fabulous.com fivedaylaunch.com
fly.io fortrabbit.com funcionalia.com gatehills.com getlyro.ai gitgud.io globalsp.com gmoregistry.com gname.com
gonbei.jp goodwillambassadors.org greenbyte.cc greenmark.it heberg-24.com heg.com help.com honorificus.org
hostaan.fi hostadvice.com hostinkos.com hostking.co.za hostking.ke hostorient.com hostpro.ua hostup.se
i-registry.com imena.ua inservers.com instantdomains.com intercolo.de interlink.or.jp interstellar.xyz
intlexl.com iviewer.com iwanshang.com jitbit.com jp-domains.com leaseweb.com lexsynergy.com linkdata.com
liveagent.com lmkj.com lvrtc.lv lws.net masterhost.ru masto.host mdsi.re meshdigital.com metaregistrar.com
metunic.com.tr mightywebb.com misk.com moonfruit.com myip.gr mynic.my name.com namebay.com namecrane.com
namefi.io namemart.com nameocean.net namepal.com nameshield.net nametrust.com navjucloud.tj nearlyfreespeech.net
negarnovin.com neocities.org netzfabrik.com netzone.ch nicnames.com nijefila.rs nitrado.net noderings.com
nominet.uk noor.net nordname.net novamx.eu nowdigitaleasy.com odoip.fr onlineserver.ir open-telekom-cloud.com
openproject.org orange-business.com orangehost.com oray.com orbitfour.com osir.com ouiheberg.com ouvaton.coop
oxygen.nyc paknic.com pananames.com pandem.fr pandomains.com parrotcreative.co.uk pavietnam.vn pdhosting.co.uk
platiniumhost.com playnhost.com plusserver.com pofii.com posit.cloud priorityprospect.com prq.se ps.kz
punktum.dk quantumnames.com r01.ru raiolanetworks.com rdap-nameweb.biz rebel.com reg.com regery.com register.com
registrarhub.net registrarsafe.com registrarsec.com registry.in regtons.com researchspace.com rockenstein.de
rosehosting.com rumahweb.com runcabin.com safebrands.com safenames.legal scalahosting.com selectel.ru
sent.com.ar serverplan.com servint.net sh.com.tr shadowtek.com.au shortcut.com site.pro skysilk.com
skywebtech.net spacelama.com studio.design superb.net swhosting.com synergywholesale.com sys4net.com
systalink.com tagidomains.com tailorbrands.com talcloud.fr tecnocratica.net telekom-registrar.de tendence.ru
tigertech.net tracer.ai tugatech.com.pt ukraine.com.ua ukrnames.com ultahost.com umdomain.com upperlink.ng
variomedia.de verinox.com.tr virtbase.com virtualia.com vsys.name wanqo.fr wasabi.com web4africa.com
webhosting.net webmasters.com webnames.ca webnic.cc webtuga.pt wedos.com wehosthere.com whc.ca whspe.com
wildwestdomains.com wles.co wordpress.com wumpo.cloud xtom.com yoursrs.com zammad-foundation.org zammad.com
zammad.org zhong.top zomro.com zzy.cn
`.trim().split(/\s+/));
