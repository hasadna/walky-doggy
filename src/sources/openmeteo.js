'use strict';
// Open-Meteo forecast API (https://open-meteo.com): free, no key, non-commercial use.
// For Israel the "best match" models are global ones (ECMWF / GFS …), new runs every 6 h,
// so this is the long-range part only; the first hour comes from radar.
//
// Note: Open-Meteo precipitation values are sums over the PRECEDING interval: the 15-min value
// stamped t covers [t − 15 min, t), and the hourly probability stamped t covers [t − 1 h, t).

const API = 'https://api.open-meteo.com/v1/forecast';
const TTL = 10 * 60 * 1000;

function createOpenMeteo({ fetchFn = globalThis.fetch, now = () => Date.now() } = {}) {
    const cache = new Map();   // "lat,lon" (2 decimals, ~1 km) → { at, value } | { pending }

    async function load(lat, lon) {
        const url = `${API}?latitude=${lat}&longitude=${lon}`
            + '&minutely_15=precipitation&hourly=precipitation_probability'
            + '&past_minutely_15=2&forecast_minutely_15=104&past_hours=1&forecast_hours=26&timeformat=unixtime';
        const resp = await fetchFn(url);
        if (!resp.ok) throw new Error(`Open-Meteo: HTTP ${resp.status}`);
        return parseOpenMeteo(await resp.json());
    }

    // → { q15: [{ start, end, mm }], hourly: [{ start, end, p }] }
    function forecast(lat, lon) {
        const la = lat.toFixed(2), lo = lon.toFixed(2), key = la + ',' + lo;
        const c = cache.get(key);
        if (c?.pending) return c.pending;
        if (c && now() - c.at < TTL) return Promise.resolve(c.value);
        const pending = load(la, lo).then(value => {
            cache.set(key, { at: now(), value });
            if (cache.size > 500) cache.delete(cache.keys().next().value);
            return value;
        }, err => { cache.delete(key); throw err; });
        cache.set(key, { pending });
        return pending;
    }
    return { forecast };
}

function parseOpenMeteo(json) {
    const m = json?.minutely_15, h = json?.hourly;
    const q15 = [], hourly = [];
    for (let i = 0; i < (m?.time?.length || 0); i++) {
        const end = m.time[i] * 1000, mm = m.precipitation?.[i];
        if (Number.isFinite(end) && typeof mm === 'number') q15.push({ start: end - 900000, end, mm });
    }
    for (let i = 0; i < (h?.time?.length || 0); i++) {
        const end = h.time[i] * 1000, p = h.precipitation_probability?.[i];
        if (Number.isFinite(end) && typeof p === 'number') hourly.push({ start: end - 3600000, end, p: Math.min(1, Math.max(0, p / 100)) });
    }
    if (!q15.length && !hourly.length) throw new Error('Open-Meteo: no data');
    return { q15, hourly };
}

module.exports = { createOpenMeteo, parseOpenMeteo };
