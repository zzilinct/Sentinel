"""Fetches PhishPLENS (see evaluate-realmail.js) and writes one mail per line. python3 -I realmail-fetch.py <empty folder>
Prints one line. Ends with 3 when Zenodo does not answer or the file is not the one expected."""
import csv, email, hashlib, html, json, os, re, sys, urllib.request, zipfile
from email.header import decode_header, make_header
from email.utils import parsedate_to_datetime

URL = 'https://zenodo.org/api/records/23579138/files/PhishPLENS.zip/content'
MD5 = 'fb52a20ae6de88d8fd0487874977bfc3'  # the checksum Zenodo publishes for version 1.0
D = sys.argv[1]
try:
    data = urllib.request.urlopen(urllib.request.Request(URL, headers={'User-Agent': 'Mozilla/5.0 (detection test)'}), timeout=60).read()
except Exception as e:
    print(f'Real mail: not measured, Zenodo did not answer ({type(e).__name__})'); sys.exit(3)
if hashlib.md5(data).hexdigest() != MD5:
    print('Real mail: not measured, the file is not the one this test was made for (checksum)'); sys.exit(3)
zpath = os.path.join(D, 'set.zip'); open(zpath, 'wb').write(data)
Z = zipfile.ZipFile(zpath)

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

names, out, missing = {}, open(os.path.join(D, 'mails.jsonl'), 'w', encoding='utf-8'), 0
for n in Z.namelist():
    if not n.endswith('/') and '/labels_' not in n and '__MACOSX' not in n: names.setdefault(n.split('/')[-3] + '/' + n.split('/')[-1].rsplit('.', 1)[0], []).append(n)
total = 0
for group in ('private', 'university', 'crafted'):
    table = next(n for n in Z.namelist() if n.endswith(f'labels_{group}.csv') and '__MACOSX' not in n)
    for r in csv.DictReader(Z.read(table).decode('utf-8-sig', 'replace').splitlines()):
        total += 1
        lang, stem = r['language'].strip().lower(), re.split(r'[\\/]', r['file'].strip())[-1].rsplit('.eml', 1)[0]
        hits = names.get(f'{group}/{stem}', [])
        hits = [h for h in hits if f'/{lang}/' in h.lower()] or [h for h in hits if '/other/' in h.lower()] or hits
        if not hits: missing += 1; continue
        m = email.message_from_bytes(Z.read(hits[0])); plain, rich, files = [], [], []
        for p in m.walk():
            if p.is_multipart(): continue
            f = p.get_filename()
            if f:
                try: f = str(make_header(decode_header(f)))
                except Exception: pass
                if p.get_content_maintype() != 'image' or p.get_content_disposition() == 'attachment': files.append(f[:255])
                continue
            if p.get_content_maintype() != 'text': continue
            b = p.get_payload(decode=True) or b''
            try: t = b.decode(p.get_content_charset() or 'utf-8', 'replace')
            except LookupError: t = b.decode('utf-8', 'replace')
            (rich if p.get_content_subtype() == 'html' else plain).append(t)
        h, t = '\n'.join(rich), '\n'.join(plain)
        body = t if len(t.strip()) > 40 or not h else text_of(h)
        body = re.sub(r'\s*\n\s*', '\n', re.sub(r'[ \t\u00a0\u200b-\u200f\u034f\u00ad\ufeff]+', ' ', body)).strip()
        try: year = str(parsedate_to_datetime(str(m['date'])).year)
        except Exception: year = 'no date'
        out.write(json.dumps({'group': group, 'lang': lang, 'label': r['classification'].strip(), 'year': year, 'from': head(m, 'from'), 'replyTo': head(m, 'reply-to'), 'to': head(m, 'delivered-to') or head(m, 'to'), 'subject': head(m, 'subject'),
            'body': body[:20000], 'preview': re.sub(r'\s+', ' ', re.sub(r'https?://\S+', '', body[:3000])).strip()[:140], 'links': links_of(h)[:60], 'attachments': files,
            'headers': sorted({k.lower() for k in m.keys()}), 'facts': {k: v for k, v in r.items() if k not in ('file', 'classification', 'language')}}) + '\n')
print(f'Real mail: PhishPLENS 1.0, {total} mails labelled, {missing} of them without a file')
