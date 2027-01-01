"""Picks about 300 honest mails from the pool: python3 -I honest-pick.py <pool.jsonl> <picked.jsonl>. No verdict is asked for.
Kalantari opened one address per site, so who got the address is known. A mail counts as honest when it is signed by the
sender's own site, that site writes most of what the address gets, and at most two sites write there at all.
The test mails of the four programs count when they are from 2019 or later (or carry no date) and are not marked as invented, faked or old.
Every mail goes by its SHA-256, smallest first; near-copies (half the word triples of the shorter one) are dropped."""
import collections, hashlib, json, re, sys
DROP = set(l.split()[0] for l in open(sys.argv[3]) if l.strip() and l[0] != '#') if len(sys.argv) > 3 else set()
pool = [json.loads(l) for l in open(sys.argv[1], encoding='utf-8')]
key = lambda m: hashlib.sha256((m['from'] + '\n' + m['subject'] + '\n' + m['body']).encode('utf-8', 'replace')).hexdigest()
for m in pool: m['key'] = key(m)[:12]
pool.sort(key=lambda m: m['key'])
INVENTED = re.compile(r'spoof|^schema-|negative|schema-markup|^example|not-shopify|legacy|synthetic|20(0\d|1[0-8])')
# Kalantari's kinds, second version. The first went by single words and put news ("Bill Clinton", "learn to code") under money and
# code; seen from the subjects, before any verdict.
KINDS = [('code', r'\b(verification|security|confirmation|access|log-?in|sign-?in) code\b|\bcode is\b|passcode|one-time'),
    ('money', r'\b(receipt|invoice)\b|\byour\b.{0,25}\b(orders?|payments?|refund|purchase|transaction|bill|statement)\b(?!.*(%|\$|free|off))'),
    ('account', r'\b(confirm|verify|validate)\b.*\b(e-?mail|account|subscription|address|registration|submission)\b|\bverif(y|ication)\b|\bactivat(e|ion)\b|\bconfirmation\b|password|\blog-? ?in\b|\bsign-? ?in\b|\byour\b.{0,25}\baccount\b|\baccount (is|has|was|activation)\b|privacy (policy|notice|statement)|terms of (use|service)|action required|security (alert|notice|update)'),
    ('welcome', r'^welcome\b|\bthank(s| you) for (sub|sign|regis|join)|\bregistration\b'),
    ('offer', r'\b(win|won|winner|prizes?|gifts?|rewards?|free|last chance|expir\w*|urgent|final|hurry|claim|bonus|cash|save|sale|offer|deals?)\b|%|\$|£')]
for m in pool:
    if m['source'] == 'kalantari': m['kind'] = next((k for k, r in KINDS if re.search(r, m['subject'], re.I)), 'newsletter')
def good(m):
    if not m['body'].strip() or not m['subject'] or m['key'] in DROP or not re.search(r'@[\w-]+\.\w', m['from']): return False
    if m['source'] == 'kalantari': return m['signed'] and m['mainSender'] and m['addressSenders'] <= 2
    if 'example' in m['site']: return False  # the sender was replaced by an invented one
    return not INVENTED.search(m['file']) and (m['year'] == 0 or m['year'] >= 2019)
ok = [m for m in pool if good(m)]
triples = lambda m: (lambda w: {tuple(w[i:i + 3]) for i in range(len(w) - 2)})(re.findall(r'[^\W\d_]+', m['body'].lower()))
picked, seen, sites = [], [], collections.Counter()
def take(l, n, cap):
    got = 0
    for m in l:
        if got >= n: break
        if sites[m['site']] >= cap: continue
        t = triples(m)
        if any(min(len(t), len(s)) and 2 * len(t & s) >= min(len(t), len(s)) for s in seen): continue
        seen.append(t); sites[m['site']] += 1; picked.append(m); got += 1
TOTAL = 300
take([m for m in ok if m['source'] != 'kalantari'], 150, 4)
# Kinds that look most like scams first; one mail for each site.
for kind, n in (('code', 25), ('money', 25), ('account', 90), ('welcome', 15), ('offer', 25), ('newsletter', 999)):
    take([m for m in ok if m['source'] == 'kalantari' and m['kind'] == kind], min(n, TOTAL - len(picked)), 1)
with open(sys.argv[2], 'w', encoding='utf-8') as f:
    for m in picked: f.write(json.dumps(m) + '\n')
# The one check after the rules changed: <seen keys> <fresh.jsonl>. Every honest mail left over by the same rules, smallest hash
# first, none shown before, no near-copy of the 300 or of each other, at most three from one site. Counts only, no subjects.
if len(sys.argv) > 5:
    shown = set(l.strip() for l in open(sys.argv[4])) | set(m['key'] for m in picked)
    first, old = len(picked), set(sites)
    sites.clear()
    take([m for m in ok if m['key'] not in shown], 10 ** 6, 3)
    fresh = picked[first:]
    del picked[first:]
    with open(sys.argv[5], 'w', encoding='utf-8') as f:
        for m in fresh: f.write(json.dumps({**m, 'newSite': m['site'] not in old}) + '\n')
    print(f'FRESH {len(fresh)} from {len(sites)} sites; {sum(m["site"] not in old for m in fresh)} from sites not among the 300')
    for k in ('kind', 'source', 'year'): print('FRESH', k, sorted(collections.Counter(str(m[k]) for m in fresh).items()))
    sys.exit()
print(f'good {len(ok)} of {len(pool)}; picked {len(picked)} from {len(sites)} sites')
for k in ('kind', 'source', 'year'): print(k, sorted(collections.Counter(str(m[k]) for m in picked).items()))
print('kind and source', sorted(collections.Counter(m['kind'] + ' ' + m['source'] for m in picked).items()))
# Who wrote and under what subject, to check by eye that the mail is honest, before any verdict.
for m in picked: print('PICK', m['key'], m['source'][:4], m['kind'], m['year'], m['site'].replace('.', '[.]'), '|', re.sub(r'\S+@\S+', '(address)', m['subject'])[:70])
