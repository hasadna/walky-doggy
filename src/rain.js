'use strict';
// Build one contiguous row of time slots from `now` to `now + horizon`, each with a rain chance p (0..1):
//   • Radar (5-min slots) up to the first quarter hour ≥ 60 min ahead: p = share of radar echo
//     around the point the rain will come from.
//   • After that, or when radar is unavailable (15-min slots): the most cautious of
//       – IMS hourly rain_chance for the nearest IMS town,
//       – Open-Meteo hourly precipitation probability,
//       – Open-Meteo 15-min amount: ≥ RAIN_MM in the slot lifts p to at least MODEL_WET_P.
// p is null when no source covers a slot; such slots never count as dry.

const NC = require('./nowcast');

const Q = 15 * 60000;
const RAIN_MM = 0.1;        // model: rain amount in a 15-min slot that counts as "rain expected"
const MODEL_WET_P = 0.5;

const covering = (list, t) => list?.find(r => r.start <= t && t < r.end);

function modelSlot(start, end, { om, imsHours }) {
    const ims = covering(imsHours, start)?.p ?? null;
    const omP = covering(om?.hourly, start)?.p ?? null;
    // the 15-min amounts sit on quarter hours: take every interval overlapping the slot
    const q = (om?.q15 || []).filter(r => r.start < end && r.end > start);
    const mm = q.length ? q.reduce((s, r) => Math.max(s, r.mm), 0) : null;
    const parts = [ims, omP, mm == null ? null : (mm >= RAIN_MM ? MODEL_WET_P : 0)].filter(v => v != null);
    return { start, end, p: parts.length ? Math.max(...parts) : null, src: 'model', ims, om: omP, mm };
}

// radar: { t, grid, motion } | null; om: Open-Meteo forecast | null; imsHours: IMS town rows | null
function buildSlots({ now, horizonMs, lat, lon, radar, om, imsHours }) {
    const end = now + horizonMs;
    const slots = [];
    let modelFrom = now, radarInfo = null;

    if (radar) {
        const radarEnd = Math.min(end, Math.ceil((now + NC.HORIZON_MIN * 60000) / Q) * Q);
        const first = Math.floor(now / (NC.SLOT_MIN * 60000)) * NC.SLOT_MIN * 60000;
        const fc = NC.forecast(radar.grid, radar.t, radar.motion, lat, lon, first, radarEnd);
        if (fc) {
            for (const s of fc.slots) slots.push({ ...s, start: Math.max(s.start, now), p: round(s.p) });
            modelFrom = radarEnd;
            radarInfo = { frameTime: radar.t, speedKmh: Math.round(fc.speedKmh), until: radarEnd };
        }
    }
    for (let t = modelFrom; t < end;) {
        const next = Math.min(end, (Math.floor(t / Q) + 1) * Q);
        const s = modelSlot(t, next, { om, imsHours });
        slots.push({ ...s, p: s.p == null ? null : round(s.p) });
        t = next;
    }
    return { slots: slots.filter(s => s.end > s.start), radar: radarInfo };
}

const round = p => Math.round(p * 1000) / 1000;

module.exports = { buildSlots, modelSlot, RAIN_MM, MODEL_WET_P };
