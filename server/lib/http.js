'use strict';
/**
 * Minimal HTTP plumbing: router, body parsing, cookies, static files with
 * compression and HTML includes. Dependency-free so `node server/index.js` just works.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { URL } = require('url');
const config = require('../config');
const critical = require('./critical');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.zip': 'application/zip',
  '.exe': 'application/vnd.microsoft.portable-executable',
  '.dmg': 'application/x-apple-diskimage',
  '.appimage': 'application/octet-stream',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json'
};

class Router {
  constructor() { this.routes = []; }
  add(method, pattern, handler) {
    const keys = [];
    const rx = new RegExp('^' + pattern.replace(/:[A-Za-z0-9_]+/g, (m) => {
      keys.push(m.slice(1));
      return '([^/]+)';
    }) + '$');
    this.routes.push({ method, rx, keys, handler });
    return this;
  }
  get(p, h) { return this.add('GET', p, h); }
  post(p, h) { return this.add('POST', p, h); }
  match(method, pathname) {
    for (const r of this.routes) {
      if (r.method !== method) continue;
      const m = r.rx.exec(pathname);
      if (!m) continue;
      const params = {};
      r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
      return { handler: r.handler, params };
    }
    return null;
  }
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie;
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* malformed cookie */ }
  }
  return out;
}

function serializeCookie(name, value, opts = {}) {
  let s = `${name}=${encodeURIComponent(value)}`;
  if (opts.maxAge != null) s += `; Max-Age=${Math.floor(opts.maxAge)}`;
  s += `; Path=${opts.path || '/'}`;
  if (opts.httpOnly !== false) s += '; HttpOnly';
  if (opts.secure) s += '; Secure';
  s += `; SameSite=${opts.sameSite || 'Lax'}`;
  return s;
}

class HttpError extends Error {
  constructor(status, code, message, extra) {
    super(message || code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

function readBody(req, limit = 512 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooLarge = false;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (tooLarge) {
        // Drain a little so the client can read our 413; cut off anything absurd.
        if (size > limit * 4) req.destroy();
        return;
      }
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        reject(new HttpError(413, 'payload_too_large', 'That is too large to send to Sentinel.', { closeConnection: true }));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => { if (!tooLarge) resolve(Buffer.concat(chunks)); });
    req.on('error', reject);
  });
}

/** Parse a JSON request body. Requires a JSON content type (blocks form-post CSRF). */
async function readJson(req, limit = 256 * 1024) {
  const type = String(req.headers['content-type'] || '');
  const raw = await readBody(req, limit);
  if (!raw.length) return {};
  if (!/^application\/json\b/i.test(type)) throw new HttpError(415, 'unsupported_media_type', 'Sentinel could not read that request. Reload the page and try again.');
  try {
    const value = JSON.parse(raw.toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
    return value;
  } catch {
    throw new HttpError(400, 'bad_json', 'Sentinel could not read that request. Reload the page and try again.');
  }
}

function send(res, status, body, headers = {}) {
  if (res.headersSent) return;
  res.writeHead(status, { 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(body);
}

function sendJson(res, status, obj, headers = {}) {
  const body = JSON.stringify(obj);
  send(res, status, body, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...headers
  });
}

/* ------------------------------------------------------------ static files */

const COMPRESSIBLE = new Set(['.html', '.css', '.js', '.json', '.svg', '.txt', '.webmanifest', '.glb', '.hdr']);
const compressedCache = new Map();
const htmlCache = new Map();

function compress(key, raw, encoding) {
  let body = compressedCache.get(key);
  if (!body) {
    body = encoding === 'br'
      ? zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9 } })
      : zlib.gzipSync(raw, { level: 9 });
    if (compressedCache.size > 300) compressedCache.clear();
    compressedCache.set(key, body);
  }
  return body;
}

/**
 * Expand `<!-- @include name -->` with web/partials/name.html. Names are
 * restricted to [a-z0-9-], so includes can never reach outside that folder.
 */
const planParts = new Map();

/** The pricing sections are built from the plans themselves (web/assets/js/planbook.js) and the site's numbers from the
 * code they count (figures.js), not from a partial. */
function planPart(base, name) {
  if (!planParts.has(name)) {
    // Here, not at the top: plans.js needs this file for HttpError.
    const { publicPlans } = require('./plans');
    planParts.set(name, require(path.join(base, 'assets', 'js', 'planbook.js')).include(name, publicPlans(), require('../config').billingMode) || require('./figures').include(name));
  }
  return planParts.get(name);
}

function renderHtml(base, file) {
  const partialsDir = path.join(base, 'partials');
  const stamps = [fs.statSync(file).mtimeMs, config.google.enabled, config.brand.site];
  let html = fs.readFileSync(file, 'utf8');
  html = html.replace(/<!--\s*@include\s+([a-z0-9-]+)\s*-->/g, (_, name) => {
    const planned = planPart(base, name);
    if (planned !== undefined) { stamps.push(planned); return planned; }   // a new limit is a new page, for caches too
    const partial = path.join(partialsDir, `${name}.html`);
    // A sign-in this server does not have is never sent, so it can never show as a dead button.
    if (name === 'google-button' && !config.google.enabled) return '';
    if (!fs.existsSync(partial)) return '';
    stamps.push(fs.statSync(partial).mtimeMs);
    return fs.readFileSync(partial, 'utf8');
  });
  html = config.brand.toSite(html);
  // The first view's styles are read from the stylesheets themselves (critical.js): an edit to one is a new page.
  const firstView = html.includes(critical.MARK);
  if (firstView) for (const f of critical.inputs(base, html)) stamps.push(fs.existsSync(f) ? fs.statSync(f).mtimeMs : 0);
  const version = crypto.createHash('sha1').update(`${file}|${stamps.join('|')}`).digest('hex').slice(0, 16);
  const cached = htmlCache.get(file);
  if (cached && cached.version === version) return cached;
  const entry = { version, buffer: Buffer.from(firstView ? critical.inline(base, html) : html, 'utf8') };
  if (htmlCache.size > 200) htmlCache.clear();
  htmlCache.set(file, entry);
  return entry;
}

/** Serve a file from `root`, resolving directories and extensionless paths to .html */
function serveStatic(root, urlPath, req, res, status = 200, tweak = null) {
  let rel;
  try { rel = decodeURIComponent(urlPath.split('?')[0]); } catch { send(res, 400, 'Bad request'); return true; }
  if (rel.includes('\0')) { send(res, 400, 'Bad request'); return true; }
  // /pricing/ is the page /pricing (a trailing slash typed or pasted), and a folder's / is its index.html.
  if (rel.endsWith('/')) rel = rel.length > 1 && !rel.includes('..') && fs.existsSync(path.join(root, `${rel.slice(0, -1)}.html`)) ? rel.slice(0, -1) : `${rel}index.html`;

  const base = path.resolve(root);
  let file = path.resolve(base, '.' + path.posix.normalize('/' + rel.replace(/\\/g, '/')));
  const relative = path.relative(base, file);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) { send(res, 403, 'Forbidden'); return true; }
  const segments = relative.split(path.sep);
  if (segments[0] === 'partials') return false;                      // only served inside pages
  if (segments.some((part) => part.startsWith('.'))) return false;   // never serve dotfiles

  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    if (fs.existsSync(file + '.html')) file = file + '.html';
    else if (fs.existsSync(path.join(file, 'index.html'))) file = path.join(file, 'index.html');
    else return false;
  }

  const ext = path.extname(file).toLowerCase();
  const stat = fs.statSync(file);
  // Fonts, images and downloads never change under the same name; styles and
  // scripts do, so they always revalidate (a cheap 304 when unchanged).
  const longCache = /^(assets|downloads)[\\/]/.test(relative) && !['.css', '.js', '.html', '.json'].includes(path.extname(file).toLowerCase());
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': longCache ? 'public, max-age=86400' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Vary': 'Accept-Encoding'
  };
  if (['.zip', '.exe', '.dmg', '.appimage'].includes(ext)) headers['Content-Disposition'] = `attachment; filename="${path.basename(file)}"`;

  const accept = String(req.headers['accept-encoding'] || '');
  const pick = (size) => (COMPRESSIBLE.has(ext) && size > 1024 ? (/\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null) : null);
  const reply = (etag, body, encoding) => {
    if (status === 200 && req.headers['if-none-match'] === etag) { send(res, 304, null, { ETag: etag }); return true; }
    res.writeHead(status, { ...headers, ETag: etag, ...(encoding ? { 'Content-Encoding': encoding } : {}), 'Content-Length': body.length });
    res.end(req.method === 'HEAD' ? undefined : body);
    return true;
  };

  if (ext === '.html') {
    // Pages include partials, so the version covers every included file.
    const page = renderHtml(base, file);
    // A page that differs by who asks (tweak(html) -> html, server/lib/appshell.js): never kept by a shared cache, and
    // never compressed once for everyone; the same page when it has nothing to add.
    if (tweak) {
      headers.Vary = 'Accept-Encoding, Cookie';
      const text = page.buffer.toString('utf8');
      const mine = tweak(text);
      if (mine !== text) {
        const body = Buffer.from(mine, 'utf8');
        const how = pick(body.length);
        headers['Cache-Control'] = 'private, no-store';
        const packed = how === 'br' ? zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } }) : how ? zlib.gzipSync(body, { level: 6 }) : body;
        return reply(`W/"${crypto.createHash('sha1').update(body).digest('hex').slice(0, 16)}"`, packed, how);
      }
    }
    const encoding = pick(page.buffer.length);
    return reply(`W/"${page.version}"`, encoding ? compress(`${file}|${page.version}|${encoding}`, page.buffer, encoding) : page.buffer, encoding);
  }

  // robots.txt, llms.txt and sitemap.xml name the website's address, as the pages do.
  if (ext === '.txt' || ext === '.xml') {
    const body = Buffer.from(config.brand.toSite(fs.readFileSync(file, 'utf8')), 'utf8');
    return reply(`W/"${crypto.createHash('sha1').update(body).digest('hex').slice(0, 16)}"`, body, null);
  }

  const etag = `W/"${stat.size}-${Number(stat.mtimeMs).toString(36)}"`;
  const encoding = pick(stat.size);
  if (encoding) return reply(etag, compress(`${file}|${stat.mtimeMs}|${encoding}`, fs.readFileSync(file), encoding), encoding);

  if (status === 200 && req.headers['if-none-match'] === etag) { send(res, 304, null, { ETag: etag }); return true; }
  res.writeHead(status, { ...headers, ETag: etag, 'Content-Length': stat.size });
  if (req.method === 'HEAD') { res.end(); return true; }
  fs.createReadStream(file).pipe(res);
  return true;
}

function parseUrl(req) {
  return new URL(req.url, `http://${req.headers.host || 'localhost'}`);
}

module.exports = { Router, parseCookies, serializeCookie, readBody, readJson, HttpError, send, sendJson, serveStatic, parseUrl };
