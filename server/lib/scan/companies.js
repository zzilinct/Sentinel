'use strict';
/**
 * Companies and authorities that scams write as, for the sender's name in an email only. They are not in brands.js on
 * purpose: a name there also counts inside web addresses, and these ("Orange", "Ford", "Delta") would then hit honest
 * sites. Whole sectors from published lists, never single names out of a scam that was missed:
 *   Check Point brand phishing reports 2026, Cloudflare's 50 most impersonated brands, the FTC's most impersonated
 *   companies, NCSC (UK) most imitated public bodies, ACMA and Scamwatch (Australia), the Canadian Anti-Fraud Centre,
 *   NCSC and Hotline.ie (Ireland); then the large tax offices, posts, banks, energy, phone, travel and software firms
 *   of the same countries.
 * Each line: names (split by |) : every domain it writes from. scripts/company-proof.js proves the domains on GitHub.
 * A name that is an everyday word stands only with the word that makes it a company ("United Airlines", never "United").
 */
const LINES = `
# Tax, benefits, health, vehicles, police
HM Revenue and Customs|HM Revenue & Customs|HMRC : gov.uk
GOV.UK|Government Gateway|DVLA|DVSA|Companies House|HM Courts and Tribunals Service|HM Courts & Tribunals Service|HMCTS|Department for Work and Pensions|DWP|Home Office|UK Visas and Immigration|UKVI|HM Land Registry|HM Passport Office|Insolvency Service|Student Loans Company : gov.uk slc.co.uk service.gov.uk judiciary.uk
NHS : nhs.uk nhs.net gov.uk nhs.scot hscni.net
TV Licensing : tvlicensing.co.uk bbc.co.uk
Ofgem : ofgem.gov.uk
Action Fraud : actionfraud.police.uk cityoflondon.police.uk
Information Commissioner's Office|ICO : ico.org.uk
Internal Revenue Service : irs.gov
Social Security Administration : ssa.gov
Department of Motor Vehicles : gov
US Citizenship and Immigration Services|USCIS : uscis.gov dhs.gov
Federal Trade Commission|FTC : ftc.gov
Federal Bureau of Investigation|FBI : fbi.gov ic3.gov
US Customs and Border Protection|CBP : cbp.gov dhs.gov
Department of Veterans Affairs : va.gov
Small Business Administration : sba.gov
Healthcare.gov : healthcare.gov cms.gov
FAFSA|Federal Student Aid : studentaid.gov ed.gov
Canada Revenue Agency|CRA|Service Canada|Canada Border Services Agency|CBSA|Immigration Refugees and Citizenship Canada : canada.ca gc.ca
RCMP|Royal Canadian Mounted Police : rcmp.ca gc.ca rcmp-grc.gc.ca
ServiceOntario : ontario.ca
Revenu Quebec : revenuquebec.ca
Australian Taxation Office|ATO|myGov|myGovID|myID|Services Australia|Centrelink|Australian Border Force|Department of Home Affairs|ASIC : gov.au
Service NSW|VicRoads|Transport for NSW|Revenue NSW : gov.au vicroads.vic.gov.au
Revenue Commissioners|Irish Revenue|Revenue.ie : revenue.ie gov.ie
MyGovID|Department of Social Protection : gov.ie mygovid.ie welfare.ie
HSE|Health Service Executive : hse.ie hse.gov.uk hseland.ie healthservice.ie
RTE TV Licence|TV Licence Ireland : tvlicence.ie anpost.ie anpost.com
Bundeszentralamt fur Steuern|Bundeszentralamt|ELSTER : bzst.de bund.de elster.de
DGFiP|Impots.gouv|Direction generale des Finances publiques|Ameli.fr|Assurance Maladie|ANTAI : gouv.fr ameli.fr assurance-maladie.fr antai.fr
Agencia Tributaria|AEAT|Seguridad Social : agenciatributaria.gob.es agenciatributaria.es gob.es seg-social.es
Agenzia delle Entrate|INPS : agenziaentrate.it agenziaentrate.gov.it gov.it inps.it
Belastingdienst|DigiD|MijnOverheid|CJIB : belastingdienst.nl digid.nl mijnoverheid.nl overheid.nl cjib.nl
FOD Financien|SPF Finances|itsme : fgov.be minfin.fgov.be belgium.be itsme-id.com itsme.be
Skatteverket : skatteverket.se
Skatteetaten|Altinn : skatteetaten.no altinn.no
Skattestyrelsen|Borger.dk|MitID : skat.dk sktst.dk borger.dk mitid.dk nemlog-in.dk digst.dk
Finanzonline|Bundesministerium fur Finanzen : bmf.gv.at gv.at
Europol|Interpol : europa.eu interpol.int
United Nations|UN : un.org undp.org unicef.org unhcr.org who.int
World Bank|International Monetary Fund|IMF : worldbank.org worldbankgroup.org imf.org
World Health Organization|World Health Organisation : who.int
# Parcels and post
Royal Mail|Parcelforce|Parcelforce Worldwide : royalmail.com royalmailgroup.com parcelforce.com parcelforce.co.uk
Post Office Ltd|Post Office Money : postoffice.co.uk
DPD Local|InPost|Yodel Delivery : dpdlocal.co.uk dpd.co.uk inpost.co.uk inpost.pl inpost.eu inpost.it inpost.es yodel.co.uk
An Post : anpost.com anpost.ie
US Postal Service|United States Postal Service : usps.com usps.gov
United Parcel Service|Federal Express : ups.com fedex.com
OnTrac|LaserShip : ontrac.com lasership.com
Canada Post|Postes Canada : canadapost.ca canadapost-postescanada.ca postescanada-canadapost.ca
Purolator : purolator.com
Canpar|Canpar Express : canpar.com canpar.ca
Australia Post|AusPost|StarTrack : auspost.com.au startrack.com.au
Toll Group|CouriersPlease|Aramex Australia : tollgroup.com couriersplease.com.au aramex.com.au aramex.com
Deutsche Post : deutschepost.de dhl.de dhl.com deutschepost.com express.dhl dpdhl.com
Mondial Relay|Colissimo|Chronopost : mondialrelay.fr mondialrelay.com mondialrelay.be laposte.fr laposte.net laposte.info chronopost.fr chronopost.com colissimo.fr
bpost : bpost.be bpost2.be
PostNord : postnord.se postnord.com postnord.dk postnord.no postnord.fi
Poste Italiane|PostePay : poste.it posteitaliane.it postepay.it
Swiss Post|Die Post|La Poste Suisse : post.ch postfinance.ch swisspost.ch
Osterreichische Post : post.at
Posten Norge : posten.no bring.no bring.com posten.se
SEUR|MRW : seur.com seur.net mrw.es
GLS Group|GLS Paket|GLS Parcel : gls-group.com gls-group.eu gls-pakete.de gls-italy.com gls-netherlands.com gls-spain.es gls-us.com gls-canada.com
# Banks and payments
Barclaycard|Barclays Bank : barclays.co.uk barclays.com barclaycard.co.uk barclaycard.com barclaycardus.com barclaysus.com barclaycard.de
Lloyds Bank|Halifax Bank|Bank of Scotland|Scottish Widows|MBNA : lloydsbank.com lloydsbank.co.uk lloydsbanking.com lloydsbankinggroup.com halifax.co.uk halifax-online.co.uk bankofscotland.co.uk scottishwidows.co.uk mbna.co.uk
NatWest|Royal Bank of Scotland|RBS|Ulster Bank|Coutts : natwest.com nwolb.com natwestgroup.com rbs.co.uk rbs.com ulsterbank.co.uk ulsterbank.ie ulsterbank.com coutts.com
Nationwide Building Society : nationwide.co.uk nationwide-communications.co.uk
Starling Bank : starlingbank.com
TSB|TSB Bank : tsb.co.uk
Metro Bank : metrobankonline.co.uk
Virgin Money|Clydesdale Bank|Yorkshire Bank : virginmoney.com cybg.com cbonline.co.uk ybonline.co.uk
Co-operative Bank|The Co-operative Bank|Smile Bank : co-operativebank.co.uk smile.co.uk
Tesco Bank : tescobank.com
First Direct : firstdirect.com hsbc.co.uk hsbc.com member-hsbc-group.com
AIB|Allied Irish Banks|AIB Bank : aib.ie aibgb.co.uk aibni.co.uk
Bank of Ireland : bankofireland.com boi.com boi.ie 365online.com bankofirelanduk.com
Permanent TSB|PTSB : permanenttsb.ie ptsb.ie
Avant Money : avantmoney.ie
TD|TD Bank|TD Canada Trust|TD EasyWeb : td.com tdbank.com tdbank.ca tdcanadatrust.com tdassurance.com tdinsurance.com
RBC|Royal Bank of Canada|RBC Royal Bank : rbc.com royalbank.com rbcroyalbank.com
BMO|Bank of Montreal : bmo.com
CIBC|Simplii Financial : cibc.com simplii.com
National Bank of Canada|Banque Nationale : nbc.ca bnc.ca
Tangerine Bank : tangerine.ca
Interac e-Transfer : interac.ca payments.interac.ca
EQ Bank : eqbank.ca
CommBank|Commonwealth Bank|Commonwealth Bank of Australia|NetBank : commbank.com.au cba.com.au
ANZ|ANZ Bank : anz.com anz.com.au anz.co.nz
NAB Bank|National Australia Bank : nab.com.au
Westpac|St.George Bank|Bank of Melbourne|BankSA : westpac.com.au stgeorge.com.au bankofmelbourne.com.au banksa.com.au
Bendigo Bank|Macquarie Bank|Suncorp|Suncorp Bank|Bankwest : bendigobank.com.au macquarie.com macquarie.com.au suncorp.com.au suncorpbank.com.au bankwest.com.au
Afterpay|Zip Pay : afterpay.com zip.co
Citi|Citibank|Citigroup : citi.com citibank.com citigroup.com
US Bank|U.S. Bank|U.S. Bancorp : usbank.com myaccountaccess.com
PNC|PNC Bank : pnc.com
Citizens Bank : citizensbank.com citizensbankonline.com
Discover Card|Discover Bank : discover.com discovercard.com
Ally Bank : ally.com
Regions Bank : regions.com
Fifth Third Bank : 53.com
Huntington Bank : huntington.com
KeyBank : key.com keybank.com
M&T Bank : mtb.com
BMO Harris : bmo.com bmoharris.com
Chime Bank : chime.com
SoFi : sofi.com
Synchrony|Synchrony Bank : synchrony.com synchronybank.com synchronyfinancial.com mysynchrony.com carecredit.com syf.com synchronycredit.com
Fidelity Investments : fidelity.com
Charles Schwab : schwab.com
Vanguard Group : vanguard.com vanguard.co.uk vanguardinvestor.co.uk vanguardinvestments.com.au vanguardcanada.ca
Credit Karma|Experian|Equifax|TransUnion : creditkarma.com creditkarma.co.uk intuit.com experian.com experian.co.uk equifax.com equifax.co.uk equifax.ca equifax.com.au transunion.com transunion.co.uk transunion.ca
Western Union|MoneyGram : westernunion.com moneygram.com
Visa Card : visa.com visa.co.uk visa.ca visaeurope.com
Klarna|Clearpay|Affirm Inc : klarna.com klarna.co.uk clearpay.co.uk clearpay.com affirm.com affirm.ca
Payoneer|GoCardless|SumUp|Skrill|Neteller|Paysafe|Paysafecard : payoneer.com gocardless.com sumup.com skrill.com neteller.com paysafe.com paysafecard.com
Commerzbank|Deutsche Bank|Postbank|N26|DKB|Comdirect|Targobank : commerzbank.de commerzbank.com deutsche-bank.de db.com postbank.de n26.com dkb.de comdirect.de targobank.de
ING|ING Bank|ING-DiBa : ing.com ing.de ing.nl ing.be ing.es ing.it ing.com.au ing-diba.de ing.pl ing.ro
ABN AMRO|Rabobank|SNS Bank|ASN Bank|bunq|Tikkie : abnamro.nl abnamro.com rabobank.nl rabobank.com snsbank.nl asnbank.nl bunq.com tikkie.me
KBC|KBC Bank|Belfius|BNP Paribas Fortis : kbc.be kbc.com belfius.be bnpparibasfortis.be bnpparibasfortis.com
BNP Paribas|Societe Generale|La Banque Postale|Caisse d'Epargne|Banque Populaire|Credit Mutuel|BoursoBank|Boursorama : bnpparibas.com bnpparibas.net bnpparibas societegenerale.fr societegenerale.com sg.fr labanquepostale.fr caisse-epargne.fr banquepopulaire.fr creditmutuel.fr creditmutuel.com boursobank.com boursorama.fr boursorama.com
BBVA|CaixaBank|Banco Sabadell|Bankinter|ImaginBank|Bizum : bbva.com bbva.es caixabank.es caixabank.com bancsabadell.com bancosabadell.com sabadell.com bankinter.com bankinter.es imagin.com imaginbank.com bizum.es
Intesa Sanpaolo|UniCredit|Banca Nazionale del Lavoro|Nexi|FinecoBank|Banco BPM : intesasanpaolo.com unicredit.it unicredit.eu unicreditgroup.eu bnl.it nexi.it nexigroup.com finecobank.com fineco.it bancobpm.it
UBS|PostFinance|Erste Bank|Bank Austria|TWINT : ubs.com postfinance.ch erstebank.at sparkasse.at bankaustria.at twint.ch
Nordea|Danske Bank|Swedbank|Handelsbanken|SEB Bank|DNB Bank|BankID|Swish Betalningar|MobilePay|Vipps : nordea.com nordea.se nordea.fi nordea.dk nordea.no danskebank.com danskebank.dk danskebank.co.uk danskebank.se swedbank.se swedbank.com handelsbanken.se handelsbanken.com handelsbanken.co.uk seb.se dnb.no bankid.com bankid.no swish.nu mobilepay.dk mobilepay.fi vipps.no vippsmobilepay.com
# Energy and water
British Gas|Scottish Gas|Centrica : britishgas.co.uk centrica.com scottishgas.co.uk hivehome.com
Octopus Energy : octopus.energy octoenergy.com
E.ON|E.ON Next|EON Next : eonenergy.com eonnext.com eon.com eon.de eon-uk.com
EDF|EDF Energy : edfenergy.com edf.fr edf.com
Scottish Power|ScottishPower|Iberdrola : scottishpower.com scottishpower.co.uk iberdrola.com iberdrola.es
OVO Energy|SSE Energy|SSE Airtricity : ovoenergy.com ovo.com sse.co.uk sse.com sseairtricity.com
Utilita Energy|Utility Warehouse|So Energy : utilita.co.uk utilitywarehouse.co.uk uw.co.uk so.energy
Thames Water|Severn Trent|Severn Trent Water|Anglian Water|United Utilities|Yorkshire Water|Southern Water|South West Water|Wessex Water|Northumbrian Water|Scottish Water|Welsh Water|Dwr Cymru : thameswater.co.uk severntrent.co.uk stwater.co.uk anglianwater.co.uk unitedutilities.com uuplc.co.uk yorkshirewater.co.uk yorkshirewater.com southernwater.co.uk southwestwater.co.uk wessexwater.co.uk nwl.co.uk nwg.co.uk eswater.co.uk scottishwater.co.uk dwrcymru.com
Electric Ireland|ESB Networks|Bord Gais Energy|Bord Gais|Uisce Eireann|Irish Water : electricireland.ie electricireland.com esb.ie esbnetworks.ie bordgaisenergy.ie bordgais.ie water.ie
AGL|AGL Energy|Origin Energy|EnergyAustralia|Red Energy|Alinta Energy|Sydney Water : agl.com.au originenergy.com.au origin.com.au energyaustralia.com.au redenergy.com.au alintaenergy.com.au sydneywater.com.au
Hydro One|BC Hydro|Hydro-Quebec|Toronto Hydro|Enbridge Gas|FortisBC : hydroone.com bchydro.com hydroquebec.com torontohydro.com enbridgegas.com enbridge.com fortisbc.com
Con Edison|ConEd|PG&E|Pacific Gas and Electric|Duke Energy|Florida Power & Light|Dominion Energy|National Grid|Xcel Energy|Southern California Edison|PSEG|ComEd : coned.com conedison.com pge.com duke-energy.com fpl.com dominionenergy.com nationalgrid.com nationalgridus.com nationalgrid.co.uk xcelenergy.com sce.com pseg.com comed.com exeloncorp.com
Engie|TotalEnergies|Enel|Endesa|Naturgy|Vattenfall|EnBW|RWE|Eneco|Essent|Luminus|Fortum : engie.com engie.fr engie.be engie.it engie.nl totalenergies.com totalenergies.fr totalenergies.be totalenergies.co.uk enel.it enel.com endesa.com endesa.es endesaclientes.com naturgy.es naturgy.com vattenfall.com vattenfall.de vattenfall.nl vattenfall.se enbw.com rwe.com eneco.nl eneco.be eneco.com essent.nl luminus.be fortum.com fortum.se fortum.fi
# Phone, internet, television
AT&T|ATT : att.com att.net att-mail.com attmail.com directv.com cricketwireless.com
Verizon Wireless|Verizon Fios : verizon.com verizon.net verizonwireless.com vzw.com
T-Mobile|Metro by T-Mobile : t-mobile.com metrobyt-mobile.com metropcs.com sprint.com tmobile.com telekom.com telekom.de t-mobile.nl odido.nl t-mobile.pl t-mobile.cz
Spectrum Mobile|Charter Communications|Cox Communications|DirecTV|Dish Network|CenturyLink|Optimum Online : spectrum.com spectrum.net charter.com charter.net cox.com cox.net directv.com dish.com centurylink.com lumen.com optimum.com optimum.net
British Telecom|BT Broadband|BT Group|Plusnet : bt.com bt.co.uk btwholesale.com btinternet.com ee.co.uk plus.net plusnet.com
EE Mobile|EE Limited : ee.co.uk ee.com bt.com
Vodafone : vodafone.com vodafone.co.uk vodafone.ie vodafone.de vodafone.it vodafone.es vodafone.nl vodafone.pt vodafone.com.au vodafone.gr vodafone.cz vodafone.ro vodafone.com.tr
O2|O2 UK|Virgin Media|Virgin Media O2|giffgaff|Tesco Mobile|Three Mobile|Three UK|Three Ireland|TalkTalk|Lebara|VOXI : o2.co.uk o2.com o2online.de o2.de o2.cz virginmedia.com virginmedia.co.uk virginmediao2.co.uk virginmedia.ie giffgaff.com tescomobile.com tescomobile.ie three.co.uk three.ie talktalk.co.uk talktalk.net talktalkbusiness.co.uk lebara.com lebara.co.uk voxi.co.uk
Sky TV|Sky UK|Sky Broadband|Sky Mobile|Sky Ireland : sky.com sky.uk sky.ie sky.de sky.it bskyb.com nowtv.com
Eir Broadband|Eir Mobile : eir.ie eircom.net
Telstra|Optus|TPG Telecom|iiNet|Foxtel|NBN Co|Kayo Sports : telstra.com telstra.com.au optus.com.au optusnet.com.au tpg.com.au tpgtelecom.com.au iinet.net.au iinet.com.au foxtel.com.au nbnco.com.au nbn.com.au kayosports.com.au
Rogers Communications|Rogers Wireless|Fido Mobile|Bell Canada|Bell MTS|Bell Mobility|Virgin Plus|Telus|Koodo|Koodo Mobile|Shaw Communications|Videotron|Freedom Mobile : rogers.com fido.ca bell.ca bell.net virginplus.ca virginmobile.ca telus.com telus.net koodomobile.com shaw.ca videotron.com freedommobile.ca
Deutsche Telekom|1&1|1und1|O2 Germany : telekom.de telekom.com t-online.de 1und1.de 1und1.net ionos.de ionos.com o2online.de
SFR|Bouygues Telecom|Orange France|Orange SA|Free Mobile : sfr.fr sfr.com red-by-sfr.fr bouyguestelecom.fr bbox.fr orange.fr orange.com free.fr free-mobile.fr
KPN|Ziggo|Proximus|Telenet|Swisscom|Telefonica|Movistar|TIM Italia|Telecom Italia|WindTre|Telia|Telenor|Tele2|A1 Telekom : kpn.com ziggo.nl vodafoneziggo.nl proximus.be proximus.com telenet.be swisscom.ch swisscom.com bluewin.ch telefonica.com telefonica.es movistar.es movistar.com tim.it telecomitalia.it gruppotim.it windtre.it telia.se telia.com telia.fi telia.no telenor.com telenor.no telenor.se telenor.dk tele2.com tele2.se a1.net a1.group
Netflix Billing|Disney Plus|Disney+|Paramount Plus|Paramount+|Apple TV|Apple TV+|Prime Video|Amazon Prime|DAZN|Crunchyroll|Peacock TV|Roku|YouTube Premium|YouTube TV|Audible|Britbox|Stan Entertainment|Deezer|SiriusXM|Plex : netflix.com disneyplus.com disney.com go.com paramountplus.com paramount.com apple.com amazon.com amazon.co.uk amazon.de amazon.fr amazon.it amazon.es amazon.ca amazon.com.au amazon.nl amazon.ie amazon.se amazon.pl primevideo.com dazn.com crunchyroll.com peacocktv.com roku.com youtube.com google.com audible.com audible.co.uk audible.de audible.fr audible.ca audible.com.au britbox.com britbox.co.uk stan.com.au deezer.com siriusxm.com siriusxm.ca plex.tv
# Software, hosting, work
Xero : xero.com
Sage Accounting|Sage Group|Sage Pay : sage.com sage.co.uk sagepay.com sagepay.co.uk opayo.co.uk elavon.com
FreshBooks|FreeAgent|MYOB|Zoho|Bill.com|Gusto Payroll|Paychex|BrightPay|Ceridian|Dayforce|Rippling HR|Deel : freshbooks.com freeagent.com myob.com zoho.com zoho.eu zohocorp.com zoho.in bill.com gusto.com paychex.com brightpay.co.uk brightpay.ie brightsg.com ceridian.com dayforce.com rippling.com deel.com letsdeel.com
GoDaddy|Namecheap|IONOS|Bluehost|HostGator|OVHcloud|OVH|Hostinger|Squarespace|Wix|WordPress|123-reg|Gandi|SiteGround|DreamHost|Heart Internet|Blacknight|Crazy Domains|VentraIP|Strato : godaddy.com secureserver.net namecheap.com ionos.com ionos.co.uk ionos.de ionos.fr ionos.es ionos.it ionos.ca bluehost.com hostgator.com ovhcloud.com ovh.com ovh.net ovh.co.uk ovh.ie hostinger.com squarespace.com wix.com wordpress.com wordpress.org automattic.com 123-reg.co.uk gandi.net siteground.com dreamhost.com heartinternet.uk heartinternet.co.uk blacknight.com crazydomains.com.au crazydomains.com ventraip.com.au strato.de strato.com
Nominet|ICANN|auDA : nominet.uk nominet.org.uk icann.org auda.org.au
Mailchimp|HubSpot|Salesforce|SendGrid|Twilio|Zendesk|Atlassian|Trello|GitHub|GitLab|Calendly|DocuSign|HelloSign|Dropbox Sign|Adobe Sign|Adobe Acrobat Sign|PandaDoc : mailchimp.com mailchimpapp.com intuit.com hubspot.com salesforce.com force.com sendgrid.com sendgrid.net twilio.com zendesk.com atlassian.com atlassian.net trello.com github.com gitlab.com calendly.com docusign.com docusign.net hellosign.com dropbox.com dropboxmail.com adobe.com adobesign.com echosign.com pandadoc.com
Microsoft Teams|Microsoft 365|Microsoft Office|Windows Defender|Google Workspace|Google Drive|Google Pay|Apple Pay|Apple ID|iTunes : microsoft.com microsoftonline.com office.com office365.com office.net sharepointonline.com live.com outlook.com teams.microsoft.com microsoft365.com cloud.microsoft google.com apple.com icloud.com itunes.com
RingCentral|GoTo Meeting|LogMeIn|TeamViewer|AnyDesk|Webex|Cisco Webex|8x8|Vonage|Dialpad|eFax : ringcentral.com ringcentral.co.uk goto.com gotomeeting.com getgo.com logmein.com logmeininc.com teamviewer.com anydesk.com webex.com cisco.com 8x8.com vonage.com vonage.co.uk dialpad.com efax.com efax.co.uk consensus.com j2.com
Norton LifeLock|LifeLock|Avast|AVG|Kaspersky|Bitdefender|Malwarebytes|Trend Micro|ESET|Webroot|NordVPN|ExpressVPN|Surfshark|Avira|CCleaner|1Password : norton.com nortonlifelock.com lifelock.com gen.digital avast.com avg.com kaspersky.com kaspersky.co.uk kaspersky.de bitdefender.com malwarebytes.com trendmicro.com eset.com webroot.com opentext.com nordvpn.com nordaccount.com expressvpn.com surfshark.com avira.com ccleaner.com 1password.com
Canva|Grammarly|Notion Labs|Autodesk|Evernote|Figma|Shutterstock|Getty Images|Perplexity AI|Midjourney|GitHub Copilot : canva.com grammarly.com superhuman.com notion.so notion.com makenotion.com autodesk.com evernote.com figma.com shutterstock.com gettyimages.com gettyimages.co.uk perplexity.ai midjourney.com github.com
Indeed Jobs|Glassdoor|ZipRecruiter|Monster Jobs|Totaljobs|Workday HR|UKG|Upwork|Fiverr : indeed.com indeedemail.com glassdoor.com ziprecruiter.com ziprecruiter.co.uk monster.com monster.co.uk totaljobs.com stepstone.com workday.com myworkday.com ukg.com ultipro.com upwork.com fiverr.com
# Travel
Ryanair : ryanair.com ryanairmail.com
easyJet : easyjet.com
British Airways : britishairways.com ba.com
Jet2|Jet2holidays : jet2.com jet2holidays.com
TUI : tui.co.uk tui.com tui.de tui.nl tui.be tui.fr tuigroup.com
Wizz Air : wizzair.com
Aer Lingus : aerlingus.com
Virgin Atlantic|Virgin Australia : virginatlantic.com virginaustralia.com virgin.com
Lufthansa|Eurowings|Austrian Airlines|Swiss International Air Lines|Brussels Airlines|Miles & More : lufthansa.com lufthansa-group.com lufthansagroup.com eurowings.com austrian.com swiss.com brusselsairlines.com miles-and-more.com
Air France|KLM|Transavia|Flying Blue : airfrance.fr airfrance.com airfrance-klm.com airfranceklm.com klm.com klm.nl infos-klm.com transavia.com flyingblue.com
Iberia Airlines|Vueling|Air Europa|ITA Airways|TAP Air Portugal|SAS Airlines|Scandinavian Airlines|Norwegian Air|Finnair|Turkish Airlines|Pegasus Airlines : iberia.com iberia.es vueling.com aireuropa.com ita-airways.com flytap.com tap.pt sas.se sas.dk flysas.com sas.no norwegian.com norwegian.no finnair.com turkishairlines.com thy.com flypgs.com
Delta Air Lines|Delta Airlines|American Airlines|United Airlines|Southwest Airlines|JetBlue|Alaska Airlines|Spirit Airlines|Frontier Airlines|Allegiant Air : delta.com aa.com americanairlines.com americanairlines.co.uk united.com southwest.com swabiz.com jetblue.com alaskaair.com spirit.com flyfrontier.com allegiantair.com allegiant.com
Air Canada|WestJet|Porter Airlines|Air Transat|Aeroplan : aircanada.com aircanada.ca aeroplan.com westjet.com flyporter.com airtransat.com transat.com
Qantas|Jetstar|Air New Zealand|Emirates Airlines|Etihad Airways|Qatar Airways|Singapore Airlines|Cathay Pacific : qantas.com qantas.com.au qantasloyalty.com qantasmoney.com qantashotels.com jetstar.com airnewzealand.com airnewzealand.co.nz airnz.co.nz emirates.com emirates.email etihad.com qatarairways.com qatarairways.com.qa singaporeair.com cathaypacific.com
Booking.com|Airbnb|Expedia|Hotels.com|Vrbo|Tripadvisor|Trivago|Agoda|Skyscanner|Trainline|National Rail|Eurostar|Amtrak|Greyhound Lines|FlixBus|Marriott|Marriott Bonvoy|Hilton Honors|Hilton Hotels|Premier Inn|Travelodge : booking.com airbnb.com airbnb.co.uk airbnb.ie expedia.com expedia.co.uk expediagroup.com expediamail.com hotels.com vrbo.com tripadvisor.com tripadvisor.co.uk trivago.com agoda.com skyscanner.net skyscanner.com thetrainline.com trainline.com trainline.fr nationalrail.co.uk eurostar.com amtrak.com greyhound.com flixbus.com flixbus.co.uk flixbus.de marriott.com marriott-email.com hilton.com hiltonhonors.com premierinn.com whitbread.com travelodge.co.uk travelodge.com
SNCF|SNCF Connect|Deutsche Bahn|Trenitalia|Renfe|Nederlandse Spoorwegen|Irish Rail|Iarnrod Eireann : sncf.com sncf.fr sncf-connect.com oui.sncf bahn.de deutschebahn.com bahncard.de trenitalia.it trenitalia.com renfe.com renfe.es ns.nl irishrail.ie
Uber|Uber Eats|Lyft|Deliveroo|Just Eat|DoorDash|Grubhub|Instacart|Bolt Rides : uber.com ubereats.com lyft.com lyftmail.com deliveroo.co.uk deliveroo.com deliveroo.ie just-eat.co.uk just-eat.com just-eat.ie justeattakeaway.com lieferando.de thuisbezorgd.nl doordash.com grubhub.com instacart.com bolt.eu
# Tolls, parking, roads
Linkt|Transurban|EastLink : linkt.com.au transurban.com eastlink.com.au
eFlow : eflow.ie tii.ie tiireland.ie
E-ZPass : e-zpassny.com e-zpassiag.com ezpassnj.com ezpassva.com ezpassmd.com ezpassde.com ezpassma.com ezpassoh.com e-zpassnh.com ezpassmaineturnpike.com paturnpike.com
RingGo|PayByPhone|JustPark|ParkMobile|ParkingEye|EasyPark : ringgo.co.uk myringgo.co.uk paybyphone.com paybyphone.co.uk justpark.com parkmobile.io parkmobile.com parkingeye.co.uk easypark.com easypark.net easyparkgroup.com easypark.co.uk
Dart Charge|National Highways|Transport for London|TfL : gov.uk tfl.gov.uk nationalhighways.co.uk
# Shops, prizes, insurance
Tesco|Tesco Clubcard|Sainsbury's|Asda|Morrisons|Waitrose|John Lewis|Marks and Spencer|Marks & Spencer|Aldi|Lidl|Argos|Currys|Screwfix|B&Q|Boots.com|Ocado|ASOS|Very.co.uk|Co-op Membership : tesco.com tesco.ie tesco.co.uk tescobank.com sainsburys.co.uk nectar.com asda.com asda.co.uk morrisons.com morrisons.co.uk waitrose.com johnlewis.com johnlewis.co.uk johnlewisfinance.com marksandspencer.com mandsbank.com aldi.co.uk aldi.com aldi.ie aldi.us aldi.com.au aldi-sued.de aldi-nord.de aldi.nl aldi.be aldi.fr aldi.es aldi.it lidl.co.uk lidl.com lidl.ie lidl.de lidl.fr lidl.nl lidl.be lidl.es lidl.it lidl.us argos.co.uk currys.co.uk currys.ie screwfix.com screwfix.ie diy.com kingfisher.com boots.com boots.ie ocado.com asos.com very.co.uk coop.co.uk
Dunnes Stores|SuperValu Ireland|Brown Thomas|Harvey Norman : dunnesstores.com supervalu.ie brownthomas.com harveynorman.ie harveynorman.com.au
Woolworths|Everyday Rewards|Coles Online|Flybuys|Coles Supermarkets|Bunnings|JB Hi-Fi|Kmart Australia|Big W : woolworths.com.au woolworthsrewards.com.au everyday.com.au woolworthsgroup.com.au coles.com.au flybuys.com.au bunnings.com.au jbhifi.com.au kmart.com.au bigw.com.au
Canadian Tire|Loblaws|PC Optimum|Shoppers Drug Mart|Tim Hortons|Hudson's Bay : canadiantire.ca triangle.com loblaws.ca loblaw.ca pcoptimum.ca pcfinancial.ca shoppersdrugmart.ca timhortons.ca timhortons.com thebay.com
Home Depot|The Home Depot|Lowe's|Walgreens|CVS Pharmacy|CVS Health|Kroger|Sam's Club|Target Circle|Kohl's|Macy's|Wayfair|Harbor Freight|Starbucks|McDonald's|Publix|Rite Aid : homedepot.com homedepot.ca lowes.com walgreens.com cvs.com cvshealth.com caremark.com kroger.com samsclub.com target.com kohls.com macys.com wayfair.com wayfair.co.uk wayfair.ca harborfreight.com starbucks.com starbucks.co.uk starbucks.ca mcdonalds.com mcdonalds.co.uk publix.com riteaid.com
IKEA|Zalando|H&M|Zara Online|Decathlon|MediaMarkt|Otto Versand|Bol.com|Coolblue|Carrefour|E.Leclerc|Leroy Merlin|El Corte Ingles|Mercadona|Vinted|Leboncoin|Allegro.pl|Cdiscount|Fnac|Darty|Samsung|Dell Technologies|Sony|Huawei|Dyson : ikea.com ikea.co.uk ingka.com ikea.de zalando.com zalando.de zalando.co.uk zalando.fr zalando.nl zalando.it zalando.es hm.com zara.com inditex.com decathlon.com decathlon.fr decathlon.co.uk decathlon.de mediamarkt.de mediamarkt.nl mediamarkt.es mediamarkt.com saturn.de otto.de ottogroup.com bol.com coolblue.nl coolblue.be coolblue.de carrefour.fr carrefour.es carrefour.com carrefour.it carrefour.be e.leclerc leclerc leroymerlin.fr leroymerlin.es elcorteingles.es mercadona.es vinted.com vinted.co.uk vinted.fr vinted.de leboncoin.fr allegro.pl cdiscount.com fnac.com darty.com samsung.com dell.com sony.com sony.co.uk huawei.com dyson.co.uk dyson.com
Marktplaats|Gumtree|Facebook Marketplace|Craigslist|OfferUp|Kijiji|DoneDeal|Adverts.ie|Kleinanzeigen|Wallapop|Subito.it : marktplaats.nl gumtree.com gumtree.com.au facebook.com facebookmail.com craigslist.org offerup.com kijiji.ca donedeal.ie adverts.ie distilled.ie kleinanzeigen.de wallapop.com subito.it
Rightmove|Zoopla|Zillow|Daft.ie : rightmove.co.uk rightmove.com zoopla.co.uk zillow.com daft.ie
Publishers Clearing House|PCH : pch.com
National Lottery|The National Lottery|EuroMillions|Mega Millions|Powerball|Health Lottery|Postcode Lottery|People's Postcode Lottery : national-lottery.co.uk national-lottery.com allwyn.co.uk lottery.ie euro-millions.com megamillions.com powerball.com healthlottery.co.uk postcodelottery.co.uk
Aviva|Admiral Insurance|Direct Line|Churchill Insurance|LV Insurance|Allianz|AXA|Zurich Insurance|Bupa|Laya Healthcare|VHI|Vhi Healthcare|Irish Life|Generali : aviva.co.uk aviva.com aviva.ie aviva.ca admiral.com directline.com churchill.com lv.com allianz.com allianz.co.uk allianz.de allianz.ie allianz.fr allianz.it allianz.es allianz.com.au axa.com axa.co.uk axa.ie axa.fr axa.de axa.be zurich.com zurich.co.uk zurich.ie zurich.ch bupa.co.uk bupa.com bupa.com.au layahealthcare.ie vhi.ie irishlife.ie generali.com generali.it generali.de
Medibank|NRMA|RACV|RACQ|AustralianSuper|Hostplus|HCF : medibank.com.au nrma.com.au mynrma.com.au racv.com.au racq.com.au australiansuper.com hostplus.com.au hcf.com.au
State Farm|GEICO|Allstate|Progressive Insurance|Aetna|UnitedHealthcare|Humana|Kaiser Permanente|MetLife|Cigna|Liberty Mutual : statefarm.com geico.com allstate.com progressive.com aetna.com aetnamedicare.com cvshealth.com uhc.com unitedhealthcare.com optum.com unitedhealthgroup.com humana.com kp.org kaiserpermanente.org metlife.com cigna.com libertymutual.com
Manulife|Sun Life|Canada Life|Blue Cross Canada : manulife.com manulife.ca sunlife.com sunlife.ca canadalife.com canadalife.co.uk medaviebc.ca
Meta for Business|Meta Business|Facebook Business|Instagram Business|WhatsApp Business|Facebook Messenger|Threads by Instagram|Pinterest|Reddit|Twitter|X Corp|Signal Messenger|Skype|Viber : meta.com facebook.com facebookmail.com metamail.com fb.com instagram.com whatsapp.com messenger.com threads.net threads.com pinterest.com reddit.com redditmail.com twitter.com x.com signal.org skype.com microsoft.com viber.com
Mastercard Rewards|Trust Wallet|Crypto.com|Gemini Exchange|eToro|KuCoin|OKX|Bitstamp|Trading 212 : mastercard.com trustwallet.com crypto.com gemini.com etoro.com kucoin.com okx.com bitstamp.net trading212.com
`;

/** Words of a name, without accents, dots and signs: "E.ON Next" is "eon next", "Sainsbury's" is "sainsburys". */
const wordsOf = (name) => String(name || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/['\u2019]/g, '').replace(/(?<=\b[a-z])\.(?=[a-z]\b)/g, '').split(/[^\p{L}\d+&]+/u).filter((w) => w && w !== '&');

const COMPANIES = [];
const BY_WORD = new Map();   // first word of a name: [{ words, company }], longest first
for (const line of LINES.split('\n')) {
  if (!line.trim() || line.startsWith('#')) continue;
  const [names, domains] = line.split(' : ');
  const company = { names: names.split('|').map((n) => n.trim()), domains: domains.trim().split(/\s+/) };
  COMPANIES.push(company);
  for (const name of company.names) {
    const words = wordsOf(name);
    if (!BY_WORD.has(words[0])) BY_WORD.set(words[0], []);
    BY_WORD.get(words[0]).push({ words, name, company });
  }
}
for (const list of BY_WORD.values()) list.sort((a, b) => b.words.length - a.words.length);

// What stands beside a company's name when nobody else is named: "British Gas Refunds", never "Tony at British Gas" or
// "Xero Partner Lunn & Co". With email.js's own list of such words.
const BESIDE = new Set(('group plc ltd limited inc corp company co uk gb ireland usa us canada australia europe global international bank banking card cards credit debit energy gas '
  + 'refund refunds rebate claim claims licence license membership memberships subscription subscriptions rewards reward prize prizes winner winners lottery booking bookings reservation reservations '
  + 'flight flights travel loyalty points tracking parcel parcels package packages shipping shipment courier fraud prevention detection official app care direct digital branch tax taxes revenue fines penalty '
  + 'enforcement page pages case cases office offices authority agency government federal identity id total protection representative manager management relations com net org www hq head premium plus pro '
  + 'transaction transactions transfer transfers loan loans mortgage mortgages insurance pension wallet vehicle parking domain domains council renewals upgrade').split(' '));

// A council writes from a government address (Ireland's from its own .ie).
const COUNCIL = /\b(?:city|borough|county|district|metropolitan) council\b|^council tax\b/i;

/** Every company named in these words, with the words left over: { found: [{ name, domains }], rest: [word] }. */
function companiesIn(words) {
  const found = [];
  const rest = [];
  for (let i = 0; i < words.length;) {
    const hits = (BY_WORD.get(words[i]) || []).filter((e) => e.words.every((w, k) => words[i + k] === w));
    const n = hits.length ? hits[0].words.length : 0;
    // One name can be two bodies' ("MyGovID" was Australia's too): each one's domains are true.
    if (n) { const same = hits.filter((e) => e.words.length === n); found.push({ name: same[0].name, domains: same.flatMap((e) => e.company.domains) }); i += n; }
    else rest.push(words[i++]);
  }
  return { found, rest };
}

/**
 * The company a sender calls itself, or null: its name, and beside it only words that name nobody else.
 * nobody: is this a word that names no one (email.js)?
 */
function companyClaim(name, nobody) {
  if (COUNCIL.test(name)) return { name: 'a council', domains: ['gov', 'ie'] };
  const { found, rest } = companiesIn(wordsOf(name));
  return found.length && rest.every((w) => BESIDE.has(w) || nobody(w)) ? { name: found[0].name, domains: found.flatMap((f) => f.domains) } : null;
}
/** Is this address the company's? A government's own ending counts as every authority's. */
const isTheirs = (domain, company) => company.domains.some((d) => domain === d || domain.endsWith('.' + d))
  || (company.domains.some((d) => /(?:^|\.)(?:gov|gouv|gob|gc)(?:\.[a-z]+)?$/.test(d)) && /(?:^|\.)(?:gov|govt|gouv|gob|gc|mil)(?:\.[a-z]{2,5})?$/.test(domain));

module.exports = { COMPANIES, BESIDE, wordsOf, companiesIn, companyClaim, isTheirs };
