'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { findWindow, dryRuns } = require('../src/window');
const { buildSlots, modelSlot } = require('../src/rain');

const M = 60000;
// slots from a list of p values (5-min slots starting at t=0)
const row = (ps, len = 5) => ps.map((p, i) => ({ start: i * len * M, end: (i + 1) * len * M, p }));

test('dry now and long enough → window starts now', () => {
    const r = findWindow(row([0, 0, 0, 0, 0, 0, 0.5]), { durMin: 30, maxP: 0.1 });
    assert.deepEqual(r, { type: 'window', start: 0, end: 30 * M, runEnd: 30 * M, openEnded: false });
});

test('earliest dry stretch that is long enough, skipping a short gap', () => {
    const r = findWindow(row([0.9, 0, 0, 0.5, 0.05, 0.1, 0, 0, 0, 0, 0]), { durMin: 25, maxP: 0.1 });
    assert.equal(r.type, 'window');
    assert.equal(r.start, 20 * M);
    assert.equal(r.end, 45 * M);
    assert.equal(r.runEnd, 55 * M);
    assert.equal(r.openEnded, true);
});

test('threshold: p equal to maxP counts as dry; strict 0 rejects any chance', () => {
    assert.equal(findWindow(row([0.1, 0.1]), { durMin: 10, maxP: 0.1 }).type, 'window');
    assert.equal(findWindow(row([0.05, 0, 0]), { durMin: 15, maxP: 0 }).type, 'longest');
});

test('no stretch long enough → the longest one (earliest on a tie)', () => {
    const r = findWindow(row([0, 1, 0, 0, 1, 0, 0, 1]), { durMin: 30, maxP: 0.1 });
    assert.deepEqual(r, { type: 'longest', start: 10 * M, end: 20 * M, openEnded: false });
});

test('all wet, or unknown data → none', () => {
    assert.deepEqual(findWindow(row([1, 0.5, 0.2]), { durMin: 5, maxP: 0.1 }), { type: 'none' });
    assert.deepEqual(findWindow(row([null, null]), { durMin: 5, maxP: 0.1 }), { type: 'none' });
});

test('dry runs follow mixed 5-min and 15-min slots', () => {
    const slots = [...row([0, 0]), { start: 10 * M, end: 25 * M, p: 0 }, { start: 25 * M, end: 40 * M, p: 0.4 }];
    assert.deepEqual(dryRuns(slots, 0.1), [{ start: 0, end: 25 * M, openEnded: false }]);
});

test('model slot: the most cautious source wins; Open-Meteo amounts cover the preceding 15 min', () => {
    const H = 3600000;
    const om = {
        hourly: [{ start: 0, end: H, p: 0.05 }],
        q15: [{ start: 0, end: 15 * M, mm: 0 }, { start: 15 * M, end: 30 * M, mm: 0.3 }],
    };
    const imsHours = [{ start: 0, end: H, p: 0.2 }];
    assert.equal(modelSlot(0, 15 * M, { om, imsHours }).p, 0.2);
    assert.equal(modelSlot(15 * M, 30 * M, { om, imsHours }).p, 0.5);       // 0.3 mm expected
    assert.equal(modelSlot(0, 15 * M, { om, imsHours: null }).p, 0.05);
    assert.equal(modelSlot(2 * H, 2 * H + 15 * M, { om, imsHours }).p, null);
});

test('buildSlots without radar: model slots from now on quarter hours, trimmed at both ends', () => {
    const now = 7 * M, H = 3600000;
    const om = { hourly: [{ start: 0, end: 2 * H, p: 0 }], q15: [] };
    const { slots, radar } = buildSlots({ now, horizonMs: H, lat: 32, lon: 35, radar: null, om, imsHours: null });
    assert.equal(radar, null);
    assert.equal(slots[0].start, now);
    assert.equal(slots[0].end, 15 * M);
    assert.equal(slots[slots.length - 1].end, now + H);
    for (let i = 1; i < slots.length; i++) assert.equal(slots[i].start, slots[i - 1].end);
});
