// GC-ATLAS — the shaded field, drawn on the GPU.
//
// The field used to be painted into a 360 × 181 canvas and stretched over the
// sphere, so zooming in showed blurred colours. Here the grid values
// themselves go to the GPU (one float per cell) and every screen pixel looks
// up its own latitude and longitude, interpolates the VALUE, and only then
// applies the colour map. The picture stays sharp at any zoom, a colour
// always means the value the colourbar says, and the edge of missing data
// (SST at the coast) is a clean line.
//
// Interpolation is Catmull–Rom: it passes through the grid values and is
// limited to the range of the four cells around the pixel, so it adds no new
// extremes. Next to missing cells it falls back to a weighted mean of the
// neighbours that exist. Cell (row i, column j) sits exactly at 90 − i °N,
// −180 + j °E. (The canvas texture put cell edges there instead, which drew
// everything half a degree too far east.)
//
// Also drawn here, each switchable:
//   relief   brightness modulated by the terrain's hillshade (relief.js)
//   ground   diagonal hatching where the pressure level is below the surface
//            (p > p_s), i.e. where ERA5's values are extrapolations
//   bands    filled contours: one colour per contour interval
//   limb     a slight tint toward the edge of the disk
//
// setData() can blend from the previous field over a few hundred ms (the
// month steps of an animation). Only the picture blends: hover, contour
// labels and panels always read the target month.

import * as THREE from 'three';
import { GRID } from './data.js';
import { lutStops, NAN_RGB } from './colormap.js';

/** What a missing cell holds in a grid texture (NaN tests don't survive
 *  every shader compiler). Anything below MISSING_LIMIT is missing. */
export const MISSING = -1e30;
const MISSING_F32 = Math.fround(MISSING);

/** GLSL shared by everything that reads a (181 × 360) grid texture:
 *  gridCoord(lat, lon in radians) → (column, row), and
 *  gridValue(texture, coord) → (value, coverage 0…1). */
export const GRID_GLSL = /* glsl */`
    const float G_PI = 3.14159265358979;
    const int G_NLON = ${GRID.nlon};
    const int G_NLAT = ${GRID.nlat};

    vec2 gridCoord(float lat, float lon) {
        return vec2(degrees(lon) + 180.0, 90.0 - degrees(lat));
    }
    vec2 gridCoord(vec3 n) {
        return gridCoord(atan(n.y, length(n.xz)), atan(n.x, n.z));
    }
    ivec2 gridWrap(ivec2 c) {
        // Over the pole a meridian continues 180° away.
        if (c.y < 0) { c.y = -c.y; c.x += G_NLON / 2; }
        if (c.y > G_NLAT - 1) { c.y = 2 * (G_NLAT - 1) - c.y; c.x += G_NLON / 2; }
        c.x = ((c.x % G_NLON) + G_NLON) % G_NLON;
        return c;
    }
    float gridCell(sampler2D t, ivec2 c) { return texelFetch(t, gridWrap(c), 0).r; }

    vec4 gridCubic(float t) {
        float t2 = t * t, t3 = t2 * t;
        return 0.5 * vec4(-t + 2.0 * t2 - t3, 2.0 - 5.0 * t2 + 3.0 * t3,
                          t + 4.0 * t2 - 3.0 * t3, -t2 + t3);
    }

    /** Weighted mean of the cells that exist among the four around g, and
     *  the share of the weight they hold. */
    vec2 gridBilinear(sampler2D t, vec2 g) {
        vec2 b = floor(g), f = g - b;
        ivec2 i = ivec2(b);
        float s = 0.0, w = 0.0;
        for (int k = 0; k < 4; k++) {
            ivec2 o = ivec2(k & 1, k >> 1);
            float v = gridCell(t, i + o);
            float q = (o.x == 1 ? f.x : 1.0 - f.x) * (o.y == 1 ? f.y : 1.0 - f.y);
            if (v > -1e29) { s += q * v; w += q; }
        }
        return vec2(w > 0.0 ? s / w : 0.0, w);
    }

    vec2 gridValue(sampler2D t, vec2 g) {
        vec2 b = floor(g), f = g - b;
        ivec2 i = ivec2(b);
        vec4 wx = gridCubic(f.x), wy = gridCubic(f.y);
        float s = 0.0, lo = 1e30, hi = -1e30;
        for (int y = 0; y < 4; y++) {
            for (int x = 0; x < 4; x++) {
                float v = gridCell(t, i + ivec2(x - 1, y - 1));
                if (v < -1e29) return gridBilinear(t, g);
                s += wx[x] * wy[y] * v;
                if ((x == 1 || x == 2) && (y == 1 || y == 2)) { lo = min(lo, v); hi = max(hi, v); }
            }
        }
        return vec2(clamp(s, lo, hi), 1.0);
    }
`;

/** Copy grid values into a texture array, missing cells as MISSING. */
export function packGrid(dst, src) {
    for (let i = 0; i < src.length; i++) {
        const v = src[i];
        dst[i] = v - v === 0 ? v : MISSING;      // finite?
    }
    return dst;
}

/** A (nlat × nlon) one-float-per-cell texture for gridCell(). */
export function gridTexture(data = new Float32Array(GRID.nlat * GRID.nlon).fill(MISSING)) {
    const t = new THREE.DataTexture(data, GRID.nlon, GRID.nlat, THREE.RedFormat, THREE.FloatType);
    t.minFilter = t.magFilter = THREE.NearestFilter;
    t.needsUpdate = true;
    return t;
}

const VERT = /* glsl */`
    #include <clipping_planes_pars_vertex>
    varying vec3 vPos;
    varying vec3 vCam;
    void main() {
        vPos = position;
        vCam = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        #include <clipping_planes_vertex>
        gl_Position = projectionMatrix * mvPosition;
    }
`;

const FRAG = /* glsl */`
    precision highp float;
    precision highp int;
    precision highp sampler2D;
    #include <clipping_planes_pars_fragment>
    varying vec3 vPos;
    varying vec3 vCam;
    uniform sampler2D tField;
    uniform sampler2D tRelief;
    uniform sampler2D tSurf;
    uniform vec3  uLut[11];
    uniform float uMin;
    uniform float uMax;
    uniform float uBand;
    uniform float uRelief;
    uniform float uGround;      // pressure level (hPa); 0 = no hatching
    uniform float uMute;        // 0 … 1: fade the shading to a dark base map
    uniform vec3  uNan;
    uniform vec3  uAir;
    uniform vec2  uMapScale;    // degrees per world unit
    uniform float uMapLon;
    ${GRID_GLSL}

    vec3 ramp(float t) {
        t = clamp(t, 0.0, 1.0) * 10.0;
        int i = min(int(t), 9);
        return mix(uLut[i], uLut[i + 1], t - float(i));
    }
    vec3 shadeOf(float v) { return ramp((v - uMin) / max(uMax - uMin, 1e-30)); }

    void main() {
        #include <clipping_planes_fragment>
        #ifdef FLAT_MAP
            float lat = radians(vPos.y * uMapScale.y);
            float lon = radians(vPos.x * uMapScale.x + uMapLon);
            vec3 n = vec3(cos(lat) * sin(lon), sin(lat), cos(lat) * cos(lon));
            vec2 g = gridCoord(lat, lon);
        #else
            vec3 n = normalize(vPos);
            vec2 g = gridCoord(n);
        #endif
        vec2 s = gridValue(tField, g);

        vec3 col;
        if (uBand > 0.0) {
            // One colour per interval, the step between two of them one pixel wide.
            float e = s.x / uBand, k = floor(e + 0.5);
            float t = clamp((e - k) / max(fwidth(e), 1e-6) + 0.5, 0.0, 1.0);
            col = mix(shadeOf((k - 0.5) * uBand), shadeOf((k + 0.5) * uBand), t);
        } else {
            col = shadeOf(s.x);
        }

        vec2 uvR = vec2(g.x / 360.0, (g.y * ${(1 / 180).toFixed(10)} * 720.0 + 0.5) / 721.0);
        // The seam at 180° would pick a coarse mip level: take the gradient
        // of a continuous coordinate instead.
        vec2 uvS = vec2(fract(uvR.x + 0.5), uvR.y);
        vec2 dx = dFdx(uvR), dy = dFdy(uvR), ex = dFdx(uvS), ey = dFdy(uvS);
        if (abs(ex.x) + abs(ey.x) < abs(dx.x) + abs(dy.x)) { dx = ex; dy = ey; }
        vec4 relief = textureGrad(tRelief, uvR, dx, dy);

        if (uMute > 0.0) {
            // Dark base map under the 3-D surfaces: sea, land, high ground.
            float h = relief.g;
            vec3 base = mix(vec3(0.030, 0.075, 0.075), vec3(0.090, 0.150, 0.125), smoothstep(0.004, 0.02, h));
            base = mix(base, vec3(0.30, 0.36, 0.32), smoothstep(0.12, 0.85, h));
            col = mix(col, base, uMute);
        }
        float cover = smoothstep(0.5 - 0.5 * min(fwidth(s.y), 0.9), 0.5 + 0.5 * min(fwidth(s.y), 0.9), s.y);
        if (s.y >= 1.0) cover = 1.0;
        // Fields blank below ground (the stationary eddies): plain grey under
        // the hatching rather than the no-data colour.
        vec3 blank = uGround > 0.0 ? vec3(0.42, 0.45, 0.43) : uNan;
        col = mix(blank, col, max(cover, uMute));

        col *= 1.0 + (relief.r * 2.0 - 1.0) * mix(uRelief, 1.6, uMute);

        if (uGround > 0.0 && uMute < 1.0) {
            vec2 ps = gridValue(tSurf, g);
            float over = smoothstep(0.0, 1.0, (uGround - ps.x) / max(fwidth(ps.x), 0.5));
            // Planes through the globe about an axis over the oceans, so the
            // stripes keep their spacing across every high plateau.
            float d = dot(n, vec3(-0.383, 0.643, -0.663)) * 92.0;
            float w = fwidth(d);
            float line = smoothstep(0.30 + w, 0.30 - w, abs(fract(d) - 0.5));
            line = mix(line, 0.6, smoothstep(0.35, 0.9, w));      // too fine to draw
            col = mix(col, uNan, over * ps.y * line * 0.50 * (1.0 - uMute));
        }

        #ifndef FLAT_MAP
            float mu = clamp(dot(n, normalize(vCam - n)), 0.0, 1.0);
            float limb = pow(1.0 - mu, 4.0);
            col = mix(col, uAir, 0.42 * limb);
        #endif
        gl_FragColor = vec4(col, 1.0);
    }
`;

const BLANK = (() => {
    const t = new THREE.DataTexture(new Uint8Array([128, 0, 0, 255]), 1, 1);
    t.needsUpdate = true;
    return t;
})();

const ease = (t) => t * t * (3 - 2 * t);

/** A grid texture that can blend to new values. set() starts (or snaps),
 *  step() advances; `f` is the eased progress, 1 when settled. */
export class BlendGrid {
    constructor() {
        this.shown = new Float32Array(GRID.nlat * GRID.nlon).fill(MISSING);
        this.target = new Float32Array(this.shown.length).fill(MISSING);
        this.from = null;
        this.texture = gridTexture(this.shown);
        this.f = 1;
        this._key = null; this._t0 = 0; this._dur = 0;
    }

    /** `key` names what is shown apart from its time (field, level, mode…):
     *  only when it matches what is on screen do the values blend, over
     *  `ms`. Returns 'same' (these values are already shown or on their
     *  way), 'blend' or 'snap'. */
    set(values, { key = null, ms = 0 } = {}) {
        const n = values.length, same = this._key != null && this._key === key;
        // Re-paints of the field already on its way (another tile landed, a
        // colour range changed) must not restart the blend.
        let moved = !same;
        for (let i = 7; i < n && !moved; i += 61) {
            const v = values[i], t = this.target[i];
            moved = v - v === 0 ? Math.fround(v) !== t : t !== MISSING_F32;
        }
        this._key = key;
        if (!moved) { packGrid(this.target, values); if (!this._dur) this._snap(); return 'same'; }
        if (same && ms > 0) {
            this.from = Float32Array.from(this.shown);
            packGrid(this.target, values);
            this._t0 = performance.now(); this._dur = ms; this.f = 0;
            return 'blend';
        }
        packGrid(this.target, values);
        this._snap();
        return 'snap';
    }

    _snap() {
        this.shown.set(this.target);
        this._dur = 0; this.f = 1;
        this.texture.needsUpdate = true;
    }

    /** Advance a blend. True while one is running (this frame included). */
    step(now = performance.now()) {
        if (!this._dur) return false;
        const t = Math.min(1, Math.max(0, (now - this._t0) / this._dur));
        if (t >= 1) { this._snap(); return true; }
        const f = this.f = ease(t), a = this.from, b = this.target, out = this.shown;
        for (let i = 0; i < out.length; i++) {
            out[i] = a[i] < -1e29 || b[i] < -1e29 ? b[i] : a[i] + f * (b[i] - a[i]);
        }
        this.texture.needsUpdate = true;
        return true;
    }
}

export class FieldLayer {
    constructor({ mapW, mapH, clip = {} }) {
        this.grid = new BlendGrid();
        this._range0 = this._range1 = [0, 1];
        this.uniforms = {
            tField:    { value: this.grid.texture },
            tRelief:   { value: BLANK },
            tSurf:     { value: null },
            uLut:      { value: lutStops('viridis').map((c) => new THREE.Vector3(...c)) },
            uMin:      { value: 0 },
            uMax:      { value: 1 },
            uBand:     { value: 0 },
            uRelief:   { value: 0 },
            uGround:   { value: 0 },
            uMute:     { value: 0 },
            uNan:      { value: new THREE.Vector3(...NAN_RGB) },
            uAir:      { value: new THREE.Vector3(0.36, 0.86, 0.74) },
            uMapScale: { value: new THREE.Vector2(360 / mapW, 180 / mapH) },
            uMapLon:   { value: 0 },
        };
        const make = (defines, planes) => new THREE.ShaderMaterial({
            defines, uniforms: this.uniforms, vertexShader: VERT, fragmentShader: FRAG,
            clipping: !!planes, clippingPlanes: planes || null,
            side: defines.FLAT_MAP ? THREE.DoubleSide : THREE.FrontSide,
        });
        this.sphereMaterial = make({}, clip.sphere);
        this.planeMaterial = make({ FLAT_MAP: '' }, clip.plane);
    }

    /** Paint `values` (nlat × nlon); see BlendGrid.set for the blending. */
    setData(values, { vmin, vmax, cmap, blendKey = null, blendMs = 0 } = {}) {
        const u = this.uniforms;
        lutStops(cmap).forEach((c, i) => u.uLut.value[i].set(...c));
        const how = this.grid.set(values, { key: blendKey, ms: blendMs });
        if (how === 'blend') this._range0 = [u.uMin.value, u.uMax.value];
        this._range1 = [vmin, vmax];
        if (this.grid.f >= 1) { u.uMin.value = vmin; u.uMax.value = vmax; }
    }

    step(now) {
        if (!this.grid.step(now)) return false;
        const f = this.grid.f, [l0, h0] = this._range0, [l1, h1] = this._range1;
        this.uniforms.uMin.value = l0 + f * (l1 - l0);
        this.uniforms.uMax.value = h0 + f * (h1 - h0);
        return true;
    }

    setMapLon(lon) { this.uniforms.uMapLon.value = lon; }
}
