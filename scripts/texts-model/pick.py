"""Chooses texts of the open half for the language model and prints one SHA-256 over the choice, so both ends can compare.
python -I pick.py <folder with rows.jsonl>"""
import hashlib
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # -I leaves it out
from prep import LINK, MASK, PHONE

HOW_MANY = {'imc-scam': 500, 'ncsu-scam': 150, 'imc-honest': 999, 'audr': 999, 'exais': 400, 'old-personal': 300, 'written-honest': 900}


def ask(t):
    """Links and phone numbers hidden in one way, whether the collection masked them or not. Other masks leave a gap."""
    t = PHONE.sub('(phone number)', LINK.sub('(link)', t))
    return re.sub(r'[ \t]+', ' ', MASK.sub(' ', t)).strip()


def main(d):
    with open(os.path.join(d, 'rows.jsonl'), encoding='utf8') as f:
        rows = sorted((r for r in map(json.loads, f) if r['part'] == 'open' and r['one']), key=lambda r: r['id'])
    left, out = dict(HOW_MANY), []
    for r in rows:
        linked = r['label'] == 'honest' and not r['group'].startswith('written') and 'qlink' in r['norm']
        if left[r['group']] > 0 or linked:
            left[r['group']] -= 1
            out.append({'id': r['id'], 'group': r['group'], 'ask': ask(r['text'])})
    with open(os.path.join(d, 'pick.jsonl'), 'w', encoding='utf8') as f:
        f.writelines(json.dumps(r) + '\n' for r in out)
    print(len(out), 'texts', hashlib.sha256(''.join(r['id'] + r['ask'] for r in out).encode()).hexdigest())


main(sys.argv[1])
