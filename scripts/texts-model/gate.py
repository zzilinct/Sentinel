"""The gate on the open half: every honest collection is judged by a model that never saw it. Counts only, never a text.
python -I gate.py <folder with rows.jsonl and rules-open.json> [variant ...]"""
import collections
import json
import os
import sys
import time

import numpy as np
from scipy.sparse import hstack
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score

FAMILY = {'imc-honest': 'reported', 'real-reported': 'reported', 'audr': 'audr', 'exais': 'exais', 'old-personal': 'old-personal',
          'real-old': 'old-personal', 'written-honest': 'written', 'nigeria-bank': 'written', 'india-lookalike': 'written'}


class Model:
    """Words, word pairs and (if asked) pieces of words into logistic regression. even = every collection weighs the same in its class."""

    def __init__(self, chars=True, even=True, c=4.0):
        self.v = [TfidfVectorizer(ngram_range=(1, 2), min_df=3, sublinear_tf=True, token_pattern=r'\S+')]
        if chars:
            self.v.append(TfidfVectorizer(analyzer='char_wb', ngram_range=(3, 5), min_df=5, sublinear_tf=True, max_features=60000))
        self.even, self.lr = even, LogisticRegression(C=c, solver='liblinear')

    def fit(self, rows):
        t = [r['norm'] for r in rows]
        y = np.array([r['label'] == 'scam' for r in rows])
        g = [r['group'] for r in rows]
        n = collections.Counter(g)
        # The square root keeps a collection of 70 texts from weighing as much as one of 3,000.
        w = np.array([n[k] ** -0.5 if self.even else 1.0 for k in g])
        for k in (True, False):
            w[y == k] *= len(y) / 2 / w[y == k].sum()
        self.lr.fit(hstack([v.fit_transform(t) for v in self.v]).tocsr(), y, sample_weight=w)
        return self

    def score(self, rows):
        return self.lr.decision_function(hstack([v.transform([r['norm'] for r in rows]) for v in self.v]).tocsr())


def crossed(make, rows, k=5):
    """Scores of every row by a model that saw none of its near-copies."""
    fold = np.array([(r['near'] * 2654435761 % 2 ** 32) % k for r in rows])
    s = np.zeros(len(rows))
    for f in range(k):
        m = make().fit([r for r, x in zip(rows, fold) if x != f])
        i = np.flatnonzero(fold == f)
        s[i] = m.score([rows[j] for j in i])
    return s


def limit(rows, s):
    """The threshold rule: at most 1 in 600 of the real and of the written honest texts in training, half of what is allowed."""
    t = []
    for written in (True, False):
        h = np.sort([x for r, x in zip(rows, s) if r['label'] == 'honest' and (FAMILY[r['group']] == 'written') == written])[::-1]
        if len(h):
            t.append(h[len(h) // 600])
    return max(t)


def main(d, names):
    with open(os.path.join(d, 'rows.jsonl'), encoding='utf8') as f:
        rows = [r for r in map(json.loads, f) if r['one'] and r['part'] in ('open', 'train')]
    with open(os.path.join(d, 'rules-open.json')) as f:
        rules = json.load(f)
    variants = {'words': lambda: Model(chars=False), 'words+pieces': lambda: Model(), 'words+pieces flat': lambda: Model(even=False)}
    for name in names or variants:
        make, t0 = variants[name], time.time()
        print('\n==', name)
        tot = collections.Counter()
        for fam in ('old-personal', 'exais', 'audr', 'reported', 'written'):
            seen = [r for r in rows if r['label'] == 'scam' or FAMILY[r['group']] != fam]
            out = [r for r in rows if r['label'] == 'honest' and FAMILY[r['group']] == fam]
            s = crossed(make, seen)
            t = limit(seen, s)
            o = make().fit(seen).score(out)
            new = [r for r, x in zip(out, o) if x > t and not rules[r['id']]]
            link = [r for r in out if 'qlink' in r['norm']]
            nl = sum('qlink' in r['norm'] for r in new)
            kind = 'written' if fam == 'written' else 'real'
            tot[kind, 'n'] += len(out); tot[kind, 'new'] += len(new); tot[kind, 'ln'] += len(link); tot[kind, 'lnew'] += nl
            imc = [(r, x) for r, x in zip(seen, s) if r['group'] == 'imc-scam']
            alone = sum(x > t for _, x in imc) / len(imc)
            both = sum(x > t or rules[r['id']] > 0 for r, x in imc) / len(imc)
            base = sum(rules[r['id']] > 0 for r, _ in imc) / len(imc)
            auc = roc_auc_score([1] * len(imc) + [0] * len(out), [x for _, x in imc] + list(o))
            # What a threshold set on the left-out texts themselves would give: cheating, shows whether the threshold or the model is at fault.
            cheat = np.sort(o)[::-1][len(o) // 300]
            print(f'without {fam:13} newly marked {len(new):4} of {len(out):5}, with link {nl:3} of {len(link):4} | scams: rules {base:.1%} '
                  f'alone {alone:.1%} both {both:.1%} | rank {auc:.3f} | cheating threshold alone {sum(x > cheat for _, x in imc) / len(imc):.1%}')
        for k in ('real', 'written'):
            print(f'  {k}: newly marked {tot[k, "new"]} of {tot[k, "n"]}, with link {tot[k, "lnew"]} of {tot[k, "ln"]}')
        for g in ('imc-scam', 'ncsu-scam'):
            seen = [r for r in rows if r['group'] != g]
            t = limit(seen, crossed(make, seen))
            out = [r for r in rows if r['group'] == g]
            o = make().fit(seen).score(out)
            print(f'  scams without {g}: rules {np.mean([rules[r["id"]] > 0 for r in out]):.1%} alone {np.mean(o > t):.1%} '
                  f'both {np.mean([x > t or rules[r["id"]] > 0 for r, x in zip(out, o)]):.1%} of {len(out)}')
        print(f'  {time.time() - t0:.0f} s')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2:])
