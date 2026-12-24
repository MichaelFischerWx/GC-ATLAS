// GC-ATLAS — vector fields the particles can follow instead of the wind.
//
// Every one is computed from tiles the viewer already reads. The particles'
// speed is calibrated in m/s of wind; a source in other units is scaled so
// its 95th-percentile vector moves like a 22 m/s wind, so the animation shows
// direction and relative strength, never an absolute speed.
//
//   wind   the monthly-mean wind (globe.js refreshWindCache; not here)
//   div    irrotational wind +∇χ              (build_helmholtz.py's χ)
//   rot    non-divergent wind k × ∇ψ
//   ivt    column vapour transport            (viwve, viwvn)
//   evec   transient E-vector (v′² − u′², −u′v′): Hoskins, James & White
//          (1983) — points along the eddies' group velocity relative to the
//          mean flow; its divergence accelerates the westerlies
//   waf    horizontal stationary-wave activity flux of Plumb (1985, eq. 5.7),
//          from ψ* = ψ − [ψ]

const NLAT = 181, NLON = 360;
const A_EARTH = 6.371e6;
const D2R = Math.PI / 180;
const P95_SPEED = 22;

const cosLat = new Float64Array(NLAT);
for (let i = 0; i < NLAT; i++) cosLat[i] = Math.max(1e-6, Math.cos((90 - i) * D2R));

/** ∂X/∂λ and ∂X/∂φ (per radian), centred; one-sided at the poles. */
function gradient(X) {
    const dl = new Float32Array(X.length), dp = new Float32Array(X.length);
    for (let i = 0; i < NLAT; i++) {
        const n = Math.max(0, i - 1) * NLON, s = Math.min(NLAT - 1, i + 1) * NLON, row = i * NLON;
        const span = (Math.min(NLAT - 1, i + 1) - Math.max(0, i - 1)) * D2R;
        for (let j = 0; j < NLON; j++) {
            dl[row + j] = (X[row + (j + 1) % NLON] - X[row + (j + NLON - 1) % NLON]) / (2 * D2R);
            dp[row + j] = (X[n + j] - X[s + j]) / span;
        }
    }
    return [dl, dp];
}

/** Blank the rows next to the poles, where 1/cosφ amplifies the grid. */
function blankPoles(...grids) {
    for (const g of grids) {
        g.fill(NaN, 0, 2 * NLON);
        g.fill(NaN, (NLAT - 2) * NLON);
    }
}

function divergentWind([chi]) {
    const [dl, dp] = gradient(chi);              // χ in 10⁶ m² s⁻¹
    for (let k = 0; k < dl.length; k++) {
        dl[k] *= 1e6 / (A_EARTH * cosLat[(k / NLON) | 0]);
        dp[k] *= 1e6 / A_EARTH;
    }
    blankPoles(dl, dp);
    return [dl, dp];
}

function rotationalWind([psi]) {
    const [dl, dp] = gradient(psi);
    const u = dp, v = dl;                        // reuse the arrays
    for (let k = 0; k < u.length; k++) {
        const y = dp[k], x = dl[k];
        u[k] = -y * 1e6 / A_EARTH;
        v[k] = x * 1e6 / (A_EARTH * cosLat[(k / NLON) | 0]);
    }
    blankPoles(u, v);
    return [u, v];
}

function eVector([uu, vv, uv]) {
    const x = new Float32Array(uu.length), y = new Float32Array(uu.length);
    for (let k = 0; k < x.length; k++) { x[k] = vv[k] - uu[k]; y[k] = -uv[k]; }
    return [x, y];
}

/** Plumb (1985) eq. 5.7, horizontal components, p in units of 1000 hPa:
 *  F_λ = p cosφ · [ψ*_λ² − ψ* ψ*_λλ] / (2a² cos²φ)
 *  F_φ = p cosφ · [ψ*_λ ψ*_φ − ψ* ψ*_λφ] / (2a² cosφ)            (m² s⁻²) */
export function plumbFlux([psi], level) {
    const n = psi.length;
    const st = new Float32Array(n);
    for (let i = 0; i < NLAT; i++) {
        let m = 0;
        for (let j = 0; j < NLON; j++) m += psi[i * NLON + j];
        m /= NLON;
        for (let j = 0; j < NLON; j++) st[i * NLON + j] = (psi[i * NLON + j] - m) * 1e6;
    }
    const [sl, sp] = gradient(st);
    const [sll, slp] = gradient(sl);
    const x = new Float32Array(n), y = new Float32Array(n);
    const p = level / 1000, a2 = A_EARTH * A_EARTH;
    for (let k = 0; k < n; k++) {
        const c = cosLat[(k / NLON) | 0];
        x[k] = p * (sl[k] * sl[k] - st[k] * sll[k]) / (2 * a2 * c);
        y[k] = p * (sl[k] * sp[k] - st[k] * slp[k]) / (2 * a2);
    }
    blankPoles(x, y);
    return [x, y];
}

const pl = (...names) => (L) => names.map((n) => [n, L]);

export const FLOWS = {
    wind: { label: 'Wind', help: '' },
    div:  { label: 'Divergent wind', from: pl('chi'), f: divergentWind, fallbackLevel: 200,
            help: 'Irrotational part of the wind, +∇χ: out of the deep convection, into the subsidence (Hadley, Walker and monsoon cells). Speeds are scaled up.' },
    rot:  { label: 'Rotational wind', from: pl('psi'), f: rotationalWind, fallbackLevel: 200, scale: 1,
            help: 'Non-divergent part of the wind, k × ∇ψ.' },
    ivt:  { label: 'Vapour transport', from: () => [['viwve', null], ['viwvn', null]], f: (t) => t,
            help: 'Column-integrated water-vapour flux, transients included. Speeds are scaled.' },
    evec: { label: 'E-vectors (transient)', from: pl('upup', 'vpvp', 'upvp'), f: eVector, fallbackLevel: 250, minLevel: 50,
            help: '(v′² − u′², −u′v′): where they diverge, the transient eddies accelerate the westerlies (Hoskins, James & White 1983). Speeds are scaled.' },
    waf:  { label: 'Stationary-wave flux', from: pl('psi'), f: plumbFlux, fallbackLevel: 250,
            help: 'Horizontal wave-activity flux of the stationary waves (Plumb 1985): follows their group velocity away from the sources. Quasi-geostrophic, so read it outside the tropics. Speeds are scaled.' },
};

/** The [tile, level] pairs `flow` reads when the globe shows `level`
 *  (null on a single-level field, which falls back to the flow's own). */
export function flowParts(flow, level) {
    const F = FLOWS[flow];
    return F?.from ? F.from(flowLevel(flow, level)) : [];
}

export function flowLevel(flow, level) {
    const F = FLOWS[flow];
    if (level == null) return F.fallbackLevel ?? null;
    return Math.max(level, F.minLevel ?? 0);
}

/** (u, v) grids for the particles from the tiles of flowParts. */
export function flowGrids(flow, tiles, level) {
    const F = FLOWS[flow];
    const [x, y] = F.f(tiles, flowLevel(flow, level));
    let k = F.scale;
    if (!k) {
        const mag = [];
        for (let i = 0; i < x.length; i += 7) {
            const m = Math.hypot(x[i], y[i]);
            if (m === m) mag.push(m);
        }
        const s = Float32Array.from(mag).sort();
        k = P95_SPEED / (s[Math.floor(0.95 * s.length)] || 1);
    }
    const u = new Float32Array(x.length), v = new Float32Array(x.length);
    for (let i = 0; i < x.length; i++) {
        // A few cores run far above the 95th percentile (the wave flux goes
        // with amplitude squared): cap them so they don't streak.
        let a = x[i] * k, b = y[i] * k;
        const m = Math.hypot(a, b);
        if (!F.scale && m > 60) { a *= 60 / m; b *= 60 / m; }
        u[i] = a; v[i] = b;
    }
    return { u, v };
}
