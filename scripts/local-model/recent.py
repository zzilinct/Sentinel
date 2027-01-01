"""Recent mail from three projects under the MIT licence: python3 -I recent.py <folder> honest|scam <out.jsonl>. Counts only, never a mail.
honest  foff-milter's tests/negative (mail its author's mail server received and holds to be wanted, personal data replaced) and the
        newsletters n2rss is tested with. 2023 or later by the Date line, smallest SHA-256 first, at most four from one sender's site,
        no near-copies. Nobody has looked at a verdict, a body or a sender; some file names of foff-milter were seen.
scam    foff-milter's tests/positive and message-corpus (unwanted mail people handed in; spam, scam and phishing not told apart)."""
import collections, hashlib, json, os, re, subprocess, sys
root, what, target = sys.argv[1:4]
# The mail reader of honest-pool.py, which reads just as realmail-fetch.py does; the file itself stays as it is, its hash names the pool.
here = os.path.dirname(os.path.abspath(__file__)); code = open(os.path.join(here, 'honest-pool.py'), encoding='utf-8').read()
argv, sys.argv = sys.argv, ['', root, target]; exec(code[:code.index('out, n = open(')]); sys.argv = argv
PINNED = {'foff': ('mwstowe/foff-milter', '66334461eb0d9e0d8682e878d019ee6b55027006'), 'n2rss': ('nicopico-dev/n2rss', '9c3250d836dca396a231a5ed4c9bc1b2a679b59a'),
    'corpus': ('cw-l/message-corpus', '4fb67d6ab19d22aa493ca9cb2a85d58c61eace56')}
def mails(name, inside):
    at = os.path.join(root, name)
    if not os.path.isdir(at):
        os.makedirs(at); repo, sha = PINNED[name]
        subprocess.run(['curl', '-sSfL', '--retry', '4', '-o', at + '.tgz', f'https://codeload.github.com/{repo}/tar.gz/{sha}'], check=True)
        subprocess.run(['tar', 'xzf', at + '.tgz', '-C', at, '--strip-components=1', '--wildcards', '*.eml'], check=True)
    for d, _, fs in os.walk(at):
        for f in sorted(fs):
            p = os.path.join(d, f)
            if f.endswith('.eml') and inside in p: yield f, open(p, 'rb').read()
real = lambda s: re.sub(r'(?i)hxxp', 'http', re.sub(r'\[([.:@])\]', r'\1', s))  # written harmless by the corpus; read as it was sent
out, drop, seen, sites = [], collections.Counter(), [], collections.Counter()
triples = lambda b: (lambda w: {tuple(w[i:i + 3]) for i in range(len(w) - 2)})(re.findall(r'[^\W\d_]+', b.lower()))
for name, inside in ((('foff', 'tests/negative'), ('n2rss', 'stubs')) if what == 'honest' else (('foff', 'tests/positive'), ('corpus', 'submissions/email'))):
    rows = []
    for f, b in mails(name, inside):
        r = read(b.replace(b'hxxp', b'http') if name == 'corpus' else b)[1]; a = parseaddr(real(r['from']))[1].lower()
        if name == 'corpus': r = {**r, 'from': real(r['from']), 'subject': real(r['subject']), 'body': real(r['body']), 'preview': real(r['preview']), 'links': [{k: real(v) for k, v in l.items()} for l in r['links']]}
        rows.append({'source': name, 'file': hashlib.sha256(b).hexdigest()[:16], 'site': site(a.split('@')[-1]) if '@' in a else '', 'kind': kind_of(r['subject']), **r})
    rows.sort(key=lambda r: r['file'])
    for r in rows:
        if what == 'honest':
            if not r['site'] or 'example' in r['site'] or 'recipient' in r['site']: drop[name + ' no real sender'] += 1; continue
            if r['year'] < 2023: drop[name + ' before 2023 or no date'] += 1; continue
            if not r['subject'] or len(r['body'].strip()) < 20: drop[name + ' no text'] += 1; continue
            if sites[r['site']] >= 4: drop[name + ' five or more from one site'] += 1; continue
            t = triples(r['body'])
            if any(min(len(t), len(s)) and 2 * len(t & s) >= min(len(t), len(s)) for s in seen): drop[name + ' near-copy'] += 1; continue
            seen.append(t); sites[r['site']] += 1
        out.append(r)
with open(target, 'w', encoding='utf-8') as f:
    for r in out: f.write(json.dumps(r) + '\n')
print(f'RECENT {what} {len(out)} mails, {len(set(r["site"] for r in out))} sites; left out {dict(drop)}')
for k in ('source', 'year', 'kind'): print('RECENT', k, sorted(collections.Counter(str(r[k]) for r in out).items()))
print('RECENT with links', sum(bool(r['links']) for r in out), '; English', sum(english(r['subject'] + ' ' + r['body']) for r in out))
