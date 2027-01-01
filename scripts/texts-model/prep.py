"""Reads the local text collections, repairs them, groups near-copies, writes rows.jsonl. Prints counts only, never a text.
python -I prep.py <data folder> <out folder>"""
import collections
import csv
import hashlib
import json
import os
import re
import sys

LINK = re.compile(r'<\s*(?:url|link)\s*>|[\[{]\s*(?:url|link)\s*[\]}]|h(?:tt|xx)ps?\s*:\s*/*\s*\S*|www\s*\.\s*\S+'
                  r'|(?<![@\w])[a-z0-9-]+(?:\[?\.\]?[a-z0-9-]+)*\[?\.\]?(?:com|net|org|info|biz|xyz|top|site|online|shop|vip|club|app|link|live|icu|cc|me|ly|gl|io|co|uk|us|in|ng|au|ca|sg|nl|de|to|gd|be|tk|ml|cn|ru|eu|lc|im|id|page|dev|ai|gov|edu)\b(?:/\S*)?', re.I)
PHONE = re.compile(r'<\s*phone[_ ]number\s*>|(?<![\w])\+?\(?\d[\d ().\-]{7,16}\d(?!\w)', re.I)
NUMBER = re.compile(r'<\s*(?:number|us_bank_number|us_driver_license|uk_nhs|ip_address|credit_card|us_ssn|us_passport|iban_code)\s*>'
                    r'|\w*\d[\w.,:/-]*|[x*]{3,}\w*', re.I)
MASK = re.compile(r'<[^<>]{1,30}>|\[[^\[\]]{0,30}\]|\{[^{}]{0,30}\}')
FOLD = str.maketrans({'\u2019': "'", '\u2018': "'", '`': "'", '\u201c': '"', '\u201d': '"', '\xa0': ' ', '\u2013': '-', '\u2014': '-'})


def norm(t):
    """One form for every collection: what a mask hid and what stood in clear text look the same."""
    t = t.translate(FOLD)
    t = LINK.sub(' qlink ', t)
    t = PHONE.sub(' qphone ', t)
    t = MASK.sub(lambda m: ' qnum ' if NUMBER.fullmatch(m.group()) else ' ', t)
    t = NUMBER.sub(' qnum ', t).lower().replace("'", '')
    t = re.sub(r'[^a-z\u00c0-\u024f$\u00a3\u20ac\u20b9]+', ' ', t)
    return re.sub(r'\b(q\w+)(?: \1\b)+', r'\1', t).strip()


def groups(texts):
    """Near-copies: half of the word triples of the shorter text stand in the other. Returns a group number per text."""
    up = list(range(len(texts)))

    def find(x):
        while up[x] != x:
            up[x] = up[up[x]]
            x = up[x]
        return x
    bare = [re.sub(r'\bq(?:link|phone|num)\b', ' ', t).split() for t in texts]
    first, sets = {}, {}
    for i, w in enumerate(bare):
        k = ' '.join(w)
        if k in first:
            up[i] = first[k]
            continue
        first[k] = i
        if len(w) >= 5:
            sets[i] = {' '.join(w[j:j + 3]) for j in range(len(w) - 2)}
    seen = collections.defaultdict(list)
    for i, s in sets.items():
        hit = collections.Counter(j for g in s for j in seen[g])
        for j, n in hit.items():
            if n * 2 >= min(len(s), len(sets[j])):
                a, b = find(i), find(j)
                if a != b:
                    up[max(a, b)] = min(a, b)
        for g in s:
            seen[g].append(i)
    return [find(i) for i in range(len(texts))]


def check():
    assert norm('Your <NUMBER> code: https://a.com/x?y=1 call 202-555-0143') == 'your qnum code qlink call qphone'
    assert norm('Dear <NAMED_ENTITY>, pay \u00a350 at <URL>') == norm('Dear , pay \u00a399.10 at www.b.co.uk/a')
    a = 'your parcel is held pay the fee now at qlink'
    assert groups([a, a + ' today', 'hi there how are you doing mate', 'ok lol', 'ok lol qnum']) == [0, 0, 2, 3, 3]


def main(data, out):
    csv.field_size_limit(10 ** 9)
    rows = []
    for half in ('learn', 'locked', 'fresh'):
        if not os.path.exists(os.path.join(data, half + '.jsonl')):
            continue
        with open(os.path.join(data, half + '.jsonl'), encoding='utf8') as f:
            rows += [dict(json.loads(line), half=half) for line in f if line.strip()]
    with open(os.path.join(data, 'raw', 'scamshield-train.csv'), encoding='utf8') as f:
        rows += [{'group': 'written-scam', 'label': 'scam', 'text': r['text'], 'kind': r['family'], 'half': 'train'}
                 for r in csv.DictReader(f) if r['channel'] == 'sms' and r['label'] == 'scam' and r['origin'] == 'written']
    for r in rows:
        r['norm'] = norm(r['text'])
        r['id'] = hashlib.sha256(r['text'].encode()).hexdigest()[:16]
        r.pop('from', None)
    rows = [r for r in rows if r['norm']]
    for r, g in zip(rows, groups([r['norm'] for r in rows])):
        r['near'] = g
    openg = {r['near'] for r in rows if r['half'] in ('learn', 'train')}
    best = {}
    for r in rows:
        r['part'] = 'train' if r['half'] == 'train' else 'open' if r['half'] == 'learn' else 'near-open' if r['near'] in openg else 'held'
        k = (r['near'], r['part'], r['label'])
        if k not in best or r['id'] < best[k]['id']:
            best[k] = r
    for r in rows:
        r['one'] = best[(r['near'], r['part'], r['label'])] is r
    with open(os.path.join(out, 'rows.jsonl'), 'w', encoding='utf8') as f:
        f.writelines(json.dumps(r) + '\n' for r in rows)
    n = collections.Counter((r['part'], r['group'], r['one']) for r in rows)
    for p, g in sorted({k[:2] for k in n}):
        print(f'{p:10}{g:18}{n[p, g, True] + n[p, g, False]:6} texts {n[p, g, True]:6} groups')
    both = collections.defaultdict(set)
    for r in rows:
        both[r['near']].add(r['label'])
    print('groups with both labels', sum(len(v) > 1 for v in both.values()))


if __name__ == '__main__':
    check()
    main(*sys.argv[1:3])
