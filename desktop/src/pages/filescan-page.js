    const q = new URLSearchParams(location.search);
    const badge = q.get('badge') || 'none';
    // Light or dark as the app's look draws it (card.js), so the colours below match the card.
    const light = SentinelLook.scheme(SentinelLook.fromQuery(location.search).mode) === 'light';
    if (badge in SentinelLook.STATUS.dark) SentinelCard.status(document.documentElement, badge);
    else document.documentElement.style.setProperty('--c', badge === 'part' ? (light ? '#7a5818' : '#c9a227') : (light ? '#6b6558' : '#8d8a82'));
    // A file found harmful is a warning: said as one to a screen reader.
    if (badge === 'red' || badge === 'orange') document.body.setAttribute('role', 'alertdialog');
    document.getElementById('label').textContent = q.get('label') || 'Not checked';
    const size = Number(q.get('size')) || 0;
    // An empty or tiny file is not "1 KB".
    const kb = size < 1024 ? `${size} byte${size === 1 ? '' : 's'}` : size < 1024 * 1024 ? `${Math.round(size / 1024)} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`;
    document.getElementById('name').textContent = `${q.get('name') || ''} · ${kb}`;
    const why = q.get('why');
    const lead = document.getElementById('lead');
    const where = document.getElementById('where');
    if (q.get('asked') === '1') where.textContent = 'The file stayed on this computer. Only its fingerprint was compared with the list of known harmful files.';
    else if (why && badge !== 'green') where.textContent = 'Nothing about the file left this computer.';
    if (badge === 'green') {
      lead.textContent = ['Sentinel found nothing harmful in this file.', why].filter(Boolean).join(' ');
    } else if (why && badge === 'part') {
      // What was found comes first; then what was not read, and what that means for opening it.
      const b = document.createElement('b');
      b.textContent = 'Nothing harmful in the parts Sentinel read.';
      lead.append(b, ` ${why} Open it only if you know where it came from.`);
    } else if (why) {
      lead.textContent = why;
    } else {
      lead.innerHTML = badge === 'red'
        ? '<b>Do not open this file.</b> Move it to the Recycle Bin, unless you are sure where it came from.'
        : '<b>Be careful with this file.</b> Only open it if you know who made it and why you have it.';
    }
    const ul = document.getElementById('found');
    for (const f of (q.get('found') || '').split('\n').filter(Boolean).slice(0, 4)) {
      const li = document.createElement('li');
      li.textContent = f;
      if (ul.children.length) li.dataset.trim = '';
      ul.appendChild(li);
    }
    // A harmful file goes from here, without looking for it in its folder (main.js trashChecked). The keyboard starts on
    // Done: this card comes to the front by itself, and a key pressed by accident must not move a file.
    const trash = document.getElementById('trash');
    const close = document.getElementById('close');
    if (badge === 'red' || badge === 'orange') {
      trash.hidden = false;
      if (badge === 'red') { trash.className = 'primary'; close.className = ''; }
      trash.onclick = async () => {
        trash.disabled = true;
        const r = await window.sentinelDesktop.menuResultAction('trash').catch(() => null);
        ul.hidden = true;
        trash.hidden = true;
        close.className = 'primary';
        lead.setAttribute('role', 'status');
        lead.textContent = r && r.ok ? 'It is in the Recycle Bin. Do not open it from there.'
          : r && r.changed ? 'This file has changed or gone since Sentinel checked it, so it was left alone. Do not open it.'
            : 'Windows could not move it. Do not open it.';
        close.focus();
        if (window.sentinelDesktop.cardFit) window.sentinelDesktop.cardFit();
      };
    }
    document.getElementById('close').onclick = () => window.sentinelDesktop.menuResultAction('close');
    document.getElementById('close').focus();
  