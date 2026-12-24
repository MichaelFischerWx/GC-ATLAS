// GC-ATLAS — contour overlay.
// Renders anti-aliased isolines on top of the shaded field by interpolating
// the raw grid values at every pixel (field_layer.js GRID_GLSL, the same
// Catmull–Rom lookup as the shading, so lines and colours agree and curves
// stay smooth when zoomed in) and computing the sub-pixel distance to the
// nearest v = k*interval level (fwidth()-based AA).
//
// Two meshes, one per projection (sphere + plane), both bound to the same
// material/texture. Toggle visibility via setVisible; push new values via
// setData; change interval / emphasis level via setInterval.

import * as THREE from 'three';
import { BlendGrid, GRID_GLSL } from './field_layer.js';
import { INK_DARK, INK_LIGHT, INK_LUM_LO, INK_LUM_HI } from './colormap.js';

const SPHERE_R = 1.0015;  // lifted slightly above the shaded globe

const VERT = /* glsl */`
    varying vec3 vPos;
    void main() {
        vPos = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
`;

// uEmphasis is the value to draw extra-bold (0 for divergent fields; NaN
// disables emphasis). uEmphasisOn is a flag because WebGL2 doesn't have NaN
// literals in a portable way.
const FRAG = /* glsl */`
    precision highp float;
    precision highp int;
    precision highp sampler2D;
    uniform sampler2D tScalar;
    uniform float uInterval;
    uniform float uEmphasis;
    uniform float uEmphasisOn;
    uniform vec2  uMapScale;
    uniform float uMapLon;
    uniform vec3  uInk;
    uniform float uOpacity;
    // Local ink: when the shaded field's colour texture is bound, each
    // contour fragment takes dark ink over light shading and light ink over
    // dark shading (thresholds shared with colormap.js#inkWeight).
    uniform sampler2D tShade;
    uniform float uShadeOn;
    uniform vec3  uInkDark;
    uniform vec3  uInkLight;
    varying vec3 vPos;
    ${GRID_GLSL}

    void main() {
        #ifdef FLAT_MAP
            vec2 g = gridCoord(radians(vPos.y * uMapScale.y), radians(vPos.x * uMapScale.x + uMapLon));
        #else
            vec2 g = gridCoord(normalize(vPos));
        #endif
        vec2 sv = gridValue(tScalar, g);
        float v = sv.x;

        // Regular contours at multiples of uInterval.
        float s = v / uInterval;
        float f = fract(s);
        float d = min(f, 1.0 - f);     // 0..0.5; 0 exactly on a contour
        float w = max(fwidth(s), 1e-5);
        float aa = 1.0 - smoothstep(w * 0.5, w * 1.5, d);

        // Optional emphasised line (e.g. v = 0 for divergent fields).
        float emph = 0.0;
        if (uEmphasisOn > 0.5) {
            float de = abs(v - uEmphasis);
            float we = max(fwidth(v), 1e-5);
            emph = 1.0 - smoothstep(we * 0.8, we * 2.2, de);
        }

        float alpha = max(aa * uOpacity, emph * min(uOpacity * 1.6, 1.0));
        if (alpha < 0.01 || sv.y < 0.5) discard;     // nothing here, or missing data
        vec3 ink = uInk;
        if (uShadeOn > 0.5) {
            // (texel centres sit on the grid points; linear light: sRGB texture)
            vec3 bg = textureLod(tShade, vec2((g.x + 0.5) / 360.0, 1.0 - (g.y + 0.5) / 181.0), 0.0).rgb;
            float lum = dot(bg, vec3(0.2126, 0.7152, 0.0722));
            ink = mix(uInkLight, uInkDark, smoothstep(${INK_LUM_LO.toFixed(3)}, ${INK_LUM_HI.toFixed(3)}, lum));
        }
        gl_FragColor = vec4(ink, alpha);
    }
`;

export class ContourField {
    constructor({ nlon, nlat, mapW, mapH }) {
        this.nlon = nlon;
        this.nlat = nlat;
        this.grid = new BlendGrid();

        this.material = new THREE.ShaderMaterial({
            transparent: true,
            depthWrite: false,
            vertexShader: VERT,
            fragmentShader: FRAG,
            uniforms: {
                tScalar:     { value: this.grid.texture },
                uInterval:   { value: 10.0 },
                uEmphasis:   { value: 0.0 },
                uEmphasisOn: { value: 0.0 },
                uMapScale:   { value: new THREE.Vector2(360 / mapW, 180 / mapH) },
                uMapLon:     { value: 0 },
                uInk:        { value: new THREE.Color(0x0a1712) },
                uOpacity:    { value: 0.85 },
                tShade:      { value: null },
                uShadeOn:    { value: 0.0 },
                uInkDark:    { value: new THREE.Color(INK_DARK) },
                uInkLight:   { value: new THREE.Color(INK_LIGHT) },
            },
        });

        const sphereGeom = new THREE.SphereGeometry(SPHERE_R, 192, 96);
        this.sphereMesh = new THREE.Mesh(sphereGeom, this.material);
        this.sphereMesh.renderOrder = 2;

        // Plane overlay: the same uniforms, positions read as map coordinates.
        this.planeMaterial = new THREE.ShaderMaterial({
            transparent: true, depthWrite: false, defines: { FLAT_MAP: '' },
            vertexShader: VERT, fragmentShader: FRAG, uniforms: this.material.uniforms,
        });

        const planeGeom = new THREE.PlaneGeometry(mapW, mapH, nlon, nlat);
        this.planeMesh = new THREE.Mesh(planeGeom, this.planeMaterial);
        this.planeMesh.position.z = 0.001;
        this.planeMesh.renderOrder = 2;
    }

    /** values: (nlat, nlon) row-major from 90°N, 180°W. `blend` as in
     *  field_layer.js BlendGrid.set, so lines move with the shading. */
    setData(values, blend) { this.grid.set(values, blend); }
    step(now) { return this.grid.step(now); }
    setMapLon(lon) { this.material.uniforms.uMapLon.value = lon; }

    setInterval(step)          { this.material.uniforms.uInterval.value = step; }
    setEmphasis(value, enable) {
        this.material.uniforms.uEmphasis.value   = value ?? 0.0;
        this.material.uniforms.uEmphasisOn.value = enable ? 1.0 : 0.0;
    }
    setInk(hex)    { this.material.uniforms.uInk.value.setHex(hex); }
    /** Bind the shaded field's colour texture (same lat/lon layout as the
     *  scalar texture) so the ink follows the shading underneath; null
     *  falls back to the single setInk() colour. */
    setShadeTexture(tex) {
        this.material.uniforms.tShade.value = tex;
        this.material.uniforms.uShadeOn.value = tex ? 1.0 : 0.0;
    }
    setOpacity(a)  { this.material.uniforms.uOpacity.value = a; }
    setVisible(v)  { this.sphereMesh.visible = this.planeMesh.visible = v; }
}
