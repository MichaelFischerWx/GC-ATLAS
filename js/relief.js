// GC-ATLAS — surface relief for the globe and map.
//
// One static 0.5° ERA5 surface-height file (pipeline/build_relief.py, 165 KB)
// becomes a single RG texture the field shader reads:
//   R — hillshade, 0.5 = flat ground (light from the north-west, 45° up),
//   G — surface height, 0 … 1 for 0 … RELIEF_MAX_M metres.
// The hillshade only modulates the brightness of the shaded field by a few
// per cent (field_layer.js uRelief), so colours still read against the
// colourbar; oceans are flat and untouched.

import * as THREE from 'three';

const URL_RELIEF = 'assets/relief/relief_0p5.bin.gz';
const NLAT = 361, NLON = 720;
const UP = 2;                       // texture cells per 0.5° cell
const EXAGGERATION = 14;            // vertical, for the hillshade only
export const RELIEF_MAX_M = 6000;

let _loading = null;

async function loadHeights() {
    const r = await fetch(URL_RELIEF);
    if (!r.ok) throw new Error(`relief: HTTP ${r.status}`);
    const buf = await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    const d = new Int16Array(buf);
    if (d.length !== NLAT * NLON) throw new Error(`relief: ${d.length} cells`);
    const h = new Float32Array(d.length);
    for (let i = 0; i < NLAT; i++) {
        let s = 0;
        // The first 30 m are left out: ERA5's spectral orography ripples by
        // that much over the sea next to high mountains.
        for (let j = 0; j < NLON; j++) { s += d[i * NLON + j]; h[i * NLON + j] = Math.max(0, s - 30); }
    }
    return h;
}

/** Catmull–Rom upsampling along one axis, `get(k)` the source line. */
const cr = (a, b, c, d, t) => b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));

function upsample(h) {
    const W = NLON * UP, H = (NLAT - 1) * UP + 1;
    const mid = new Float32Array(NLAT * W);
    for (let i = 0; i < NLAT; i++) {
        const row = i * NLON;
        for (let x = 0; x < W; x++) {
            const j = Math.floor(x / UP), t = (x % UP) / UP;
            mid[i * W + x] = t === 0 ? h[row + j]
                : cr(h[row + (j + NLON - 1) % NLON], h[row + j], h[row + (j + 1) % NLON], h[row + (j + 2) % NLON], t);
        }
    }
    const out = new Float32Array(H * W);
    for (let y = 0; y < H; y++) {
        const i = Math.min(NLAT - 2, Math.floor(y / UP)), t = y / UP - i;
        const a = Math.max(0, i - 1) * W, b = i * W, c = (i + 1) * W, d = Math.min(NLAT - 1, i + 2) * W;
        for (let x = 0; x < W; x++) out[y * W + x] = Math.max(0, cr(mid[a + x], mid[b + x], mid[c + x], mid[d + x], t));
    }
    return { out, W, H };
}

function shade({ out: h, W, H }) {
    const px = new Uint8Array(W * H * 4);
    const cell = Math.PI * 6.371e6 / (H - 1);      // metres per row
    // Light from the north-west, 45° above the horizon.
    const lx = -0.5, ly = 0.5, lz = Math.SQRT1_2;
    for (let y = 0; y < H; y++) {
        const lat = Math.PI / 2 - Math.PI * y / (H - 1);
        const dx = 2 * cell * Math.max(0.15, Math.cos(lat));
        const up = Math.max(0, y - 1) * W, dn = Math.min(H - 1, y + 1) * W;
        for (let x = 0; x < W; x++) {
            const gx = EXAGGERATION * (h[y * W + (x + 1) % W] - h[y * W + (x + W - 1) % W]) / dx;   // eastward
            const gy = EXAGGERATION * (h[up + x] - h[dn + x]) / (2 * cell);                           // northward
            const inv = 1 / Math.sqrt(1 + gx * gx + gy * gy);
            const lit = (-gx * lx - gy * ly + lz) * inv;         // flat ground: lz
            const k = (y * W + x) * 4;
            px[k]     = Math.max(0, Math.min(255, Math.round(127.5 + 180 * (Math.max(0, lit) - lz))));
            px[k + 1] = Math.min(255, Math.round(255 * h[y * W + x] / RELIEF_MAX_M));
            px[k + 3] = 255;
        }
    }
    return px;
}

/** Promise of the relief texture (row 0 = 90°N, so sample with v = (90 −
 *  lat)/180 mapped onto cell centres). Resolves once; null on failure, in
 *  which case the field is simply drawn flat. */
export function loadRelief() {
    _loading ??= (async () => {
        try {
            const up = upsample(await loadHeights());
            const tex = new THREE.DataTexture(shade(up), up.W, up.H, THREE.RGBAFormat, THREE.UnsignedByteType);
            tex.wrapS = THREE.RepeatWrapping;
            tex.magFilter = THREE.LinearFilter;
            tex.minFilter = THREE.LinearMipmapLinearFilter;
            tex.generateMipmaps = true;
            tex.anisotropy = 4;
            tex.needsUpdate = true;
            return tex;
        } catch (e) {
            console.warn('[relief]', e.message);
            return null;
        }
    })();
    return _loading;
}
