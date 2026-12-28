'use strict';
// Find the rainless window.
// A slot is dry when its rain chance p is known and p ≤ maxP. A window must lie entirely
// inside the slots (i.e. inside the requested horizon).
//
// Result:
//   { type: 'window',  start, end, runEnd, openEnded }  earliest start of a dry stretch ≥ durMin;
//                                                       runEnd = when rain is expected back,
//                                                       openEnded = still dry at the horizon
//   { type: 'longest', start, end, openEnded }         no stretch is long enough: the longest one
//   { type: 'none' }                                   not a single dry slot

const isDry = (s, maxP) => s.p != null && s.p <= maxP;

function dryRuns(slots, maxP) {
    const runs = [];
    for (let i = 0; i < slots.length; i++) {
        if (!isDry(slots[i], maxP)) continue;
        let j = i;
        while (j + 1 < slots.length && isDry(slots[j + 1], maxP) && slots[j + 1].start === slots[j].end) j++;
        runs.push({ start: slots[i].start, end: slots[j].end, openEnded: j === slots.length - 1 });
        i = j;
    }
    return runs;
}

function findWindow(slots, { durMin, maxP }) {
    const need = durMin * 60000;
    const runs = dryRuns(slots, maxP);
    const fit = runs.find(r => r.end - r.start >= need);
    if (fit) return { type: 'window', start: fit.start, end: fit.start + need, runEnd: fit.end, openEnded: fit.openEnded };
    if (!runs.length) return { type: 'none' };
    // longest; on a tie the earliest
    const best = runs.reduce((a, b) => (b.end - b.start > a.end - a.start ? b : a));
    return { type: 'longest', start: best.start, end: best.end, openEnded: best.openEnded };
}

module.exports = { findWindow, dryRuns, isDry };
