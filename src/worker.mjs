import { DurableObject } from 'cloudflare:workers';
import { api, methodNotAllowed, notFound, unavailable } from './api.js';
import { createService } from './service.js';

function respond(request, { status, headers, body }) {
    return new Response(request.method === 'HEAD' ? null : body, { status, headers });
}

// The whole country shares one radar grid. A single object keeps the service's in-flight
// requests and caches together and has the CPU budget to compute motion on a new frame.
// All state is disposable: after eviction the next request fetches fresh weather data.
export class Weather extends DurableObject {
    service = createService();

    async fetch(request) {
        return respond(request, await api(new URL(request.url), { service: this.service }));
    }
}

export default {
    async fetch(request, env) {
        // Cloudflare has already served matching files from Workers Static Assets.
        if (request.method !== 'GET' && request.method !== 'HEAD') return respond(request, methodNotAllowed());
        const url = new URL(request.url);
        if (!url.pathname.startsWith('/api/')) return respond(request, notFound());
        // Opening the page and sharing its URL don't need to wake the weather object.
        if (url.pathname === '/api/info' || url.pathname === '/api/qr.svg') {
            return respond(request, await api(url, { phoneUrl: url.origin }));
        }
        try {
            return await env.WEATHER.getByName('israel').fetch(request.url, { method: request.method });
        } catch (e) {
            console.error('Weather service unavailable', e.message);
            return respond(request, unavailable());
        }
    },
};
