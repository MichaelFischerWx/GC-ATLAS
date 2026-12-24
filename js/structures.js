// GC-ATLAS — what the 3-D view (volume.js) can show.

const rgb = (hex, a) => [(hex >> 16 & 255) / 255, (hex >> 8 & 255) / 255, (hex & 255) / 255, a];
const OCHRE = 0xE9A93C, CLAY = 0xD9603B, VIOLET = 0x9B7BE0, EMERALD = 0x2DBDA0, SAGE = 0x9CC67A, CREAM = 0xF4E3B0;

/** The dynamic tropopause as one field: |PV|, or whatever makes 380 K reach
 *  the isovalue where that comes lower down (PV vanishes at the equator). */
function tropopause(pv, theta, iso) {
    const out = new Float32Array(pv.length);
    for (let i = 0; i < pv.length; i++) out[i] = Math.max(Math.abs(pv[i]), iso * (1 + (theta[i] - 380) / 40));
    return out;
}

/** field: a pressure-level FIELDS key; eddy: departure from the zonal mean;
 *  top: highest level used (hPa); iso, min, max, step: the slider; kind:
 *  'nested' draws iso and inner × iso, 'signed' +iso and −iso, 'sheet' one
 *  surface coloured by height; level: where the particles fly; combine:
 *  (field, also, iso) → the values to draw. */
export const STRUCTURES = {
    jet:  { label: 'Jet streams (|V|)', field: 'wspd', kind: 'nested', inner: 1.5, iso: 30, min: 10, max: 60, step: 1, units: 'm s⁻¹',
            scale: 64, top: 50, level: 250, colors: [rgb(OCHRE, 0.42), rgb(CLAY, 0.96)],
            note: 'Speed of the mean wind. The subtropical and eddy-driven jets; lower the value to bring in the winter stratospheric vortex above them.' },
    u:    { label: 'Westerlies and easterlies (u)', field: 'u', kind: 'signed', iso: 15, min: 2, max: 50, step: 1, units: 'm s⁻¹',
            scale: 64, top: 10, level: 250, colors: [rgb(OCHRE, 0.80), rgb(VIOLET, 0.80)],
            note: 'Ochre: westerly. Violet: easterly.' },
    th:   { label: 'Isentropic surface (θ)', field: 'theta', kind: 'sheet', iso: 310, min: 280, max: 400, step: 5, units: 'K',
            scale: 512, top: 50, level: 500, byHeight: { cmap: 'plasma', pLow: 1000, pHigh: 200 }, colors: [rgb(CREAM, 0.95)],
            note: 'Coloured by height. Adiabatic flow stays on it: poleward motion climbs from the warm lower troposphere to the cold upper one.' },
    q:    { label: 'Moist layer (q)', field: 'q', kind: 'nested', inner: 2, iso: 5, min: 1, max: 12, step: 0.5, units: 'g kg⁻¹',
            scale: 20, top: 100, level: 850, colors: [rgb(EMERALD, 0.50), rgb(0x0E8C6E, 0.96)],
            note: 'Specific humidity: the tropical moist layer bulges upward in the ITCZ and monsoons.' },
    w:    { label: 'Ascent and descent (ω)', field: 'w', kind: 'signed', iso: 0.05, min: 0.02, max: 0.15, step: 0.005, units: 'Pa s⁻¹',
            scale: 0.25, top: 70, level: 850, colors: [rgb(OCHRE, 0.55), rgb(EMERALD, 0.92)],
            note: 'Green: rising air (ω < 0): ITCZ, monsoons, storm tracks. Ochre: sinking air.' },
    uv:   { label: 'Eddy momentum flux (u′v′)', field: 'upvp', kind: 'signed', iso: 35, min: 5, max: 100, step: 5, units: 'm² s⁻²',
            scale: 256, top: 50, level: 250, colors: [rgb(CLAY, 0.85), rgb(VIOLET, 0.85)],
            note: 'Transient. Clay: northward. Violet: southward. They converge on the eddy-driven jet, near the tropopause.' },
    vt:   { label: 'Eddy heat flux (v′T′)', field: 'vptp', kind: 'signed', iso: 10, min: 2, max: 30, step: 1, units: 'K m s⁻¹',
            scale: 64, top: 50, level: 850, colors: [rgb(CLAY, 0.85), rgb(VIOLET, 0.85)],
            note: 'Transient. Clay: northward. Violet: southward. Both are poleward; the maxima sit in the lower troposphere.' },
    eke:  { label: 'Storm tracks (transient EKE)', field: 'eke', kind: 'nested', inner: 1.5, iso: 200, min: 50, max: 400, step: 10, units: 'm² s⁻²',
            scale: 512, top: 50, level: 250, colors: [rgb(OCHRE, 0.42), rgb(CLAY, 0.96)],
            note: 'Kinetic energy of the sub-monthly transients: deep storm-track cores at jet level.' },
    zs:   { label: 'Stationary waves (z*)', field: 'z', eddy: true, kind: 'signed', iso: 80, min: 20, max: 300, step: 10, units: 'm',
            scale: 512, top: 10, level: 250, colors: [rgb(CLAY, 0.82), rgb(EMERALD, 0.82)],
            note: 'Height minus its zonal mean. Clay: ridges. Green: troughs. A westward tilt with height means the wave carries heat poleward and activity upward.' },
    trop: { label: 'Dynamic tropopause (2 PVU / 380 K)', field: 'pv', kind: 'sheet', iso: 2, min: 1, max: 5, step: 0.25, units: 'PVU',
            also: 'theta', combine: tropopause, scale: 8, top: 50, level: 250, pMax: 600, byHeight: { cmap: 'plasma', pLow: 400, pHigh: 90 }, colors: [rgb(CREAM, 0.95)],
            note: 'The lower of the |PV| surface and the 380 K isentrope, which takes over near the equator. Coloured by height: low over the winter pole, high over the tropics, a step at the jet.' },
};

/** The isovalues a structure draws for a slider value. */
export function isoPair(S, value) {
    return S.kind === 'nested' ? [value, +(value * S.inner).toPrecision(3)]
        : S.kind === 'signed' ? [value, -value] : [value, null];
}

export const STRUCTURE_KEYS = Object.keys(STRUCTURES);
