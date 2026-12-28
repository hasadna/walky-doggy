'use strict';
// Minimal PNG decoder (8-bit palette / RGB / RGBA, non-interlaced) → { w, h, data: RGBA Uint8Array }.
// Adapted from tools/nowcast-core.js of israeliWeather2day by Amir-Yu, MIT License
// (see THIRD_PARTY_NOTICES.md). Changes: CRC-less chunk walk guarded against truncated input.

const zlib = require('zlib');

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function decodePNG(buf) {
    if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG');
    let i = 8, w, h, type, plte, trns;
    const idat = [];
    while (i + 8 <= buf.length) {
        const len = buf.readUInt32BE(i), t = buf.toString('ascii', i + 4, i + 8);
        if (i + 12 + len > buf.length) throw new Error('truncated PNG');
        const d = buf.subarray(i + 8, i + 8 + len);
        if (t === 'IHDR') {
            w = d.readUInt32BE(0); h = d.readUInt32BE(4); type = d[9];
            if (d[8] !== 8 || d[12] !== 0) throw new Error('unsupported PNG (bit depth / interlace)');
        } else if (t === 'PLTE') plte = d;
        else if (t === 'tRNS') trns = d;
        else if (t === 'IDAT') idat.push(d);
        else if (t === 'IEND') break;
        i += 12 + len;
    }
    const bpp = { 3: 1, 2: 3, 6: 4 }[type];
    if (!bpp || !w || !h) throw new Error('unsupported PNG colour type ' + type);
    if (type === 3 && !plte) throw new Error('palette PNG without PLTE');
    const raw = zlib.inflateSync(Buffer.concat(idat)), stride = w * bpp;
    if (raw.length < h * (stride + 1)) throw new Error('truncated PNG data');
    const px = Buffer.alloc(h * stride);
    for (let y = 0; y < h; y++) {
        const f = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), o = y * stride;
        for (let x = 0; x < stride; x++) {
            const a = x >= bpp ? px[o + x - bpp] : 0, b = y ? px[o - stride + x] : 0, c = x >= bpp && y ? px[o - stride + x - bpp] : 0;
            let v = row[x];
            if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
            else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
            px[o + x] = v & 255;
        }
    }
    const out = new Uint8Array(w * h * 4);
    for (let k = 0; k < w * h; k++) {
        if (type === 3) { const p = px[k]; out[k * 4] = plte[p * 3]; out[k * 4 + 1] = plte[p * 3 + 1]; out[k * 4 + 2] = plte[p * 3 + 2]; out[k * 4 + 3] = trns && p < trns.length ? trns[p] : 255; }
        else if (type === 2) { out[k * 4] = px[k * 3]; out[k * 4 + 1] = px[k * 3 + 1]; out[k * 4 + 2] = px[k * 3 + 2]; out[k * 4 + 3] = 255; }
        else out.set(px.subarray(k * 4, k * 4 + 4), k * 4);
    }
    return { w, h, data: out };
}

module.exports = { decodePNG };
