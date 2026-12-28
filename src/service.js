'use strict';
// The "find a rainless window" request: validate the input, resolve the place, gather the
// sources in parallel (each may fail on its own) and run the window search.

const { createIms, nearestTown } = require('./sources/ims');
const { createOpenMeteo } = require('./sources/openmeteo');
const { createRadar } = require('./radar');
const { buildSlots } = require('./rain');
const { findWindow } = require('./window');
const NC = require('./nowcast');

// Rough box around Israel (incl. the Golan and Eilat); requests outside it are refused.
const ISRAEL_BOX = { south: 29.4, north: 33.45, west: 34.2, east: 35.95 };
const LIMITS = { dur: [5, 360, 30], hrs: [1, 24, 6], max: [0, 100, 10] };   // [min, max, default]

class BadRequest extends Error {}

function intParam(params, name) {
    const [lo, hi, def] = LIMITS[name];
    const raw = params.get(name);
    if (raw == null || raw === '') return def;
    if (!/^\d{1,4}$/.test(raw)) throw new BadRequest(`invalid ${name}`);
    const v = Number(raw);
    if (v < lo || v > hi) throw new BadRequest(`${name} must be ${lo}–${hi}`);
    return v;
}

function createService({ fetchFn = globalThis.fetch, now = () => Date.now(), log = console } = {}) {
    const ims = createIms({ fetchFn, now });
    const openMeteo = createOpenMeteo({ fetchFn, now });
    const radar = createRadar({ ims, now, log });

    async function cities() {
        const list = await ims.locations();
        const collator = new Intl.Collator('he');
        return list.filter(l => !l.park)
            .map(({ id, name, lat, lon }) => ({ id, name, lat, lon }))
            .sort((a, b) => collator.compare(a.name, b.name));
    }

    async function resolvePlace(params) {
        const city = params.get('city');
        if (city != null && city !== '') {
            if (!/^\d{1,5}$/.test(city)) throw new BadRequest('invalid city');
            const town = (await ims.locations()).find(l => l.id === Number(city));
            if (!town) throw new BadRequest('unknown city');
            return { kind: 'city', name: town.name, lat: town.lat, lon: town.lon, townId: town.id };
        }
        const lat = Number(params.get('lat')), lon = Number(params.get('lon'));
        if (!params.has('lat') || !params.has('lon') || !Number.isFinite(lat) || !Number.isFinite(lon)) {
            throw new BadRequest('a city or lat/lon is required');
        }
        if (lat < ISRAEL_BOX.south || lat > ISRAEL_BOX.north || lon < ISRAEL_BOX.west || lon > ISRAEL_BOX.east) {
            throw new BadRequest('location is outside Israel');
        }
        const town = await ims.locations().then(l => nearestTown(l, lat, lon)).catch(() => null);
        return { kind: 'point', name: town?.name ?? null, lat, lon, townId: town?.id ?? null };
    }

    async function window(params) {
        const durMin = intParam(params, 'dur'), hours = intParam(params, 'hrs'), maxPct = intParam(params, 'max');
        const place = await resolvePlace(params);
        const t = now();
        const soft = (p, what) => p.catch(e => { log.warn?.(`${what}: ${e.message}`); return null; });
        const [rad, om, imsHours] = await Promise.all([
            soft(radar.current(), 'radar'),
            soft(openMeteo.forecast(place.lat, place.lon), 'open-meteo'),
            place.townId ? soft(ims.townForecast(place.townId), 'ims forecast') : null,
        ]);
        const { slots, radar: radarInfo } = buildSlots({ now: t, horizonMs: hours * 3600000, lat: place.lat, lon: place.lon, radar: rad, om, imsHours });
        if (!radarInfo && !om && !imsHours) throw new Error('no weather data available right now');
        const result = findWindow(slots, { durMin, maxP: maxPct / 100 });
        return {
            now: t,
            request: { dur: durMin, hrs: hours, max: maxPct },
            place: { kind: place.kind, name: place.name, ...(place.kind === 'city' ? { id: place.townId } : {}) },
            result,
            slots: slots.map(s => ({ start: s.start, end: s.end, p: s.p, src: s.src })),
            sources: { radar: radarInfo, openMeteo: !!om, ims: !!imsHours },
        };
    }

    // Radar frames for the page's map: the newest ones (up to an hour), ids are their times
    async function radarFrames() {
        const frames = await ims.radarFrames();
        const latest = frames[frames.length - 1];
        const recent = latest ? frames.filter(f => latest.t - f.t <= 60 * 60000).slice(-13) : [];
        return { bounds: NC.RADAR_BOUNDS, frames: recent.map(f => ({ id: String(f.t), t: f.t })) };
    }
    async function radarImage(id) {
        if (!/^\d{13}$/.test(id)) throw new BadRequest('invalid frame');
        const f = (await ims.radarFrames()).find(x => String(x.t) === id);
        if (!f) throw new BadRequest('unknown frame');
        return ims.radarImage(f.url);
    }

    return { cities, window, radarFrames, radarImage };
}

module.exports = { createService, BadRequest, LIMITS, ISRAEL_BOX };
