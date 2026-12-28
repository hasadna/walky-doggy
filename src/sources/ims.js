'use strict';
// Israel Meteorological Service (ims.gov.il). These are the JSON/PNG endpoints the IMS website
// itself uses; they are undocumented, have no CORS and want a browser-like User-Agent and Referer.

const { decodePNG } = require('../png');
const NC = require('../nowcast');

const IMS_BASE = 'https://ims.gov.il';
const HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko)',
    Referer: IMS_BASE + '/',
};
const LIST_TTL = 60 * 1000;               // radar frame list
const LOCATIONS_TTL = 24 * 3600 * 1000;   // town list
const FORECAST_TTL = 30 * 60 * 1000;      // town hourly forecast
const GRID_CACHE = 6;
const IMAGE_CACHE = 16;         // ~80 min of frames for the map animation

function createIms({ fetchFn = globalThis.fetch, base = IMS_BASE, now = () => Date.now() } = {}) {
    const get = async (path, kind = 'json') => {
        const resp = await fetchFn(base + path, { headers: HEADERS });
        if (!resp.ok) throw new Error(`IMS ${path}: HTTP ${resp.status}`);
        return kind === 'json' ? resp.json() : Buffer.from(await resp.arrayBuffer());
    };
    // One in-flight request per key, results kept for `ttl`; the last good value survives failures.
    const cache = new Map();
    function cached(key, ttl, load) {
        const c = cache.get(key);
        if (c && (c.pending || now() - c.at < ttl)) return c.pending || Promise.resolve(c.value);
        const pending = load().then(value => {
            cache.set(key, { at: now(), value });
            return value;
        }, err => {
            if (c && c.value !== undefined) { cache.set(key, { at: c.at, value: c.value }); return c.value; }
            cache.delete(key);
            throw err;
        });
        cache.set(key, { ...(c || {}), pending });
        return pending;
    }

    // Radar frames, oldest first: [{ t: ms, url }]
    function radarFrames() {
        return cached('radar-list', LIST_TTL, async () => {
            const json = await get('/en/radar_satellite/1');
            return (json?.data?.types?.IMSRadar || [])
                // a path on the IMS host only: base + "@other.host/x" would change the host
                .filter(it => typeof it.file_name === 'string' && /^\/[^/]/.test(it.file_name))
                .map(it => ({ t: NC.parseIsraelTime(it.forecast_time), url: it.file_name }))
                .filter(it => Number.isFinite(it.t))
                .sort((a, b) => a.t - b.t);
        });
    }

    // Raw radar PNGs (also served to the page's map), small LRU of promises
    const images = new Map();
    function radarImage(url) {
        if (images.has(url)) return images.get(url);
        const p = get(url, 'buffer');
        p.catch(() => images.delete(url));
        images.set(url, p);
        if (images.size > IMAGE_CACHE) images.delete(images.keys().next().value);
        return p;
    }

    const grids = new Map();     // url → Promise<grid>, small LRU
    function radarGrid(url) {
        if (grids.has(url)) return grids.get(url);
        const p = (async () => {
            const png = decodePNG(await radarImage(url));
            if (png.w !== NC.SIZE || png.h !== NC.SIZE) throw new Error(`unexpected radar image size ${png.w}x${png.h}`);
            return NC.gridFromRGBA(png.data);
        })();
        p.catch(() => grids.delete(url));
        grids.set(url, p);
        if (grids.size > GRID_CACHE) grids.delete(grids.keys().next().value);
        return p;
    }

    // Towns with coordinates and Hebrew names: [{ id, name, lat, lon, park }]
    function locations() {
        return cached('locations', LOCATIONS_TTL, async () => {
            const json = await get('/he/locations_info');
            const list = parseLocations(json?.data);
            if (!list.length) throw new Error('IMS: empty locations list');
            return list;
        });
    }

    // Hourly rain chance for an IMS town: [{ start, end, p (0..1 or null), mm }]
    function townForecast(id) {
        return cached('fc-' + id, FORECAST_TTL, async () => {
            const json = await get(`/en/forecast_data/${encodeURIComponent(id)}`);
            return parseTownForecast(json?.data);
        });
    }

    return { radarFrames, radarImage, radarGrid, locations, townForecast };
}

function parseLocations(data) {
    return Object.values(data || {})
        .map(l => ({ id: parseInt(l.lid, 10), name: String(l.name || '').trim(), lat: parseFloat(l.lat), lon: parseFloat(l.lon), park: l.is_park === '1' }))
        .filter(l => l.id > 0 && l.name && Number.isFinite(l.lat) && Number.isFinite(l.lon));
}

// IMS hourly rows are labelled with their hour in Israel time; a row is taken to cover [hour, hour + 1 h).
function parseTownForecast(data) {
    const out = [];
    for (const day of Object.values(data || {})) {
        for (const h of Object.values(day?.hourly || {})) {
            const start = NC.parseIsraelTime(h.forecast_time);
            if (!Number.isFinite(start)) continue;
            const chance = h.rain_chance == null || h.rain_chance === '' ? NaN : parseFloat(h.rain_chance);
            const mm = parseFloat(h.rain);
            out.push({
                start, end: start + 3600000,
                p: Number.isFinite(chance) ? Math.min(1, Math.max(0, chance / 100)) : null,
                mm: Number.isFinite(mm) ? mm : null,
            });
        }
    }
    return out.sort((a, b) => a.start - b.start);
}

function distanceKm(lat1, lon1, lat2, lon2) {
    const R = 6371, rad = Math.PI / 180;
    const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
}

// Nearest town (parks are never picked automatically)
function nearestTown(list, lat, lon) {
    let best = null, bestD = Infinity;
    for (const l of list) {
        if (l.park) continue;
        const d = distanceKm(lat, lon, l.lat, l.lon);
        if (d < bestD) { best = l; bestD = d; }
    }
    return best ? { ...best, distanceKm: bestD } : null;
}

module.exports = { createIms, parseLocations, parseTownForecast, nearestTown, distanceKm, IMS_BASE };
