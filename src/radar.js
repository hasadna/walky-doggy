'use strict';
// Shared radar state: the latest IMS frame and the rain motion, computed once per new frame
// for every user. Per request only the cheap trace-back (nowcast.forecast) runs.

const NC = require('./nowcast');

const STALE_MS = 30 * 60 * 1000;   // newest frame older than this → no radar
const OLD_MIN = 10, OLD_MAX = 25;  // comparison frame age window (minutes before the newest)

function createRadar({ ims, now = () => Date.now(), log = console } = {}) {
    let state = null;       // { t, url, grid, motion }
    let pending = null;

    async function compute() {
        const frames = await ims.radarFrames();
        if (!frames.length) return null;
        const latest = frames[frames.length - 1];
        if (now() - latest.t > STALE_MS) return null;
        if (state && state.url === latest.url) return state;
        const grid = await ims.radarGrid(latest.url);
        // An older frame 10–25 min back; IMS sometimes repeats an image, so skip identical ones
        let old = null, tOld = 0;
        for (const f of frames.slice(0, -1).reverse()) {
            const age = (latest.t - f.t) / 60000;
            if (age < OLD_MIN) continue;
            if (age > OLD_MAX) break;
            const g = await ims.radarGrid(f.url).catch(() => null);
            if (g && !g.every((v, i) => v === grid[i])) { old = g; tOld = f.t; break; }
        }
        const t0 = Date.now();
        const motion = NC.motion(grid, latest.t, old, tOld);
        log.info?.(`radar: frame ${new Date(latest.t).toISOString()} motion ${(Math.hypot(motion.vy, motion.vx) * 60 * 1.23).toFixed(0)} km/h (${Date.now() - t0} ms)`);
        state = { t: latest.t, url: latest.url, grid, motion, hasMotion: !!old };
        return state;
    }

    // → { t, grid, motion } or null (radar unavailable or stale)
    async function current() {
        if (!pending) pending = compute().finally(() => { pending = null; });
        try {
            const s = await pending;
            return s && now() - s.t <= STALE_MS ? s : null;
        } catch (e) {
            log.warn?.(`radar unavailable: ${e.message}`);
            return state && now() - state.t <= STALE_MS ? state : null;
        }
    }

    return { current };
}

module.exports = { createRadar, STALE_MS };
