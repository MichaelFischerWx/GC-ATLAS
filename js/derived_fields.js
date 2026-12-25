// GC-ATLAS — fields computed in the browser from tiles that already exist.
//
// A recipe names the raw tiles it reads at a pressure level and turns them
// into one 1° grid, so an eddy flux, a storm track or a stability measure
// costs no storage and follows the globe's year, reference period, season
// and composite like any raw field. data.js registers the entries below in
// FIELDS and evaluates the recipes (computeRecipe).
//
// Eddies come in two parts that add up to the whole:
//   stationary  a*b*   departures from the zonal mean of the month's mean
//                      fields, taken over the air above ground only (Boer
//                      1982; js/air_mask.js), as the EP-flux and budget
//                      panels do;
//   transient   a′b′   departures from the month's own mean, from 6-hourly
//                      ERA5 (pipeline/build_transients.py), already averaged
//                      into tiles.
// Their zonal means are the [a*b*] and [a′b′] of the classical decomposition
// (Peixoto & Oort 1992, ch. 4), so "Zonal mean" on the globe, or the field's
// lat–p section, is the term as the textbooks plot it.
//
// Tiles arrive in era5.js display units (q in g/kg, z in m, ζ in 10⁻⁵ s⁻¹,
// p_s in hPa, fluxes in W m⁻²); the transient tiles are SI except v′q′ and
// ω′q′, which era5.js scales to g/kg like q.

import { airZonalMean } from './air_mask.js';

const NLAT = 181, NLON = 360;
const G = 9.80665;
const CP = 1004;
const LV = 2.501e6;
const KAPPA = 0.2854;
const A_EARTH = 6.371e6;
const OMEGA = 7.292e-5;
const D2R = Math.PI / 180;
const DAY = 86400;

/** Levels of the transient tiles that the level picker also offers: all but
 *  10 hPa (the 6-hourly source starts at 50 hPa). */
export const TRANSIENT_LEVELS = [50, 100, 150, 200, 250, 300, 500, 700, 850, 925, 1000];

// ── building blocks ──────────────────────────────────────────────────────

const pointwise = (f) => (tiles, level) => {
    const n = tiles[0].length;
    const out = new Float32Array(n);
    const [a, b, c, d] = tiles;
    for (let i = 0; i < n; i++) out[i] = f(a[i], b?.[i], c?.[i], d?.[i], level);
    return out;
};

/** a*b* at pressure p (hPa): the product of the departures from the zonal
 *  means over the above-ground part of each circle. NaN below ground and
 *  where the circle holds too little air for a mean. `add` (a transient
 *  tile) is added on. */
function stationaryProduct(a, b, sp, p, add = null) {
    const ma = airZonalMean(a, sp, p);
    const mb = a === b ? ma : airZonalMean(b, sp, p);
    const out = new Float32Array(a.length);
    for (let i = 0; i < NLAT; i++) {
        const row = i * NLON, A = ma[i], B = mb[i];
        for (let j = 0; j < NLON; j++) {
            const k = row + j;
            out[k] = p > sp[k] ? NaN : (a[k] - A) * (b[k] - B) + (add ? add[k] : 0);
        }
    }
    return out;
}

const coriolis = (i) => 2 * OMEGA * Math.sin((90 - i) * D2R);

/** Bolton (1980) equivalent potential temperature: eq. 43, with the
 *  condensation temperature from the vapour pressure (eq. 21). */
function thetaE(T, qg, p) {
    const q = Math.max(qg, 1e-6) / 1000;
    const r = q / (1 - q);
    const e = p * r / (0.622 + r);
    const TL = 2840 / (3.5 * Math.log(T) - Math.log(e) - 4.805) + 55;
    const rg = r * 1000;
    return T * Math.pow(1000 / p, KAPPA * (1 - 0.28e-3 * rg))
        * Math.exp((3.376 / TL - 0.00254) * rg * (1 + 0.81e-3 * rg));
}

/** Eady growth rate 0.31 |f| |∂V/∂z| / N (day⁻¹) of the 850–700 hPa layer. */
function eadyGrowth([uT, vT, tT, zT, uB, vB, tB, zB, sp]) {
    const fT = Math.pow(1000 / 700, KAPPA), fB = Math.pow(1000 / 850, KAPPA);
    const out = new Float32Array(uT.length);
    for (let i = 0; i < NLAT; i++) {
        const f = Math.abs(coriolis(i));
        for (let j = 0; j < NLON; j++) {
            const k = i * NLON + j;
            const dz = zT[k] - zB[k];
            const thT = tT[k] * fT, thB = tB[k] * fB;
            const N2 = G / (0.5 * (thT + thB)) * (thT - thB) / dz;
            const shear = Math.hypot(uT[k] - uB[k], vT[k] - vB[k]) / dz;
            out[k] = sp[k] < 850 || !(N2 > 0) ? NaN : 0.3098 * f * shear / Math.sqrt(N2) * DAY;
        }
    }
    return out;
}

/** Running mean over ±hi rows and ±hj columns (cyclic in longitude). */
function boxSmooth(src, hi, hj) {
    const tmp = new Float32Array(src.length), out = new Float32Array(src.length);
    for (let i = 0; i < NLAT; i++) {
        const row = i * NLON;
        let s = 0;
        for (let d = -hj; d <= hj; d++) s += src[row + ((d + NLON) % NLON)];
        for (let j = 0; j < NLON; j++) {
            tmp[row + j] = s / (2 * hj + 1);
            s += src[row + ((j + hj + 1) % NLON)] - src[row + ((j - hj + NLON) % NLON)];
        }
    }
    for (let i = 0; i < NLAT; i++) {
        const a = Math.max(0, i - hi), b = Math.min(NLAT - 1, i + hi);
        for (let j = 0; j < NLON; j++) {
            let s = 0;
            for (let m = a; m <= b; m++) s += tmp[m * NLON + j];
            out[i * NLON + j] = s / (b - a + 1);
        }
    }
    return out;
}

/** Stationary Rossby wavenumber of the time-mean flow, as Hoskins & Ambrizzi
 *  (1993): K_s = a cosφ [∂(ζ + f)/∂y / u]^½ (their Mercator form written on
 *  the sphere). u and ζ + f are smoothed over 7° × 15° first. NaN where the
 *  flow is easterly or the vorticity gradient reversed: no stationary wave. */
function stationaryWavenumber([u, vo, sp], p) {
    const av = new Float32Array(vo.length);
    for (let i = 0; i < NLAT; i++) {
        const f = coriolis(i);
        for (let j = 0; j < NLON; j++) av[i * NLON + j] = vo[i * NLON + j] * 1e-5 + f;
    }
    const U = boxSmooth(u, 3, 7), Z = boxSmooth(av, 3, 7);
    const out = new Float32Array(u.length).fill(NaN);
    const dy = A_EARTH * D2R;
    for (let i = 2; i < NLAT - 2; i++) {
        const c = Math.cos((90 - i) * D2R);
        for (let j = 0; j < NLON; j++) {
            const k = i * NLON + j;
            if (p > sp[k]) continue;
            const beta = (Z[k - NLON] - Z[k + NLON]) / (2 * dy);   // row i − 1 is north
            if (U[k] > 0 && beta > 0) out[k] = A_EARTH * c * Math.sqrt(beta / U[k]);
        }
    }
    return out;
}

// ── recipes ──────────────────────────────────────────────────────────────
// from(level) → [[tile, level | null], …];  f(tiles, level) → Float32Array

const at = (...names) => (L) => names.map((n) => [n, n === 'sp' ? null : L]);
const surface = (...names) => () => names.map((n) => [n, null]);

export const RECIPES = {
    // Transient (sub-monthly) statistics that aren't tiles themselves.
    eke:   { from: at('upup', 'vpvp'), f: pointwise((a, b) => 0.5 * (a + b)) },
    vhp:   { from: at('vptp', 'vpzp', 'vpqp'),
             f: pointwise((vt, vz, vq) => (CP * vt + vz + LV * vq / 1000) / 1000) },
    trms:  { from: at('tptp'), f: pointwise((a) => Math.sqrt(Math.max(0, a))) },
    zrms:  { from: at('zpzp'), f: pointwise((a) => Math.sqrt(Math.max(0, a)) / G) },
    // 2–8-day band-pass storm tracks.
    stz:   { from: surface('z500bp'),  f: pointwise((a) => Math.sqrt(Math.max(0, a)) / G) },
    stv:   { from: surface('v850bp', 'sp'), f: pointwise((a, ps) => (ps < 850 ? NaN : Math.sqrt(Math.max(0, a)))) },
    stvt:  { from: surface('vt850bp', 'sp'), f: pointwise((a, ps) => (ps < 850 ? NaN : a)) },
    // Stationary eddies of the monthly-mean fields.
    uvs:   { from: at('u', 'v', 'sp'), f: ([u, v, sp], L) => stationaryProduct(u, v, sp, L) },
    vts:   { from: at('v', 't', 'sp'), f: ([v, t, sp], L) => stationaryProduct(v, t, sp, L) },
    vqs:   { from: at('v', 'q', 'sp'), f: ([v, q, sp], L) => stationaryProduct(v, q, sp, L) },
    ske:   { from: at('u', 'v', 'sp'), f: ([u, v, sp], L) => {
        const a = stationaryProduct(u, u, sp, L), b = stationaryProduct(v, v, sp, L);
        for (let i = 0; i < a.length; i++) a[i] = 0.5 * (a[i] + b[i]);
        return a;
    } },
    // Stationary + transient.
    uva:   { from: at('u', 'v', 'sp', 'upvp'), f: ([u, v, sp, x], L) => stationaryProduct(u, v, sp, L, x) },
    vta:   { from: at('v', 't', 'sp', 'vptp'), f: ([v, t, sp, x], L) => stationaryProduct(v, t, sp, L, x) },
    vqa:   { from: at('v', 'q', 'sp', 'vpqp'), f: ([v, q, sp, x], L) => stationaryProduct(v, q, sp, L, x) },
    // Thermodynamics, vorticity, wave propagation.
    theta:  { from: at('t'), f: ([t], L) => {
        const c = Math.pow(1000 / L, KAPPA);
        return t.map((x) => x * c);
    } },
    thetae: { from: at('t', 'q'), f: pointwise((t, q, _c, _d, L) => thetaE(t, q, L)) },
    avo:    { from: at('vo'), f: ([vo]) => {
        const out = new Float32Array(vo.length);
        for (let i = 0; i < NLAT; i++) {
            const f = coriolis(i) * 1e5;
            for (let j = 0; j < NLON; j++) out[i * NLON + j] = vo[i * NLON + j] + f;
        }
        return out;
    } },
    eady:   { from: () => [['u', 700], ['v', 700], ['t', 700], ['z', 700],
                           ['u', 850], ['v', 850], ['t', 850], ['z', 850], ['sp', null]],
              f: eadyGrowth },
    ks:     { from: at('u', 'vo', 'sp'), f: stationaryWavenumber },
    // Surface water and energy budgets (ERA5 surface fluxes: positive down).
    evap:   { from: surface('slhf'), f: pointwise((lh) => -lh / LV * DAY) },
    pme:    { from: surface('tp', 'slhf'), f: pointwise((p, lh) => p + lh / LV * DAY) },
    sfcnet: { from: surface('ssr', 'str', 'sshf', 'slhf'), f: pointwise((a, b, c, d) => a + b + c + d) },
};

// ── registry entries ─────────────────────────────────────────────────────


const SUBMONTHLY = 'Sub-monthly transients: 6-hourly departures from each month’s own mean, averaged over the climatology. The mean diurnal cycle is included.';
const BANDPASS = 'Band-passed at 2–8 days (Lanczos filter, 6-hourly data), so it keeps the synoptic systems and drops blocking and other slow variability.';
const STAT_NOTE = 'Departures from the zonal mean of each month’s mean fields, over the air above ground. Seasons and the annual mean average the monthly values. Zonal mean gives the bracketed flux.';
const ALL_NOTE = 'Stationary part from the monthly-mean fields plus the sub-monthly transients. Year-to-year changes in the monthly means are in neither part: a few percent of the zonal-mean flux in winter, up to about 15 % in summer.';

const tr = (o) => ({ type: 'pl', levels: TRANSIENT_LEVELS, pressureOnly: true, note: SUBMONTHLY, ...o });
const rec = (o) => ({ derived: true, recipe: true, ...o });
const div = { cmap: 'RdBu_r', symmetric: true };
const rough = { clamp: { lo: 0.002, hi: 0.998 } };

export const EDDY_FIELDS = {
    eke:  tr(rec({ name: 'Transient EKE ½(u′² + v′²)', units: 'm² s⁻²', cmap: 'magma', defaultLevel: 250, contour: 50 })),
    upvp: tr({ name: 'Momentum flux u′v′, transient', units: 'm² s⁻²', ...div, defaultLevel: 250, contour: 10 }),
    vptp: tr({ name: 'Heat flux v′T′, transient', units: 'K m s⁻¹', ...div, ...rough, defaultLevel: 850, contour: 5 }),
    vpqp: tr({ name: 'Moisture flux v′q′, transient', units: 'g kg⁻¹ m s⁻¹', ...div, ...rough, defaultLevel: 850, contour: 2 }),
    vhp:  tr(rec({ name: 'Moist static energy flux v′h′', units: 'kJ kg⁻¹ m s⁻¹', ...div, ...rough, defaultLevel: 850, contour: 10 })),
    wptp: tr({ name: 'Vertical heat flux ω′T′', units: 'K Pa s⁻¹', ...div, ...rough, defaultLevel: 700, contour: 0.1,
               note: `${SUBMONTHLY} Negative is upward: warm air rising, cold air sinking (P_E → K_E).` }),
    upwp: tr({ name: 'Vertical momentum flux u′ω′', units: 'm Pa s⁻²', ...div, ...rough, defaultLevel: 500, contour: 0.2,
               note: `${SUBMONTHLY} Positive is downward transport of westerly momentum.` }),
    wpqp: tr({ name: 'Vertical moisture flux ω′q′', units: 'g kg⁻¹ Pa s⁻¹', ...div, ...rough, defaultLevel: 850, contour: 0.05,
               note: `${SUBMONTHLY} Negative is upward.` }),
    trms: tr(rec({ name: 'Temperature variability (T′ rms)', units: 'K', cmap: 'plasma', defaultLevel: 850, contour: 1 })),
    zrms: tr(rec({ name: 'Height variability (z′ rms)', units: 'm', cmap: 'viridis', defaultLevel: 500, contour: 20 })),

    stz:  rec({ type: 'sl', name: 'Storm track: 500 hPa height rms', units: 'm', cmap: 'magma', contour: 10, note: BANDPASS }),
    stv:  rec({ type: 'sl', name: 'Storm track: 850 hPa v rms', units: 'm s⁻¹', cmap: 'magma', contour: 1, note: BANDPASS }),
    stvt: rec({ type: 'sl', name: 'Storm track: 850 hPa v′T′', units: 'K m s⁻¹', ...div, contour: 2, note: BANDPASS }),

    ske:  rec({ type: 'pl', pressureOnly: true, name: 'Stationary EKE ½(u*² + v*²)', units: 'm² s⁻²', cmap: 'magma', ...rough, defaultLevel: 250, contour: 50, note: STAT_NOTE }),
    uvs:  rec({ type: 'pl', pressureOnly: true, name: 'Momentum flux u*v*, stationary', units: 'm² s⁻²', ...div, ...rough, defaultLevel: 250, contour: 20, note: STAT_NOTE }),
    vts:  rec({ type: 'pl', pressureOnly: true, name: 'Heat flux v*T*, stationary', units: 'K m s⁻¹', ...div, ...rough, defaultLevel: 850, contour: 10, note: STAT_NOTE }),
    vqs:  rec({ type: 'pl', pressureOnly: true, name: 'Moisture flux v*q*, stationary', units: 'g kg⁻¹ m s⁻¹', ...div, ...rough, defaultLevel: 850, contour: 5, note: STAT_NOTE }),

    uva:  tr(rec({ name: 'Momentum flux, all eddies', units: 'm² s⁻²', ...div, ...rough, defaultLevel: 250, contour: 20, note: ALL_NOTE })),
    vta:  tr(rec({ name: 'Heat flux, all eddies', units: 'K m s⁻¹', ...div, ...rough, defaultLevel: 850, contour: 10, note: ALL_NOTE })),
    vqa:  tr(rec({ name: 'Moisture flux, all eddies', units: 'g kg⁻¹ m s⁻¹', ...div, ...rough, defaultLevel: 850, contour: 5, note: ALL_NOTE })),
};

const DERIVED = 'Derived & PV';
export const STATE_FIELDS = {
    theta:  rec({ type: 'pl', pressureOnly: true, name: 'Potential temperature (θ)', units: 'K', cmap: 'plasma', defaultLevel: 850, contour: 5, clamp: { lo: 0.005, hi: 0.995 } }),
    thetae: rec({ type: 'pl', pressureOnly: true, name: 'Equivalent potential temperature (θₑ)', units: 'K', cmap: 'plasma', defaultLevel: 850, contour: 5, clamp: { lo: 0.005, hi: 0.995 },
                  note: 'Bolton (1980), from the monthly-mean T and q.' }),
    avo:    rec({ type: 'pl', pressureOnly: true, name: 'Absolute vorticity (ζ + f)', units: '10⁻⁵ s⁻¹', ...div, defaultLevel: 200, contour: 2, clamp: { lo: 0.005, hi: 0.995 } }),
    eady:   rec({ type: 'sl', name: 'Eady growth rate (850–700 hPa)', units: 'day⁻¹', cmap: 'magma', contour: 0.2, clamp: { lo: 0, hi: 0.995 },
                  note: '0.31 |f| |∂V/∂z| / N (Lindzen & Farrell 1980; Hoskins & Valdes 1990) of the monthly-mean state.' }),
    ks:     rec({ type: 'pl', pressureOnly: true, name: 'Stationary wavenumber (Kₛ)', units: 'wave no.', cmap: 'viridis', defaultLevel: 300, contour: 1, displayRange: [0, 10],
                  note: 'a cosφ [∂(ζ + f)/∂y / u]^½ (Hoskins & Ambrizzi 1993), smoothed over 7° × 15°. Blank where the wind is easterly or the vorticity gradient reversed. Waves turn towards larger Kₛ, so its ridges are waveguides.' }),
};

export const BUDGET_FIELDS = {
    pme:    rec({ type: 'sl', name: 'Precipitation − evaporation', units: 'mm day⁻¹', ...div, contour: 2, clamp: { lo: 0.005, hi: 0.995 },
                  note: 'Evaporation from the surface latent heat flux at L_v = 2.501 MJ kg⁻¹ (about 13 % too large where ice sublimates).' }),
    evap:   rec({ type: 'sl', name: 'Evaporation', units: 'mm day⁻¹', cmap: 'thalo', contour: 1, clamp: { lo: 0.005, hi: 0.995 },
                  note: 'Surface latent heat flux ÷ L_v (2.501 MJ kg⁻¹); positive is upward.' }),
    sfcnet: rec({ type: 'sl', name: 'Net surface heat flux (down)', units: 'W m⁻²', ...div, contour: 25, clamp: { lo: 0.005, hi: 0.995 },
                  note: 'Net SW + net LW + sensible + latent, positive into the surface. Snowfall’s latent heat is left out.' }),
};
