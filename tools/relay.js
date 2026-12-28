#!/usr/bin/env node
'use strict';
// Host-side TCP → Unix-socket relay for the container (no dependencies).
//
// Why: on recent macOS, programs without "Local Network" permission may not open connections to the
// container VM's network (192.168.64.x); the kernel drops them ("reason: NECP"). `container`'s own
// port forwarder is such a background helper and never gets a permission prompt. Sockets published
// with `container run --publish-socket` use a host↔VM channel (vsock) that is not affected, so this
// relay accepts TCP on the Mac and pipes each connection, bytes unchanged, into those sockets.
// TLS stays end-to-end inside the container.
//
//   node tools/relay.js 8080=/path/http.sock 8443=/path/https.sock

const net = require('net');

const pairs = process.argv.slice(2).map(a => {
    const m = /^(\d{1,5})=(.+)$/.exec(a);
    if (!m) { console.error(`usage: relay.js PORT=SOCKET …  (got "${a}")`); process.exit(2); }
    return { port: Number(m[1]), socket: m[2] };
});
if (!pairs.length) { console.error('usage: relay.js PORT=SOCKET …'); process.exit(2); }

for (const { port, socket } of pairs) {
    const server = net.createServer(client => {
        const upstream = net.connect(socket);
        client.pipe(upstream).pipe(client);
        const close = () => { client.destroy(); upstream.destroy(); };
        client.on('error', close);
        upstream.on('error', close);
        client.setTimeout(120000, close);
    });
    server.on('error', e => {
        console.error(`relay: port ${port}: ${e.code === 'EADDRINUSE' ? 'already in use' : e.message}`);
        process.exit(1);
    });
    server.listen(port, '0.0.0.0', () => console.log(`relay: 0.0.0.0:${port} → ${socket}`));
}

const stop = () => process.exit(0);
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
