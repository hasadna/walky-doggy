'use strict';
// Walky Doggy web server: static Hebrew page + JSON API, on HTTP and (when configured) HTTPS.
//
// Env:
//   PORT=8080            HTTP port
//   HTTPS_PORT=8443      HTTPS port (only when a certificate is available)
//   HOST_IP              the host's LAN IP (the container can't see it); enables local-ip.sh HTTPS
//                        and the "open on phone" QR code
//   PUBLIC_HTTP_PORT / PUBLIC_HTTPS_PORT   ports as published on the host, if they differ
//   TLS=off              never serve HTTPS
//   CERT_FILE, KEY_FILE, PUBLIC_HOST       use your own certificate instead of local-ip.sh
//   DATA_DIR=./data      where downloaded certificates are kept
//   HTTP_SOCKET / HTTPS_SOCKET   also listen on these Unix sockets (used by run.sh: macOS blocks the
//                        Mac → container network for helpers without Local Network permission, so
//                        traffic comes in over published sockets and tools/relay.js instead)

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
const { createService, BadRequest } = require('./service');
const { tlsSource, isIPv4 } = require('./tls');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
const SECURITY_HEADERS = {
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: https://tile.openstreetmap.org; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',   // OSM tiles require a Referer
    'Permissions-Policy': 'geolocation=(self), camera=(), microphone=()',
};
// Query keys the page uses; the QR link carries only these
const PAGE_PARAMS = ['city', 'loc', 'lat', 'lon', 'dur', 'hrs', 'max'];
// Third-party browser files served from node_modules
const LEAFLET = path.dirname(require.resolve('leaflet/dist/leaflet.js'));
const VENDOR = {
    '/vendor/leaflet.js': path.join(LEAFLET, 'leaflet.js'),
    '/vendor/leaflet.css': path.join(LEAFLET, 'leaflet.css'),
};

function createApp({ service, publicInfo, log = console }) {
    const send = (res, status, body, type, extra = {}) => {
        res.writeHead(status, { 'Content-Type': type, ...SECURITY_HEADERS, ...extra });
        res.end(body);
    };
    const json = (res, status, obj, cache = 'no-store') => send(res, status, JSON.stringify(obj), 'application/json; charset=utf-8', { 'Cache-Control': cache });

    async function api(route, params, res) {
        try {
            if (route === '/api/window') return json(res, 200, await service.window(params));
            if (route === '/api/cities') return json(res, 200, await service.cities(), 'public, max-age=3600');
            if (route === '/api/info') return json(res, 200, { phoneUrl: publicInfo().phoneUrl });
            if (route === '/api/radar') return json(res, 200, await service.radarFrames(), 'public, max-age=60');
            const frame = /^\/api\/radar\/(\d{13})\.png$/.exec(route);
            if (frame) return send(res, 200, await service.radarImage(frame[1]), 'image/png', { 'Cache-Control': 'public, max-age=86400, immutable' });
            if (route === '/api/qr.svg') {
                const base = publicInfo().phoneUrl;
                if (!base) return json(res, 404, { error: 'no phone URL (HOST_IP not set)' });
                const q = new URLSearchParams();
                for (const k of PAGE_PARAMS) if (params.has(k)) q.set(k, params.get(k).slice(0, 32));
                const url = base + '/' + (q.size ? '?' + q : '');
                const svg = await QRCode.toString(url, { type: 'svg', margin: 2, errorCorrectionLevel: 'M' });
                return send(res, 200, svg, 'image/svg+xml', { 'Cache-Control': 'no-store' });
            }
            return json(res, 404, { error: 'not found' });
        } catch (e) {
            if (e instanceof BadRequest) return json(res, 400, { error: e.message });
            log.error(`${route}: ${e.stack || e}`);
            return json(res, 503, { error: 'weather data unavailable, try again soon' });
        }
    }

    function serveStatic(pathname, res, head) {
        if (VENDOR[pathname]) {
            return fs.readFile(VENDOR[pathname], (err, data) => err ? send(res, 404, 'Not found', 'text/plain')
                : send(res, 200, head ? '' : data, TYPES[path.extname(pathname)], { 'Cache-Control': 'public, max-age=86400' }));
        }
        let rel = pathname === '/' ? 'index.html' : pathname.slice(1);
        if (!/^[a-zA-Z0-9_-]+(\.[a-z0-9]+)+$/.test(rel)) return send(res, 404, 'Not found', 'text/plain');
        const file = path.join(PUBLIC_DIR, rel);
        fs.readFile(file, (err, data) => {
            if (err) return send(res, 404, 'Not found', 'text/plain');
            const type = TYPES[path.extname(file)] || 'application/octet-stream';
            send(res, 200, head ? '' : data, type, { 'Cache-Control': rel === 'index.html' ? 'no-cache' : 'public, max-age=300' });
        });
    }

    return (req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', 'text/plain', { Allow: 'GET, HEAD' });
        let url;
        try { url = new URL(req.url, 'http://x'); } catch (e) { return send(res, 400, 'Bad request', 'text/plain'); }
        if (url.pathname.startsWith('/api/')) return api(url.pathname, url.searchParams, res);
        return serveStatic(url.pathname, res, req.method === 'HEAD');
    };
}

// Listen on a Unix socket (removing a stale one first); the relay on the host must be able to connect
async function listenSocket(server, file, log) {
    try { fs.unlinkSync(file); } catch (e) { /* not there */ }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    server.requestTimeout = 30000;
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(file, resolve); });
    fs.chmodSync(file, 0o666);
    log.info(`      and on socket ${file}`);
}

async function main() {
    const env = process.env;
    const port = Number(env.PORT || 8080), httpsPort = Number(env.HTTPS_PORT || 8443);
    const hostIp = isIPv4(env.HOST_IP) ? env.HOST_IP : null;
    const log = console;
    const service = createService({ fetchFn: (url, init = {}) => fetch(url, { signal: AbortSignal.timeout(15000), ...init }), log });

    let tlsHost = null;
    const publicInfo = () => {
        if (tlsHost) return { phoneUrl: `https://${tlsHost}:${env.PUBLIC_HTTPS_PORT || httpsPort}` };
        if (hostIp) return { phoneUrl: `http://${hostIp}:${env.PUBLIC_HTTP_PORT || port}` };
        return { phoneUrl: null };
    };
    const app = createApp({ service, publicInfo, log });

    const httpServer = http.createServer(app);
    httpServer.requestTimeout = 30000;
    await new Promise(r => httpServer.listen(port, '0.0.0.0', r));
    log.info(`HTTP  on port ${port}`);
    if (env.HTTP_SOCKET) await listenSocket(http.createServer(app), env.HTTP_SOCKET, log);

    const tls = tlsSource({ env, dataDir: env.DATA_DIR || path.join(__dirname, '..', 'data'), log });
    if (tls) {
        const pair = await tls.getPair();
        if (pair) {
            const server = https.createServer({ cert: pair.cert, key: pair.key }, app);
            server.requestTimeout = 30000;
            await new Promise(r => server.listen(httpsPort, '0.0.0.0', r));
            let sockServer = null;
            if (env.HTTPS_SOCKET) {
                sockServer = https.createServer({ cert: pair.cert, key: pair.key }, app);
                await listenSocket(sockServer, env.HTTPS_SOCKET, log);
            }
            tls.startRefresh(p => {
                for (const s of [server, sockServer]) if (s) s.setSecureContext({ cert: p.cert, key: p.key });
                log.info('TLS: certificate reloaded');
            });
            tlsHost = tls.host;
            log.info(`HTTPS on port ${httpsPort} as ${tls.host} (certificate valid to ${pair.validTo})`);
        } else {
            log.warn('TLS: no certificate, serving HTTP only (city selection works; "my location" on a phone needs HTTPS)');
        }
    }

    log.info(`\n  On this computer:  http://localhost:${env.PUBLIC_HTTP_PORT || port}`);
    const { phoneUrl } = publicInfo();
    if (phoneUrl) {
        log.info(`  On your phone:     ${phoneUrl}\n`);
        log.info(await QRCode.toString(phoneUrl, { type: 'terminal', small: true }));
    } else {
        log.info('  (set HOST_IP to get a link and QR code for your phone)\n');
    }

    const stop = () => { httpServer.close(); process.exit(0); };
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
}

if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });

module.exports = { createApp, PAGE_PARAMS };
