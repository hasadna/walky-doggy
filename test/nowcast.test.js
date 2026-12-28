'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const NC = require('../src/nowcast');
const { decodePNG } = require('../src/png');

const fx = f => fs.readFileSync(path.join(__dirname, 'fixtures', f));
const grid = f => NC.gridFromRGBA(decodePNG(fx(f)).data);

test('parseIsraelTime handles winter, summer and the DST switch', () => {
    assert.equal(new Date(NC.parseIsraelTime('2026-12-06 19:55:00')).toISOString(), '2026-12-06T17:55:00.000Z');
    assert.equal(new Date(NC.parseIsraelTime('2026-07-01 12:00:00')).toISOString(), '2026-07-01T09:00:00.000Z');
    // Israel 2026: summer time starts Fri 27 Mar 02:00 → 03:00
    assert.equal(new Date(NC.parseIsraelTime('2026-03-27 01:30:00')).toISOString(), '2026-03-26T23:30:00.000Z');
    assert.equal(new Date(NC.parseIsraelTime('2026-03-27 04:00:00')).toISOString(), '2026-03-27T01:00:00.000Z');
    assert.ok(Number.isNaN(NC.parseIsraelTime('garbage')));
});

test('latLonToCell maps the image corners and is null-safe off the image', () => {
    const [[s, w], [n, e]] = NC.RADAR_BOUNDS;
    const nw = NC.latLonToCell(n, w), se = NC.latLonToCell(s, e);
    assert.ok(Math.abs(nw.x) < 1e-9 && Math.abs(nw.y) < 1e-9);
    assert.ok(Math.abs(se.x - NC.G) < 1e-9 && Math.abs(se.y - NC.G) < 1e-9);
    const g = new Float32Array(NC.G * NC.G);
    assert.equal(NC.forecast(g, 0, NC.NO_MOTION, 40, 20, 0, 3600000), null);
});

test('PNG decoder reads the IMS radar frames', () => {
    const png = decodePNG(fx('IMSRadar4GIS_202612061955_0.png'));
    assert.equal(png.w, 940);
    assert.equal(png.h, 940);
    assert.throws(() => decodePNG(Buffer.from('not a png')), /not a PNG/);
});

test('motion on a rainy day: east-north-east at roughly 50–60 km/h', () => {
    const a = grid('IMSRadar4GIS_202612061945_0.png'), b = grid('IMSRadar4GIS_202612061955_0.png');
    const ta = NC.parseIsraelTime('2026-12-06 19:45:00'), tb = NC.parseIsraelTime('2026-12-06 19:55:00');
    const m = NC.motion(b, tb, a, ta);
    const kmh = Math.hypot(m.vy, m.vx) * 60 * 1.23;
    assert.ok(m.vx > 0, 'moving east');
    assert.ok(m.vy <= 0, 'and a little north (y grows southwards)');
    assert.ok(kmh > 40 && kmh < 70, `speed ${kmh}`);
    assert.ok(m.field, 'per-block motion field');

    // Rain is reaching Jerusalem from the west: dry now, wet later in the hour
    const fc = NC.forecast(b, tb, m, 31.78, 35.2, tb, tb + 3600000);
    assert.equal(fc.slots.length, 12);
    assert.equal(fc.slots[0].p, 0);
    assert.ok(fc.slots[11].p > 0.5);
    assert.ok(fc.slots.every(s => s.src === 'radar' && s.end - s.start === 300000));
    // Beer Sheva stays dry
    assert.ok(NC.forecast(b, tb, m, 31.25, 34.79, tb, tb + 3600000).slots.every(s => s.p === 0));
});

test('no motion without an older frame or without echo', () => {
    const b = grid('IMSRadar4GIS_202612061955_0.png');
    assert.deepEqual(NC.motion(b, 1000, null, 0), NC.NO_MOTION);
    assert.deepEqual(NC.motion(new Float32Array(NC.G * NC.G), 600000, b, 0), NC.NO_MOTION);
});
