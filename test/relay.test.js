'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

test('relay pipes TCP connections into a Unix socket', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wd-'));
    const sock = path.join(dir, 's.sock');
    const backend = http.createServer((req, res) => res.end('via socket ' + req.url));
    await new Promise(r => backend.listen(sock, r));
    const port = await new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
    const relay = spawn(process.execPath, [path.join(__dirname, '..', 'tools', 'relay.js'), `${port}=${sock}`]);
    t.after(() => { relay.kill(); backend.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    await new Promise(r => relay.stdout.once('data', r));
    const body = await (await fetch(`http://127.0.0.1:${port}/hello`)).text();
    assert.equal(body, 'via socket /hello');
});
