'use strict';
// Radar nowcast: where will the rain on the IMS radar be in the next ~60 minutes?
//
// Adapted from js/nowcast.js of israeliWeather2day by Amir-Yu
// (https://github.com/Amir-Yu/israeliWeather2day), MIT License, Copyright (c) 2026 Amir-Yu.
// See THIRD_PARTY_NOTICES.md. Changes here: Node module only, no DOM or text code, "now" is a
// parameter instead of Date.now(), and each slot carries the echo share as a rain chance.
//
// Method (advection / "Lagrangian persistence" nowcasting, TREC-style block matching):
//  1. Radar PNG → rain-rate grid, 2×2 max-pooled (~1.2 km cells).
//  2. Motion = the shift that best overlaps an older frame's echo onto the latest one,
//     refined per ~30 km block and smoothed.
//  3. Rain at the spot in L minutes ≈ rain now at the point found by tracing the motion back
//     from the spot for L minutes. The share of echo cells in a box around that point
//     (growing with L) is the slot's rain chance.

// IMSRadar image bounds [[south, west], [north, east]], from ims.gov.il (set_satellite_radar_on_map)
const RADAR_BOUNDS = [[29.4468656950938161, 31.7662931774178858], [34.5318966003582659, 37.8648132475530090]];
const SIZE = 940;          // IMSRadar PNGs are 940×940, Web Mercator over RADAR_BOUNDS
const G = SIZE / 2;        // working grid (470 × 470)
const HORIZON_MIN = 60;    // radar extrapolation is only trusted this far ahead
const SLOT_MIN = 5;
const BLOCK = 24, BLOCK_R = 6, BLOCK_MIN = 60, BLOCK_SMOOTH = 1;
const NO_MOTION = Object.freeze({ vy: 0, vx: 0 });

// ── Israel time ──────────────────────────────────────────────────────
const israelFormat = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Jerusalem', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});
function israelOffsetHours(utcMs) {
    const p = {};
    for (const { type, value } of israelFormat.formatToParts(new Date(utcMs))) p[type] = value;
    const wall = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
    return Math.round((wall - utcMs) / 3600000);
}
// "YYYY-MM-DD HH:MM:SS" in Israel local time → UTC ms
function parseIsraelTime(str) {
    const wall = new Date(String(str).trim().replace(' ', 'T') + 'Z').getTime();
    if (!Number.isFinite(wall)) return NaN;
    let utc = wall - israelOffsetHours(wall - 2 * 3600000) * 3600000;
    utc = wall - israelOffsetHours(utc) * 3600000;        // right side of a DST switch
    return utc;
}

// ── Radar image → grid ───────────────────────────────────────────────
// Colour → rough rain rate (mm/h): teal/blue light · green moderate · yellow heavy · red very heavy
function rateOf(r, g, b) {
    if (r > 200 && g < 140) return 30;
    if (r > 150) return 12;
    if (b > g * 0.85) return 1;
    return 4;
}
function gridFromRGBA(px) {
    const g = new Float32Array(G * G);
    for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
            const i = (y * SIZE + x) * 4;
            if (px[i + 3] < 128) continue;
            const r = rateOf(px[i], px[i + 1], px[i + 2]);
            const k = (y >> 1) * G + (x >> 1);
            if (r > g[k]) g[k] = r;
        }
    }
    return g;
}

function latLonToCell(lat, lon) {
    const [[s, w], [n, e]] = RADAR_BOUNDS;
    const merc = la => Math.log(Math.tan(Math.PI / 4 + la * Math.PI / 360));
    return { x: (lon - w) / (e - w) * G, y: (merc(n) - merc(lat)) / (merc(n) - merc(s)) * G };
}

// ── Motion ───────────────────────────────────────────────────────────
// Best shift (dy, dx) mapping echo of `a` onto `b` within ±R cells (step `step`) around (cy, cx).
// Score = overlap / union of echo; only cells of `b` inside box [y0,y1)×[x0,x1) are compared.
function bestShift(a, b, n, R, step, cy = 0, cx = 0, box = [0, n, 0, n]) {
    let best = { dy: cy, dx: cx, score: -1, uni: 0 };
    const m = Math.abs(cy) + Math.abs(cx) + R + 1;
    const y0 = Math.max(m, box[0]), y1 = Math.min(n - m, box[1]);
    const x0 = Math.max(m, box[2]), x1 = Math.min(n - m, box[3]);
    for (let dy = cy - R; dy <= cy + R; dy += step) {
        for (let dx = cx - R; dx <= cx + R; dx += step) {
            let inter = 0, uni = 0;
            for (let y = y0; y < y1; y += step) {
                const ro = (y - dy) * n - dx, rb = y * n;
                for (let x = x0; x < x1; x += step) {
                    const ea = a[ro + x] > 0, eb = b[rb + x] > 0;
                    if (ea && eb) inter++;
                    if (ea || eb) uni++;
                }
            }
            const score = uni ? inter / uni : 0;
            if (score > best.score) best = { dy, dx, score, uni };
        }
    }
    return best;
}

// Motion in cells/minute between gridOld (tOldMs) and gridNow (tNowMs).
function motion(gridNow, tNowMs, gridOld, tOldMs) {
    const spanMin = (tNowMs - tOldMs) / 60000;
    if (!gridOld || spanMin <= 0 || !gridNow.some(v => v > 0)) return NO_MOTION;
    const c = bestShift(gridOld, gridNow, G, 24, 3);
    const f = bestShift(gridOld, gridNow, G, 2, 1, c.dy, c.dx);
    if (!(f.score > 0.2)) return NO_MOTION;
    const result = { vy: f.dy / spanMin, vx: f.dx / spanMin };
    const nb = Math.ceil(G / BLOCK), pad = BLOCK >> 1;
    let dy = new Float32Array(nb * nb).fill(f.dy), dx = new Float32Array(nb * nb).fill(f.dx);
    const w = new Float32Array(nb * nb);
    for (let by = 0; by < nb; by++) {
        for (let bx = 0; bx < nb; bx++) {
            const box = [by * BLOCK - pad, (by + 1) * BLOCK + pad, bx * BLOCK - pad, (bx + 1) * BLOCK + pad];
            const bc = bestShift(gridOld, gridNow, G, BLOCK_R, 2, f.dy, f.dx, box);
            if (bc.uni * 4 < BLOCK_MIN || bc.score <= 0.2) continue;
            const bf = bestShift(gridOld, gridNow, G, 1, 1, bc.dy, bc.dx, box);
            if (bf.uni < BLOCK_MIN || bf.score <= 0.2) continue;
            const k = by * nb + bx;
            dy[k] = bf.dy; dx[k] = bf.dx; w[k] = 1;
        }
    }
    if (!w.some(v => v)) return result;
    for (let pass = 0; pass < BLOCK_SMOOTH; pass++) {
        const ny = new Float32Array(nb * nb), nx = new Float32Array(nb * nb);
        for (let by = 0; by < nb; by++) {
            for (let bx = 0; bx < nb; bx++) {
                let sy = 0, sx = 0, sw = 0;
                for (let j = Math.max(0, by - 1); j <= Math.min(nb - 1, by + 1); j++) {
                    for (let i = Math.max(0, bx - 1); i <= Math.min(nb - 1, bx + 1); i++) {
                        const k = j * nb + i, wt = (j === by && i === bx ? 2 : 1) * (w[k] ? 1 : 0.5);
                        sy += dy[k] * wt; sx += dx[k] * wt; sw += wt;
                    }
                }
                ny[by * nb + bx] = sy / sw; nx[by * nb + bx] = sx / sw;
            }
        }
        dy = ny; dx = nx;
    }
    for (let k = 0; k < nb * nb; k++) { dy[k] /= spanMin; dx[k] /= spanMin; }
    result.field = { nb, vy: dy, vx: dx };
    return result;
}

// Motion at cell (y, x): the overall one, or bilinear between block centres
function motionAt(m, y, x) {
    const F = m.field;
    if (!F) return m;
    const fy = Math.min(F.nb - 1, Math.max(0, y / BLOCK - 0.5)), fx = Math.min(F.nb - 1, Math.max(0, x / BLOCK - 0.5));
    const j = Math.min(F.nb - 2, Math.floor(fy)), i = Math.min(F.nb - 2, Math.floor(fx)), ty = fy - j, tx = fx - i;
    const at = A => (A[j * F.nb + i] * (1 - tx) + A[j * F.nb + i + 1] * tx) * (1 - ty)
        + (A[(j + 1) * F.nb + i] * (1 - tx) + A[(j + 1) * F.nb + i + 1] * tx) * ty;
    return { vy: at(F.vy), vx: at(F.vx) };
}

// 5-min slots for (lat, lon) from startMs to endMs (ms). Returns null if the spot is off the image.
// Slot: { start, end, p (0..1 share of echo around the source point), mmh (mean rate where echo), src }
function forecast(gridNow, tNowMs, m, lat, lon, startMs, endMs) {
    const { x, y } = latLonToCell(lat, lon);
    if (!(x >= 0 && x < G && y >= 0 && y < G)) return null;
    const slots = [];
    let py = y, px = x, traced = 0;
    for (let t = startMs; t < endMs; t += SLOT_MIN * 60000) {
        const lead = (t + SLOT_MIN * 30000 - tNowMs) / 60000;      // minutes past the frame, mid-slot
        while (traced < lead) {
            const dt = Math.min(1, lead - traced), v = motionAt(m, py, px);
            py -= v.vy * dt; px -= v.vx * dt; traced += dt;
        }
        const sy = Math.round(py), sx = Math.round(px);
        const r = 2 + Math.floor(Math.max(0, lead) / 20);           // 2–5 cells (~3–7 km)
        let echo = 0, cells = 0, rate = 0;
        for (let yy = sy - r; yy <= sy + r; yy++) {
            for (let xx = sx - r; xx <= sx + r; xx++) {
                cells++;
                if (yy < 0 || yy >= G || xx < 0 || xx >= G) continue;
                const v = gridNow[yy * G + xx];
                if (v > 0) { echo++; rate += v; }
            }
        }
        slots.push({
            start: t, end: Math.min(t + SLOT_MIN * 60000, endMs),
            p: echo / cells, mmh: echo ? rate / echo : 0, src: 'radar',
        });
    }
    return { slots, speedKmh: Math.hypot(m.vy, m.vx) * 60 * 1.23 };
}

module.exports = {
    RADAR_BOUNDS, SIZE, G, HORIZON_MIN, SLOT_MIN, NO_MOTION,
    parseIsraelTime, israelOffsetHours, rateOf, gridFromRGBA, latLonToCell,
    bestShift, motion, motionAt, forecast,
};
