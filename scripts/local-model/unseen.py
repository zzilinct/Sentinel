"""New mail nobody here has looked at, sealed before any rule: python3 -I unseen.py <folder> <out.jsonl>. Counts and hashes only, never a mail.
unwanted  untroubled.org's spam trap, November and December 2026 ("Permission is hereby granted to use this archive without restriction");
          gfreedman/gmail-spam-detector tests (MIT): what one person's Gmail let through or caught. Spam and scam not told apart.
honest    the same project's ham_examples (MIT); S. Kalantari, mail of Belgian sites to accounts opened for a study (CC BY 4.0, doi
          10.5281/zenodo.10245873), never used before, nearly all Dutch or French; colimail's test messages (Apache-2.0), all invented, kept apart.
Spanish   SpaPhish (CC BY 4.0, doi 10.17632/hz2d6gz7pc.5): only its columns and counts are read here, to see what it can measure."""
import collections, csv, hashlib, json, os, re, subprocess, sys, urllib.request
root, target = sys.argv[1:3]
here = os.path.dirname(os.path.abspath(__file__)); code = open(os.path.join(here, 'honest-pool.py'), encoding='utf-8').read(); more = open(os.path.join(here, 'evidence-read.py'), encoding='utf-8').read()
argv, sys.argv = sys.argv, ['', root, target]; exec(code[:code.index('out, n = open(')]); exec(more[more.index('def extra('):more.index('what = sys.argv')]); sys.argv = argv
PINNED = {'gmail': ('gfreedman/gmail-spam-detector', '2e28f5cc07210e9e4437e5e81ad81e46e8e93957'), 'colimail': ('daodreamer/colimail', 'b16b0cbfe27154a63e430e5ff8deedcf0bbbcad6')}
def run(*a): subprocess.run(a, check=True, stdout=subprocess.DEVNULL)
def get(url, to): run('curl', '-sSfL', '--retry', '4', '--retry-delay', '20', '-A', 'Mozilla/5.0 (detection test)', '-o', to, url)
os.makedirs(root, exist_ok=True)
def walk(d):
    for a, _, fs in os.walk(d):
        for f in sorted(fs): yield os.path.join(a, f)
sets = collections.defaultdict(list)
for month in ('11', '12'):
    z = os.path.join(root, f'{month}.7z'); get(f'https://untroubled.org/spam/2026-{month}.7z', z); print('UNSEEN untroubled 2026-' + month, 'sha256', hashlib.sha256(open(z, 'rb').read()).hexdigest())
    run('7z', 'x', '-y', f'-o{root}/trap{month}', z); sets['trap'] += list(walk(f'{root}/trap{month}'))
for name, (repo, sha) in PINNED.items():
    d = os.path.join(root, name); os.makedirs(d); get(f'https://codeload.github.com/{repo}/tar.gz/{sha}', d + '.tgz'); run('tar', 'xzf', d + '.tgz', '-C', d, '--strip-components=1', '--wildcards', '*.eml')
    for p in walk(d):
        if name == 'colimail' and '/sorting/' in p: sets['invented honest'].append(p)
        if name == 'gmail' and '/tests/' in p: sets['gmail honest' if 'ham_' in p else 'gmail unwanted'].append(p)
b = os.path.join(root, 'be.tgz'); get('https://zenodo.org/api/records/10245873/files/protonmail_BE_newsletters.tgz/content', b); assert hashlib.md5(open(b, 'rb').read()).hexdigest() == '101ac5880e4ca87e5dfa4cb933d2b77b'
os.makedirs(root + '/be'); run('tar', 'xzf', b, '-C', root + '/be'); sets['belgian honest'] = [p for p in walk(root + '/be') if p.endswith('.eml')]
triples = lambda t: (lambda w: {tuple(w[i:i + 3]) for i in range(len(w) - 2)})(re.findall(r'[^\W\d_]+', t.lower()))
LIMIT = {'trap': (300, 3), 'gmail unwanted': (200, 9), 'gmail honest': (200, 9), 'belgian honest': (300, 3), 'invented honest': (400, 400)}
out = []
for name, files in sets.items():
    drop, rows, seen, sites = collections.Counter(), [], [], collections.Counter()
    for p in files:
        raw = open(p, 'rb').read()
        try: m, r = read(raw)
        except Exception: drop['unreadable'] += 1; continue
        a = parseaddr(r['from'])[1].lower()
        if '@' not in a: drop['no sender'] += 1; continue
        if name not in ('invented honest', 'belgian honest') and not english(r['subject'] + ' ' + r['body']): drop['not English'] += 1; continue
        rich = '\n'.join((q.get_payload(decode=True) or b'').decode('utf-8', 'replace') for q in m.walk() if q.get_content_type() == 'text/html' and not q.get_filename())
        rows.append({'set': name, 'file': hashlib.sha256(raw).hexdigest()[:16], 'site': site(a.split('@')[-1]), **r, 'english': english(r['subject'] + ' ' + r['body']), 'x': extra(m, rich, '')})
    rows.sort(key=lambda r: r['file']); most, each = LIMIT[name]; kept = []
    for r in rows:
        if len(kept) >= most: drop['enough'] += 1; continue
        if sites[r['site']] >= each: drop['enough from one site'] += 1; continue
        t = triples(r['body'])
        if name != 'invented honest' and any(min(len(t), len(s)) and 2 * len(t & s) >= min(len(t), len(s)) for s in seen): drop['near-copy'] += 1; continue
        seen.append(t); sites[r['site']] += 1; kept.append(r)
    out += kept
    c = lambda f: dict(sorted(collections.Counter(str(f(r)) for r in kept).items()))
    print(f'UNSEEN {name}: files {len(files)}, kept {len(kept)} from {len(sites)} sites; left out {dict(drop)}; years {c(lambda r: r["year"])}; with links {sum(bool(r["links"]) for r in kept)}, proof headers {sum("Authentication-Results" in r["x"]["proof"] for r in kept)}, reply-to {sum(bool(r["x"]["replyTo"]) for r in kept)}, files {sum(bool(r["attachments"]) for r in kept)}, English {sum(r["english"] for r in kept)}')
with open(target, 'w', encoding='utf-8') as f:
    for r in out: f.write(json.dumps(r, sort_keys=True) + '\n')
print('UNSEEN sealed', len(out), 'sha256', hashlib.sha256(open(target, 'rb').read()).hexdigest())
try:
    j = json.load(urllib.request.urlopen(urllib.request.Request('https://data.mendeley.com/public-api/datasets/hz2d6gz7pc/files?folder_id=root&version=5', headers={'User-Agent': 'Mozilla/5.0 (detection test)'}), timeout=60))
    f = next(x for x in j if x['filename'].endswith('.csv')); get(f['content_details']['download_url'], root + '/spa.csv'); csv.field_size_limit(10**8)
    l = list(csv.DictReader(open(root + '/spa.csv', encoding='utf-8-sig', errors='replace'))); print('UNSEEN SpaPhish', len(l), 'columns', ' | '.join(l[0].keys()))
except Exception as e: print('UNSEEN SpaPhish not read', type(e).__name__, str(e)[:120])
