// GC-ATLAS — coastlines and lake shores as one GPU line set.
//
// Every vertex carries its own latitude / longitude and that of the other end
// of its segment. The vertex shader projects them (globe or map, any central
// meridian) and picks the ink from the shading underneath (colormap.js
// inkWeight), so turning the map or repainting the field touches no geometry:
// this used to be ~1,900 separate lines, re-projected in JavaScript on every
// step of a map drag and recoloured on every repaint.

import * as THREE from 'three';
import { INK_DARK, INK_LIGHT, INK_LUM_LO, INK_LUM_HI } from './colormap.js';

// Lifted just above the swipe-compare reference shell (1.001 on the globe,
// z = 0.001 on the map) and the contours.
const RADIUS = 1.005;

const VERT = /* glsl */`
    precision highp float;
    attribute vec2 ll;                  // (lat, lon) in degrees
    attribute vec2 other;               // the segment's other end
    uniform float uFlat;
    uniform float uMapLon;
    uniform vec2  uMapHalf;
    uniform float uRadius;
    uniform float uFallbackInk;
    uniform float uHaveShade;
    uniform sampler2D tShade;
    varying float vInk;
    varying float vCut;
    float mapX(float lon) {
        float x = lon - uMapLon;
        return (x - 360.0 * floor((x + 180.0) / 360.0)) / 180.0 * uMapHalf.x;
    }
    void main() {
        vec3 p;
        vCut = 0.0;
        if (uFlat > 0.5) {
            float x = mapX(ll.y);
            // A segment across the map's edge would streak over its width.
            if (abs(x - mapX(other.y)) > uMapHalf.x) vCut = 1.0;
            p = vec3(x, ll.x / 90.0 * uMapHalf.y, (uRadius - 1.0) * 0.25);
        } else {
            float a = radians(ll.x), b = radians(ll.y);
            p = uRadius * vec3(cos(a) * sin(b), sin(a), cos(a) * cos(b));
        }
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
        vInk = uFallbackInk;
        if (uHaveShade > 0.5) {
            vec3 bg = textureLod(tShade, vec2((ll.y + 180.5) / 360.0, 1.0 - (90.5 - ll.x) / 181.0), 0.0).rgb;
            vInk = smoothstep(${INK_LUM_LO.toFixed(3)}, ${INK_LUM_HI.toFixed(3)}, dot(bg, vec3(0.2126, 0.7152, 0.0722)));
        }
    }
`;

const FRAG = /* glsl */`
    precision highp float;
    uniform vec3 uDark;
    uniform vec3 uLight;
    uniform float uOpacity;
    varying float vInk;
    varying float vCut;
    void main() {
        if (vCut > 0.0) discard;
        gl_FragColor = vec4(mix(uLight, uDark, vInk), uOpacity);
    }
`;

export class Coastlines {
    /** `shade`: the painted field's colour texture (field_layer.js). */
    constructor({ mapW, mapH, shade }) {
        this.uniforms = {
            uFlat: { value: 0 }, uMapLon: { value: 0 },
            uMapHalf: { value: new THREE.Vector2(mapW / 2, mapH / 2) },
            uRadius: { value: RADIUS }, uFallbackInk: { value: 0 }, uHaveShade: { value: 0 },
            tShade: { value: shade }, uOpacity: { value: 0.85 },
            uDark: { value: new THREE.Color(INK_DARK) }, uLight: { value: new THREE.Color(INK_LIGHT) },
        };
        this.object = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.ShaderMaterial({
            transparent: true, uniforms: this.uniforms, vertexShader: VERT, fragmentShader: FRAG,
        }));
        this.object.frustumCulled = false;
    }

    /** rings: arrays of [lon, lat]. */
    setRings(rings) {
        let n = 0;
        for (const r of rings) n += Math.max(0, r.length - 1);
        const ll = new Float32Array(n * 4), other = new Float32Array(n * 4);
        let k = 0;
        for (const r of rings) {
            for (let i = 0; i + 1 < r.length; i++, k += 4) {
                const [aLon, aLat] = r[i], [bLon, bLat] = r[i + 1];
                ll.set([aLat, aLon, bLat, bLon], k);
                other.set([bLat, bLon, aLat, aLon], k);
            }
        }
        const g = this.object.geometry;
        g.setAttribute('ll', new THREE.BufferAttribute(ll, 2));
        g.setAttribute('other', new THREE.BufferAttribute(other, 2));
        g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 6), 3));
    }

    setProjection({ flat, mapLon = 0 }) {
        this.uniforms.uFlat.value = flat ? 1 : 0;
        this.uniforms.uMapLon.value = mapLon;
    }
    setShadeReady() { this.uniforms.uHaveShade.value = 1; }
    setFallbackInk(w) { this.uniforms.uFallbackInk.value = w; }
    setVisible(v) { this.object.visible = v; }
}
