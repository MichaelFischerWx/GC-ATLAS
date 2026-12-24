// GC-ATLAS — wind particles advected on the GPU.
//
// The CPU version (particles.js, still the fallback) moved 12,000 particles
// and re-sent 5.6 MB of vertices to the graphics card every frame. Here a
// particle's position lives in a texture that a shader steps forward, so the
// JavaScript cost per frame is a few draw calls and there is room for several
// times as many particles, with longer, smoother trails.
//
//   state    (x, y, z, age) per particle: a point on the unit sphere, so
//            there is no pole or date-line special case. Two textures, read
//            from one and write the other.
//   history  the last HIST positions, one layer of a texture array each,
//            overwritten in turn. A trail is the current position followed
//            by those layers, newest first.
//
// Each trail is a ribbon that faces the screen, tapering in width and
// opacity toward its tail; opacity also rises with wind speed. Its ink is
// dark over light shading and light over dark, as in colormap.js inkWeight.
//
// The step is the CPU version's: 0.0042° of great circle per frame at 60 Hz
// for each m/s, second-order (midpoint) in space. Steps follow the clock, so
// flow speed doesn't depend on the display's refresh rate.

import * as THREE from 'three';
import { GRID } from './data.js';
import { GRID_GLSL, MISSING } from './field_layer.js';
import { INK_DARK, INK_LIGHT, INK_LUM_LO, INK_LUM_HI } from './colormap.js';

const SIDE       = 160;              // state texture side: up to 25,600 particles
const HIST       = 16;               // stored positions per trail
const EVERY      = 2;                // steps between stored positions
const SPEED      = 0.0042 * Math.PI / 180;   // rad per (m/s · step)
const STEP_MS    = 1000 / 60;
const MAX_AGE    = 240;              // steps
const POLE_MASK  = 85;
const RADIUS     = 1.006;
const DEFAULT_N  = 18000;

const QUAD_VERT = /* glsl */`
    void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const STEP_FRAG = /* glsl */`
    precision highp float;
    precision highp int;
    precision highp sampler2D;
    uniform sampler2D tState;
    uniform sampler2D tWind;
    uniform float uSeed;
    uniform float uSpeed;
    uniform float uReset;
    ${GRID_GLSL}

    uvec3 pcg(uvec3 v) {
        v = v * 1664525u + 1013904223u;
        v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
        v ^= v >> 16u;
        v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
        return v;
    }
    vec3 rand(float salt) {
        uvec3 r = pcg(uvec3(uint(gl_FragCoord.x), uint(gl_FragCoord.y), floatBitsToUint(uSeed + salt)));
        return vec3(r) / 4294967295.0;
    }
    /** (u, v, 1), or w = 0 where the wind is missing. */
    vec3 wind(vec3 n) {
        vec2 g = gridCoord(n), b = floor(g), f = g - b;
        ivec2 i = ivec2(b);
        vec4 q[4];
        for (int k = 0; k < 4; k++) q[k] = texelFetch(tWind, gridWrap(i + ivec2(k & 1, k >> 1)), 0);
        for (int k = 0; k < 4; k++) if (q[k].x < -1e29 || q[k].y < -1e29) return vec3(0.0);
        return vec3(mix(mix(q[0].xy, q[1].xy, f.x), mix(q[2].xy, q[3].xy, f.x), f.y), 1.0);
    }
    vec3 move(vec3 n, vec3 from, vec2 uv, float h) {
        float c = max(length(from.xz), 1e-4);
        vec3 east = vec3(from.z, 0.0, -from.x) / c;
        vec3 north = cross(from, east);
        return normalize(n + (uv.x * east + uv.y * north) * uSpeed * h);
    }
    vec4 spawn(float age) {
        vec3 r = rand(1.0);
        float sMax = sin(radians(${POLE_MASK.toFixed(1)}));
        float y = (2.0 * r.x - 1.0) * sMax;          // even cover per unit area
        float a = 2.0 * G_PI * r.y, c = sqrt(1.0 - y * y);
        return vec4(c * sin(a), y, c * cos(a), age);
    }
    void main() {
        vec4 s = texelFetch(tState, ivec2(gl_FragCoord.xy), 0);
        if (uReset > 0.5) { gl_FragColor = spawn(floor(rand(2.0).z * ${MAX_AGE.toFixed(1)})); return; }
        vec3 w = wind(s.xyz);
        // Lifetimes differ between particles so they never blink in step.
        float life = ${MAX_AGE.toFixed(1)} * (0.65 + 0.7 * fract(dot(floor(gl_FragCoord.xy), vec2(0.754877, 0.569840))));
        if (w.z < 0.5 || s.w > life || abs(s.y) > 0.9986) { gl_FragColor = spawn(0.0); return; }
        vec3 mid = move(s.xyz, s.xyz, w.xy, 0.5);
        vec3 wm = wind(mid);
        gl_FragColor = vec4(move(s.xyz, mid, wm.z > 0.5 ? wm.xy : w.xy, 1.0), s.w + 1.0);
    }
`;

const COPY_FRAG = /* glsl */`
    precision highp float;
    precision highp sampler2D;
    uniform sampler2D tState;
    void main() { gl_FragColor = texelFetch(tState, ivec2(gl_FragCoord.xy), 0); }
`;

const TRAIL_VERT = /* glsl */`
    precision highp float;
    precision highp int;
    precision highp sampler2D;
    precision highp sampler2DArray;
    attribute vec2 corner;              // (position along the trail, side ±1)
    uniform sampler2D tState;
    uniform sampler2D tWind;
    uniform sampler2D tShade;
    uniform sampler2DArray tHist;
    uniform int uHead;                  // newest stored layer
    uniform float uSince;               // steps since it was written
    uniform vec2 uViewport;
    uniform float uWidth;
    uniform float uFlat;                // 1 on the map
    uniform float uMapLon;
    uniform vec2 uMapHalf;
    uniform float uRadius;
    uniform float uFallbackInk;
    uniform float uHaveShade;
    varying float vAlpha;
    varying float vInk;
    varying float vSide;
    ${GRID_GLSL}

    vec4 at(ivec2 id, int k) {
        if (k == 0) return texelFetch(tState, id, 0);
        return texelFetch(tHist, ivec3(id, (uHead - (k - 1) + ${HIST}) % ${HIST}), 0);
    }
    float mapX(vec3 n) {
        float x = degrees(atan(n.x, n.z)) - uMapLon;
        return (x - 360.0 * floor((x + 180.0) / 360.0)) / 180.0 * uMapHalf.x;
    }
    vec4 place(vec3 n) {
        if (uFlat > 0.5) {
            float y = atan(n.y, length(n.xz)) / (0.5 * G_PI) * uMapHalf.y;
            return projectionMatrix * modelViewMatrix * vec4(mapX(n), y, (uRadius - 1.0) * 0.25, 1.0);
        }
        return projectionMatrix * modelViewMatrix * vec4(n * uRadius, 1.0);
    }
    void main() {
        ivec2 id = ivec2(gl_InstanceID % ${SIDE}, gl_InstanceID / ${SIDE});
        vec4 head = at(id, 0);
        int k = int(corner.x + 0.5);
        // Trail points from before the particle's birth belong to its
        // previous life: fold them onto the oldest point of this one.
        int kMax = head.w < uSince ? 0 : 1 + int(floor((head.w - uSince) / ${EVERY.toFixed(1)}));
        int kk = min(k, min(kMax, ${HIST}));
        vec3 p = at(id, kk).xyz;
        vec3 q = at(id, max(kk - 1, 0)).xyz;             // toward the head
        vec3 r = at(id, min(kk + 1, min(kMax, ${HIST}))).xyz;
        vec4 cp = place(p), cq = place(q), cr_ = place(r);
        vec2 sq = cq.xy / cq.w, sr = cr_.xy / cr_.w;
        vec2 dir = (sq - sr) * uViewport;
        float len = length(dir);
        dir = len > 1e-3 ? dir / len : vec2(1.0, 0.0);

        float along = corner.x / ${HIST.toFixed(1)};
        float width = uWidth * mix(1.0, 0.25, along);
        cp.xy += vec2(-dir.y, dir.x) * corner.y * (0.5 * width + 0.5) / uViewport * 2.0 * cp.w;
        gl_Position = cp;
        vSide = corner.y * (0.5 * width + 0.5) / max(0.5 * width, 1e-3);

        vec2 g = gridCoord(head.xyz);
        vec4 w = texelFetch(tWind, gridWrap(ivec2(floor(g + 0.5))), 0);
        float speed = w.x < -1e29 ? 0.0 : length(w.xy);
        float born = smoothstep(0.0, 18.0, head.w);
        float life = ${MAX_AGE.toFixed(1)} * (0.65 + 0.7 * fract(dot(vec2(id), vec2(0.754877, 0.569840))));
        float dying = 1.0 - smoothstep(life - 28.0, life - 1.0, head.w);
        vAlpha = mix(0.34, 0.95, clamp(speed / 28.0, 0.0, 1.0)) * born * dying * pow(1.0 - along, 1.35);
        // A trail across the map's edge would streak over the whole width.
        if (uFlat > 0.5 && abs(mapX(q) - mapX(r)) > uMapHalf.x * 0.5) vAlpha = 0.0;
        if (uFlat > 0.5 && abs(mapX(p) - mapX(head.xyz)) > uMapHalf.x * 0.5) vAlpha = 0.0;

        vInk = uFallbackInk;
        if (uHaveShade > 0.5) {
            vec3 bg = textureLod(tShade, vec2((g.x + 0.5) / 360.0, 1.0 - (g.y + 0.5) / 181.0), 0.0).rgb;
            vInk = smoothstep(${INK_LUM_LO.toFixed(3)}, ${INK_LUM_HI.toFixed(3)}, dot(bg, vec3(0.2126, 0.7152, 0.0722)));
        }
    }
`;

const TRAIL_FRAG = /* glsl */`
    precision highp float;
    uniform vec3 uDark;
    uniform vec3 uLight;
    varying float vAlpha;
    varying float vInk;
    varying float vSide;
    void main() {
        float a = vAlpha * (1.0 - smoothstep(0.55, 1.35, abs(vSide)));
        if (a < 0.01) discard;
        gl_FragColor = vec4(mix(uLight, uDark, vInk), a);
    }
`;

export class GpuParticles {
    /** Can this renderer advect in float textures? */
    static supported(renderer) {
        const gl = renderer.getContext();
        return typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext
            && !!gl.getExtension('EXT_color_buffer_float')
            && gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS) >= 5;
    }

    /** getWind() → { u, v } grids on (nlat × nlon), or null while they load;
     *  the arrays are compared by identity to know when they changed. */
    constructor(renderer, getWind, { mapW, mapH, shade = null } = {}) {
        this.renderer = renderer;
        this.getWind = getWind;
        const opts = { type: THREE.FloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter,
                       magFilter: THREE.NearestFilter, depthBuffer: false, generateMipmaps: false };
        this.state = [0, 1].map(() => new THREE.WebGLRenderTarget(SIDE, SIDE, opts));
        this.hist = new THREE.WebGLArrayRenderTarget(SIDE, SIDE, HIST, { depthBuffer: false });
        Object.assign(this.hist.texture, { type: THREE.FloatType, format: THREE.RGBAFormat,
            minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });

        const n = GRID.nlat * GRID.nlon;
        this.windData = new Float32Array(n * 2).fill(MISSING);
        this.windTex = new THREE.DataTexture(this.windData, GRID.nlon, GRID.nlat, THREE.RGFormat, THREE.FloatType);
        this.windTex.needsUpdate = true;
        this.windSrc = null;

        const pass = (fragmentShader, uniforms) => new THREE.ShaderMaterial({
            vertexShader: QUAD_VERT, fragmentShader, uniforms, depthTest: false, depthWrite: false,
            blending: THREE.NoBlending,
        });
        this.stepMat = pass(STEP_FRAG, { tState: { value: null }, tWind: { value: this.windTex },
            uSeed: { value: 0 }, uSpeed: { value: SPEED }, uReset: { value: 0 } });
        this.copyMat = pass(COPY_FRAG, { tState: { value: null } });
        this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.stepMat);
        this.quad.frustumCulled = false;
        this.passScene = new THREE.Scene(); this.passScene.add(this.quad);
        this.passCam = new THREE.Camera();

        // One ribbon, HIST + 1 points long, drawn once per particle.
        const corner = new Float32Array((HIST + 1) * 4);
        const index = [];
        for (let k = 0; k <= HIST; k++) {
            corner.set([k, -1, k, 1], k * 4);
            if (k < HIST) { const a = 2 * k; index.push(a, a + 1, a + 2, a + 2, a + 1, a + 3); }
        }
        const geom = new THREE.InstancedBufferGeometry();
        geom.setAttribute('corner', new THREE.BufferAttribute(corner, 2));
        geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array((HIST + 1) * 6), 3));
        geom.setIndex(index);
        geom.instanceCount = DEFAULT_N;
        this.geom = geom;
        this.uniforms = {
            tState: { value: null }, tWind: { value: this.windTex }, tHist: { value: this.hist.texture },
            tShade: { value: shade }, uHaveShade: { value: 0 }, uFallbackInk: { value: 0 },
            uHead: { value: 0 }, uSince: { value: 0 },
            uViewport: { value: new THREE.Vector2(1, 1) }, uWidth: { value: 2 },
            uFlat: { value: 0 }, uMapLon: { value: 0 }, uRadius: { value: RADIUS },
            uMapHalf: { value: new THREE.Vector2(mapW / 2, mapH / 2) },
            uDark: { value: new THREE.Color(INK_DARK) }, uLight: { value: new THREE.Color(INK_LIGHT) },
        };
        this.object = new THREE.Mesh(geom, new THREE.ShaderMaterial({
            transparent: true, depthWrite: false, side: THREE.DoubleSide,
            uniforms: this.uniforms, vertexShader: TRAIL_VERT, fragmentShader: TRAIL_FRAG,
        }));
        this.object.frustumCulled = false;
        this.object.renderOrder = 4;

        this.head = 0; this.tick = 0; this.last = 0; this.owed = 0;
        this._run(this.stepMat, this.state[0], { uReset: 1, uSeed: Math.random() * 1000 });
        for (let k = 0; k < HIST; k++) this._store(k);
    }

    _run(mat, target, values = {}, layer = 0) {
        const r = this.renderer, prev = r.getRenderTarget(), auto = r.autoClear;
        for (const [k, v] of Object.entries(values)) mat.uniforms[k].value = v;
        this.quad.material = mat;
        r.autoClear = false;
        r.setRenderTarget(target, layer);
        r.render(this.passScene, this.passCam);
        r.setRenderTarget(prev);
        r.autoClear = auto;
    }

    _store(layer) { this._run(this.copyMat, this.hist, { tState: this.state[0].texture }, layer); }

    /** Pull the wind again if its arrays changed. False while there is none. */
    _syncWind() {
        const w = this.getWind();
        if (!w?.u || !w?.v) return !!this.windSrc;
        if (this.windSrc?.u === w.u && this.windSrc?.v === w.v) return true;
        const d = this.windData;
        for (let i = 0; i < w.u.length; i++) {
            const u = w.u[i], v = w.v[i], ok = u - u === 0 && v - v === 0;
            d[2 * i] = ok ? u : MISSING;
            d[2 * i + 1] = ok ? v : MISSING;
        }
        this.windTex.needsUpdate = true;
        this.windSrc = { u: w.u, v: w.v };
        return true;
    }

    /** Advance to `now` (ms): whole 60 Hz steps, at most four per frame. */
    step(now = performance.now()) {
        const ready = this._syncWind();
        this.object.visible = this._wanted !== false && ready;
        if (!ready) return;
        this.owed = Math.min(4 * STEP_MS, this.owed + Math.max(0, now - (this.last || now - STEP_MS)));
        this.last = now;
        while (this.owed >= STEP_MS * 0.98) {
            this.owed -= STEP_MS;
            this.tick++;
            this._run(this.stepMat, this.state[1],
                { tState: this.state[0].texture, uReset: 0, uSeed: (this.tick * 0.6180339887) % 4096 });
            this.state.reverse();
            if (this.tick % EVERY === 0) {
                this.head = (this.head + 1) % HIST;
                this._store(this.head);
            }
        }
        const u = this.uniforms;
        u.tState.value = this.state[0].texture;
        u.uHead.value = this.head;
        u.uSince.value = this.tick % EVERY;
        this.renderer.getDrawingBufferSize(u.uViewport.value);
        u.uWidth.value = 1.15 * this.renderer.getPixelRatio();
    }

    setProjection({ flat, mapLon = 0 }) {
        this.uniforms.uFlat.value = flat ? 1 : 0;
        this.uniforms.uMapLon.value = mapLon;
    }

    /** The colour texture under the particles is painted (ink can follow it). */
    setShadeReady() { this.uniforms.uHaveShade.value = 1; }
    setFallbackInk(w) { this.uniforms.uFallbackInk.value = w; }
    setVisible(v) { this._wanted = v; this.object.visible = v && !!this.windSrc; }
    setRadius(r) { this.uniforms.uRadius.value = r; }
    get count() { return this.geom.instanceCount; }
    set count(n) { this.geom.instanceCount = Math.max(1000, Math.min(SIDE * SIDE, Math.round(n))); }
    onProjectionChanged() {}
}
