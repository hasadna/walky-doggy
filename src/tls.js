'use strict';
// HTTPS for local use, so a phone on the same Wi-Fi gets a trusted padlock (browsers only allow
// geolocation on HTTPS pages or on localhost).
//
// local-ip.sh resolves "<a-b-c-d>.local-ip.sh" to the IP a.b.c.d and publishes a real (Let's Encrypt)
// wildcard certificate for *.local-ip.sh — together with its private key. That is fine for testing
// on a home network, NOT for production: anyone can use that key to impersonate those names.
//
// Or bring your own: CERT_FILE + KEY_FILE (+ PUBLIC_HOST) env vars.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const LOCAL_IP_SH = 'https://local-ip.sh';
const REFRESH_MS = 24 * 3600 * 1000;
const MIN_VALID_MS = 3 * 24 * 3600 * 1000;    // re-download when a cached cert has less than this left

const isIPv4 = s => /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(String(s || ''));
const localIpHost = ip => ip.replace(/\./g, '-') + '.local-ip.sh';

// Returns { cert, key } if the pair is usable for `host` and valid for at least minValidMs, else null.
function checkPair(cert, key, host, nowMs = Date.now(), minValidMs = 0) {
    try {
        const x = new crypto.X509Certificate(cert);
        if (!x.checkHost(host)) return null;
        if (Date.parse(x.validTo) - nowMs < minValidMs || Date.parse(x.validFrom) > nowMs) return null;
        if (!x.checkPrivateKey(crypto.createPrivateKey(key))) return null;
        return { cert, key, validTo: x.validTo };
    } catch (e) {
        return null;
    }
}

async function download(fetchFn) {
    const get = async f => {
        const r = await fetchFn(`${LOCAL_IP_SH}/${f}`, { signal: AbortSignal.timeout(15000) });
        if (!r.ok) throw new Error(`local-ip.sh ${f}: HTTP ${r.status}`);
        return r.text();
    };
    const [cert, key] = await Promise.all([get('server.pem'), get('server.key')]);
    return { cert, key };
}

// → { host, getPair(): Promise<pair|null>, startRefresh(onNew) } or null when TLS isn't configured
function tlsSource({ env = process.env, dataDir, fetchFn = globalThis.fetch, log = console } = {}) {
    if (env.TLS === 'off') return null;
    if (env.CERT_FILE && env.KEY_FILE) {
        const host = env.PUBLIC_HOST || (isIPv4(env.HOST_IP) ? env.HOST_IP : 'localhost');
        const read = async () => {
            const pair = { cert: fs.readFileSync(env.CERT_FILE, 'utf8'), key: fs.readFileSync(env.KEY_FILE, 'utf8') };
            return checkPair(pair.cert, pair.key, host) || (log.warn(`TLS: ${env.CERT_FILE} does not match ${host} or has expired`), null);
        };
        return { host, getPair: read, startRefresh: onNew => setInterval(async () => { const p = await read().catch(() => null); if (p) onNew(p); }, REFRESH_MS).unref() };
    }
    if (!isIPv4(env.HOST_IP)) return null;

    const host = localIpHost(env.HOST_IP);
    const dir = path.join(dataDir, 'certs');
    const certPath = path.join(dir, 'local-ip.sh.pem'), keyPath = path.join(dir, 'local-ip.sh.key');
    const cached = () => {
        try { return checkPair(fs.readFileSync(certPath, 'utf8'), fs.readFileSync(keyPath, 'utf8'), host); }
        catch (e) { return null; }
    };
    async function getPair({ force = false } = {}) {
        const have = cached();
        if (have && !force && checkPair(have.cert, have.key, host, Date.now(), MIN_VALID_MS)) return have;
        try {
            const { cert, key } = await download(fetchFn);
            const pair = checkPair(cert, key, host, Date.now(), 1);
            if (!pair) throw new Error('downloaded certificate is not valid for ' + host);
            try {
                fs.mkdirSync(dir, { recursive: true });
                fs.writeFileSync(certPath, cert);
                fs.writeFileSync(keyPath, key, { mode: 0o600 });
            } catch (e) {
                log.warn(`TLS: could not cache the certificate in ${dir} (${e.code || e.message})`);
            }
            return pair;
        } catch (e) {
            log.warn(`TLS: ${e.message}${have ? ' (keeping the cached certificate)' : ''}`);
            return have;
        }
    }
    function startRefresh(onNew) {
        let last = null;
        setInterval(async () => {
            const p = await getPair({ force: true });
            if (p && p.cert !== last) { last = p.cert; onNew(p); }
        }, REFRESH_MS).unref();
    }
    return { host, getPair, startRefresh };
}

module.exports = { tlsSource, checkPair, isIPv4, localIpHost };
