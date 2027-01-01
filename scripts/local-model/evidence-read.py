"""What a raw mail carries besides its words: python3 -I evidence-read.py phish <folder> | raw <folder of .eml> <wanted.jsonl...> <out.jsonl>
phish  runs realmail-fetch.py as it is, with the facts below added to each mail as "x".
raw    the same facts for the honest mails of the pool, found again by the hash that names them. Prints counts only."""
import hashlib, json, os, re, sys
here = os.path.dirname(os.path.abspath(__file__))
def extra(m, h, t):
    every = lambda k: [re.sub(r'\s+', ' ', str(v)).strip() for v in m.get_all(k, [])]
    lines = [f'{n}: {v}' for n, k in (('Authentication-Results', 'authentication-results'), ('Received-SPF', 'received-spf'), ('DKIM-Signature', 'dkim-signature'), ('Return-Path', 'return-path')) for v in every(k)]
    pics = [len(p.get_payload(decode=True) or b'') for p in m.walk() if p.get_content_maintype() == 'image']
    files = [{'type': p.get_content_type(), 'size': len(p.get_payload(decode=True) or b'') if not p.is_multipart() else 0} for p in m.walk() if p.get_content_disposition() == 'attachment']
    return {'proof': '\n'.join(lines)[:8000], 'arc': ' | '.join(every('arc-authentication-results'))[:3000], 'returnPath': ' '.join(every('return-path'))[:300], 'replyTo': ' '.join(every('reply-to'))[:400],
        'messageId': ' '.join(every('message-id'))[:300], 'date': ' '.join(every('date'))[:80], 'to': ' '.join(every('to'))[:600], 'toCount': len(re.findall('@', ' '.join(every('to') + every('cc')))), 'list': bool(m.get('list-unsubscribe')),
        'mailer': ' '.join(every('x-mailer') + every('user-agent'))[:120], 'pictures': sorted(pics, reverse=True)[:10], 'remotePictures': len(re.findall(r'(?i)<img\b[^>]*src\s*=\s*["\']?https?:', h)), 'files': files[:20],
        'form': bool(re.search(r'(?i)<form\b|<input\b', h)), 'hidden': bool(re.search(r'(?i)display\s*:\s*none|font-size\s*:\s*[01](px|pt)?\s*[;"\']|visibility\s*:\s*hidden', h)), 'zero': len(re.findall('[\u200b-\u200f\u2060\ufeff\u00ad]', h + t)),
        'html': bool(h), 'otherLinks': len(re.findall(r'(?i)href\s*=\s*["\']?(?:mailto|tel|javascript|data|file|cid):?', h)), 'hrefs': len(re.findall(r'(?i)<a\b[^>]*href', h)), 'emptied': len(re.findall(r'(?i)href\s*=\s*(""|\'\'|"#"|"[^"h#m][^"]{0,80}")', h))}
what = sys.argv[1]
if what == 'phish':
    code = open(os.path.join(here, '../realmail-fetch.py'), encoding='utf-8').read(); a = "'headers': sorted("
    assert code.count(a) == 1
    sys.argv = ['', sys.argv[2]]; exec(code.replace(a, "'x': extra(m, h, t), " + a))
else:
    import email
    root, wanted, target = sys.argv[2], sys.argv[3:-1], sys.argv[-1]
    want = {json.loads(l)['file'] for f in wanted for l in open(f, encoding='utf-8')}; got = {}
    for d, _, fs in os.walk(root):
        for f in fs:
            if not f.endswith(('.eml', '.txt')): continue
            b = open(os.path.join(d, f), 'rb').read(); k = hashlib.sha256(b).hexdigest()[:16]; k = k if k in want else f
            if k not in want or k in got: continue
            m = email.message_from_bytes(b); parts = {'html': [], 'plain': []}
            for p in m.walk():
                if p.get_content_maintype() == 'text' and not p.get_filename() and p.get_content_subtype() in parts: parts[p.get_content_subtype()].append((p.get_payload(decode=True) or b'').decode('utf-8', 'replace'))
            got[k] = extra(m, '\n'.join(parts['html']), '\n'.join(parts['plain']))
    with open(target, 'w', encoding='utf-8') as o:
        for k, v in got.items(): o.write(json.dumps({'file': k, **v}) + '\n')
    print(f'RAW wanted {len(want)}, found again {len(got)}')
