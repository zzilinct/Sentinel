"""The pool the honest mails are picked from: python3 -I honest-pool.py <unpacked sources> <pool.jsonl>. No verdict is asked for.
Kalantari: for each sender site and kind the three mails with the smallest SHA-256. The test mails of the four programs: all.
Prints counts and the shape of addresses and file names, never a mail. Mail is read just as realmail-fetch.py reads it."""
import collections, email, hashlib, html, json, os, re, sys
from email.header import decode_header, make_header
from email.utils import parseaddr, parsedate_to_datetime
root, target = sys.argv[1], sys.argv[2]

# The first kind whose words stand in the subject. Written before any mail or count of a kind was seen.
KINDS = [('code', r'\b(code|passcode|otp|pin)\b'),
    ('account', r'\b(confirm\w*|verif\w*|activat\w*|welcome|password|accounts?|regist\w*|log-?in|sign-?in|log in|sign in|security|suspend\w*|e-?mail address|subscri\w*|privacy|terms)\b'),
    ('parcel', r'\b(deliver\w*|shipp\w*|shipment|parcel|package|dispatch\w*|tracking|collect\w*|courier)\b'),
    ('money', r'\b(payments?|invoice|receipt|bill\w*|statement|refund\w*|orders?|ordered|purchase\w*|transaction|bank|paid|renew\w*|cart)\b'),
    ('booking', r'\b(booking|reservation|flight|itinerary|trip|tickets?|e-?ticket|check-in|hotel|boarding|appointment)\b'),
    ('offer', r'\b(win|won|winner|prize|gifts?|rewards?|free|last chance|expir\w*|urgent|final|hurry|ends|act now|claim|bonus|cash|save|sale|offer|deal)\b|%')]
def kind_of(s): return next((k for k, r in KINDS if re.search(r, s, re.I)), 'newsletter')

def text_of(h):
    h = re.sub(r'(?is)<(style|script|head|title)\b.*?</\1>|<!--.*?-->', ' ', h)
    h = re.sub(r'(?i)<(?:br|/p|/div|/tr|/li|/h\d)\b[^>]*>', '\n', h)
    return html.unescape(re.sub(r'(?s)<[^>]*>', ' ', h))
def links_of(h):
    return [{'href': html.unescape(m[1])[:1000], 'text': re.sub(r'\s+', ' ', text_of(m[2])).strip()[:200]}
            for m in re.finditer(r'(?is)<a\b[^>]*?href\s*=\s*["\']?(https?://[^"\'\s>]+)[^>]*>(.*?)</a>', h)]
def head(m, k):
    raw = str(m.get(k) or '')
    try: raw = str(make_header(decode_header(raw)))
    except Exception: pass
    return re.sub(r'\s+', ' ', raw).strip()
def site(host):
    p = host.lower().strip('. >').split('.')
    return '.'.join(p[-3:] if len(p) > 2 and len(p[-2]) <= 3 and len(p[-1]) == 2 else p[-2:])
def read(b):
    m = email.message_from_bytes(b); plain, rich, files = [], [], []
    for p in m.walk():
        if p.is_multipart(): continue
        f = p.get_filename()
        if f:
            try: f = str(make_header(decode_header(f)))
            except Exception: pass
            if p.get_content_maintype() != 'image' or p.get_content_disposition() == 'attachment': files.append(f[:255])
            continue
        if p.get_content_maintype() != 'text': continue
        x = p.get_payload(decode=True) or b''
        try: t = x.decode(p.get_content_charset() or 'utf-8', 'replace')
        except LookupError: t = x.decode('utf-8', 'replace')
        (rich if p.get_content_subtype() == 'html' else plain).append(t)
    h, t = '\n'.join(rich), '\n'.join(plain)
    body = t if len(t.strip()) > 40 or not h else text_of(h)
    body = re.sub(r'\s*\n\s*', '\n', re.sub(r'[ \t\u00a0\u200b-\u200f\u034f\u00ad\ufeff]+', ' ', body)).strip()
    try: year = parsedate_to_datetime(str(m['date'])).year
    except Exception: year = 0
    return m, {'from': head(m, 'from'), 'subject': head(m, 'subject'), 'year': year, 'body': body[:20000],
        'preview': re.sub(r'\s+', ' ', re.sub(r'https?://\S+', '', body[:3000])).strip()[:140], 'links': links_of(h)[:60], 'attachments': files}
COMMON = set('the and to you your of for in is this we our with on are it be have from or if at that will by can an as not'.split())
def english(t):
    w = re.findall(r'[^\W\d_]+', t.lower())[:400]
    return len(w) >= 8 and sum(x in COMMON for x in w) / len(w) >= 0.15

out, n = open(target, 'w', encoding='utf-8'), 0
best, to_from, from_to, names, signed = {}, collections.defaultdict(collections.Counter), collections.defaultdict(set), collections.Counter(), collections.Counter()
big = os.path.join(root, 'kalantari-736')
for d, _, fs in os.walk(big):
    for f in fs:
        if not f.endswith('.eml'): continue
        p = os.path.join(d, f); b = open(p, 'rb').read()
        m = email.message_from_bytes(re.split(rb'\r?\n\r?\n', b, maxsplit=1)[0]); a = parseaddr(head(m, 'from'))[1].lower()
        if '@' not in a: continue
        s, to = site(a.split('@')[-1]), (parseaddr(head(m, 'delivered-to'))[1] or parseaddr(head(m, 'to'))[1]).lower()
        to_from[to][s] += 1; from_to[s].add(to)
        if len(names) < 4000: names[re.sub(r'[a-z]+', 'a', re.sub(r'\d+', '9', f.lower()))[:60]] += 1
        ds = {site(x) for x in re.findall(r'\bd=([\w.-]+)', ' '.join(str(x) for x in m.get_all('dkim-signature', [])))}
        signed['signed by the sender site' if s in ds else 'signed by another' if ds else 'not signed'] += 1
        k = (s, kind_of(head(m, 'subject'))); l = best.setdefault(k, []); l.append((hashlib.sha256(b).hexdigest(), p, to, s in ds)); l.sort(); del l[3:]
print('kalantari-736:', sum(signed.values()), 'mails', dict(signed)); print('file name shapes', names.most_common(6))
print('receiving addresses', len(to_from), '; sender sites per address: ', sorted((len(c) for c in to_from.values()), reverse=True)[:15], 'median', sorted(len(c) for c in to_from.values())[len(to_from) // 2])
print('receiving domains', collections.Counter(t.split('@')[-1] for t in to_from).most_common(5), '; address shapes', collections.Counter(re.sub(r'[a-z]+', 'a', re.sub(r'\d+', '9', t.split('@')[0])) for t in to_from).most_common(6))
print('sender sites', len(from_to), '; written to one address only', sum(len(x) == 1 for x in from_to.values()))
inname = sum(1 for t, c in to_from.items() for s in c if len(s.split('.')[0]) > 3 and s.split('.')[0] in t); print('address holds the name of the sender site:', inname)
pool = collections.Counter()
for (s, k), l in best.items():
    for h, p, to, own in l:
        r = read(open(p, 'rb').read())[1]
        if not english(r['subject'] + ' ' + r['body']): pool['not English'] += 1; continue
        main = to_from[to].most_common(1)[0][0]
        pool[k] += 1; out.write(json.dumps({'source': 'kalantari', 'file': h[:16], 'site': s, 'kind': k, 'signed': own, 'addressee': hashlib.sha256(to.encode()).hexdigest()[:8], 'mainSender': main == s, 'addressSenders': len(to_from[to]), 'senderAddresses': len(from_to[s]), 'nameInAddress': s.split('.')[0] in to, **r}) + '\n')
print('kalantari pool, English:', dict(pool))
for src in ('flightledger', 'ha', 'lunchmoney', 'mailsift'):
    c = collections.Counter()
    for d, _, fs in os.walk(os.path.join(root, src)):
        for f in sorted(fs):
            if not f.endswith('.eml'): continue
            b = open(os.path.join(d, f), 'rb').read(); r = read(b)[1]; a = parseaddr(r['from'])[1]
            if '@' not in a: c['no sender'] += 1; continue
            if not english(r['subject'] + ' ' + r['body']): c['not English'] += 1; continue
            k = kind_of(r['subject']); c[k] += 1
            out.write(json.dumps({'source': src, 'file': f, 'site': site(a.split('@')[-1]), 'kind': k, **r}) + '\n')
    print(src, 'pool:', dict(c))
