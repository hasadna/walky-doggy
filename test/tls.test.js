'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { tlsSource, isIPv4, localIpHost, checkPair } = require('../src/tls');

test('IPv4 check and local-ip.sh host names', () => {
    assert.ok(isIPv4('192.168.1.227'));
    assert.ok(!isIPv4('192.168.1'));
    assert.ok(!isIPv4('192.168.1.256'));
    assert.ok(!isIPv4('evil.com'));
    assert.equal(localIpHost('192.168.1.227'), '192-168-1-227.local-ip.sh');
});

test('TLS is off without HOST_IP or with TLS=off', () => {
    assert.equal(tlsSource({ env: {}, dataDir: '/nonexistent' }), null);
    assert.equal(tlsSource({ env: { HOST_IP: '10.0.0.5', TLS: 'off' }, dataDir: '/nonexistent' }), null);
    assert.equal(tlsSource({ env: { HOST_IP: '10.0.0.5' }, dataDir: '/nonexistent' }).host, '10-0-0-5.local-ip.sh');
});

test('a failed download without a cached certificate gives no certificate', async () => {
    const warn = [];
    const src = tlsSource({ env: { HOST_IP: '10.0.0.5' }, dataDir: '/nonexistent', fetchFn: async () => ({ ok: false, status: 500 }), log: { warn: m => warn.push(m) } });
    assert.equal(await src.getPair(), null);
    assert.match(warn[0], /HTTP 500/);
});

test('checkPair rejects garbage', () => {
    assert.equal(checkPair('nope', 'nope', 'x.local-ip.sh'), null);
});
