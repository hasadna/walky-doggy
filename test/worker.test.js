'use strict';
const { test, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const QRCode = require('qrcode');
const { createTestHarness } = require('wrangler');
const { SECURITY_HEADERS } = require('../src/api');
const { israelOffsetHours } = require('../src/nowcast');

const server = createTestHarness({ root: path.join(__dirname, '..'), workers: [{ configPath: 'wrangler.jsonc' }] });
const fixture = file => fs.readFileSync(path.join(__dirname, 'fixtures', file));
const evictWeather = () => server.getWorker().evictDurableObject('WEATHER', { name: 'israel' });

// Wrangler routes outbound fetches from the local runtime through Node's fetch.
// Move the recorded frames to the current hour so workerd sees fresh radar data.
function upstream(input) {
    const { hostname, pathname } = new URL(input);
    if (hostname === 'ims.gov.il') {
        if (pathname === '/he/locations_info') return new Response(fixture('locations_info.json'));
        if (pathname === '/en/forecast_data/1') return new Response(fixture('forecast_data_1.json'));
        if (pathname === '/en/radar_satellite/1') {
            const list = JSON.parse(fixture('radar_satellite.json'));
            const now = Date.now();
            list.data.types.IMSRadar.forEach((frame, i) => {
                const t = now - (15 - 10 * i) * 60000;
                frame.forecast_time = new Date(t + israelOffsetHours(t) * 3600000).toISOString().slice(0, 19);
            });
            return Response.json(list);
        }
        if (pathname.startsWith('/Radar/')) return new Response(fixture(path.basename(pathname)));
    }
    if (hostname === 'api.open-meteo.com') {
        return Response.json({ hourly: { time: [Math.floor(Date.now() / 1000) + 3600], precipitation_probability: [0] } });
    }
    throw new Error('Unexpected request ' + input);
}

before(async () => {
    mock.method(globalThis, 'fetch', upstream);
    await server.listen();
});
after(async () => {
    await server.close();
    mock.restoreAll();
});

test('Workers Static Assets serves the Hebrew page and local Leaflet with the same security headers', async () => {
    const home = await server.fetch('/?city=1');
    assert.equal(home.status, 200);
    assert.match(await home.text(), /dir="rtl"/);
    for (const [key, value] of Object.entries(SECURITY_HEADERS)) assert.equal(home.headers.get(key), value);
    assert.equal(home.headers.get('cache-control'), 'no-cache');
    for (const file of ['/app.js', '/style.css', '/icon.svg', '/hasadna-logo.png', '/vendor/leaflet.js', '/vendor/leaflet.css']) {
        const r = await server.fetch(file);
        assert.equal(r.status, 200, file);
        assert.match(r.headers.get('cache-control'), /public/);
        assert.ok((await r.text()).length);
    }
    assert.equal((await server.fetch('/package.json')).status, 404);
    assert.equal((await server.fetch('/_headers')).status, 404);
    assert.equal((await server.fetch('/src/server.js')).status, 404);
    assert.match(await (await server.fetch('/vendor/leaflet.LICENSE.txt')).text(), /Copyright/);
    assert.equal((await server.fetch('/', { method: 'POST' })).status, 405);
});

test('Worker phone URL and QR code use the incoming HTTPS origin and only page settings', async () => {
    const worker = server.getWorker();
    const origin = 'https://walky-doggy.example.org';
    const info = await worker.fetch(origin + '/api/info', { headers: { 'X-Forwarded-Host': 'other.example.org' } });
    assert.deepEqual(await info.json(), { phoneUrl: origin });
    const qr = await worker.fetch(origin + '/api/qr.svg?dur=30&city=1&other=bad');
    assert.equal(qr.headers.get('content-type'), 'image/svg+xml');
    assert.equal(qr.headers.get('cache-control'), 'no-store');
    assert.equal(await qr.text(), await QRCode.toString(origin + '/?city=1&dur=30', { type: 'svg', margin: 2, errorCorrectionLevel: 'M' }));
});

test('Worker preserves HEAD, method restrictions and JSON errors', async () => {
    const head = await server.fetch('/api/info', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
    assert.equal(head.headers.get('cache-control'), 'no-store');
    const post = await server.fetch('/api/window', { method: 'POST' });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get('allow'), 'GET, HEAD');
    const bad = await server.fetch('/api/window?city=no');
    assert.equal(bad.status, 400);
    assert.deepEqual(await bad.json(), { error: 'invalid city' });
    assert.equal((await server.fetch('/api/unknown')).status, 404);
});

test('concurrent Worker requests share weather data, decode radar PNGs and serve map frames', async t => {
    t.after(evictWeather);
    globalThis.fetch.mock.resetCalls();
    const [cities, radar, forecast] = await Promise.all([
        server.fetch('/api/cities'), server.fetch('/api/radar'), server.fetch('/api/window?city=1&hrs=3'),
    ]);
    assert.ok((await cities.json()).some(c => c.id === 1 && c.name === 'Jerusalem'));
    const { frames } = await radar.json();
    assert.equal(frames.length, 2);
    assert.equal(forecast.headers.get('cache-control'), 'no-store');
    const data = await forecast.json();
    assert.ok(data.sources.radar && data.sources.ims && data.sources.openMeteo);
    assert.equal(data.slots[0].src, 'radar');
    assert.equal(data.slots.at(-1).src, 'model');
    const images = new Set();
    for (const frame of frames) {
        const image = await server.fetch('/api/radar/' + frame.id + '.png');
        assert.equal(image.headers.get('content-type'), 'image/png');
        assert.match(image.headers.get('cache-control'), /immutable/);
        images.add(Buffer.from(await image.arrayBuffer()));
    }
    assert.deepEqual(images, new Set([fixture('IMSRadar4GIS_202612061945_0.png'), fixture('IMSRadar4GIS_202612061955_0.png')]));
    const calls = globalThis.fetch.mock.calls.map(c => c.arguments[0]);
    assert.equal(calls.filter(url => url.endsWith('/locations_info')).length, 1);
    assert.equal(calls.filter(url => url.endsWith('/radar_satellite/1')).length, 1);
});

test('after eviction an upstream outage gives a retryable, uncached JSON error', { timeout: 5000 }, async t => {
    assert.equal((await server.fetch('/api/cities')).status, 200);
    t.after(evictWeather);
    await evictWeather();
    globalThis.fetch.mock.mockImplementationOnce(() => new Response(null, { status: 503 }));
    const r = await server.fetch('/api/cities');
    assert.equal(r.status, 503);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await r.json(), { error: 'weather data unavailable, try again soon' });
    assert.equal((await server.fetch('/api/cities')).status, 200);
});
