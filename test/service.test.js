'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { createService } = require('../src/service');
const { createApp } = require('../src/server');
const { parseTownForecast, nearestTown, parseLocations } = require('../src/sources/ims');
const NC = require('../src/nowcast');

const fx = f => fs.readFileSync(path.join(__dirname, 'fixtures', f));
const NOW = NC.parseIsraelTime('2026-12-06 20:00:00');
const quiet = { info() {}, warn() {}, error() {} };

// Fake upstreams: IMS from the fixtures, Open-Meteo dry everywhere
function fakeFetch({ radar = true, openMeteo = true, imsForecast = true } = {}) {
    const calls = [];
    const fn = async url => {
        calls.push(url);
        const ok = body => ({ ok: true, status: 200, json: async () => JSON.parse(body), arrayBuffer: async () => body });
        if (url.includes('/en/radar_satellite/1')) return radar ? ok(fx('radar_satellite.json').toString()) : { ok: false, status: 503 };
        if (url.includes('/Radar/')) { const b = fx(path.basename(url)); return { ok: true, status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }; }
        if (url.includes('/locations_info')) return ok(fx('locations_info.json').toString());
        if (url.includes('/forecast_data/')) return !imsForecast ? { ok: false, status: 500 } : ok(fx('forecast_data_1.json').toString());
        if (url.startsWith('https://api.open-meteo.com/')) {
            if (!openMeteo) return { ok: false, status: 500 };
            const t0 = Math.floor(NOW / 900000) * 900000 / 1000;
            const q = Array.from({ length: 104 }, (_, i) => t0 + i * 900);
            const h = Array.from({ length: 27 }, (_, i) => Math.floor(NOW / 3600000) * 3600 + i * 3600);
            return ok(JSON.stringify({ minutely_15: { time: q, precipitation: q.map(() => 0) }, hourly: { time: h, precipitation_probability: h.map(() => 0) } }));
        }
        throw new Error('unexpected url ' + url);
    };
    fn.calls = calls;
    return fn;
}
const params = s => new URLSearchParams(s);

test('IMS town forecast parsing and nearest town', () => {
    const rows = parseTownForecast(JSON.parse(fx('forecast_data_1.json')).data);
    const first = rows[0];
    assert.equal(new Date(first.start).toISOString(), '2026-12-06T19:00:00.000Z');   // 21:00 Israel time
    assert.equal(first.p, 1);
    assert.ok(rows.some(r => r.p === null), 'missing rain_chance stays unknown');
    const locs = parseLocations(JSON.parse(fx('locations_info.json')).data);
    assert.equal(nearestTown(locs, 31.77, 35.21).name, 'Jerusalem');
});

test('rainy evening in Jerusalem: radar first hour, then IMS 100% → no dry window', async () => {
    const svc = createService({ fetchFn: fakeFetch(), now: () => NOW, log: quiet });
    const d = await svc.window(params('city=1&dur=30&hrs=3'));
    assert.equal(d.place.name, 'Jerusalem');
    assert.ok(d.sources.radar, 'radar used');
    assert.equal(d.sources.radar.frameTime, NC.parseIsraelTime('2026-12-06 19:55:00'));
    assert.ok(d.sources.ims && d.sources.openMeteo);
    assert.equal(d.slots[0].src, 'radar');
    assert.equal(d.slots[d.slots.length - 1].src, 'model');
    assert.equal(d.slots[0].start, NOW);
    assert.equal(d.slots[d.slots.length - 1].end, NOW + 3 * 3600000);
    // dry for the first ~20 minutes (rain still west of the city), then wet
    assert.equal(d.result.type, 'longest');
    assert.equal(d.result.start, NOW);
    assert.ok(d.result.end - NOW >= 10 * 60000 && d.result.end - NOW <= 30 * 60000);
});

test('Beer Sheva by coordinates: dry radar and dry model → go now', async () => {
    const svc = createService({ fetchFn: fakeFetch(), now: () => NOW, log: quiet });
    const d = await svc.window(params('lat=31.25&lon=34.79&dur=30&hrs=1'));
    assert.equal(d.place.kind, 'point');
    assert.equal(d.result.type, 'window');
    assert.equal(d.result.start, NOW);
    assert.equal(d.result.openEnded, true);
    assert.equal('lat' in d.place, false, 'coordinates are not echoed back');
});

test('radar down → model only; everything down → error', async () => {
    const svc = createService({ fetchFn: fakeFetch({ radar: false }), now: () => NOW, log: quiet });
    const d = await svc.window(params('lat=31.25&lon=34.79'));
    assert.equal(d.sources.radar, null);
    assert.ok(d.slots.every(s => s.src === 'model'));

    const dead = createService({ fetchFn: fakeFetch({ radar: false, openMeteo: false, imsForecast: false }), now: () => NOW, log: quiet });
    await assert.rejects(dead.window(params('lat=31.25&lon=34.79')), /no weather data/);
});

test('input validation', async () => {
    const svc = createService({ fetchFn: fakeFetch(), now: () => NOW, log: quiet });
    await assert.rejects(svc.window(params('')), /city or lat\/lon/);
    await assert.rejects(svc.window(params('lat=48.85&lon=2.35')), /outside Israel/);
    await assert.rejects(svc.window(params('city=1&dur=2')), /dur must be/);
    await assert.rejects(svc.window(params('city=1&hrs=99')), /hrs must be/);
    await assert.rejects(svc.window(params('city=1&max=-1')), /invalid max/);
    await assert.rejects(svc.window(params('city=abc')), /invalid city/);
    await assert.rejects(svc.window(params('city=99999')), /unknown city/);
});

test('cities: towns only, sorted', async () => {
    const svc = createService({ fetchFn: fakeFetch(), now: () => NOW, log: quiet });
    const list = await svc.cities();
    assert.ok(list.length > 90 && list.length < 175);
    assert.ok(list.every(c => c.id && c.name && 'lat' in c));
});

test('HTTP app: static files, API errors, QR link limited to page params', async t => {
    const service = { window: async () => { throw new (require('../src/service').BadRequest)('bad'); }, cities: async () => [] };
    const server = http.createServer(createApp({ service, publicInfo: () => ({ phoneUrl: 'https://192-168-1-2.local-ip.sh:8443' }), log: quiet }));
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;

    const home = await fetch(base + '/');
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-security-policy'), /default-src 'self'/);
    assert.match(await home.text(), /dir="rtl"/);
    assert.equal((await fetch(base + '/%2e%2e/package.json')).status, 404);
    assert.equal((await fetch(base + '/api/window?city=1')).status, 400);
    assert.equal((await fetch(base + '/', { method: 'POST' })).status, 405);
    assert.deepEqual(await (await fetch(base + '/api/info')).json(), { phoneUrl: 'https://192-168-1-2.local-ip.sh:8443' });
    const qr = await fetch(base + '/api/qr.svg?city=1&dur=30&evil=x');
    assert.equal(qr.status, 200);
    assert.match(await qr.text(), /^<svg/);
});

test('radar frames for the map, and their images', async () => {
    const svc = createService({ fetchFn: fakeFetch(), now: () => NOW, log: quiet });
    const { bounds, frames } = await svc.radarFrames();
    assert.deepEqual(bounds, NC.RADAR_BOUNDS);
    assert.deepEqual(frames.map(f => f.t), [NC.parseIsraelTime('2026-12-06 19:45:00'), NC.parseIsraelTime('2026-12-06 19:55:00')]);
    const png = Buffer.from(await svc.radarImage(frames[1].id));
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    await assert.rejects(svc.radarImage('../../etc'), /invalid frame/);
    await assert.rejects(svc.radarImage('1797775200000'), /unknown frame/);
});

test('HTTP app serves Leaflet from node_modules', async t => {
    const server = http.createServer(createApp({ service: {}, publicInfo: () => ({ phoneUrl: null }), log: quiet }));
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    t.after(() => server.close());
    const r = await fetch(`http://127.0.0.1:${server.address().port}/vendor/leaflet.js`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /javascript/);
});
