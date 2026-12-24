// GC-ATLAS — the thin glow around the globe.
//
// Drawn from each pixel's impact parameter (how close its line of sight
// passes to the globe's centre): brightest at the limb, fading outward over a
// few per cent of the radius. Decoration only; it covers no data.

import * as THREE from 'three';

const R_OUT = 1.22;

export function makeAtmosphere() {
    const mat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.BackSide,
        blending: THREE.AdditiveBlending,
        uniforms: {
            uColor:    { value: new THREE.Vector3(0.18, 0.74, 0.63) },
            uStrength: { value: 0.62 },
            uTop:      { value: 1.0 },     // radius the glow starts from
        },
        vertexShader: /* glsl */`
            varying vec3 vPos;
            varying vec3 vCam;
            void main() {
                vPos = position;
                vCam = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }
        `,
        fragmentShader: /* glsl */`
            precision highp float;
            varying vec3 vPos;
            varying vec3 vCam;
            uniform vec3 uColor;
            uniform float uStrength;
            uniform float uTop;
            void main() {
                vec3 d = normalize(vPos - vCam);
                float b = length(cross(vCam, d));           // impact parameter
                float x = max(0.0, b - uTop);
                float glow = 0.75 * exp(-x / 0.022) + 0.25 * exp(-x / 0.075);
                glow *= smoothstep(${R_OUT.toFixed(2)}, 1.05, b);
                gl_FragColor = vec4(uColor * glow * uStrength, glow * uStrength);
            }
        `,
    });
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(R_OUT, 96, 48), mat);
    mesh.renderOrder = -1;
    return mesh;
}
