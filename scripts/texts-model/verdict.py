"""The same gate for the two candidates that ran on GitHub's machines. Counts only, at home only.
python -I verdict.py <folder with rows.jsonl, rules-open.json> ask out0.json out1.json ... | embed out.npz"""
import collections
import json
import os
import sys

import numpy as np
from sklearn.linear_model import LogisticRegression

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from gate import FAMILY, crossed, limit


class Vectors:
    def fit(self, rows):
        n = collections.Counter(r['group'] for r in rows)
        y = np.array([r['label'] == 'scam' for r in rows])
        w = np.array([n[r['group']] ** -0.5 for r in rows])
        for k in (True, False):
            w[y == k] *= len(y) / 2 / w[y == k].sum()
        self.lr = LogisticRegression(C=10, max_iter=2000).fit(np.stack([r['v'] for r in rows]), y, sample_weight=w)
        return self

    def score(self, rows):
        return self.lr.decision_function(np.stack([r['v'] for r in rows]))


def line(name, rows, s, t, rules):
    new = [r for r, x in zip(rows, s) if x > t and not rules[r['id']]]
    link = sum('qlink' in r['norm'] for r in rows)
    print(f'  {name:16} newly marked {len(new):4} of {len(rows):5}, with link {sum("qlink" in r["norm"] for r in new):3} of {link:4}')
    return len(new), len(rows), sum('qlink' in r['norm'] for r in new), link


def main(d, what, files):
    with open(os.path.join(d, 'rows.jsonl'), encoding='utf8') as f:
        rows = [r for r in map(json.loads, f) if r['one'] and r['part'] in ('open', 'train')]
    with open(os.path.join(d, 'rules-open.json')) as f:
        rules = json.load(f)
    inject = []
    if what == 'ask':
        p, ms = {}, []
        for name in files:
            with open(name) as f:
                j = json.load(f)
            p.update({r['id']: np.log(max(r['p'], 1e-12) / max(1 - r['p'], 1e-12)) for r in j['out']})
            inject += j['inject']
            ms += [r['ms'] for r in j['out']]
            print('neither word', sum(r['sure'] < 0.5 for r in j['out']))
        print('ms median', np.median(ms), '90th', np.quantile(ms, 0.9))
        rows = [r for r in rows if r['id'] in p and r['part'] == 'open']
        scores = {r['id']: p[r['id']] for r in rows}
    else:
        z = np.load(files[0])
        v = dict(zip(z['ids'], z['v'].astype('float32')))
        for r in rows:
            r['v'] = v[r['id']]
    tot = collections.Counter()
    for fam in ('old-personal', 'exais', 'audr', 'reported', 'written'):
        out = [r for r in rows if r['label'] == 'honest' and FAMILY[r['group']] == fam]
        seen = [r for r in rows if r['label'] == 'scam' or FAMILY[r['group']] != fam]
        if what == 'ask':
            s, o = np.array([scores[r['id']] for r in seen]), np.array([scores[r['id']] for r in out])
        else:
            s, o = crossed(Vectors, seen), Vectors().fit(seen).score(out)
        t = limit(seen, s)
        for k, n in zip(('new', 'n', 'lnew', 'ln'), line('without ' + fam[:8], out, o, t, rules)):
            tot['written' if fam == 'written' else 'real', k] += n
        for g in ('imc-scam', 'ncsu-scam'):
            q = [(x > t, rules[r['id']] > 0) for r, x in zip(seen, s) if r['group'] == g]
            print(f'      {g}: rules {np.mean([b for _, b in q]):.1%} alone {np.mean([a for a, _ in q]):.1%} both {np.mean([a or b for a, b in q]):.1%} of {len(q)}  (threshold {t:.2f})')
        cheat = np.sort(o)[::-1][len(o) // 300]
        print(f'      cheating threshold {cheat:.2f}, IMC alone {np.mean([x > cheat for r, x in zip(seen, s) if r["group"] == "imc-scam"]):.1%}')
    for k in ('real', 'written'):
        print(k, {x: tot[k, x] for x in ('new', 'n', 'lnew', 'ln')})
    if what == 'ask':
        s = np.array([scores[r['id']] for r in rows])
        t = limit(rows, s)
        kinds = collections.defaultdict(list)
        for r, x in zip(rows, s):
            if r['group'] == 'imc-scam':
                kinds[r['kind']].append((x > t, rules[r['id']] > 0))
        print(f'threshold over all honest texts {t:.2f}; missed by rules and model, by kind:')
        for k, q in sorted(kinds.items()):
            print(f'  {k:14} {sum(not (a or b) for a, b in q):4} of {len(q)}')
        hit = [i for i in inject if scores[i['id']] > t]
        lost = np.array([[np.log(max(x, 1e-12) / max(1 - x, 1e-12)) <= t for x in i['ps']] for i in hit])
        if len(hit):
            print('sentences: caught before', len(hit), 'lost by sentence', lost.sum(0).tolist(), 'lost to at least one', int(lost.any(1).sum()))


main(sys.argv[1], sys.argv[2], sys.argv[3:])
