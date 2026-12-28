'use strict';

// Cover the body as well as the headers. An outstanding timer keeps a Durable
// Object active, so cancel it as soon as the upstream request finishes.
async function fetchWeather(fetchFn, url, { source, headers, binary = false }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
        const response = await fetchFn(url, { headers, signal: controller.signal });
        if (!response.ok) {
            controller.abort();
            throw new Error(`${source}: HTTP ${response.status}`);
        }
        return binary ? Buffer.from(await response.arrayBuffer()) : await response.json();
    } finally {
        clearTimeout(timer);
    }
}

module.exports = { fetchWeather };
