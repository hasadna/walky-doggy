'use strict';
// Wrangler serves these files directly, without invoking the Worker.
const fs = require('node:fs');
const path = require('node:path');
const { SECURITY_HEADERS } = require('../src/api');

const root = path.join(__dirname, '..');
const out = path.join(root, 'dist', 'worker-assets');
const leaflet = path.dirname(require.resolve('leaflet/dist/leaflet.js'));
const files = ['app.js', 'style.css', 'icon.svg', 'hasadna-logo.png'];

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'vendor'), { recursive: true });
for (const name of ['index.html', ...files]) {
    fs.copyFileSync(path.join(root, 'public', name), path.join(out, name));
}
for (const name of ['leaflet.js', 'leaflet.css', 'images']) {
    fs.cpSync(path.join(leaflet, name), path.join(out, 'vendor', name), { recursive: true });
}
fs.copyFileSync(path.join(leaflet, '..', 'LICENSE'), path.join(out, 'vendor', 'leaflet.LICENSE.txt'));

fs.writeFileSync(path.join(out, '_headers'), [
    '/*',
    ...Object.entries(SECURITY_HEADERS).map(([key, value]) => `  ${key}: ${value}`),
    '/\n  Cache-Control: no-cache',
    ...files.map(name => `/${name}\n  Cache-Control: public, max-age=300`),
    '/vendor/*\n  Cache-Control: public, max-age=86400',
    '',
].join('\n'));
