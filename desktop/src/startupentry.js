'use strict';
/**
 * Which files a startup entry really runs. An entry is a command, not a file: it can name its program without quotes and
 * with spaces, through a shortcut, or as something a program of Windows is told to open (a script host and its script,
 * rundll32 and its library). Defense (checkPersistence) checks the files this answers with.
 *
 * Left out are programs under this computer's own Windows and Program Files folders: only an administrator can put one
 * there. The folders come from the machine's part of the registry, because a person's own environment variables can be
 * changed by any program they run. A folder in there that an ordinary user can write to is not left out.
 *
 * Nothing is run or changed. A command that is itself the code has no file to look at: hiddenCode() below. Not looked at:
 * a command that only opens an address, and files on another computer (asking for one can take many seconds).
 */
const fs = require('fs');
const path = require('path').win32;
const { PROGRAM } = require('./arrival');

// Programs that run what they are given, wherever they are (the run guard's list, runguard.cs).
const HOSTS = /^(wscript|cscript|mshta|cmd|powershell|pwsh|msiexec|rundll32|regsvr32|javaw?|conhost)\.exe$/i;
const KIND_END = new RegExp(`${PROGRAM.source.slice(0, -1)}(?=[\\s"',;|<>&)]|$)`, 'gi');
// Under the Windows folder, but any user may add files there. The write test below misses these: they allow adding a
// file and nothing else.
const OPEN_IN_WINDOWS = ['temp', 'tasks', 'tracing', 'debug\\wia', 'registration\\crmlog', ...['system32', 'syswow64'].flatMap((d) =>
  ['tasks', 'fxstmp', 'com\\dmp', 'spool\\drivers\\color', 'spool\\printers', 'spool\\servers', 'microsoft\\crypto\\rsa\\machinekeys'].map((x) => `${d}\\${x}`))];

const plain = (p) => path.normalize(String(p).replace(/^\\\\[?.]\\(?=[a-z]:)/i, '')).toLowerCase().replace(/\\+$/, '');
const under = (dir, file) => Boolean(dir) && `${plain(file)}\\`.startsWith(`${plain(dir)}\\`);
const expand = (s, env) => String(s).replace(/%([^%\s]+)%|\$env:(\w+)/gi, (x, a, b) => {
  const name = Object.keys(env).find((k) => k.toLowerCase() === (a || b).toLowerCase());
  return name ? env[name] : x;
});

/** The machine's own folders from `reg query` of ROOT_KEYS, or from the environment when the registry gave nothing. */
const ROOT_KEYS = ['HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion', 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion'];
function rootsFrom(outputs, env = process.env) {
  const value = (out, name) => { const m = new RegExp(`^\\s+${name.replace(/[()]/g, '\\$&')}\\s+REG_SZ\\s+([a-z]:\\\\[^\\r\\n]+?)\\s*$`, 'im').exec(out || ''); return m && m[1]; };
  const windows = value(outputs[0], 'SystemRoot') || env.SystemRoot || 'C:\\Windows';
  const found = ['ProgramFilesDir', 'ProgramFilesDir (x86)', 'ProgramW6432Dir'].map((n) => value(outputs[1], n)).filter(Boolean);
  const programs = found.length ? found : [env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramW6432].filter(Boolean);
  return { windows, programs: [...new Set(programs)] };
}

const disk = {
  isFile: async (p) => { try { return (await fs.promises.stat(p)).isFile(); } catch { return false; } },
  // Long names, and through any junction: where the file really lies.
  real: (p) => new Promise((resolve) => fs.realpath.native(p, (err, r) => resolve(err ? p : r))),
  // Asks Windows for the folder with the right to write, and closes it again. Nothing is written.
  canWrite: async (dir) => { try { await (await fs.promises.open(dir, 'r+')).close(); return true; } catch { return false; } }
};

/** `roots`: rootsFrom(). `readShortcut(file)`: { target, args, cwd } (Electron's shell.readShortcutLink). */
function reader({ roots, readShortcut = () => null, env = process.env, isFile = disk.isFile, real = disk.real, canWrite = disk.canWrite }) {
  const writes = new Map();   // folder -> may this user write there; asked once per run
  const mayWrite = (dir) => { const k = plain(dir); if (!writes.has(k)) writes.set(k, canWrite(dir)); return writes.get(k); };

  async function machines(file) {
    const at = await real(file);
    if (![roots.windows, ...roots.programs].some((r) => under(r, at))) return false;
    if (OPEN_IN_WINDOWS.some((d) => under(path.join(roots.windows, d), at))) return false;
    // Someone who may write to System32 itself runs as an administrator: the question then says nothing about a folder.
    return await mayWrite(path.join(roots.windows, 'System32')) || !(await mayWrite(path.dirname(at)));
  }

  /** The file whose path begins at `from`: the shortest one that exists, for a path may have spaces and no quotes. */
  async function fileAt(text, from) {
    const piece = text.slice(from).split(/["|<>]/)[0];
    for (const m of [...piece.matchAll(KIND_END)].slice(0, 6)) {
      const file = piece.slice(0, m.index + m[0].length);
      if (await isFile(file)) return file;
    }
    return null;
  }

  /** The program a command starts, and the rest of the command. */
  async function first(cmd) {
    const quoted = /^"([^"]+)"?(.*)$/s.exec(cmd);
    const word = quoted ? quoted[1] : (/^\S+/.exec(cmd) || [''])[0];
    const rest = quoted ? quoted[2] : cmd.slice(word.length);
    if (!/[\\/]/.test(word)) {   // a bare name: where Windows looks for it
      const name = path.extname(word) ? word : `${word}.exe`;
      const system = path.join(roots.windows, 'System32');
      for (const dir of [system, roots.windows, path.join(system, 'WindowsPowerShell\\v1.0'), ...String(env.Path || env.PATH || '').split(';').filter((d) => /^[a-z]:\\/i.test(d))]) {
        if (word && await isFile(path.join(dir, name))) return { program: path.join(dir, name), rest };
      }
      return null;
    }
    if (!/^(\\\\[?.]\\)?[a-z]:[\\/]/i.test(word)) return null;
    if (quoted) {
      for (const p of [word, `${word}.exe`]) if (await isFile(p)) return { program: p, rest };
      return null;
    }
    // No quotes: Windows tries it up to each space in turn, and adds .exe where no ending is given.
    for (const m of [...cmd.split('"')[0].matchAll(/\s|$/g)].slice(0, 12)) {
      const p = cmd.slice(0, m.index);
      const program = PROGRAM.test(p) ? p : `${p}.exe`;
      if (await isFile(program)) return { program, rest: cmd.slice(m.index) };
    }
    return null;
  }

  /** The program files named in a program's arguments. */
  async function given(args, cwd) {
    const files = [];
    let end = 0;
    for (const m of [...args.matchAll(/(?<![a-z])[a-z]:[\\/]/gi)].slice(0, 8)) {
      if (m.index < end) continue;
      const f = await fileAt(args, m.index);
      if (f) { files.push(f); end = m.index + f.length; }
    }
    if (!files.length && cwd) {
      for (const m of args.matchAll(/"([^"]+)"|([^\s",;]+)/g)) {
        const f = m[1] || m[2];
        if (PROGRAM.test(f) && !/:/.test(f) && await isFile(path.join(cwd, f))) files.push(path.join(cwd, f));
      }
    }
    return files;
  }

  async function files(command, { cwd = '', depth = 0 } = {}) {
    const start = await first(expand(command, env).trim());
    if (!start || !PROGRAM.test(start.program) || depth > 3) return [];
    const follow = async (file) => {
      if (/\.lnk$/i.test(file)) {
        let s = null;
        try { s = await readShortcut(file); } catch { /* damaged, or not a shortcut */ }
        return s && s.target ? files(`"${s.target}" ${s.args || ''}`, { cwd: s.cwd, depth: depth + 1 }) : [];
      }
      return await machines(file) ? [] : [path.normalize(file)];
    };
    const out = await follow(start.program);
    // What a program of Windows (or a script host anywhere) is told to open is what the entry is for.
    if (!/\.lnk$/i.test(start.program) && (!out.length || HOSTS.test(path.basename(start.program)))) {
      for (const f of await given(start.rest, cwd)) out.push(...await follow(f));
    }
    return out.filter((f, i) => out.findIndex((x) => plain(x) === plain(f)) === i);
  }
  // An entry's answer is kept for the day, so a look at entries that did not change costs what it did before. Not kept: a
  // shortcut's, which can be pointed elsewhere, and an empty one, for the file may still come.
  const kept = new Map();
  let day = 0;
  return {
    files: async (command) => {
      const today = Math.floor(Date.now() / 86400000);
      if (day !== today || kept.size > 500) { kept.clear(); day = today; }
      if (kept.has(command)) return kept.get(command);
      const found = await files(command);
      if (found.length && !/\.lnk/i.test(command)) kept.set(command, found);
      return found;
    }
  };
}

/** What the scheduled tasks run, from `schtasks /query /xml ONE`: [{ name, cmd }]. Switched off ones are left out. */
function tasksFrom(xml) {
  const text = (s) => s.replace(/&(lt|gt|quot|apos|#\d+|#x[0-9a-f]+|amp);/gi, (x, n) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[n.toLowerCase()] || String.fromCodePoint(/^#x/i.test(n) ? parseInt(n.slice(2), 16) : Number(n.slice(1)))));
  const part = (s, tag) => { const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(s); return m ? text(m[1]).trim() : ''; };
  const out = [];
  for (const [, name, task] of String(xml || '').matchAll(/<!--\s*(\\[^\r\n]*?)\s*-->\s*(<Task[\s>][\s\S]*?<\/Task>)/g)) {
    if (/<Settings>(?:(?!<\/Settings>)[\s\S])*<Enabled>false<\/Enabled>/.test(task)) continue;
    for (const [, run] of task.matchAll(/<Exec[^>]*>([\s\S]*?)<\/Exec>/g)) {
      const program = part(run, 'Command').replace(/^"(.*)"$/, '$1');
      if (program) out.push({ name, cmd: `"${program}" ${part(run, 'Arguments')}`.trim() });
    }
  }
  return out;
}

const RUNS_CODE = /^(powershell|pwsh|cmd|mshta|wscript|cscript|rundll32|conhost)(\.exe)?$/i;
const FETCHES = /\b(irm|iwr|invoke-restmethod|invoke-webrequest|webclient|httpclient|xmlhttp|downloadstring|downloadfile|downloaddata|start-bitstransfer|bitsadmin|certutil|curl|wget)\b/i;
/**
 * A command that keeps its own code out of sight (scrambled, or in a hidden window) and also fetches something from an
 * address: the address's host, or null. Both are needed. A hidden window alone is how ordinary programs start a script
 * quietly, and scrambled code alone is how some companies' tools pass text with quotes in it.
 */
function hiddenCode(cmd) {
  const program = /^\s*(?:"([^"]+)"|(\S+))/.exec(cmd);
  if (!program || !RUNS_CODE.test(path.basename(program[1] || program[2]))) return null;
  let text = String(cmd).slice(0, 32768);
  const readable = (b) => [b.toString('utf16le'), b.toString('utf8')].join('\n');
  let hides = /\s[-/](w|wi|win|window|windowstyle)\s+(h|hi|hid|hidden|1)\b|--headless\b|frombase64string|(\[char\]\s*\(?\d+\)?[\s+,]*){4}/i.test(text);
  for (const [, code] of text.matchAll(/\s[-/]e(?:c|n[a-z]*)?\s+["']?([a-z0-9+/=]{16,})/gi)) {
    // Only what reads as text: a long path after another program's -e or -E is no code.
    const read = readable(Buffer.from(code, 'base64'));
    if (/[ -~\s]{8}/.test(read)) { hides = true; text += `\n${read}`; }
  }
  for (const [, code] of text.matchAll(/frombase64string\(\s*["']([a-z0-9+/=]{16,})/gi)) text += `\n${readable(Buffer.from(code, 'base64'))}`;
  const at = /\bhttps?:\/\/([a-z0-9.-]+)/i.exec(text);
  return hides && at && FETCHES.test(text) ? at[1].toLowerCase() : null;
}

module.exports = { reader, rootsFrom, tasksFrom, hiddenCode, expand, ROOT_KEYS, disk };
