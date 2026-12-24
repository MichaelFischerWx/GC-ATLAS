// GC-ATLAS — 3-D structure: isosurfaces of the whole level stack, standing on
// the globe.
//
// A stack of pressure-level grids is resampled to evenly spaced heights and
// kept on the GPU as one 3-D texture. Each pixel then follows its line of
// sight through the shell of air above the globe and stops where the value
// crosses the chosen level. Everything a surface needs (position, slope,
// shading, a soft shadow on the ground) comes from that one texture, so
// moving the slider costs nothing but a redraw, and the time of year is a
// blend between two textures.
//
// Height is log-pressure height, z = 7 km · ln(1000 hPa / p), stretched by
// `exaggeration`: at true scale the troposphere is a film 0.25 % of the
// radius thick. Terrain (relief.js) is stretched by the same factor and cuts
// the surfaces, so nothing is drawn below ground.
//
// The result is drawn into an off-screen picture that is redone only when the
// camera, the data or a setting changes. Particles keep moving over it for
// the cost of one textured rectangle.

import * as THREE from 'three';
import { GRID } from './data.js';
import { GRID_GLSL } from './field_layer.js';
import { lutStops } from './colormap.js';
import { RELIEF_MAX_M } from './relief.js';

const H_KM = 7;
const A_KM = 6371;
const NZ = 40;

/** Log-pressure height (km) of pressure p (hPa). */
export const logPHeight = (p) => H_KM * Math.log(1000 / p);

const VERT = /* glsl */`
    varying vec2 vUv;
    void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const FRAG = /* glsl */`
    precision highp float;
    precision highp sampler3D;
    varying vec2 vUv;
    uniform sampler3D tA;
    uniform sampler3D tB;
    uniform float uMix;                 // 0 = A … 1 = B
    uniform sampler2D tRelief;
    uniform float uReliefTop;           // radius units: height of a full-scale relief texel
    uniform mat4 uToLocal;              // clip space → the globe's own frame
    uniform vec3 uCam;                  // camera there
    uniform vec3 uLight;
    uniform float uH;                   // shell thickness (radii)
    uniform vec2  uShell;               // radii between which a surface can lie
    uniform vec2  uIso;                 // scaled isovalues (second unused: 1e9)
    uniform vec4  uColA;
    uniform vec4  uColB;
    uniform float uByHeight;            // 1: colour by height
    uniform vec3  uLut[11];
    uniform vec2  uLutRange;            // height fractions of the ramp's ends
    uniform vec3  uJitter;              // sub-pixel offset (clip units), step offset
    ${GRID_GLSL}

    vec3 coord(vec2 g, float h) {
        return vec3((g.x + 0.5) / float(G_NLON), (g.y + 0.5) / float(G_NLAT),
                    (clamp(h, 0.0, 1.0) * ${(NZ - 1).toFixed(1)} + 0.5) / ${NZ.toFixed(1)});
    }
    float sampleAt(vec3 c) {
        float v = texture(tB, c).r;
        if (uMix < 1.0) v = mix(texture(tA, c).r, v, uMix);
        return v;
    }
    float field(vec3 p) {
        float r = length(p);
        return sampleAt(coord(gridCoord(p / r), (r - 1.0) / uH));
    }
    float ground(vec3 n) {
        vec2 g = gridCoord(n);
        return textureLod(tRelief, vec2(g.x / 360.0, (g.y * 4.0 + 0.5) / 721.0), 0.0).g * uReliefTop;
    }
    vec2 sphere(vec3 o, vec3 d, float r) {
        float b = dot(o, d), c = dot(o, o) - r * r, q = b * b - c;
        if (q < 0.0) return vec2(1e9, -1e9);
        q = sqrt(q);
        return vec2(-b - q, -b + q);
    }
    vec3 ramp(float t) {
        t = clamp(t, 0.0, 1.0) * 10.0;
        int i = min(int(t), 9);
        return mix(uLut[i], uLut[i + 1], t - float(i));
    }

    /** Colour of the surface at p: soft diffuse light, a little shine, and a
     *  brighter rim so overlapping sheets stay readable. */
    vec4 shade(vec3 p, vec3 dir, vec4 base) {
        float r = length(p), h = (r - 1.0) / uH;
        vec3 n = p / r;
        vec2 g = gridCoord(n);
        vec3 east = normalize(vec3(n.z, 0.0, -n.x) + vec3(1e-6, 0.0, 0.0));
        vec3 north = cross(n, east);
        float dg = 1.25, dh = 0.03, cl = max(0.05, length(n.xz));
        float de = (sampleAt(coord(g + vec2(dg, 0.0), h)) - sampleAt(coord(g - vec2(dg, 0.0), h))) / (radians(2.0 * dg) * cl);
        float dn = (sampleAt(coord(g - vec2(0.0, dg), h)) - sampleAt(coord(g + vec2(0.0, dg), h))) / radians(2.0 * dg);
        float h0 = max(0.0, h - dh), h1 = min(1.0, h + dh);
        float dr = (sampleAt(coord(g, h1)) - sampleAt(coord(g, h0))) / ((h1 - h0) * uH);
        vec3 grad = east * de + north * dn + n * dr;
        vec3 N = grad / max(length(grad), 1e-12);
        if (dot(N, dir) > 0.0) N = -N;
        vec3 col = uByHeight > 0.0 ? ramp((h - uLutRange.x) / max(uLutRange.y - uLutRange.x, 1e-3)) : base.rgb;
        float facing = max(0.0, -dot(N, dir));
        float dif = 0.5 + 0.5 * dot(N, uLight);
        float sky = 0.5 + 0.5 * dot(N, n);
        vec3 lit = col * (0.20 + 0.70 * dif * dif + 0.22 * sky);
        float spec = pow(max(0.0, dot(reflect(dir, N), uLight)), 28.0);
        float rim = pow(1.0 - facing, 3.0);
        lit += vec3(0.30) * spec + col * rim * 0.45;
        return vec4(min(lit, vec3(1.0)), clamp(base.a + (1.0 - base.a) * rim * 0.8, 0.0, 1.0));
    }

    void main() {
        vec4 far4 = uToLocal * vec4(vUv * 2.0 - 1.0 + uJitter.xy, 1.0, 1.0);
        vec3 dir = normalize(far4.xyz / far4.w - uCam);
        gl_FragColor = vec4(0.0);
        vec2 tOut = sphere(uCam, dir, max(uShell.y, 1.0 + uReliefTop));
        if (tOut.y < 0.0 || tOut.x > 1e8) return;
        vec2 tIn = sphere(uCam, dir, 1.0);
        bool hitsGlobe = tIn.x < 1e8 && tIn.y > 0.0;
        float t = max(tOut.x, 0.0), tEnd = hitsGlobe ? tIn.x : tOut.y;

        vec4 acc = vec4(0.0);           // premultiplied, front to back
        float dither = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))) + uJitter.z);
        float tPrev = t;
        vec3 p = uCam + dir * t;
        float f0 = field(p);
        // Where the data end (the shell's top) close the volume with a lid.
        if (!(uByHeight > 0.0) && length(p) > uShell.y - 0.002 && dot(dir, p) < 0.0) {
            bool inA = uIso.x > 0.0 ? f0 >= uIso.x : f0 <= uIso.x;
            bool inB = uIso.y > 1e8 ? false : uIso.y > 0.0 ? f0 >= uIso.y : f0 <= uIso.y;
            if (inA || inB) {
                vec3 n = p / length(p);
                vec4 c = inB ? uColB : uColA;
                float l = 0.34 + 0.40 * pow(0.5 + 0.5 * dot(n, uLight), 2.0);
                acc = vec4(c.rgb * l * c.a, c.a);
            }
        }
        bool first = true, grounded = false;
        for (int i = 0; i < 220; i++) {
            float r = length(p), up = abs(dot(dir, p / r));
            // Never more than ~1/40 of the shell upward or a degree sideways.
            float ds = min(0.0155, uH * 0.026 / max(up, 0.12));
            if (first) { ds *= 0.25 + 0.75 * dither; first = false; }
            tPrev = t;
            t = min(t + ds, tEnd);
            p = uCam + dir * t;
            float rad = length(p);
            float f1 = field(p);
            if (rad >= uShell.x - 0.004 && rad <= uShell.y + 0.004) {
                // Both surfaces can lie within one step: nearer one first.
                float xa = (uIso.x - f0) / (f1 - f0 + (f1 == f0 ? 1e-9 : 0.0));
                float xb = (uIso.y - f0) / (f1 - f0 + (f1 == f0 ? 1e-9 : 0.0));
                bool ha = (f0 >= uIso.x) != (f1 >= uIso.x), hb = (f0 >= uIso.y) != (f1 >= uIso.y);
                for (int k = 0; k < 2; k++) {
                    bool useA = ha && (!hb || (k == 0 ? xa <= xb : xa > xb));
                    bool useB = !useA && hb;
                    if (k == 1 && !(ha && hb)) break;
                    if (!useA && !useB) break;
                    float iso = useA ? uIso.x : uIso.y;
                    float a = tPrev, b = t, fa = f0 - iso;
                    float m = mix(a, b, clamp(useA ? xa : xb, 0.0, 1.0));
                    for (int q = 0; q < 3; q++) {
                        float fm = field(uCam + dir * m) - iso;
                        if ((fa >= 0.0) != (fm >= 0.0)) b = m; else { a = m; fa = fm; }
                        m = 0.5 * (a + b);
                    }
                    vec3 hit = uCam + dir * m;
                    float rh = length(hit);
                    if (rh > uShell.x - 0.002 && rh < uShell.y + 0.002 && rh - 1.0 > ground(hit / rh)) {
                        vec4 c = shade(hit, dir, useA ? uColA : uColB);
                        acc += (1.0 - acc.a) * vec4(c.rgb * c.a, c.a);
                    }
                }
                if (acc.a > 0.985) break;
            }
            // The stretched terrain.
            if (rad - 1.0 < uReliefTop && rad - 1.0 < ground(p / rad)) {
                float a = tPrev, b = t;
                for (int q = 0; q < 5; q++) {
                    float m = 0.5 * (a + b);
                    vec3 pm = uCam + dir * m;
                    float rm = length(pm);
                    if (rm - 1.0 < ground(pm / rm)) b = m; else a = m;
                }
                p = uCam + dir * b;
                grounded = true;
                break;
            }
            f0 = f1;
            if (t >= tEnd) break;
        }

        if ((grounded || hitsGlobe) && acc.a < 0.985) {
            // Shadow of the surfaces overhead, and the terrain itself where
            // it rises above the globe.
            vec3 n = normalize(p);
            float s = 0.0;
            vec3 toLight = normalize(n + 0.35 * uLight);
            for (int i = 1; i <= 9; i++) {
                vec3 q = n * (1.0 + (uShell.x - 1.0)) + toLight * (uShell.y - uShell.x) * (float(i) / 9.0);
                float v = field(q);
                float inA = uIso.x > 0.0 ? step(uIso.x, v) : step(v, uIso.x);
                float inB = uIso.y > 1e8 ? 0.0 : (uIso.y > 0.0 ? step(uIso.y, v) : step(v, uIso.y));
                s = max(s, max(inA, inB));
            }
            if (uByHeight > 0.0) s = 0.0;
            vec3 col = vec3(0.0);
            float alpha = 0.40 * s;
            if (grounded) {
                vec2 g = gridCoord(n);
                vec4 rl = textureLod(tRelief, vec2(g.x / 360.0, (g.y * 4.0 + 0.5) / 721.0), 0.0);
                vec3 rock = mix(vec3(0.13, 0.20, 0.165), vec3(0.42, 0.47, 0.43), smoothstep(0.02, 0.85, rl.g));
                rock *= 1.0 + (rl.r * 2.0 - 1.0) * 1.5;
                col = rock * (1.0 - alpha);
                alpha = mix(alpha, 1.0, smoothstep(0.03, 0.10, rl.g));
                col *= alpha;
            }
            acc += (1.0 - acc.a) * vec4(col, alpha);
        }
        gl_FragColor = acc;
    }
`;

/** Resample level grids (levels in hPa, ascending) to NZ evenly spaced
 *  heights below z(levels[0]): Catmull–Rom in height, limited to the two
 *  levels around it. Missing values take the level above's (below ground is
 *  cut away by the terrain anyway). Returns values scaled by 1/scale. */
export function resampleStack(grids, levels, scale) {
    const N = GRID.nlat * GRID.nlon, K = levels.length;
    const z = levels.map(logPHeight);                 // descending
    const zTop = z[0];
    const filled = grids.map((g) => g);
    for (let k = 1; k < K; k++) {
        let copy = null;
        const g = grids[k], above = filled[k - 1];
        for (let i = 0; i < N; i++) {
            if (g[i] - g[i] !== 0) { copy ??= Float32Array.from(g); copy[i] = above[i]; }
        }
        if (copy) filled[k] = copy;
    }
    const out = new Float32Array(N * NZ);
    for (let s = 0; s < NZ; s++) {
        const h = zTop * s / (NZ - 1);
        let k = K - 2;
        while (k > 0 && z[k] < h) k--;                // z[k] ≥ h > z[k + 1]
        const z1 = z[k + 1], z2 = z[k], t = (h - z1) / (z2 - z1);
        const lo = filled[k + 1], hi = filled[k];
        const below = filled[Math.min(K - 1, k + 2)], top = filled[Math.max(0, k - 1)];
        const zb = k + 2 < K ? z[k + 2] : z1 - (z2 - z1), zt = k > 0 ? z[k - 1] : z2 + (z2 - z1);
        const dz = z2 - z1;
        // Hermite basis with finite-difference slopes over uneven spacing.
        const h00 = (1 + 2 * t) * (1 - t) * (1 - t), h10 = t * (1 - t) * (1 - t);
        const h01 = t * t * (3 - 2 * t), h11 = t * t * (t - 1);
        const m1 = dz / (z2 - zb), m2 = dz / (zt - z1);
        const o = s * N;
        for (let i = 0; i < N; i++) {
            const a = lo[i], b = hi[i];
            let v = h00 * a + h01 * b + h10 * m1 * (b - below[i]) + h11 * m2 * (top[i] - a);
            const mn = a < b ? a : b, mx = a < b ? b : a;
            v = v < mn ? mn : v > mx ? mx : v;
            out[o + i] = v / scale;
        }
    }
    return { data: out, zTop };
}

function toHalf(src, dst) {
    if (typeof Float16Array !== 'undefined') {
        new Float16Array(dst.buffer).set(src);
        return;
    }
    const f = THREE.DataUtils.toHalfFloat;
    for (let i = 0; i < src.length; i++) dst[i] = f(src[i]);
}

function volumeTexture() {
    const t = new THREE.Data3DTexture(new Uint16Array(GRID.nlat * GRID.nlon * NZ), GRID.nlon, GRID.nlat, NZ);
    t.format = THREE.RedFormat;
    t.type = THREE.HalfFloatType;
    t.internalFormat = 'R16F';
    t.minFilter = t.magFilter = THREE.LinearFilter;
    t.wrapS = THREE.RepeatWrapping;
    t.unpackAlignment = 2;
    t.needsUpdate = true;
    return t;
}

/** Pictures averaged once the view is still: smooths silhouettes. */
const PASSES = 12;
const halton = (i, b) => { let f = 1, x = 0; while (i > 0) { f /= b; x += f * (i % b); i = Math.floor(i / b); } return x; };

const ease = (t) => t * t * (3 - 2 * t);

export class VolumeLayer {
    constructor() {
        this.a = volumeTexture();
        this.b = volumeTexture();
        this.uniforms = {
            tA: { value: this.a }, tB: { value: this.b }, uMix: { value: 1 },
            tRelief: { value: null }, uReliefTop: { value: 0 },
            uToLocal: { value: new THREE.Matrix4() }, uCam: { value: new THREE.Vector3() },
            uLight: { value: new THREE.Vector3(0, 1, 0) },
            uH: { value: 0.2 }, uShell: { value: new THREE.Vector2(1, 1.2) },
            uIso: { value: new THREE.Vector2(1, 1e9) },
            uColA: { value: new THREE.Vector4(1, 1, 1, 1) }, uColB: { value: new THREE.Vector4(1, 1, 1, 1) },
            uByHeight: { value: 0 }, uLut: { value: lutStops('viridis').map((c) => new THREE.Vector3(...c)) },
            uLutRange: { value: new THREE.Vector2(0, 1) }, uJitter: { value: new THREE.Vector3() },
        };
        const tri = new THREE.BufferGeometry();
        tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
        this.march = new THREE.Mesh(tri, new THREE.ShaderMaterial({
            uniforms: this.uniforms, vertexShader: VERT, fragmentShader: FRAG,
            depthTest: false, depthWrite: false, transparent: true,
            blending: THREE.CustomBlending, blendSrc: THREE.ConstantAlphaFactor, blendDst: THREE.OneMinusConstantAlphaFactor,
        }));
        this.march.frustumCulled = false;
        this.marchScene = new THREE.Scene();
        this.marchScene.add(this.march);
        this.marchCam = new THREE.Camera();
        this.target = new THREE.WebGLRenderTarget(4, 4, { depthBuffer: false, type: THREE.HalfFloatType });
        this.object = new THREE.Mesh(tri, new THREE.ShaderMaterial({
            uniforms: { tPic: { value: this.target.texture } },
            vertexShader: VERT,
            fragmentShader: 'varying vec2 vUv; uniform sampler2D tPic; void main() { gl_FragColor = texture2D(tPic, vUv); }',
            depthTest: false, depthWrite: false, transparent: true,
            blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
        }));
        this.object.frustumCulled = false;
        this.object.renderOrder = 40;
        this.object.visible = false;
        this.levels = null;
        this.scale = 1;
        this.zTop = 16;
        this.exaggeration = 60;
        this.range = null;               // per slice [min, max]
        this._key = null; this._t0 = 0; this._ms = 0;
        this._dirty = true;
        this._seen = '';
        this._pass = 0;
    }

    setRelief(tex) { this.uniforms.tRelief.value = tex; this._dirty = true; }

    /** Radius (globe = 1) at which pressure p (hPa) is drawn. */
    radiusOf(p) { return 1 + Math.max(0, logPHeight(p)) * this.exaggeration / A_KM; }

    /** New data: `grids` per level of `levels` (hPa, ascending). `scale`
     *  brings them to about ±1 (half floats hold 11 bits). Same `key` as
     *  before (another month of the same thing) blends over `ms`. */
    setStack(grids, levels, { scale = 1, key = null, ms = 0 } = {}) {
        const { data, zTop } = resampleStack(grids, levels, scale);
        const N = GRID.nlat * GRID.nlon;
        this.rangeA = this.range;
        this.range = [];
        for (let s = 0; s < NZ; s++) {
            let mn = Infinity, mx = -Infinity;
            for (let i = s * N, e = i + N; i < e; i++) {
                const v = data[i];
                if (v < mn) mn = v;
                if (v > mx) mx = v;
            }
            this.range.push([mn, mx]);
        }
        [this.a, this.b] = [this.b, this.a];
        toHalf(data, this.b.image.data);
        this.b.needsUpdate = true;
        this.uniforms.tA.value = this.a;
        this.uniforms.tB.value = this.b;
        const blend = ms > 0 && key != null && key === this._key && this.zTop === zTop;
        this._key = key;
        this._ms = blend ? ms : 0;
        this._t0 = performance.now();
        this.uniforms.uMix.value = blend ? 0 : 1;
        this.scale = scale;
        this.zTop = zTop;
        this._layout();
    }

    /** What to draw: `iso` = [first, second | null] in the data's units,
     *  `colors` = [[r, g, b, a], …]; `byHeight` = { cmap, pLow, pHigh } colours
     *  by height instead; `pMax` (hPa) hides surfaces nearer the ground. */
    setLook({ iso, colors, byHeight = null, pMax = null }) {
        const u = this.uniforms;
        this.iso = iso; this.pMax = pMax;
        const rgba = (c) => c || [1, 1, 1, 1];
        u.uColA.value.set(...rgba(colors[0]));
        u.uColB.value.set(...rgba(colors[1]));
        u.uByHeight.value = byHeight ? 1 : 0;
        if (byHeight) lutStops(byHeight.cmap).forEach((c, i) => u.uLut.value[i].set(...c));
        this.byHeight = byHeight;
        this._layout();
    }

    setExaggeration(x) { this.exaggeration = x; this._layout(); }

    _layout() {
        const u = this.uniforms, H = this.zTop * this.exaggeration / A_KM;
        u.uH.value = H;
        u.uReliefTop.value = RELIEF_MAX_M / 1000 * this.exaggeration / A_KM;
        this._dirty = true;
        if (!this.iso) return;
        const [i0, i1] = this.iso.map((v) => (v == null ? 1e9 : v / this.scale));
        u.uIso.value.set(i0, i1);
        // Only the slices whose range holds a value can hold its surface.
        let lo = NZ, hi = -1;
        for (const range of [this.range, this._ms ? this.rangeA : null]) {
            range?.forEach(([mn, mx], s) => {
                const has = (v) => v < 1e8 && mn <= v && v <= mx;
                if (has(i0) || has(i1)) { if (s < lo) lo = s; if (s > hi) hi = s; }
            });
        }
        this.empty = hi < 0;
        const at = (s) => 1 + H * Math.max(0, Math.min(NZ - 1, s)) / (NZ - 1);
        let r0 = this.empty ? 1 : at(lo - 1);
        const r1 = this.empty ? 1 : at(hi + 1);
        if (this.pMax) r0 = Math.max(r0, this.radiusOf(this.pMax));
        u.uShell.value.set(r0, r1);
        if (this.byHeight) {
            u.uLutRange.value.set(logPHeight(this.byHeight.pLow) / this.zTop, logPHeight(this.byHeight.pHigh) / this.zTop);
        }
    }

    /** Advance a blend and redraw the off-screen picture if anything moved;
     *  otherwise refine it by one more pass. `sharp` ∈ (0, 1]: its resolution
     *  relative to the canvas. Returns true while there is more to refine. */
    render(renderer, camera, group, now, sharp = 1) {
        const u = this.uniforms;
        if (this._ms) {
            const t = Math.min(1, (now - this._t0) / this._ms);
            u.uMix.value = ease(Math.max(0, t));
            if (t >= 1) { this._ms = 0; this._layout(); }
            this._dirty = true;
        }
        camera.updateMatrixWorld();
        group.updateMatrixWorld();
        const buf = renderer.getDrawingBufferSize(new THREE.Vector2());
        const w = Math.max(4, Math.round(buf.x * sharp)), h = Math.max(4, Math.round(buf.y * sharp));
        const inv = group.matrixWorld.clone().invert();
        const m = inv.clone().multiply(camera.matrixWorld).multiply(camera.projectionMatrixInverse);
        const seen = `${w},${h},${m.elements.map((x) => x.toFixed(5)).join()}`;
        if (this._dirty || seen !== this._seen) this._pass = 0;
        else if (this._pass >= PASSES) return false;
        this._seen = seen; this._dirty = false;
        const k = this._pass++;
        this.march.material.blendAlpha = 1 / (k + 1);
        if (k) u.uJitter.value.set((halton(k, 2) - 0.5) * 2 / w, (halton(k, 3) - 0.5) * 2 / h, k * 0.618);
        else u.uJitter.value.set(0, 0, 0);
        u.uToLocal.value.copy(m);
        u.uCam.value.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(inv);
        // Light from over the viewer's left shoulder.
        u.uLight.value.set(-0.55, 0.62, 0.62).transformDirection(camera.matrixWorld).transformDirection(inv);
        if (this.target.width !== w || this.target.height !== h) this.target.setSize(w, h);
        const prev = renderer.getRenderTarget();
        const clear = renderer.autoClear;
        renderer.autoClear = false;             // later passes add to the first
        renderer.setRenderTarget(this.target);
        renderer.render(this.marchScene, this.marchCam);
        renderer.setRenderTarget(prev);
        renderer.autoClear = clear;
        return this._pass < PASSES;
    }

    get blending() { return this._ms > 0; }
    setVisible(v) { this.object.visible = v; if (v) this._dirty = true; }
}
