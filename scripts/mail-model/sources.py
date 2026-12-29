"""Turns the public collections into one mail per line. Runs on GitHub only; prints counts, never contents."""
import collections, csv, email, email.policy, html, json, os, random, re, sys, tarfile, zlib
from email.header import decode_header, make_header
csv.field_size_limit(10**9)
D, OUT = sys.argv[1], open(sys.argv[2], 'w', encoding='utf-8')
random.seed(1)
counts = collections.Counter()
STOP = {'the', 'and', 'to', 'you', 'your', 'for', 'of', 'is', 'this', 'in', 'we', 'on', 'with', 'are'}

def text_of(h):
    h = re.sub(r'(?is)<(style|script|head|title)\b.*?</\1>|<!--.*?-->', ' ', h)
    return html.unescape(re.sub(r'(?s)<[^>]*>', ' ', h))
def links_of(h):
    out = []
    for m in re.finditer(r'(?is)<a\b[^>]*?href\s*=\s*["\']?(https?://[^"\'\s>]+)[^>]*>(.*?)</a>', h):
        out.append({'href': html.unescape(m[1])[:500], 'text': re.sub(r'\s+', ' ', text_of(m[2])).strip()[:120]})
    return out
def english(t):
    letters = [c for c in t if c.isalpha()]
    words = set(re.findall(r'[a-z]+', t.lower()))
    return len(letters) > 20 and sum(c.isascii() for c in letters) / len(letters) > .97 and len(words & STOP) >= 3
def head(m, k):
    try: return re.sub(r'\s+', ' ', str(make_header(decode_header(str(m.get(k) or ''))))).strip()
    except Exception: return re.sub(r'\s+', ' ', str(m.get(k) or '')).strip()

def emit(set_, src, label, frm, subject, body, links, files, kind='', any_lang=False):
    body = re.sub(r'[ \t\u200b-\u200f\u034f\u00ad\ufeff]+', ' ', body).strip()
    body = re.sub(r'\s*\n\s*', '\n', body)
    if len(body) < 20 or (not any_lang and not english(subject + ' ' + body[:3000])):
        counts[set_, src, label, 'left out'] += 1; return
    prev = re.sub(r'\s+', ' ', re.sub(r'https?://\S+', '', body[:3000])).strip()[:140]
    counts[set_, src, label, 'kept'] += 1
    OUT.write(json.dumps(dict(set=set_, src=src, label=label, kind=kind, **{'from': frm[:200]}, subject=subject[:300], preview=prev, body=body[:6000], links=links[:12], attachments=files[:20])) + '\n')

def raw(b, **k):
    try:
        m = email.message_from_bytes(b); plain, rich, files = [], [], []
        for p in m.walk():
            if p.is_multipart(): continue
            n = p.get_filename()
            if n: files.append(str(make_header(decode_header(n)))[:200]); continue
            if p.get_content_maintype() != 'text': continue
            t = (p.get_payload(decode=True) or b'')
            try: t = t.decode(p.get_content_charset() or 'utf-8', 'replace')
            except LookupError: t = t.decode('utf-8', 'replace')
            (rich if p.get_content_subtype() == 'html' else plain).append(t)
        h = '\n'.join(rich)[:400000]; t = '\n'.join(plain)
        body = t if len(t.strip()) > 40 else text_of(h)
        links = links_of(h) or [{'href': u, 'text': ''} for u in re.findall(r'https?://[^\s<>"\')]+', t)]
        emit(frm=head(m, 'from'), subject=head(m, 'subject'), body=body, links=links, files=files, **k)
    except Exception as e: counts[k['set_'], k['src'], k['label'], 'unreadable ' + type(e).__name__] += 1

def walk(d):
    for r, _, fs in os.walk(d):
        for f in sorted(fs): yield os.path.join(r, f)
def some(paths, n):
    paths = sorted(paths); random.shuffle(paths); return paths[:n]
rd = lambda p: open(p, 'rb').read()

# Spam trap of untroubled.org: by time.
for y, s, n in (('2021', 'train', 1800), ('2022', 'train', 1800), ('2023', 'train', 1800), ('2024', 'train', 1800), ('2025', 'val', 1500), ('2026', 'test', 2500)):
    for p in some([p for p in walk(f'{D}/trap/{y}') if p.endswith('.txt')], n): raw(rd(p), set_=s, src='trap', label=1)
# Nazario's phishing (as republished on Zenodo): by time.
for r in csv.DictReader(open(f'{D}/Nazario.csv', encoding='utf-8', errors='replace')):
    y = int((re.search(r'\b20\d\d\b', r['date'] or '') or ['0'])[0])
    if not y: continue
    b = r['body'] or ''
    emit('train' if y <= 2020 else 'val' if y == 2021 else 'test', 'nazario', 1, r['sender'] or '', r['subject'] or '', text_of(b), [{'href': u, 'text': ''} for u in re.findall(r'https?://[^\s<>"\')]+', b)], [])
# SpamAssassin's honest mail; the hard ones (newsletters, shops) set the threshold and are not trained on.
for d in ('easy_ham', 'easy_ham_2', 'hard_ham'):
    for p in walk(f'{D}/sa/{d}'):
        if not p.endswith('cmds'): raw(rd(p), set_='val' if d == 'hard_ham' else 'train', src='sa_hard' if d == 'hard_ham' else 'sa', label=0)
# Enron: by mailbox owner, one mail in 50.
with tarfile.open(f'{D}/enron.tar.gz', 'r|gz') as t:
    for i, m in enumerate(t):
        if not m.isfile() or zlib.crc32(m.name.encode()) % 50: continue
        owner = m.name.split('/')[1]
        raw(t.extractfile(m).read(), set_='val' if zlib.crc32(owner.encode()) % 4 == 0 else 'train', src='enron', label=0)
# Template mails: the author's own splits share no template.
for f, s, n in (('train', 'train', 5000), ('validation', 'val', 9999), ('test', 'test', 9999), ('challenge', 'test', 99)):
    rows = [json.loads(l) for l in open(f'{D}/davey/{f}.jsonl', encoding='utf-8')]
    random.shuffle(rows)
    for r in rows[:n]:
        frm, sub, b = r.get('sender'), r.get('subject'), r.get('body')
        if b is None:
            top, _, b = r['text'].partition('\n\n'); g = lambda k: (re.search(r'(?im)^' + k + r':\s*(.*)$', top) or ['', ''])[1]
            frm, sub = g('from'), g('subject')
            if not b: b = r['text']
        emit(s, 'made_hand' if f == 'challenge' else 'made', int(r['label']), frm or '', sub or '', b, [{'href': u, 'text': ''} for u in re.findall(r'https?://[^\s<>"\')]+', b)], [])
# PhishPLENS: only ever a test. Honest, spam and phishing from the same mailboxes.
for g in ('university', 'private', 'crafted'):
    files = {os.path.splitext(os.path.basename(p))[0] + '|' + os.path.basename(os.path.dirname(p)).lower(): p for p in walk(f'{D}/plens/{g}') if p.endswith('.eml')}
    for r in csv.DictReader(open(f'{D}/plens/{g}/labels_{g}.csv', encoding='utf-8', errors='replace')):
        stem = os.path.splitext(os.path.basename(r['file']))[0]; lang = r['language'].lower()
        hit = files.get(stem + '|' + lang) or files.get(stem + '|other')
        if not hit: counts['test', 'plens', r['classification'], 'no file'] += 1; continue
        raw(rd(hit), set_='test', src='plens_' + ('en' if lang == 'en' else 'other') + ('_crafted' if g == 'crafted' else ''), label=0 if r['classification'] == 'ham' else 1, kind=r['classification'], any_lang=lang != 'en')
# The two used sets: a last look only.
for f in ('used-a', 'used-b'):
    s = json.load(open(f'{D}/{f}.json', encoding='utf-8-sig'))
    for l, k in ((1, 'scam'), (0, 'legit')):
        for m in s[k]:
            OUT.write(json.dumps(dict(set='final', src=f, label=l, kind={'shared document': 'document', 'voicemail and fax': 'voicemail', 'boss or supplier payment': 'payment'}.get(m['kind'], m['kind']), **{'from': m['from']}, subject=m['subject'], preview=m['preview'], body=m['body'][:6000],
                links=[{'href': x, 'text': ''} if isinstance(x, str) else x for x in m.get('links') or []], attachments=m.get('attachments') or [])) + '\n')
for k, v in sorted(counts.items(), key=str): print(*k, v)
