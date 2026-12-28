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
const { createService } = require('./service');
const { api, reply, methodNotAllowed, notFound, PAGE_PARAMS } = require('./api');
const { tlsSource, isIPv4 } = require('./tls');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
// Third-party browser files served from node_modules
const LEAFLET = path.dirname(require.resolve('leaflet/dist/leaflet.js'));
const VENDOR = {
    '/vendor/leaflet.js': path.join(LEAFLET, 'leaflet.js'),
    '/vendor/leaflet.css': path.join(LEAFLET, 'leaflet.css'),
};

function createApp({ service, publicInfo = () => ({ phoneUrl: null }), log = console }) {
    function send(res, { status, headers, body }) {
        res.writeHead(status, headers);
        res.end(body);
    }

    function serveStatic(pathname, res, head) {
        const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
        const vendor = VENDOR[pathname];
        if (!vendor && !/^[a-zA-Z0-9_-]+(\.[a-z0-9]+)+$/.test(rel)) return send(res, notFound());
        const file = vendor || path.join(PUBLIC_DIR, rel);
        fs.readFile(file, (err, data) => {
            if (err) return send(res, notFound());
            const type = TYPES[path.extname(file)] || 'application/octet-stream';
            const cache = vendor ? 'public, max-age=86400' : rel === 'index.html' ? 'no-cache' : 'public, max-age=300';
            send(res, reply(200, head ? '' : data, type, { 'Cache-Control': cache }));
        });
    }

    return async (req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, methodNotAllowed());
        let url;
        try { url = new URL(req.url, 'http://x'); } catch (e) { return send(res, reply(400, 'Bad request', 'text/plain')); }
        if (url.pathname.startsWith('/api/')) return send(res, await api(url, { service, phoneUrl: publicInfo().phoneUrl, log }));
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
    const service = createService({ log });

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
