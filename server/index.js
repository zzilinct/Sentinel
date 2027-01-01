'use strict';
/**
 * Sentinel API + web app server.
 *   node server/index.js      (no dependencies to install)
 */
const http = require('http');
const path = require('path');
const config = require('./config');
// Before anything opens the database: opening it can mean minutes of migration, and that must be covered too.
require('./lib/dblock').claim();
const { Router, sendJson, send, serveStatic, HttpError, parseUrl } = require('./lib/http');
const security = require('./lib/security');
const auth = require('./lib/auth');
const appshell = require('./lib/appshell');
const { sweep, acquireLock, backupAccounts, resetFeeds } = require('./lib/db');
const seed = require('./seed');
const feeds = require('./lib/scan/feeds');

function buildRouter() {
  const router = new Router();
  require('./routes/auth.routes').register(router);
  require('./routes/account.routes').register(router);
  require('./routes/scan.routes').register(router);
  require('./routes/ai.routes').register(router);
  require('./routes/demo.routes').register(router);
  return router;
}

// Clean URLs for the app shell: /app/scan, /app/settings ... all serve app.html.
const APP_ROUTES = /^\/app(\/(check|scan|week|threats|email|text|history|sites|protection|plan|settings|security|assistants|download|checkup|recover|share|call|number))?\/?$/;

function createServer() {
  const router = buildRouter();
  const headers = security.baseHeaders();

  // Served only to this computer (the desktop app, development): a web page can point a name of its own at 127.0.0.1
  // (DNS rebinding) and read this server as if it were its own site. Only requests addressed to this computer by
  // name are answered.
  const localOnly = ['127.0.0.1', '::1', 'localhost'].includes(config.host);
  // A server behind a proxy on the same machine is reached by the site's own name, which is also this server.
  const publicHost = (() => { try { return new URL(config.publicOrigin).host.toLowerCase(); } catch { return ''; } })();
  const server = http.createServer(async (req, res) => {
    const started = Date.now();
    if (localOnly) {
      const port = req.socket.localPort;
      const host = String(req.headers.host || '').toLowerCase();
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}` && host !== `[::1]:${port}` && host !== publicHost) { send(res, 421, 'Misdirected request'); return; }
    }
    let url;
    try { url = parseUrl(req); } catch { send(res, 400, 'Bad request'); return; }

    for (const [k, v] of Object.entries({ ...headers, ...security.corsHeaders(req) })) res.setHeader(k, v);

    try {
      if (req.method === 'OPTIONS') { send(res, 204, null); return; }

      const isApi = url.pathname.startsWith('/api/');
      if (isApi) {
        // For uptime monitors and the container health check: answers only when the accounts database does.
        if (url.pathname === '/api/v1/health') {
          require('./lib/db').db.prepare('SELECT count(*) AS n FROM users').get();
          sendJson(res, 200, { ok: true }, { 'Cache-Control': 'no-store' });
          return;
        }
        security.rateLimit(`api:${security.visitor(req)}`, 600, 60 * 1000);
        security.assertSameOrigin(req);
        const route = router.match(req.method, url.pathname);
        if (!route) throw new HttpError(404, 'not_found', `No API route for ${req.method} ${url.pathname}`);
        req.params = route.params;
        await route.handler(req, res);
        return;
      }

      // A share from the phone's Share menu (manifest.webmanifest share_target) is taken by the service worker on the
      // phone (sw.js). It reaches this server only when that was not running: nothing in it is read or kept, and the
      // page asks for the share once more. The body is thrown away first: answering and closing while it was still
      // arriving reset the connection, and the phone saw an error instead of the page (run 41141818225).
      if (req.method === 'POST' && url.pathname === '/app/share') { req.once('end', () => send(res, 303, null, { Location: '/app/share?missed=1', Connection: 'close' })); req.resume(); return; }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'method_not_allowed', 'Method not allowed');

      // Someone already signed in never sees the sign-in form: the server knows, so not a byte of it is sent.
      if (/^\/(login|signup)(\.html)?\/?$/.test(url.pathname) && auth.currentUser(req)) {
        const plan = url.searchParams.get('plan') ? '/app/plan' : '/app';
        send(res, 302, null, { Location: auth.safeNext(url.searchParams.get('next') || plan), 'Cache-Control': 'no-store' });
        return;
      }
      // The call and number checks are open to anyone: someone on the phone with a scammer cannot stop to sign in. Signed
      // in, the app has both inside its own frame, and the Windows app's window (its menu opens /call and /number) goes there.
      const check = /^(\/app)?(\/call|\/number)\/?$/.exec(url.pathname);
      if (check && (check[1] || /\bElectron\//.test(req.headers['user-agent'] || ''))) {
        const inApp = Boolean(auth.currentUser(req));
        if (inApp !== Boolean(check[1])) { send(res, 302, null, { Location: `${inApp ? '/app' : ''}${check[2]}`, 'Cache-Control': 'no-store' }); return; }
      }
      // The website's "Check a text message" page runs the scanner in the browser because it has no server (build-static.js).
      // Here there is one: its text scan is on the app's Check page.
      if (/^\/text(\.html)?\/?$/.test(url.pathname)) { send(res, 302, null, { Location: '/app/check' }); return; }
      if (APP_ROUTES.test(url.pathname)) {
        // The Overview comes with its first view drawn, for someone signed in (lib/appshell.js).
        const home = /^\/app\/?$/.test(url.pathname);
        const me = home ? auth.currentUser(req) : null;
        const user = me && auth.publicUser(me);
        serveStatic(config.webDir, '/app.html', req, res, 200, home ? (html) => appshell.fill(html, user, Boolean(user) && config.mailConfigured && !user.emailVerified) : null);
        return;
      }
      if (serveStatic(config.webDir, url.pathname, req, res)) return;
      if (!serveStatic(config.webDir, '/404.html', req, res, 404)) send(res, 404, 'Not found');
    } catch (err) {
      const status = err.status || 500;
      if (status >= 500) console.error(`[error] ${req.method} ${url.pathname}`, err);
      const { closeConnection, ...extra } = err.extra || {};
      const retry = extra.retryAfter ? { 'Retry-After': String(extra.retryAfter) } : {};
      if (closeConnection) retry.Connection = 'close';
      if (!res.headersSent) {
        sendJson(res, status, {
          error: {
            code: err.code && typeof err.code === 'string' && status < 500 ? err.code : status >= 500 ? 'internal_error' : 'error',
            message: status >= 500 ? 'Something went wrong on our end. Please try again.' : err.message,
            ...extra
          }
        }, retry);
      } else {
        res.destroy();
      }
    } finally {
      if (process.env.SENTINEL_LOG === '1') console.log(`${req.method} ${url.pathname} ${res.statusCode} ${Date.now() - started}ms`);
    }
  });

  // Slow-loris and resource-exhaustion limits.
  server.headersTimeout = 15_000;
  server.requestTimeout = 120_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 60;
  server.maxRequestsPerSocket = 1000;
  return server;
}

function start() {
  // One server per database, and a verified copy of the accounts file before
  // anything else happens to it.
  acquireLock();
  // Nothing fails silently. A stray rejected promise is logged and the server carries on; an uncaught exception
  // leaves the process in an unknown state, so it is logged and the process exits for the container to restart.
  process.on('unhandledRejection', (err) => console.error('[crash] unhandled rejection', err));
  process.on('uncaughtException', (err) => { console.error('[crash] uncaught exception', err); process.exit(1); });
  backupAccounts();
  setInterval(backupAccounts, 6 * 60 * 60 * 1000).unref();

  try {
    seed.run();
  } catch (err) {
    // The accounts file was checked when it was opened; damage found now is in the threat-list cache, which is
    // only a cache. A damaged cache found without a cut-off refresh behind it used to stop every start here,
    // for good: throw it away, let it download again, and seed once more.
    if (!/malformed|not a database|SQLITE_CORRUPT|SQLITE_NOTADB/i.test(`${err && err.code} ${err && err.message}`)) throw err;
    resetFeeds(`was damaged (${err.message})`);
    seed.run();
  }
  sweep();
  setInterval(sweep, 60 * 60 * 1000).unref();
  feeds.start();

  const server = createServer();
  server.listen(config.port, config.host, () => {
    console.log('');
    console.log(`  ${config.brand.name}  -  real-time scam, virus & malware protection`);
    console.log('  -------------------------------------------------------------');
    console.log(`  site      ${config.publicOrigin}`);
    console.log(`  brand     ${config.brand.site}`);
    console.log(`  database  ${path.relative(config.root, config.dbPath)}`);
    console.log(`  google    ${config.google.enabled ? 'enabled' : 'not configured (email sign-in works)'}`);
    console.log(`  billing   ${config.billingMode}`);
    console.log('');
  });

  // Local development: "localhost" often resolves to ::1 first, so answer there
  // too instead of making every request wait for the IPv4 fallback.
  let loopback6 = null;
  if (config.host === '127.0.0.1') {
    loopback6 = createServer();
    loopback6.on('error', () => { /* IPv6 unavailable - IPv4 still works */ });
    loopback6.listen(config.port, '::1');
  }

  const shutdown = () => {
    if (loopback6) loopback6.close();
    server.close(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  return server;
}

if (require.main === module) start();

module.exports = { createServer, start };
