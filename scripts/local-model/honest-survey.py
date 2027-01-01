"""What two open collections hold, counts only: python3 -I honest-survey.py <folder of unpacked sources>. No verdict is asked for."""
import collections, email, os, re, sys
from email.utils import parseaddr, parsedate_to_datetime
root = sys.argv[1]
def is_mail(b): return bool(re.search(rb'(?im)^from:', b[:20000]) and re.search(rb'(?im)^subject:', b[:20000]))
for src in sorted(os.listdir(root)):
    ext, depth, years, doms, mails, auth, langs, size = collections.Counter(), collections.Counter(), collections.Counter(), collections.Counter(), 0, 0, collections.Counter(), 0
    for d, _, fs in os.walk(os.path.join(root, src)):
        for f in fs:
            p = os.path.join(d, f); ext[os.path.splitext(f)[1][:8]] += 1; depth['/'.join(os.path.relpath(d, os.path.join(root, src)).split(os.sep)[:3])[:70]] += 1
            try: b = open(p, 'rb').read(3000000)
            except OSError: continue
            if not is_mail(b): continue
            m = email.message_from_bytes(b); mails += 1
            try: years[parsedate_to_datetime(str(m['date'])).year] += 1
            except Exception: years['none'] += 1
            doms[parseaddr(str(m['from']))[1].split('@')[-1].lower()] += 1
            auth += bool(m['dkim-signature'] or m['received'] or m['authentication-results'])
    print(f'== {src}: {sum(ext.values())} files, {mails} mails, {len(doms)} sender domains, {auth} with delivery headers')
    print('  endings', ext.most_common(8)); print('  folders', len(depth), depth.most_common(8)); print('  years', sorted(years.items(), key=lambda x: str(x[0]))); print('  largest senders', doms.most_common(12))
