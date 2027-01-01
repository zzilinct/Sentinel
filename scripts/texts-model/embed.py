"""Sentence vectors of the open half from a small encoder, GitHub's machines only. Logs times, never a text.
python embed.py <folder with rows.jsonl>"""
import json
import os
import sys
import time

import numpy as np
from sentence_transformers import SentenceTransformer

MODEL, REVISION = 'sentence-transformers/all-MiniLM-L6-v2', '1110a243fdf4706b3f48f1d95db1a4f5529b4d41'
WORDS = {'qlink': '(link)', 'qphone': '(phone number)', 'qnum': '(number)'}

with open(os.path.join(sys.argv[1], 'rows.jsonl'), encoding='utf8') as f:
    rows = [r for r in map(json.loads, f) if r['one'] and r['part'] in ('open', 'train')]
texts = [' '.join(WORDS.get(w, w) for w in r['norm'].split()) for r in rows]
m = SentenceTransformer(MODEL, revision=REVISION, device='cpu', model_kwargs={'use_safetensors': True})
t = time.time()
v = m.encode(texts, batch_size=64, normalize_embeddings=True).astype('float16')
print(len(texts), 'texts', round((time.time() - t) / len(texts) * 1000, 2), 'ms each in batches')
t = time.time()
for x in texts[:200]:
    m.encode([x])
print(round((time.time() - t) / 200 * 1000, 1), 'ms one by one')
np.savez_compressed('out.npz', ids=np.array([r['id'] for r in rows]), v=v)
