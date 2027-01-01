    const q = new URLSearchParams(location.search);
    const mode = q.get('mode');
    // Names come from Sentinel's own lists; anything that could be markup is dropped all the same (the leads are HTML).
    const plain = (s) => String(s || '').replace(/[<>&"']/g, '').slice(0, 60);
    // A reason, as a sentence without its full stop.
    const plain2 = (s) => String(s || 'warning signs').replace(/'/g, '\u2019').replace(/[<>&"]/g, '').slice(0, 160).replace(/[.\s]+$/, '');
    const tool = q.get('tool') || '';
    const toolName = plain(q.get('toolName')) || 'This program';
    const browser = plain(q.get('browser')) || 'the browser';
    const afterCall = mode === 'remote' && q.get('reason') === 'call';
    const $ = (id) => document.getElementById(id);
    const act = (action, arg) => window.sentinelDesktop.guardAction(action, arg == null ? '' : String(arg));

    // The same next steps the app and the recovery guide give for a tech-support scam (shared/steps.js), and one for money.
    const STEPS = ['no-call', 'no-connect', 'let-in', 'bank-call'].map((id) => window.SentinelSteps.text[id]);
    const UNINSTALL = `Then uninstall ${toolName}: open Settings, then Apps, then Installed apps. Until it is uninstalled, it starts again with Windows.`;

    // `cancel` is the button Escape presses: always the one that changes nothing.
    let cancel = null;
    function show({ title, sub, lead, steps, note, buttons, color }) {
      // A warning in its status colour; 'calm' (what to do now, all done) in the accent.
      document.body.style.setProperty('--c', color === 'calm' ? 'var(--acc-hi)' : SentinelCard.tone(color === 'red' ? 'red' : 'orange'));
      $('title').textContent = title;
      $('sub').textContent = sub || '';
      $('lead').innerHTML = lead;
      const ul = $('steps');
      ul.textContent = '';
      for (const s of steps || []) { const li = document.createElement('li'); li.textContent = s; ul.appendChild(li); }
      $('note').textContent = note || '';
      const row = $('row');
      row.textContent = '';
      cancel = null;
      for (const b of buttons) {
        const el = document.createElement('button');
        el.textContent = b.label;
        if (b.primary) el.className = 'primary';
        if (b.quiet) el.className = 'quiet';
        if (b.cancel) cancel = el;
        el.onclick = async () => {
          for (const x of row.querySelectorAll('button')) x.disabled = true;
          try { await b.run(); } catch { done('<b>Sentinel could not do that.</b> If someone is connected, turn off Wi-Fi or unplug the cable, then close the program yourself in Task Manager (Ctrl+Shift+Esc).'); }
        };
        row.appendChild(el);
      }
      const first = row.querySelector('.primary');
      if (first) first.focus();
    }
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && cancel && !cancel.disabled) { e.preventDefault(); cancel.click(); }
    });

    function done(lead) {
      show({ title: 'What to do now', lead, steps: STEPS, color: 'calm', buttons: [
        { label: 'Open the recovery guide', run: () => act('recover', 'remote') },
        { label: 'Got it', primary: true, cancel: true, run: () => act('dismiss') }
      ] });
    }

    const closed = `<b>${toolName} has been closed.</b> Nobody can use it to see or control this computer now.`;
    const stillRunning = `<b>${toolName} is still running.</b> Keep Wi-Fi off or the cable unplugged. ${UNINSTALL}`;
    const end = { label: 'End the connection', primary: true, run: async () => {
      const r = await act('end-tool', tool);
      if (r && r.ok) { done(closed); return; }
      // An installed copy runs as a Windows service: only an administrator can end it.
      show({
        title: `${toolName} is still running`,
        sub: toolName,
        lead: `<b>Turn off Wi-Fi or unplug the network cable now.</b> That ends the connection straight away. ${toolName} is installed on this computer, so Windows needs an administrator to close it.`,
        note: 'Windows will ask whether Sentinel may make changes. Say yes to close it.',
        color: 'red',
        buttons: [
          { label: 'Not now', cancel: true, run: () => done(stillRunning) },
          { label: `Close ${toolName}`, primary: true, run: async () => {
            const e = await act('end-tool-admin', tool);
            done(e && e.ok ? `${closed} ${UNINSTALL}` : stillRunning);
          } }
        ]
      });
    } };

    // Trusting a program takes two steps and is never the first button: "say you use it yourself" is an easy thing
    // for a scammer on the phone to ask for.
    const trust = (back) => ({ label: `I use ${toolName} myself`, quiet: true, run: () => show({
      title: `Do you use ${toolName} yourself?`,
      sub: toolName,
      lead: afterCall
        ? '<b>Only if nobody on the phone asked you to open it.</b> Sentinel will stop asking about it. You can turn the question back on in Settings.'
        : '<b>Only if nobody asked you to install it.</b> Sentinel will stop asking about it. You can turn the question back on in Settings.',
      color: 'orange',
      buttons: [
        { label: 'Yes, stop asking', run: async () => {
          const r = await act('trust-tool', tool);
          if (r && r.ok) { act('dismiss'); return; }
          show({
            title: 'Parent lock is on',
            sub: toolName,
            lead: `<b>Sentinel keeps asking about ${toolName}.</b> To stop the question, a parent enters the PIN in Sentinel first.`,
            color: 'orange',
            buttons: [{ label: 'Back', primary: true, cancel: true, run: back }]
          });
        } },
        { label: 'Back', primary: true, cancel: true, run: back }
      ]
    }) });

    function escape() {
      // The words for a fake virus alert only when Sentinel judged the page to be one. Any other flagged page that
      // fills the screen (a video, say) is told plainly.
      const scare = q.get('support') === '1';
      show({
        title: scare ? 'This page is trying to scare you' : 'A flagged page fills the screen',
        sub: `Full screen in ${browser}`,
        lead: scare
          ? '<b>Your computer is not locked, and no real company sends this.</b> Pages like this fill the screen with a fake virus alert and a phone number to call. Do not call it.'
          : '<b>Sentinel warned you about this page, and it now fills the screen.</b> If it will not let you leave, Sentinel can close it for you. Do not enter any details on it.',
        note: `Sentinel will ask ${browser} to close this window. It never opens or reads the page.`,
        color: scare ? 'red' : 'orange',
        buttons: [
          { label: 'Not now', cancel: true, run: () => act('dismiss') },
          { label: 'Get me out of this page', primary: true, run: async () => {
            const r = await act('close-page');
            if (r && r.closed) { done('<b>The page is closed.</b> If it comes back when you open the browser again, close that tab straight away.'); return; }
            show({
              title: 'The page is holding the window open',
              sub: browser,
              lead: `<b>Sentinel can close ${browser} completely.</b> Every ${browser} window closes. Tabs you had open may not come back.`,
              color: 'red',
              buttons: [
                { label: 'Not now', cancel: true, run: () => act('dismiss') },
                { label: `Close ${browser}`, primary: true, run: async () => {
                  const e = await act('end-browser');
                  done(e && e.ok ? `<b>${browser} is closed.</b> If the page comes back when you open it again, close that tab straight away.` : `<b>Sentinel could not close ${browser}.</b> Press Ctrl+Alt+Delete, open Task Manager, and end it there, or restart the computer.`);
                } }
              ]
            });
          } }
        ]
      });
    }

    function remote() {
      // Quick Assist after the call check said "Hang up". Families help each other with it, so nobody is accused.
      if (afterCall) {
        show({
          title: 'Did someone on the phone ask you to open this?',
          sub: toolName,
          lead: `<b>${toolName} lets another person see this computer, and control it if you let them.</b> If someone you know is helping you, that is fine. If a caller you do not know asked for it, end the connection. Microsoft and your bank never call and ask for this.`,
          note: 'Sentinel asks because, in the last hour, the call check told you to hang up. Nothing has been stopped.',
          color: 'orange',
          buttons: [trust(remote), { label: 'Not now', cancel: true, run: () => act('dismiss') }, end]
        });
        return;
      }
      const session = ['1', 'maybe'].includes(q.get('session'));
      const what = q.get('session') === 'maybe' ? `Someone may have connected to this computer through ${toolName}`
        : session ? `Someone connected to this computer through ${toolName}` : `${toolName} started`;
      const why = q.get('reason') === 'download'
        ? `${what} soon after it was downloaded.`
        : q.get('reason') === 'after' ? `${what} a few minutes after you downloaded a program. That download may have brought it, under another name.`
        : `${what} soon after Sentinel warned you about a page.`;
      show({
        title: session ? 'Did someone on the phone ask to connect to this computer?' : 'Did someone on the phone ask you to install this?',
        sub: toolName,
        lead: `<b>${why}</b> It lets another person see and control this computer. Microsoft, your bank and antivirus companies never call you and ask you to install one.`,
        note: 'Nothing has been stopped. If you did not expect this, end the connection.',
        color: 'red',
        buttons: [trust(remote), { label: 'Not now', cancel: true, run: () => act('dismiss') }, end]
      });
    }

    function bank() {
      show({
        title: 'A remote-control program is running',
        sub: toolName,
        lead: `<b>${toolName} is running while a bank or payment site is open.</b> If someone is connected to this computer, they can see what you do here. Do not log in, read out a code or move money while they are connected.`,
        color: 'orange',
        buttons: [trust(bank), { label: 'Got it', cancel: true, run: () => act('dismiss') }, end]
      });
    }

    // "Did you type anything?" after a flagged page with a password or card box was closed or left (main.js askTyped).
    function typed() {
      const ticks = (q.get('happened') || '').split(',');
      const pw = ticks.includes('password');
      const card = ticks.includes('card');
      const what = pw && card ? 'a password or card number' : card ? 'a card number' : 'a password';
      const site = plain(q.get('site'));
      const next = pw && card
        ? 'change that password and call the number on your card'
        : card ? 'call the number on your card' : 'change that password';
      show({
        title: `Did you type ${what} on that page?`,
        sub: site || 'The page Sentinel warned you about',
        lead: `<b>Sentinel warned you about that page, and it asked for ${what}.</b> If you typed one there, the recovery guide shows what to do now: ${next}, most urgent first.`,
        note: 'Sentinel never sees what you type. It only noticed the box on the page.',
        color: 'calm',
        buttons: [
          { label: 'No', cancel: true, run: () => act('dismiss') },
          { label: 'Yes, I did', primary: true, run: () => act('typed-yes', [pw && 'password', card && 'card'].filter(Boolean).join(',') || 'password') }
        ]
      });
    }

    // Pay pause: a gift card or crypto page soon after something scam-shaped (main.js askPause). One thing to say, one
    // way to close it; nothing is stopped.
    function pause() {
      const why = {
        remote: 'a remote-control program was running on this computer',
        page: 'it warned you about a page',
        chat: 'it warned you about a chat message',
        call: 'the call check said to hang up'
      }[q.get('sign')] || 'it warned you about something';
      show({
        title: 'A moment before you pay',
        sub: q.get('kind') === 'crypto' ? 'Sending crypto' : 'Buying gift cards',
        lead: '<b>No real company, government office or bank asks to be paid in gift cards or crypto.</b> Once paid this way, the money is almost always gone.',
        steps: ['Is someone on the phone telling you to do this? Hang up. Then call your bank on the number on the back of your card.'],
        note: `Sentinel shows this because ${why} in the last hour.`,
        color: 'calm',
        buttons: [{ label: 'I am buying this for myself', primary: true, cancel: true, run: () => act('dismiss') }]
      });
    }

    // At a bank or payment site after the call check said "Hang up" (main.js askBank).
    function bankCall() {
      show({
        title: 'Did someone on the phone tell you to move money?',
        sub: 'A bank or payment site is open',
        lead: '<b>In the last hour, the call check told you to hang up.</b> That is why Sentinel asks.',
        note: 'Nothing has been stopped. Your answer stays on this computer.',
        color: 'orange',
        buttons: [
          { label: 'No', cancel: true, run: () => act('dismiss') },
          { label: 'Yes', primary: true, run: async () => {
            await act('pause-yes');
            show({
              title: 'Hang up. Do not move any money.',
              lead: '<b>Your bank never asks you to move money to keep it safe.</b> It never asks you to lie to its staff.',
              steps: ['Hang up the phone now.', 'Then call your bank on the number on your card.'],
              color: 'red',
              buttons: [{ label: 'Got it', primary: true, cancel: true, run: () => act('dismiss') }]
            });
          } }
        ]
      });
    }

    // Ransomware guard (ransomguard.js): a program scrambled the person's files and was paused, or could not be.
    function ransom() {
      const pid = q.get('pid') || '';
      const name = plain(q.get('name')) || 'A program';
      const n = Number(q.get('files')) || 0;
      const files = `at least ${n === 1 ? 'one' : n} of your files`;
      const publisher = plain(q.get('publisher'));
      const state = q.get('state');
      const finish = (title, lead) => show({ title, sub: name, lead, color: 'calm', steps: ['Do not delete the damaged files: some can be repaired later.', 'Keep backup drives unplugged until a full scan has come back clean.'], buttons: [
        { label: 'Got it', cancel: true, run: () => act('dismiss') },
        { label: 'What to do now', primary: true, run: () => act('recover', 'locked') }
      ] });
      const off = 'Turn the computer off now: hold the power button until the screen goes dark.';
      if (state === 'ended') { finish('Sentinel stopped a program that was scrambling your files', `<b>${name} is closed and in quarantine.</b> It had scrambled ${files}${q.get('decoy') === '1' ? ' and a hidden decoy' : ''}. It can do no more harm.`); return; }
      if (state === 'over') {
        // It was quick, and had closed itself before it could be paused.
        const unsigned = !publisher && q.get('host') !== '1';
        show({ title: 'A program scrambled your files', sub: name, lead: `<b>${name} changed ${files} into something that cannot be opened, then closed itself.</b> ${unsigned ? 'Nobody has signed it. Quarantine it so that it cannot start again.' : 'Do not open it again.'}`, color: 'red',
          buttons: [
            { label: unsigned ? 'Not now' : 'Dismiss', cancel: true, run: () => act('dismiss') },
            unsigned
              ? { label: 'Quarantine it', primary: true, run: async () => { const r = await act('ransom-stop', pid); finish(r && r.quarantined ? `${name} is in quarantine` : `${name} could not be moved`, r && r.quarantined ? '<b>It cannot start again.</b> You can put it back from the Defense log.' : `<b>Do not open ${name} again.</b> Run a full scan in Windows Security.`); } }
              : { label: 'What to do now', primary: true, run: () => act('recover', 'locked') }
          ] });
        return;
      }
      if (state !== 'paused') {
        show({
          title: state === 'sync' ? 'Scrambled files are arriving' : 'Something is scrambling your files',
          sub: state === 'unknown' ? 'Sentinel could not tell which program it is' : name,
          lead: state === 'sync'
            ? `<b>${name} is bringing in files that can no longer be opened, ${n} so far.</b> The damage is probably being done on another computer that shares them. Pause syncing here, then turn that computer off.`
            : state === 'cannot'
              ? `<b>${name} has scrambled ${files}, and Sentinel is not allowed to pause it.</b> It runs with administrator rights. ${off}`
              : `<b>It has changed ${files} into something that cannot be opened.</b> Sentinel could not pause it. ${off}`,
          color: 'red',
          buttons: [
            { label: 'Dismiss', cancel: true, run: () => act('dismiss') },
            { label: 'What to do now', primary: true, run: () => act('recover', 'locked') }
          ]
        });
        return;
      }
      const stop = { label: 'Stop it', primary: true, run: async () => {
        const r = await act('ransom-stop', pid);
        if (r && r.ok) { finish(`${name} is stopped`, `<b>${name} is closed${r.quarantined ? ' and in quarantine' : ''}.</b> It had scrambled ${files}. It can do no more harm.`); return; }
        show({ title: `${name} could not be closed`, sub: name, lead: `<b>It is still paused, so it does no more harm for now.</b> ${off}`, color: 'red', buttons: [{ label: 'What to do now', primary: true, run: () => act('recover', 'locked') }] });
      } };
      show({
        title: 'A program is scrambling your files',
        sub: name,
        lead: `<b>Sentinel paused ${name}.</b> It changed ${files} into something that cannot be opened. That is what ransomware does.`,
        note: `${q.get('host') === '1' ? `${name} runs scripts for other programs. ` : publisher ? `Signed by ${publisher}. ` : 'Nobody has signed this program. '}While it is paused it does nothing. It stays paused until you choose, here or in Settings.`,
        color: 'red',
        buttons: [
          { label: 'I am doing this myself', quiet: true, run: () => show({
            title: `Did you start ${name} to lock your own files?`,
            sub: name,
            lead: '<b>Only if you are encrypting your own files on purpose right now.</b> It goes on where it was, and Sentinel does not pause it again.',
            color: 'orange',
            buttons: [
              { label: 'Yes, let it go on', run: async () => {
                const r = await act('ransom-allow', pid);
                if (r && r.locked) { show({ title: 'Parent lock is on', sub: name, lead: `<b>${name} stays paused.</b> To let it go on, a parent enters the PIN in Sentinel first.`, color: 'orange', buttons: [{ label: 'Back', primary: true, cancel: true, run: ransom }] }); return; }
                act('dismiss');
              } },
              { label: 'Back', primary: true, cancel: true, run: ransom }
            ]
          }) },
          { label: 'Decide later', cancel: true, run: () => act('dismiss') },
          stop
        ]
      });
    }

    // A program Sentinel stopped while it was running (runguard.js). What it was, what was done, what to do now.
    function ran() {
      const name = plain(q.get('name')) || 'A program';
      const n = Number(q.get('stopped')) || 0;
      const failed = q.get('failed') === '1';
      const away = q.get('away') === '1';
      const ms = Number(q.get('ran')) || 0;
      const finished = q.get('finished') === '1';   // it ran to its own end first: never told as stopped in time
      const long = ms > 3000 || finished;
      const more = n > 1 ? ` and ${n - 1} other program${n > 2 ? 's' : ''} it had started` : '';
      const time = ms < 1000 ? 'less than a second' : ms < 90000 ? `about ${Math.round(ms / 1000)} second${Math.round(ms / 1000) === 1 ? '' : 's'}` : `about ${Math.round(ms / 60000)} minutes`;
      const left = plain(q.get('left'));
      show({
        title: failed ? 'A dangerous program is still running' : finished ? (q.get('asked') === '1' ? 'The program had already finished' : 'A dangerous program ran on this computer') : q.get('asked') === '1' ? 'The program is stopped' : 'Sentinel stopped a dangerous program',
        sub: name,
        lead: failed
          ? `<b>Windows did not let Sentinel close ${name}.</b> It runs as an administrator. ${away ? 'Its file is in quarantine, so it cannot start again.' : ''} Restart the computer now.`
          : finished
          ? `<b>${name} had already finished when Sentinel recognised it.</b> ${away ? 'Its file is in quarantine and cannot run again.' : 'Its file could not be moved, so do not open it again.'}${n ? ` Sentinel closed ${n === 1 ? 'a program' : `${n} programs`} it had started.` : ''}`
          : `<b>${name}${more} ${n > 1 ? 'are' : 'is'} closed.</b> ${away ? 'Its file is in quarantine and cannot run.' : 'Its file could not be moved, so do not open it again.'} It ran for ${time}.`,
        steps: long || failed
          ? [window.SentinelSteps.text.scan, window.SentinelSteps.text['other-device']]
          : ['There is nothing you need to do. If it asked you for a password before it closed, change that password.'],
        note: `Why: ${plain2(q.get('why'))}.${left ? ` Left open: ${left}.` : ''} Every step is in the Defense log, where you can put the file back.`,
        color: failed ? 'red' : 'calm',
        buttons: [
          ...(long || failed ? [{ label: 'What to do now', run: () => act('recover', 'virus') }] : []),
          { label: 'Got it', primary: true, cancel: true, run: () => act('dismiss') }
        ]
      });
    }

    // Warning signs and no proof: the person decides. Escape, closing it or no answer let the program run.
    function ranAsk() {
      const name = plain(q.get('name')) || 'This program';
      const by = plain(q.get('by'));
      show({
        title: 'Do you know this program?',
        sub: name,
        lead: `<b>${name} was just opened${q.get('folder') ? ` from the folder ${plain(q.get('folder'))}` : ''}, and it has warning signs.</b> ${by ? `It is signed by ${by}, but a list of dangerous files names it.` : 'That is not proof: small tools and game mods can look like this too.'}`,
        note: `What Sentinel saw: ${plain2(q.get('why'))}.${q.get('held') === '1' ? ' It is paused while you decide. With no answer it goes on.' : ' It is running while you decide.'}`,
        color: 'orange',
        buttons: [
          { label: 'Let it run', cancel: true, run: () => act('dismiss') },
          { label: 'Stop it', primary: true, run: () => act('ran-stop') }
        ]
      });
    }

    if (mode === 'escape') escape();
    else if (mode === 'ransom') ransom();
    else if (mode === 'ran') ran();
    else if (mode === 'ran-ask') ranAsk();
    else if (mode === 'pause') pause();
    else if (mode === 'money') bankCall();
    else if (mode === 'typed') typed();
    else if (mode === 'remote') remote();
    else if (mode === 'bank') bank();
  