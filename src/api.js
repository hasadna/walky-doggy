'use strict';
// The Node server and Cloudflare Worker share the API. Bodies are strings or PNG buffers.
const QRCode = require('qrcode');
const { BadRequest } = require('./service');

const SECURITY_HEADERS = {
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: https://tile.openstreetmap.org; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',   // OSM tiles require a Referer
    'Permissions-Policy': 'geolocation=(self), camera=(), microphone=()',
};
// Query keys the page uses; the QR link carries only these
const PAGE_PARAMS = ['city', 'loc', 'lat', 'lon', 'dur', 'hrs', 'max'];

function reply(status, body, type, extra = {}) {
    return { status, body, headers: { 'Content-Type': type, ...SECURITY_HEADERS, ...extra } };
}

const methodNotAllowed = () => reply(405, 'Method not allowed', 'text/plain', { Allow: 'GET, HEAD' });
const notFound = () => reply(404, 'Not found', 'text/plain');
const json = (status, obj, cache = 'no-store') => reply(status, JSON.stringify(obj), 'application/json; charset=utf-8', { 'Cache-Control': cache });
const unavailable = () => json(503, { error: 'weather data unavailable, try again soon' });

async function api({ pathname: route, searchParams: params }, { service, phoneUrl, log = console }) {
    try {
        if (route === '/api/window') return json(200, await service.window(params));
        if (route === '/api/cities') return json(200, await service.cities(), 'public, max-age=3600');
        if (route === '/api/info') return json(200, { phoneUrl });
        if (route === '/api/radar') return json(200, await service.radarFrames(), 'public, max-age=60');
        const frame = /^\/api\/radar\/(\d{13})\.png$/.exec(route);
        if (frame) return reply(200, await service.radarImage(frame[1]), 'image/png', { 'Cache-Control': 'public, max-age=86400, immutable' });
        if (route === '/api/qr.svg') {
            if (!phoneUrl) return json(404, { error: 'no phone URL (HOST_IP not set)' });
            const q = new URLSearchParams();
            for (const k of PAGE_PARAMS) if (params.has(k)) q.set(k, params.get(k).slice(0, 32));
            const url = phoneUrl + '/' + (q.size ? '?' + q : '');
            const svg = await QRCode.toString(url, { type: 'svg', margin: 2, errorCorrectionLevel: 'M' });
            return reply(200, svg, 'image/svg+xml', { 'Cache-Control': 'no-store' });
        }
        return json(404, { error: 'not found' });
    } catch (e) {
        if (e instanceof BadRequest) return json(400, { error: e.message });
        log.error(`${route}: ${e.stack || e}`);
        return unavailable();
    }
}

module.exports = { api, reply, methodNotAllowed, notFound, unavailable, SECURITY_HEADERS, PAGE_PARAMS };
