/**
 * "Check a number" (/number): open to anyone, with no account and no lookup. A call or a text from a number the person
 * has not saved: what the number's own digits say, worked out in this page from public numbering rules. Nothing is
 * sent, and nothing is stored; the only thing handed over is from the app's Check page, which passes a number in
 * sessionStorage for one page load and takes it back out.
 *
 * What it can know: the country (the calling code, ITU-T E.164), the kind of line where the country's own numbering
 * plan says so (the plans and sources are named at lineKind and LENGTHS below), and numbers that
 * cannot be real. What it cannot know: who is behind the number, which carrier has it (people keep a number when they
 * change carrier, and a lookup costs money), or whether others reported it. So it can warn, and it never says safe.
 *
 *   judge(raw, { how, home, did }) -> { verdict: 'hangup' | 'callback' | 'hold', big, reason, next, after, facts: [[label, value]], kind }
 *   how: 'call' | 'text' | 'missed' | 'bank' (a call that showed the bank's own number) | undefined. home: the person's own calling code ('44'), to read a number typed with no +
 *   and to say where to report it. did: what the person already did ('called', 'talked', 'gave'); `after` is what to do now.
 *   answer() is what the page shows: judge(), and for 'gave' the call check's answer above it.
 *   report: where to report it, for the countries whose official bodies are known.
 */
(() => {
  'use strict';

  // Calling codes of one country each (ITU-T E.164). Three digits are tried first, then two, then one.
  const CODES = Object.fromEntries(`7 Russia or Kazakhstan|20 Egypt|27 South Africa|30 Greece|31 the Netherlands|32 Belgium|33 France|34 Spain|36 Hungary|39 Italy|40 Romania|41 Switzerland|43 Austria|44 the United Kingdom|45 Denmark|46 Sweden|47 Norway|48 Poland|49 Germany|51 Peru|52 Mexico|53 Cuba|54 Argentina|55 Brazil|56 Chile|57 Colombia|58 Venezuela|60 Malaysia|61 Australia|62 Indonesia|63 the Philippines|64 New Zealand|65 Singapore|66 Thailand|81 Japan|82 South Korea|84 Vietnam|86 China|90 Turkey|91 India|92 Pakistan|93 Afghanistan|94 Sri Lanka|95 Myanmar|98 Iran|211 South Sudan|212 Morocco|213 Algeria|216 Tunisia|218 Libya|220 the Gambia|221 Senegal|223 Mali|224 Guinea|225 Ivory Coast|226 Burkina Faso|227 Niger|228 Togo|229 Benin|230 Mauritius|231 Liberia|232 Sierra Leone|233 Ghana|234 Nigeria|235 Chad|236 the Central African Republic|237 Cameroon|238 Cape Verde|239 Sao Tome and Principe|240 Equatorial Guinea|241 Gabon|242 the Republic of the Congo|243 the Democratic Republic of the Congo|244 Angola|245 Guinea-Bissau|248 the Seychelles|249 Sudan|250 Rwanda|251 Ethiopia|252 Somalia|253 Djibouti|254 Kenya|255 Tanzania|256 Uganda|257 Burundi|258 Mozambique|260 Zambia|261 Madagascar|263 Zimbabwe|264 Namibia|265 Malawi|266 Lesotho|267 Botswana|268 Eswatini|269 the Comoros|351 Portugal|352 Luxembourg|353 Ireland|354 Iceland|355 Albania|356 Malta|357 Cyprus|358 Finland|359 Bulgaria|370 Lithuania|371 Latvia|372 Estonia|373 Moldova|374 Armenia|375 Belarus|380 Ukraine|381 Serbia|385 Croatia|386 Slovenia|387 Bosnia and Herzegovina|420 Czechia|421 Slovakia|502 Guatemala|503 El Salvador|504 Honduras|505 Nicaragua|506 Costa Rica|507 Panama|509 Haiti|591 Bolivia|593 Ecuador|595 Paraguay|598 Uruguay|850 North Korea|852 Hong Kong|853 Macau|855 Cambodia|856 Laos|880 Bangladesh|886 Taiwan|960 the Maldives|961 Lebanon|962 Jordan|963 Syria|964 Iraq|965 Kuwait|966 Saudi Arabia|967 Yemen|968 Oman|970 Palestine|971 the United Arab Emirates|972 Israel|973 Bahrain|974 Qatar|975 Bhutan|976 Mongolia|977 Nepal|992 Tajikistan|993 Turkmenistan|994 Azerbaijan|995 Georgia|998 Uzbekistan`
    .split('|').map((s) => [s.slice(0, s.indexOf(' ')), s.slice(s.indexOf(' ') + 1)]));

  // The North American plan (+1) is shared by countries that are not the United States. Their numbers look like American
  // ones and cost international rates to call back. Canada's and the United States' area codes are listed too.
  const CARIBBEAN = Object.fromEntries(`242 the Bahamas|246 Barbados|264 Anguilla|268 Antigua and Barbuda|284 the British Virgin Islands|345 the Cayman Islands|441 Bermuda|473 Grenada|649 the Turks and Caicos Islands|658 Jamaica|664 Montserrat|721 Sint Maarten|758 Saint Lucia|767 Dominica|784 Saint Vincent and the Grenadines|809 the Dominican Republic|829 the Dominican Republic|849 the Dominican Republic|868 Trinidad and Tobago|869 Saint Kitts and Nevis|876 Jamaica`
    .split('|').map((s) => s.split(' ')).map(([a, ...r]) => [a, r.join(' ')]));
  // The United States' own territories in the plan, charged as ordinary US calls. NANPA, "Country / Territory Map"
  // (nanpa.com/resources/area-code-map/territories), and its 2025 Annual Report section 14.3 (US territories).
  const TERRITORY = { 340: 'the US Virgin Islands', 670: 'the Northern Mariana Islands', 671: 'Guam', 684: 'American Samoa', 787: 'Puerto Rico', 939: 'Puerto Rico' };
  const CANADA = new Set('204 226 236 249 250 257 263 273 289 306 343 354 365 367 368 382 403 416 418 428 431 437 438 450 468 474 506 514 519 548 568 579 581 584 587 604 613 639 647 672 683 705 709 742 753 778 780 782 807 819 825 851 867 873 879 902 905 942'.split(' '));
  // The United States' own area codes, given out or planned (reports.nanpa.com/public/npa_report.csv, 1 January 2027). Any other
  // code reads as "North America": toll-free and personal numbers belong to no one country, and a code newer than this list
  // must not be called made up.
  const US = new Set('201 202 203 205 206 207 208 209 210 212 213 214 215 216 217 218 219 220 223 224 225 227 228 229 231 234 235 239 240 248 251 252 253 254 256 260 262 267 269 270 272 274 276 279 281 283 301 302 303 304 305 307 308 309 310 312 313 314 315 316 317 318 319 320 321 323 324 325 326 327 329 330 331 332 334 336 337 339 341 346 347 350 351 352 353 357 360 361 363 364 369 380 385 386 401 402 404 405 406 407 408 409 410 412 413 414 415 417 419 423 424 425 430 432 434 435 436 440 442 443 445 447 448 451 457 458 463 464 465 469 470 471 472 475 478 479 480 483 484 501 502 503 504 505 507 508 509 510 512 513 515 516 517 518 520 530 531 534 539 540 541 551 557 559 561 562 563 564 565 567 570 571 572 573 574 575 580 582 585 586 601 602 603 605 606 607 608 609 610 612 614 615 616 617 618 619 620 621 623 624 626 628 629 630 631 636 640 641 645 646 650 651 656 657 659 660 661 662 667 669 678 679 680 681 682 686 689 701 702 703 704 706 707 708 712 713 714 715 716 717 718 719 720 724 725 726 727 728 729 730 731 732 734 737 738 740 743 747 748 754 757 760 761 762 763 765 769 770 771 772 773 774 775 779 781 785 786 801 802 803 804 805 806 808 810 812 813 814 815 816 817 818 820 821 826 828 830 831 832 835 837 838 839 840 843 845 847 848 850 854 856 857 858 859 860 861 862 863 864 865 870 872 878 901 903 904 906 907 908 909 910 912 913 914 915 916 917 918 919 920 924 925 928 929 930 931 934 936 937 938 940 941 943 945 947 948 949 951 952 954 956 959 970 971 972 973 975 978 979 980 983 984 985 986 989'.split(' '));
  const TOLL_FREE = new Set(['800', '833', '844', '855', '866', '877', '888']);

  const NAMES = { 1: 'the United States or Canada', 44: 'the United Kingdom', 61: 'Australia' };
  const where = (cc) => NAMES[cc] || CODES[cc] || '';

  /** The digits of what was typed, and whether it started with + or 00 (a country code written out). Arabic-Indic and
   *  Eastern Arabic-Indic digits (U+0660 to U+0669, U+06F0 to U+06F9) are read as 0 to 9, and an extension at the end
   *  ("ext 5", "x 12", "#3") is left off: it is dialled after the call connects and is not part of the number. */
  function digitsOf(raw) {
    const s = String(raw || '').trim().replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (c) => String(c.charCodeAt(0) & 15))
      .replace(/[\s,;]*(?:ext(?:ension)?\.?|x|#)\s*\d{1,6}\s*$/i, '');
    const d = s.replace(/\D/g, '');
    const intl = /^\s*\+/.test(s) || (/^\s*00/.test(s) && d.length > 4);
    return { d: intl && /^\s*00/.test(s) ? d.slice(2) : d, intl };
  }

  // Countries whose own numbers start with a trunk 0 at home, which people also type after the code: +44 (0) 7700 ...
  // The Philippines' trunk prefix is 0 too (ITU, Annex to Operational Bulletin 994, "Dialling procedures", 15 December 2011).
  const TRUNK0 = new Set(['44', '61', '64', '353', '91', '234', '63']);

  /** What country code and national number the digits mean. `home` is the person's own code, when known. */
  function split({ d, intl }, home) {
    if (intl) {
      if (d[0] === '1') return { cc: '1', nsn: d.slice(1) };
      for (const n of [3, 2, 1]) {
        const cc = d.slice(0, n);
        // The trunk 0 that national numbers start with is dropped when people type it after the code: +44 (0) 7700 ...
        if (CODES[cc] || cc === '979' || /^88[23]$/.test(cc)) return { cc, nsn: TRUNK0.has(cc) ? d.slice(n).replace(/^0/, '') : d.slice(n) };
      }
      return { cc: '', nsn: d, unknown: true };
    }
    // Written the way it shows on the phone, with no country code: only where the shape says which country.
    if (d.length === 11 && d[0] === '1') return { cc: '1', nsn: d.slice(1) };
    if (d.length === 10 && /^[2-9]/.test(d) && (!home || home === '1')) return { cc: '1', nsn: d };
    if (d[0] === '0' && TRUNK0.has(home)) return { cc: home, nsn: d.slice(1) };
    // In India a mobile is written as its ten digits, with no 0 in front.
    if (home === '91' && d.length === 10 && /^[6-9]/.test(d)) return { cc: '91', nsn: d };
    return { cc: '', nsn: d };
  }

  // The kind of line, from the country's own numbering plan. [kind, risk]: risk 2 costs money or hides who it is, 1 is worth a word.
  function lineKind(cc, nsn) {
    if (cc === '44') {
      if (/^7[0]/.test(nsn)) return ['a "personal number" (070), not a mobile. These are cheap to get, can be pointed anywhere and often cost more to call', 2];
      // Ofcom, National Telephone Numbering Plan (22 April 2025): "076 Radiopaging Service (except 07624 - see Part C5)";
      // 07624 is "Radiopaging Service and Mobile Services (Isle of Man Communications Commission)".
      if (/^7624/.test(nsn)) return ['a mobile number from the Isle of Man', 0];
      if (/^76/.test(nsn)) return ['a pager number', 1];
      if (/^7/.test(nsn)) return ['a mobile number', 0];
      if (/^9/.test(nsn)) return ['a premium-rate number (09). Calling it costs extra, and a text from one can cost to answer', 3];
      if (/^8[47]/.test(nsn)) return ['a business-rate number (084 or 087). Calls cost more than a normal call', 1];
      if (/^80/.test(nsn)) return ['a freephone number', 0];
      if (/^56/.test(nsn)) return ['an internet phone number (056). Anyone can get one from anywhere', 2];
      if (/^55/.test(nsn)) return ['a company-network number (055)', 1];
      if (/^3/.test(nsn)) return ['a non-geographic number (03), charged like a normal call', 0];
      if (/^[12]/.test(nsn)) return ['a landline (01 or 02)', 0];
      return ['', 0];
    }
    if (cc === '61') {
      if (/^4/.test(nsn)) return ['a mobile number', 0];
      if (/^19/.test(nsn)) return ['a premium-rate number (190). Calling it costs extra', 3];
      if (/^1800/.test(nsn)) return ['a freecall number (1800)', 0];
      if (/^1[3]/.test(nsn)) return ['a local-rate business number (13 or 1300)', 0];
      if (/^[2378]/.test(nsn)) return ['a landline', 0];
      return ['', 0];
    }
    // New Zealand: MBIE's dialling plan filed with the ITU, "New Zealand (country code +64)", 18 November 2025 (plan of
    // 21 July 2025, itu.int/dms_pub/itu-t/oth/02/02/T02020000990003PDFE.pdf): 020, 021, 022, 027, 028 and 029 are
    // "Non-geographic service numbers" whose use is "Mobile service", 026 "Paging service and mobile service", 090
    // "Premium-Rate services", and "Geographic numbers for fixed services" 032 to 037, 039, 042 to 049, 062, 063, 065 to 069,
    // 072 to 075, 077 to 079 and 092 to 099. The Number Administration Deed's register (nad.org.nz/number-register) lists
    // 050XY and 080XYZ as "Free-Phone Service Codes".
    if (cc === '64') {
      if (/^90/.test(nsn)) return ['a premium-rate number (090). Calling it costs extra', 3];
      if (/^(800|508)/.test(nsn)) return ['a freephone number (0800 or 0508)', 0];
      if (/^70/.test(nsn)) return ['a personal number (070)', 1];
      if (/^2[0-2789]/.test(nsn)) return ['a mobile number', 0];
      if (/^26/.test(nsn)) return ['a mobile or pager number (026)', 0];
      if (/^(3[2-79]|4[2-9]|6[235-9]|7[2-57-9]|9[2-9])/.test(nsn)) return ['a landline', 0];
      return ['', 0];
    }
    // Ireland: ComReg 15/136R4, "Numbering Conditions of Use and Application Process" (3 April 2024): mobile "08X + 7-digit
    // subscriber number, where X is a number from 3 to 9", freephone "1800 + 6-digit", premium rate "15XX + 6-digit",
    // 0818 + 6 digits, geographic "area code + 5 - 7-digit subscriber number". 088 is for machines, so it is left out here.
    if (cc === '353') {
      if (/^8[3-79]/.test(nsn)) return ['a mobile number', 0];
      if (/^15/.test(nsn)) return ['a premium-rate number (15). Calling it costs extra', 3];
      if (/^1800/.test(nsn)) return ['a freephone number (1800)', 0];
      if (/^818/.test(nsn)) return ['a non-geographic number (0818), charged like a normal call', 0];
      if (/^(1|2|4|5|6|7[1-57-9]|9)/.test(nsn)) return ['a landline', 0];
      return ['', 0];
    }
    // India: TRAI, "Recommendations on Ensuring Adequate Numbering Resources for Fixed Line and Mobile Services", 29 May 2020
    // (trai.gov.in/sites/default/files/2024-09/Recommendations_29052020.pdf), on DoT's National Numbering Plan 2003: a
    // 10-digit number for both; "level '9' for mobile"; "Some sub-levels of levels '7' and '8' have also been used for mobile
    // services", and DoT "allocated few sub-levels of '6' for mobile services", vacated by a wireline provider; local fixed
    // numbers begin with 2, 3, 4, 5 and 6, and "existing SDCA codes" (landline area codes) start with 2, 3, 4 and 6. So a
    // number starting 6, 7 or 8 can be either, only 9 is named a mobile by its first digit, and 2, 3 and 4 a landline. The
    // ITU's list of mobile access codes (Annex to Operational Bulletin 1015, 1 November 2012) also gives India's as 9.
    // Not named: 1 and 5, toll-free and premium ranges (no current official source found to read them from).
    // ponytail: TRAI also recommended (para 2.60) giving SDCA codes of levels 2, 3, 4 and 6 to mobiles once the other
    // numbers run out; if DoT does that, 2, 3 and 4 move to "a mobile or a landline" too.
    if (cc === '91') {
      if (/^9/.test(nsn)) return ['a mobile number', 0];
      if (/^[678]/.test(nsn)) return ['a mobile or a landline. India gives numbers starting 6, 7 and 8 to both', 0];
      if (/^[234]/.test(nsn)) return ['a landline', 0];
      return ['', 0];
    }
    // The Philippines: the ITU's list of mobile access codes (Annex to Operational Bulletin 1015, 1 November 2012) gives 9.
    // Not named: landlines, toll-free and premium ranges. The NTC's numbering circulars (ntc.gov.ph) could not be read
    // for this, so nothing beyond the mobile code is claimed.
    if (cc === '63') {
      if (/^9/.test(nsn)) return ['a mobile number', 0];
      return ['', 0];
    }
    // Nigeria: the NCC's plan filed with the ITU, "Nigeria (country code +234)", 1 and 6 November 2023
    // (itu.int/dms_pub/itu-t/oth/02/02/T020200009C0002PDFE.pdf): mobiles 701 to 706, 708, 801 to 818, 901 to 909, 911 to 916,
    // and 71X and 72X for virtual networks; 800 toll-free; fixed lines 10 digits starting 20. Every number is 10 digits.
    if (cc === '234') {
      if (/^(70[1-68]|7[12]|80[1-9]|81[0-8]|90[1-9]|91[1-6])/.test(nsn)) return ['a mobile number', 0];
      if (/^800/.test(nsn)) return ['a toll-free number (0800)', 0];
      if (/^20/.test(nsn)) return ['a landline', 0];
      return ['', 0];
    }
    if (cc === '1') {
      const a = nsn.slice(0, 3);
      if (a === '900') return ['a premium-rate number (900). Calling it costs extra', 3];
      if (TOLL_FREE.has(a)) return ['a toll-free number. Free to call, and scammers use them too', 0];
      return ['', 0];
    }
    if (cc === '979') return ['an international premium-rate number. Calling it costs a lot', 3];
    if (/^88[23]$/.test(cc)) return ['an international network number. It belongs to no one country and ordinary callers rarely use it', 2];
    return ['', 0];
  }

  /** A number no real line can have, by the plan: a caller ID made up by whoever dialled. */
  function notReal(cc, nsn) {
    if (/^(\d)\1{6,}$/.test(nsn)) return 'every digit is the same';
    if (/123456789/.test(nsn)) return 'the digits just count up';
    if (cc === '1') {
      if (nsn.length === 10 && /^[01]/.test(nsn)) return 'no area code in North America starts with 0 or 1';
      if (nsn.length === 10 && /^[01]/.test(nsn.slice(3))) return 'no exchange in North America starts with 0 or 1';
      if (nsn.length === 10 && /^555/.test(nsn.slice(3)) && /^01/.test(nsn.slice(6))) return 'the numbers 555 0100 to 555 0199 are kept for films and TV';
    }
    // Ofcom, "Telephone numbers for use in TV and radio drama programmes" (updated 11 May 2023): 0113 to 0118, 0121, 0131,
    // 0141, 0151 and 0161 496 0000 to 0999; 0191 498 0000 to 0999; 020 7946 0000 to 0999; 028 9649 6000 to 6999;
    // 029 2018 0000 to 0999; 01632 960000 to 960999; 07700 900000 to 900999; 08081 570000 to 570999; 0909 8790000 to
    // 8790999; 03069 990000 to 990999.
    if (cc === '44' && /^(1(1[3-8]|[2-6]1)4960|1914980|2079460|2896496|2920180|1632960|7700900|8081570|9098790|3069990)\d{3}$/.test(nsn)) {
      return 'this range is kept for TV drama and other made-up uses by Ofcom, the UK regulator';
    }
    // ComReg withdrew every 076, 1850 and 1890 number at midnight on 31 December 2021 (ComReg 15/136R4).
    if (cc === '353' && /^(76|1850|1890)/.test(nsn)) return 'Ireland switched off every 076, 1850 and 1890 number at the end of 2021';
    return '';
  }

  // How long a national number is, where the country's plan says so (the plans are named at lineKind): [start, shortest, longest].
  // A number that matches no line here is not length-checked, beyond the 15 digits every number in the world fits in.
  const LENGTHS = {
    // The first rule that matches wins, so 070 and 090 come before the 8-digit landline rule.
    64: [[/^90/, 9, 11], [/^70/, 9, 9], [/^(800|508)/, 9, 9], [/^(3|4|6|7|9)/, 8, 8], [/^20/, 9, 10], [/^21/, 8, 10], [/^22/, 9, 10], [/^240/, 8, 8], [/^26/, 8, 9], [/^2[789]/, 9, 10]],
    353: [[/^8[3-79]/, 9, 9], [/^(1800|15|818)/, 10, 10]],
    91: [[/^[2-9]/, 10, 10]],
    234: [[/^/, 10, 10]],
    // The Philippines: 8 to 10 digits (ITU, Annex to Operational Bulletin 994, 15 December 2011).
    63: [[/^/, 8, 10]]
  };
  const lengthOk = (cc, nsn) => {
    const rule = (LENGTHS[cc] || []).find(([re]) => re.test(nsn));
    return !rule || (nsn.length >= rule[1] && nsn.length <= rule[2]);
  };

  const SENDS = { call: 'It called you', text: 'It texted you', missed: 'It rang once' };
  // Where to report, by official body only: the FTC (consumer.ftc.gov); Canada's Anti-Fraud Centre and Get Cyber Safe
  // (getcybersafe.gc.ca, 7726 in Canada); the UK's NCSC (7726) and Ofcom (159); Scamwatch (ACCC); New Zealand's Department
  // of Internal Affairs (dia.govt.nz, 7726) and NCSC; ComReg and An Garda Siochana (Ireland has no text-forwarding code);
  // India's DoT Sanchar Saathi (Chakshu) and the Home Ministry's 1930 and cybercrime.gov.in; Nigeria's NCC consumer
  // portal (622, CERT-NG); the Philippines' CICC (1326) and the eGovPH app's eReport, whose reports go to the NTC.
  const REPORT = {
    1: 'Report it at ReportFraud.ftc.gov (United States) or to the Canadian Anti-Fraud Centre at antifraudcentre.ca or 1-888-495-8501. Forwarding a text to 7726 reports it to your phone company.',
    44: 'Forward a text to 7726 (free, and it reports it to your phone company). If you lost money, phone your bank on 159.',
    61: 'Report it at scamwatch.gov.au.',
    64: 'Forward a text to 7726 (free, to the Department of Internal Affairs). Report other scams at ncsc.govt.nz.',
    353: 'Report it to An Garda Siochana at your local Garda station. If you shared bank details, phone your bank on the number on your card.',
    91: 'Report it on Sanchar Saathi (sancharsaathi.gov.in, Chakshu). If you lost money, call 1930 or go to cybercrime.gov.in.',
    234: 'Report it to your phone company, and to the NCC on 622 if they do not deal with it. Report fraud to the police or to CERT-NG at cert.gov.ng.',
    63: 'Report a scam text in the eGovPH app (eReport). If you lost money, call the CICC hotline on 1326.'
  };

  // What to do now for someone who already called or talked. Who gave something away is answered as /call does (answer).
  // Short, fixed steps from the FTC, the NCSC and Scamwatch.
  const AFTER = {
    called: 'If you called it back, check the cost on your next phone bill and tell your phone company the number. Do not call it again, and do nothing the person asked.',
    talked: 'If they call again, hang up. Do nothing they asked: no payment, no app, no code. If they said they were your bank, call the number on your card.'
  };

  const next = (how) => {
    const who = how === 'text'
      ? 'Do not tap a link or reply. If it says it is from a company, open that company\'s own app or website, or call the number on your card or bill.'
      : how === 'missed'
        ? 'Do not call it back. Scammers ring once and wait for you to call a number that charges you. If it matters, they will leave a message.'
        : 'You can let it ring out. If it matters, they will leave a message, and you can call the company on a number from your card, bill or its own website.';
    return who;
  };

  function judge(raw, { how, home, did } = {}) {
    const text = String(raw || '').trim().slice(0, 64);
    const empty = { verdict: 'hold', big: 'Paste the number.', reason: 'Type or paste the number that called or texted you, with its + and country code if it shows one.', next: 'Nothing is looked up. It is read here, on this device.', facts: [], kind: 'empty' };
    // The bank's own number on the screen: the same answer whatever is typed, as the digits can be right and the caller false.
    // "Do not call it again" (AFTER.called) is left out: the number on the card may be this very one.
    if (how === 'bank') {
      return { verdict: 'hangup', big: 'Hang up and call your bank yourself.', reason: 'A caller can copy any number exactly, even the one on your card. The right number on your screen does not prove it is your bank.', next: 'Type in the number from your card. Until then, move no money and read out no code. If it was your bank, they will not mind.', after: did === 'called' ? '' : AFTER[did] || '', report: REPORT[home] || '', facts: [], kind: 'bank' };
    }
    if (!text) return empty;
    if (/@/.test(text)) return { ...empty, big: 'That is an email address.', reason: 'Some texts arrive from an email address. Anyone can send one, so it says nothing good or bad.', next: next('text'), kind: 'email' };
    const letters = (text.match(/[a-z]/gi) || []).length;
    if (letters >= 2 && letters >= text.replace(/\s/g, '').length / 2) {
      return { verdict: 'hold', big: 'A name, not a number.', reason: 'Companies send texts under a name. So can anyone else, and a fake can even join a real company\'s earlier messages.', next: next('text'), facts: [['Sender', text]], kind: 'name' };
    }
    const parsed = digitsOf(text);
    const { d } = parsed;
    if (d.length >= 3 && d.length <= 6 && !parsed.intl) {
      return { verdict: 'hold', big: 'A short code.', reason: 'Short codes are how companies text many people at once. They cannot be called back, and a scammer can pay for one too.', next: next('text'), facts: [['Kind', 'a short code (3 to 6 digits)']], kind: 'short' };
    }
    if (d.length < 7) return { ...empty, big: 'That is too short.', reason: 'A phone number has at least 7 digits. Check that all of it was pasted.', kind: 'short' };

    const { cc, nsn } = split(parsed, home);
    if (!cc) {
      return parsed.intl
        ? { verdict: 'hold', big: 'A country code Sentinel does not know.', reason: 'Check the digits after the + were typed right. A made-up code is a sign of a made-up number.', next: next(how), facts: [], kind: 'ambiguous' }
        : { verdict: 'hold', big: 'Add the country code.', reason: 'Written without a + this could be from several countries. Phones show the country code (+44, +1, +61) when you open the call or text.', next: 'Type the number again starting with + and the code.', facts: [], kind: 'ambiguous' };
    }
    const area = cc === '1' ? nsn.slice(0, 3) : '';
    const place = cc === '979' || /^88[23]$/.test(cc) ? 'No country' : area && CARIBBEAN[area] ? CARIBBEAN[area] : area && TERRITORY[area] ? `${TERRITORY[area]}, a US territory` : area ? (CANADA.has(area) ? 'Canada' : US.has(area) ? 'the United States' : 'North America') : where(cc);
    const [kind, risk] = lineKind(cc, nsn);
    const sentence = kind.charAt(0).toUpperCase() + kind.slice(1);
    const facts = [['Country', `${place} (+${cc}${area && (CARIBBEAN[area] || TERRITORY[area]) ? ` ${area}` : ''})`]];
    if (kind) facts.push(['Kind of line', sentence]);
    facts.push(['Who has it', 'Cannot be known. People keep a number when they change phone company, and a lookup costs money.']);

    // What was found, worst first: 3 = do not call it back, 2 = take care, 1 = worth a word. The first of the worst is the reason.
    const len = nsn.length;
    const wrongLength = (cc === '1' && len !== 10) || (cc === '44' && (len < 9 || len > 10)) || (cc === '61' && len !== 9 && !/^1/.test(nsn)) || !lengthOk(cc, nsn) || len + cc.length > 15;
    const fake = notReal(cc, nsn);
    const found = [
      [fake ? 3 : 0, `No real line has this number: ${fake}. Whoever dialled made up what your phone shows.`],
      [risk >= 3 ? 3 : risk ? 2 : 0, `${sentence}.`],
      [wrongLength ? 2 : 0, 'This is not the length a number from there has, so it may be made up or mistyped. Check the digits.'],
      [CARIBBEAN[area] ? 2 : 0, `It looks like an American number but it is in ${place}. Calling it back is charged as an international call.`]
    ].filter(([n]) => n);
    // A single ring is how "one ring" scams work: whatever else is odd makes it worse, and nothing odd still leaves care.
    if (how === 'missed') found.push(found.length ? [3, `It rang once, and it is from ${place}. This is how "one ring" scams work: you call back and the call is charged.`] : [2, 'It rang once and stopped. A real caller leaves a message or sends a text, and scammers ring once so that you call back.']);
    const [sev, why] = found.reduce((a, b) => (b[0] > a[0] ? b : a), [0, 'Nothing in the digits is unusual. That does not make the caller safe: anyone can use an ordinary number.']);

    const big = sev >= 3 ? (how === 'text' ? 'Do not trust this text.' : 'Do not call it back.') : sev === 2 ? 'Be careful with this number.' : 'Cannot tell from the number.';
    // Report where the person is, when that is known, as that is whose police and regulator can act; else where the number is.
    return { verdict: sev >= 3 ? 'hangup' : sev === 2 ? 'callback' : 'hold', big, reason: why, next: next(how), after: AFTER[did] || '', report: REPORT[home] || REPORT[cc] || '', facts: how ? [['How it reached you', SENDS[how]], ...facts] : facts, kind: 'number', cc };
  }

  /**
   * judge(), and for someone who already gave a code, card or password the call check's own answer for that (`call` is
   * callcheck.js's judge): the bank comes before anything the number shows. What the number shows goes below it (`own`).
   */
  function answer(raw, o, call) {
    const r = judge(raw, o);
    if (o.did !== 'gave') return r;
    const c = call({ did: ['card', 'secret'] });
    return { ...r, ...c, reason: o.how === 'text' || o.how === 'missed' ? c.reason.replace(/^Hang up\. /, '') : c.reason,
      own: r.kind === 'empty' ? '' : r.big, facts: r.kind === 'empty' ? r.facts : [['What the number shows', r.reason], ...r.facts] };
  }

  /** The person's own calling code from the browser's language ("en-GB" is +44), for the few countries the page knows. */
  const homeOf = (lang) => ({ GB: '44', US: '1', CA: '1', AU: '61', NZ: '64', IE: '353', IN: '91', NG: '234', PH: '63' })[String(lang || '').split('-').pop().toUpperCase()];

  const KEY = 'sentinel:number';
  const SEAL = { hangup: 'red', callback: 'orange', hold: 'yellow' };
  const HOW = [['call', 'It called me'], ['text', 'It texted me'], ['missed', 'It rang once'], ['bank', 'It called with my bank\'s number']];
  const DID = [['', 'Nothing yet'], ['called', 'I called it back'], ['talked', 'I answered and talked'], ['gave', 'I gave a code, card or password']];

  /** guide: where the recovery guide is, the website's page or the app's own (app/call.js). */
  function mount(root, guide = '/recover') {
    const here = Boolean(window.SENTINEL_STATIC);   // the public website: it has no server, and checks a text in the page
    root.innerHTML = `
      <div class="call__answer" data-call-answer data-number-answer aria-live="polite" aria-atomic="true">
        <i class="call__plate"></i>
        <div class="call__body">
          <span class="call__mark"></span>
          <p class="call__verdict"></p>
          <p class="call__reason"></p>
          <p class="call__next"></p>
          <p class="call__more" data-guide hidden>For the next steps: <a>Open the recovery guide</a>.</p>
          <p class="call__more" data-own hidden></p>
        </div>
      </div>
      <div class="call__asks">
        <div class="num__field">
          <label for="num-in"><h2>The number</h2></label>
          <input class="input num__in" id="num-in" name="number" type="tel" inputmode="tel" autocomplete="off" autocapitalize="off" spellcheck="false" dir="ltr" maxlength="64" placeholder="Paste the number">
        </div>
        <fieldset class="call__group">
          <legend><h2>How did it reach you?</h2></legend>
          <div class="call__picks call__picks--chips">${HOW.map(([id, label]) => `<label class="call__pick"><input type="radio" name="how" value="${id}"><i class="call__tick call__tick--radio" aria-hidden="true"></i><span>${label}</span></label>`).join('')}</div>
        </fieldset>
        <fieldset class="call__group">
          <legend><h2>What have you done so far?</h2></legend>
          <div class="call__picks call__picks--chips">${DID.map(([id, label]) => `<label class="call__pick"><input type="radio" name="did" value="${id}"${id ? '' : ' checked'}><i class="call__tick call__tick--radio" aria-hidden="true"></i><span>${label}</span></label>`).join('')}</div>
        </fieldset>
        <p class="num__note" data-after hidden></p>
        <dl class="num__facts" data-facts hidden></dl>
        <p class="num__note">Sentinel reads only the digits you typed. It cannot see who is behind a number, and a number that looks ordinary can still be a scammer's.</p>
        <p class="num__note" data-report hidden></p>
        <p class="num__note" data-text-link hidden>Got the message too? <a href="${here ? '/text' : '/app/check'}">Check what it says</a>. ${here ? 'That is done in your browser too: nothing is sent.' : 'The words are sent to Sentinel for that check, after you press Check.'}</p>
        <button type="reset" class="btn btn--ghost btn--sm">Start over</button>
      </div>`;
    const out = root.querySelector('[data-call-answer]');
    const input = root.querySelector('#num-in');
    const facts = root.querySelector('[data-facts]');
    const put = (sel, text) => { const n = out.querySelector(sel); if (n.textContent !== text) n.textContent = text; };
    const home = homeOf(navigator.language);

    const draw = () => {
      const form = new FormData(root);
      const how = form.get('how') || undefined;
      const did = form.get('did') || undefined;
      const r = answer(input.value, { how, home, did }, window.SentinelCall && window.SentinelCall.judge);
      const was = out.dataset.verdict;
      const before = out.offsetHeight;
      out.dataset.verdict = r.verdict;
      if (r.verdict !== was) out.querySelector('.call__mark').innerHTML = window.SentinelMasks.mark('scam', SEAL[r.verdict]);
      put('.call__verdict', r.big);
      put('.call__reason', r.reason);
      put('.call__next', r.next);
      facts.hidden = !r.facts.length;
      facts.replaceChildren(...r.facts.map(([k, v]) => { const row = document.createElement('div'); for (const [tag, t] of [['dt', k], ['dd', v]]) row.append(Object.assign(document.createElement(tag), { textContent: t })); return row; }));
      const report = root.querySelector('[data-report]');
      report.hidden = !r.report;
      report.textContent = r.report;
      const after = root.querySelector('[data-after]');
      after.hidden = !r.after;
      after.textContent = r.after;
      // Someone who gave a code, a card or a password needs every step, in order: the recovery guide has them.
      out.querySelector('[data-guide]').hidden = !r.happened;
      if (r.happened) out.querySelector('[data-guide] a').href = `${guide}#happened=${r.happened.join(',')}`;
      out.querySelector('[data-own]').hidden = !r.own;
      put('[data-own]', r.own ? `The number itself: ${r.own}` : '');
      root.querySelector('[data-text-link]').hidden = r.kind !== 'number' && r.kind !== 'name' && r.kind !== 'short';
      // The answer sits above the choices on a phone: when it changes height, the one under the finger stays where it is.
      const to = out.offsetHeight;
      if (was && to !== before && matchMedia('(max-width: 999px)').matches && scrollY > 0 && out.getBoundingClientRect().top < 40) scrollBy({ top: to - before, behavior: 'instant' });
    };

    // A number handed over by the app's Check page: taken once, and removed.
    try { const given = sessionStorage.getItem(KEY); if (given) { input.value = given; sessionStorage.removeItem(KEY); } } catch { /* nothing handed over */ }
    // The one thing carried to the Check page, and only when its link is pressed: who the text was from.
    root.querySelector('[data-text-link] a').addEventListener('click', () => { try { sessionStorage.setItem('sentinel:from', input.value.trim()); } catch { /* Check just opens empty */ } });
    root.addEventListener('input', draw);
    root.addEventListener('reset', () => setTimeout(draw));
    root.addEventListener('submit', (ev) => ev.preventDefault());
    draw();
  }

  if (typeof module === 'object' && module.exports) module.exports = { judge, answer, homeOf, CODES };
  else { window.SentinelNumber = { judge, homeOf, mount }; const root = document.querySelector('[data-number]'); if (root) mount(root); }
})();
