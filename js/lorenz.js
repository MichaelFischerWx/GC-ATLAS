// GC-ATLAS — Lorenz energy cycle.
//
// From the monthly-mean fields u, v, w (= ω in Pa/s), t, and the covariances
// of the 6-hourly departures from them, we form four reservoirs and four
// conversions on the global mass-weighted volume.
// Definitions follow Peixoto & Oort (1974, 1992 textbook), with a reference
// temperature profile T_ref(p) of one of two kinds (refType below): Lorenz's
// (1955) minimum-PE state, the atmosphere's mass re-stratified by θ, or the
// global area-mean of T on each pressure level.
//
//   γ(p)     = κ T_ref/p - ∂T_ref/∂p             (K/Pa, the static-stability factor)
//   stability:  σ(p) = (R / γ(p))·(1/p) ; we work directly with γ.
//
//   T̂(φ, p) = [T] - T_ref       (zonal-mean departure from the reference)
//   T*(λ, φ, p) = T - [T]         (stationary-eddy departure from the zonal mean)
//   u*, v*, ω*  defined likewise.
//
// Eddies come in two parts (`eddies`), and every eddy term below is a sum of
// covariances, so the parts add up:
//
//   stationary  ⟨a*b*⟩   as above, from the monthly-mean fields
//   transient   ⟨a′b′⟩   departures of 6-hourly ERA5 from the month's own mean
//                        (pipeline/build_transients.py), in place of ⟨a*b*⟩
//   all         both: the "monthly evaluation" of Li et al. (2007)
//
// The transient tiles exist for the 30-year climatologies from 1961–1990 to
// 1991–2020 and start at 50 hPa, so the transients' integrals run from there.
// The year-to-year changes of the monthly means are in neither part. With the
// transients, a season or an annual mean averages the monthly cycles.
// ⟨v′ω′⟩ ∂[v]/∂p, ⟨v′²⟩ ∂[v]/∂y and the metric term −[v]⟨u′²⟩ tanφ/a of
// C(K_E → K_M) are left out, as for the stationary eddies (NOTE_V).
//
// Reservoirs (J/m², mass-weighted vertical integral over the column):
//   P_M = (R/2g) · ∫ T̂² / (γ · p) · dp · ⟨area⟩
//   P_E = (R/2g) · ∫ ⟨T*²⟩ / (γ · p) · dp
//   K_M = (1/2g) · ∫ ([u]² + [v]²) · dp
//   K_E = (1/2g) · ∫ ⟨u*² + v*²⟩ · dp
//
// (⟨·⟩ denotes the area-weighted horizontal mean over the globe.)
//
// The leading factor is R/(2g), NOT cp/(2g) — this matches the canonical
// Holton-Hakim / Vallis / Tian-Zhang derivation and reproduces Peixoto-Oort
// 1992's P_M ≈ 4 MJ/m². An earlier draft used cp/(2g) and overshot by ~3.5×.
//
// Conversions (W/m²):
//   C(P_M → P_E) = -(R/g) · ∫ ⟨v*T*⟩ / (γ p) · ∂[T]/∂y · dp
//                  -(R/g) · ∫ ⟨ω*T*⟩ · p^-κ ∂(p^κ T̂ / (γ p))/∂p · dp
//   C(P_E → K_E) = -(R/g) · ∫ ⟨ω*T*⟩ / p · dp           (eddy buoyancy flux)
//   C(K_E → K_M) =  (1/g) · ∫ ⟨u*v*⟩ cosφ · ∂([u]/cosφ)/∂y · dp        (eddy momentum)
//                  +(1/g) · ∫ ⟨u*ω*⟩ · ∂[u]/∂p · dp
//   C(P_M → K_M) = -(R/g) · ∫ ⟨[ω]″[T]″⟩ / p · dp        (mean meridional circulation)
//
// The vertical term of C(P_M → P_E) is Peixoto & Oort's (1974; 1992 ch. 14)
// -c_p ∫ p^-κ [ω*T*] ∂(γ_PO p^κ T̂)/∂p dm with c_p γ_PO = R/(γ p): the term
// P_M's own budget yields, and the one Li et al. (2007) evaluate. It acts on
// T̂, not on [T]: the eddy heat flux working against the reference lapse rate
// ∂T_ref/∂p is the eddy buoyancy flux, already in C(P_E → K_E). An earlier
// version used ∂[T]/∂p, which added ~(∂T_ref/∂p / γ) × C(P_E → K_E) and
// doubled the climatological C(P_M → P_E). The vertical leg of C(K_E → K_M)
// has no reference state, so ∂[u]/∂p is right there.
//
// C(P_M → K_M) is also Peixoto & Oort's: ( )″ is the departure from the
// level's area mean, so the reference state drops out, as it must for
// -∫[ω][α] dm when the mean ω on a level vanishes. It used to read ⟨[ω] T̂⟩,
// which is the same thing only if ⟨[ω]⟩ = 0. The data don't quite have
// that, and below ground they're far off (next paragraph). The sorted panel
// then carried a spurious (⟨T⟩ - T_ref)·⟨[ω]⟩ term (Jan: -0.8 W/m²).
//
// Below ground. ERA5 fills pressure levels under the surface with
// extrapolated values (Jan: 2 % of the 700 hPa surface, 9 % at 925, 33 % at
// 1000). Their ω is not a circulation: +0.02 to +0.10 Pa/s on average at
// 700–1000 hPa, against < 0.001 over the air there. With the cold
// extrapolated T it alone gave C(P_M → K_M) ≈ +0.9 (Jan) to +1.3 W/m² (Jul).
// Under Antarctica they also made a third of the July C(P_M → P_E). So,
// following Boer (1982), a cell only counts where p ≤ p_s (the monthly-mean
// surface pressure). Zonal means are over the above-ground part of each
// latitude circle. Every area mean weights a latitude by that part's share
// of the circle, normalised by the whole sphere, so ∫ dp/g stays a mass
// integral over the air that's there.
//
// Levels. LEVELS, plus 400 and 600 hPa where the tree has them
// (diag_source.js sourceLevels: the 1991–2020 climatology). Checked against
// the same cycle on all 37 ERA5 levels (10–1000 hPa, NCAR GDEX d633001):
// the extra levels help, differences in ln p (for γ and the vertical terms)
// don't. January, 12 → 14 levels: C(P_M → K_M) −0.020 → −0.037 W/m² (37
// levels: −0.049; the 500–700 hPa layer held most of the miss), P_M 3.69 →
// 3.66 MJ/m² (3.62); July C(P_M → P_E) 0.22 → 0.20 (0.18). The slab reference
// puts T_ref at 300 hPa 2.8 K too cold on 12 levels (its slab runs 275–400
// hPa), 1.0 K on 14.
//
// Returns SI numbers; caller renders them in a schematic.

import { sourceMonth, sourceLevels, hasTransients, climoWindowMonths, TRANSIENT_TOP } from './diag_source.js';
import { GRID } from './data.js';
import { getActivePeriod } from './era5.js';

const R_DRY = 287.04;
const CP    = 1004;
const KAPPA = R_DRY / CP;
const G     = 9.80665;
const A_E   = 6.371e6;
const D2R   = Math.PI / 180;

/** Tiles the panel reads for the globe's time slice: u, v, ω, T on every
 *  level (LEVELS, plus 400 and 600 hPa where the tree has them:
 *  diag_source.js sourceLevels), plus the surface pressure that says which
 *  of them are underground. */
export const LORENZ_INGREDIENTS = { pl: ['u', 'v', 'w', 't'], sl: ['sp'], extraLevels: true,
                                    transients: ['tptp', 'upup', 'vpvp', 'vptp', 'wptp', 'upvp', 'upwp'] };

/** Layer edges (hPa) of levels P: level k stands for [edges[k], edges[k + 1]],
 *  half-way to its neighbours, from 10 hPa at the top to 1000 hPa — the
 *  layers the trapezoidal ∫dp gives each level. */
function layerEdges(P) {
    const N = P.length;
    const edges = new Float64Array(N + 1);
    edges[0] = P[0];
    for (let k = 1; k < N; k++) edges[k] = (P[k - 1] + P[k]) / 2;
    edges[N] = P[N - 1];
    return edges;
}

/**
 * Lorenz (1955) reference state by adiabatic mass-resorting.
 *
 * The minimum-PE configuration places highest-θ parcels at the top and
 * lowest-θ at the bottom, preserving mass. Only air is sorted: a column
 * gives its levels down to the deepest one above the surface, each standing
 * for its layer (layerEdges), the deepest one's layer reaching down to the
 * surface (below 1000 hPa where p_s > 1000 hPa; the transport panel's
 * convention). Levels under the surface are ERA5 extrapolations, not air.
 * The sorted column runs from 10 hPa down to the global-mean surface
 * pressure (~986 hPa).
 *
 * Procedure:
 *   1. Collect (θ, w) for every above-ground (k, i, j), w ∝ cosφ_i × its
 *      layer's thickness (drop constant dλ, dφ, a², 1/g — we only need ratios).
 *   2. Put them in order of θ (bins of BIN_K, each keeping its mass and its
 *      mass-weighted θ: the slab means come out as with a full sort, to
 *      float precision, 20 times faster).
 *   3. Level k stands for the slab [edges[k], edges[k + 1]] of the sorted
 *      column (cut at its bottom). θ_r(P[k]) is the mass-weighted mean θ
 *      of that slab.
 *   4. Convert θ_r → T_r via T_r = θ_r · (P[k]/1000)^κ.
 *
 * Step 3 used to take θ of the single parcel at cumulative mass
 * (P[k] / 1000 hPa) × total. At 1000 hPa that's the coldest parcel on
 * the globe: Jan 233.5 K (the Yakutian cold pool), Jul 239 K (an
 * extrapolation 300 hPa under the Antarctic plateau). That gave γp/T = 1.3
 * at 925 hPa and 2.7 at 1000 hPa, so the lowest layer contributed almost
 * nothing to P_M, P_E or C(P_M → P_E). The slab-mean reference is still
 * stable at the bottom (Jan γp/T 0.6 at 925 hPa, 0.8 at 1000), because the
 * coldest ~2 % of the mass (winter-continent and polar boundary-layer air)
 * pools there in the minimum-PE state. That's the reference state, not the
 * grid: the sorted column itself, differenced over 900–950 hPa, gives 0.58.
 *
 * `tiles` holds the T tile at each level P[k] and `sp` the surface pressure
 * (hPa), both already loaded by the caller.
 */
const BIN_MIN = 150, BIN_K = 0.01, N_BINS = 125000;      // θ from 150 to 1400 K

function lorenzReferenceState(tiles, sp, P) {
    const { nlat, nlon } = GRID;
    const N = P.length;
    const edges = layerEdges(P);

    // cosφ < 1e-3 (poles) skipped — they carry no mass anyway.
    const cosArr = new Float32Array(nlat);
    let area = 0;                         // Σ cosφ over the columns sorted
    for (let i = 0; i < nlat; i++) {
        const c = Math.max(0, Math.cos((90 - i) * D2R));
        cosArr[i] = c;
        if (c >= 1e-3) area += c * nlon;
    }

    // Layer thickness (hPa) of level k's air in the column with surface
    // pressure ps: 0 underground; the deepest level above the surface reaches
    // down to it. A missing p_s keeps the full 10–1000 hPa column.
    const thickness = (k, ps) => {
        if (P[k] > ps) return 0;
        const deeper = k + 1 < N && !(P[k + 1] > ps);
        const bottom = deeper || !Number.isFinite(ps) ? edges[k + 1] : ps;
        return bottom - edges[k];
    };

    const mass = new Float64Array(N_BINS), heat = new Float64Array(N_BINS);
    let totalW = 0;
    for (let k = 0; k < N; k++) {
        const tile = tiles[k];
        const thetaFactor = Math.pow(1000 / P[k], KAPPA);
        for (let i = 0; i < nlat; i++) {
            const c = cosArr[i];
            if (c < 1e-3) continue;
            const row = i * nlon;
            for (let j = 0; j < nlon; j++) {
                const T = tile[row + j];
                if (!Number.isFinite(T)) continue;
                const dp = thickness(k, sp[row + j]);
                if (!(dp > 0)) continue;
                const theta = T * thetaFactor, w = c * dp;
                const bin = Math.max(0, Math.min(N_BINS - 1, ((theta - BIN_MIN) / BIN_K) | 0));
                mass[bin] += w;
                heat[bin] += w * theta;
                totalW += w;
            }
        }
    }
    if (!(totalW > 0)) return null;

    // The sorted column holds totalW / area hPa of air below 10 hPa, so its
    // bottom is the global-mean surface pressure. Walk down it from the
    // highest θ, slab by slab, averaging θ over each level's slab (a bin
    // straddling a slab edge counts with the part inside).
    const pBottom = edges[0] + totalW / area;
    const Tref = new Float32Array(N);
    let bin = N_BINS - 1, above = 0;      // mass of the bins over `bin`
    let last = NaN;                       // θ of the coldest bin so far
    for (let k = 0; k < N; k++) {
        const wTop = (Math.min(edges[k], pBottom) - edges[0]) * area;
        const wBot = (Math.min(edges[k + 1], pBottom) - edges[0]) * area;
        let sTheta = 0, sW = 0;
        while (bin >= 0) {
            const w = mass[bin];
            if (w > 0) {
                last = heat[bin] / w;
                const inside = Math.min(above + w, wBot) - Math.max(above, wTop);
                if (inside > 0) { sTheta += last * inside; sW += inside; }
                if (above + w > wBot) break;          // the next slab takes the rest
                above += w;
            }
            bin--;
        }
        // An empty slab (a level below the column's bottom) can't happen for
        // a global mean p_s of ~986 hPa; fall back to the coldest air.
        const theta_r = sW > 0 ? sTheta / sW : last;
        Tref[k] = theta_r * Math.pow(P[k] / 1000, KAPPA);
    }
    return Tref;
}

/** Area-weighted (cos φ) horizontal mean of a (nlat × nlon) field. NaN-safe. */
function areaMean(values, nlat, nlon) {
    let s = 0, w = 0;
    for (let i = 0; i < nlat; i++) {
        const lat = 90 - i;
        const cosPhi = Math.max(0, Math.cos(lat * D2R));
        const row = i * nlon;
        for (let j = 0; j < nlon; j++) {
            const v = values[row + j];
            if (!Number.isFinite(v)) continue;
            s += v * cosPhi;
            w += cosPhi;
        }
    }
    return w > 0 ? s / w : NaN;
}

/** Trapezoidal integral of f(p) over the levels P (hPa) in Pa, NaN-safe
 *  (skip NaN sub-intervals). */
function trapInP(arr, P) {
    const n = arr.length;
    let s = 0;
    for (let k = 0; k < n - 1; k++) {
        const a = arr[k], b = arr[k + 1];
        if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
        const dp = (P[k + 1] - P[k]) * 100;
        s += 0.5 * (a + b) * dp;
    }
    return s;
}

/** Centred-difference (or one-sided) ∂[T]/∂y in degrees K per metre at each lat,
 *  given a zonal-mean column (one value per latitude). One-sided at the poles
 *  and next to latitudes with no air on the level (NaN). Returns Float32Array. */
function dByDy(zm, nlat) {
    const out = new Float32Array(nlat);
    for (let i = 0; i < nlat; i++) {
        let iN = Math.max(0, i - 1);
        let iS = Math.min(nlat - 1, i + 1);
        if (!Number.isFinite(zm[iN])) iN = i;
        if (!Number.isFinite(zm[iS])) iS = i;
        const dyN = (90 - iN);                 // lat to north (deg)
        const dyS = (90 - iS);                 // lat to south
        const dy_m = (dyN - dyS) * D2R * A_E;  // metres
        const num = zm[iN] - zm[iS];           // north - south
        out[i] = (Number.isFinite(num) && dy_m !== 0) ? (num / dy_m) : NaN;
    }
    return out;
}

/** Centred-difference ∂X/∂p (Pa⁻¹) over the levels P (hPa). arr indexed
 *  [k * nlat + i]; one-sided at the top and bottom, and above a level with
 *  no air at this latitude (NaN). */
function dByDp_levels(arr, nlat, k, i, P) {
    const N = P.length;
    let kUp = Math.max(0, k - 1);
    let kDn = Math.min(N - 1, k + 1);
    if (!Number.isFinite(arr[kUp * nlat + i])) kUp = k;
    if (!Number.isFinite(arr[kDn * nlat + i])) kDn = k;
    if (kUp === kDn) return NaN;
    const dp = (P[kDn] - P[kUp]) * 100;
    return (arr[kDn * nlat + i] - arr[kUp * nlat + i]) / dp;
}

/**
 * Compute the Lorenz energy cycle for a given month.
 *
 * @param {number} month            1..12
 * @param {string} refType          'lorenz' (adiabatic-resorted reference state,
 *                                   Lorenz 1955 original) or 'simple'
 *                                   (area-mean of T at each pressure level — the
 *                                   common approximation used in most reanalysis
 *                                   diagnostics; it counts the unavailable part of
 *                                   the meridional T contrast, so P_M comes out
 *                                   ~10-20 % larger).
 * @param {object} [opts]           { seasonal, source, eddies }: the 3-month
 *                                   centred mean flag, the time slice
 *                                   (diag_source.js; null = active climatology)
 *                                   and which eddies count: 'all' | 'stationary'
 *                                   | 'transient'. A slice without the transient
 *                                   tiles gets its stationary ones whatever was
 *                                   asked (`eddies` in the result says which).
 */
export function computeLorenzCycle(month, refType = 'lorenz',
                                   { seasonal = false, source = null, eddies = 'stationary' } = {}) {
    // LEVELS, plus 400 and 600 hPa where the tree has them (diag_source.js).
    const P = sourceLevels([source], LORENZ_INGREDIENTS.pl);
    if (eddies !== 'stationary') {
        const has = hasTransients(source, LORENZ_INGREDIENTS.transients);
        if (has == null) return null;
        if (has) return withTransients(month, seasonal, refType, P, eddies);
    }
    return oneCycle(month, seasonal, source, refType, P, null);
}

// Each climatological month's cycle, as computed: the panel redraws whenever a
// tile lands, and an annual mean needs twelve of them.
const _months = new Map();
const MAX_MONTHS = 48;

function climoMonthCycle(month, refType, P) {
    const key = `${getActivePeriod()}|${month}|${refType}|${P.length}`;
    const hit = _months.get(key);
    if (hit) return hit;
    const tr = loadTransients(month, P);
    const out = tr && oneCycle(month, false, null, refType, P, tr);
    if (!out) return null;
    _months.set(key, out);
    while (_months.size > MAX_MONTHS) _months.delete(_months.keys().next().value);
    return out;
}

/** Transient-eddy tiles of one climatological month: { name: [tile per level,
 *  null above TRANSIENT_TOP] }; null while any is missing. */
function loadTransients(month, P) {
    const out = {};
    let missing = false;
    for (const name of LORENZ_INGREDIENTS.transients) {
        out[name] = P.map((p) => {
            if (p < TRANSIENT_TOP) return null;
            const t = sourceMonth(name, month, p, null);
            if (!t) missing = true;
            return t;
        });
    }
    return missing ? null : out;
}

/** The active climatology's cycle with the transient eddies: one month, or the
 *  mean of the monthly cycles. Every month is tried, so they are computed as
 *  their tiles land. */
function withTransients(month, seasonal, refType, P, eddies) {
    const months = climoWindowMonths(month, seasonal).map((m) => climoMonthCycle(m, refType, P));
    if (months.some((m) => !m)) return null;
    const mean = (f) => months.reduce((s, m) => s + f(m), 0) / months.length;
    const part = (name) => Object.fromEntries(Object.keys(months[0].split[name])
        .map((q) => [q, mean((m) => m.split[name][q])]));
    const split = { stationary: part('stationary'), transient: part('transient') };
    const pick = (q) => (eddies === 'all' ? split.stationary[q] + split.transient[q] : split.transient[q]);
    return {
        refType, eddies, split,
        levels: P,
        Tref: months[0].Tref.map((_, k) => mean((m) => m.Tref[k])),
        reservoirs: { PM: mean((m) => m.reservoirs.PM), PE: pick('PE'),
                      KM: mean((m) => m.reservoirs.KM), KE: pick('KE') },
        conversions: { C_PM_PE: pick('C_PM_PE'), C_PE_KE: pick('C_PE_KE'), C_KE_KM: pick('C_KE_KM'),
                       C_PM_KM: mean((m) => m.conversions.C_PM_KM) },
    };
}

/** The cycle of one time slice. The reservoirs and conversions returned are
 *  the stationary eddies'; with `tr` (loadTransients) `split` has both parts. */
function oneCycle(month, seasonal, source, refType, P, tr) {
    const { nlat, nlon } = GRID;
    const N = P.length;

    // Pull every needed tile up front. If anything is missing, the panel
    // can't render yet — return null and the caller will retry as tiles
    // arrive.
    const U = [], V = [], W = [], T = [];
    for (let k = 0; k < N; k++) {
        const u = sourceMonth('u', month, P[k], source, seasonal);
        const v = sourceMonth('v', month, P[k], source, seasonal);
        const w = sourceMonth('w', month, P[k], source, seasonal);
        const t = sourceMonth('t', month, P[k], source, seasonal);
        if (!u || !v || !w || !t) return null;
        U.push(u); V.push(v); W.push(w); T.push(t);
    }
    const SP = sourceMonth('sp', month, null, source, seasonal);   // hPa
    if (!SP) return null;

    // Per-level reference state and zonal means.
    // Choice of reference state matters substantially — see refType arg.
    let Tref;
    if (refType === 'lorenz') {
        Tref = lorenzReferenceState(T, SP, P);
        if (!Tref) return null;
    } else {
        // The mean over the whole isobaric surface, ERA5's below-ground values
        // included. Over the air alone, the 1000 hPa mean would cover only the
        // warm low-lying two-thirds of the globe and sit superadiabatically
        // under 925 hPa (Jan 289.5 vs 283.1 K).
        Tref = new Float32Array(N);
        for (let k = 0; k < N; k++) Tref[k] = areaMean(T[k], nlat, nlon);
    }
    const dTrefDp = new Float32Array(N);
    const gamma = new Float32Array(N);             // K/Pa, static-stability factor
    for (let k = 0; k < N; k++) {
        let dT;
        if (k === 0) {
            dT = (Tref[1] - Tref[0]) / ((P[1] - P[0]) * 100);
        } else if (k === N - 1) {
            dT = (Tref[N - 1] - Tref[N - 2]) / ((P[N - 1] - P[N - 2]) * 100);
        } else {
            dT = (Tref[k + 1] - Tref[k - 1]) / ((P[k + 1] - P[k - 1]) * 100);
        }
        dTrefDp[k] = dT;
        const p = P[k] * 100;
        // γ = κ T_ref/p - ∂T_ref/∂p   (positive in the troposphere)
        gamma[k] = KAPPA * Tref[k] / p - dT;
    }

    const cosArr = new Float32Array(nlat);
    let cosSum = 0;
    for (let i = 0; i < nlat; i++) {
        const c = Math.max(0, Math.cos((90 - i) * D2R));
        cosArr[i] = c;
        cosSum += c;
    }

    // Zonal means over the above-ground part of each latitude circle, and
    // that part's share of the circle (Boer's [β]; 0 where the level is
    // underground all the way round, e.g. 1000 hPa over Antarctica). A
    // missing p_s counts as air.
    const Tzm = new Array(N), Uzm = new Array(N), Vzm = new Array(N), Wzm = new Array(N);
    const airFrac = new Array(N);
    for (let k = 0; k < N; k++) {
        const pk = P[k];
        const tz = new Float32Array(nlat), uz = new Float32Array(nlat);
        const vz = new Float32Array(nlat), wz = new Float32Array(nlat);
        const fr = new Float32Array(nlat);
        for (let i = 0; i < nlat; i++) {
            let st = 0, su = 0, sv = 0, sw = 0, n = 0;
            const row = i * nlon;
            for (let j = 0; j < nlon; j++) {
                const idx = row + j;
                if (pk > SP[idx]) continue;
                const Tv = T[k][idx], Uv = U[k][idx], Vv = V[k][idx], Wv = W[k][idx];
                if (!Number.isFinite(Tv) || !Number.isFinite(Uv) ||
                    !Number.isFinite(Vv) || !Number.isFinite(Wv)) continue;
                st += Tv; su += Uv; sv += Vv; sw += Wv;
                n += 1;
            }
            tz[i] = n > 0 ? st / n : NaN;
            uz[i] = n > 0 ? su / n : NaN;
            vz[i] = n > 0 ? sv / n : NaN;
            wz[i] = n > 0 ? sw / n : NaN;
            fr[i] = n / nlon;
        }
        Tzm[k] = tz; Uzm[k] = uz; Vzm[k] = vz; Wzm[k] = wz; airFrac[k] = fr;
    }

    // Per-(lat) and per-(level) area / zonal aggregates we need.
    // Stationary eddy products: ⟨T*²⟩, ⟨u*²+v*²⟩, ⟨v*T*⟩, ⟨ω*T*⟩, ⟨u*v*⟩, ⟨u*ω*⟩
    // Built level-by-level. T̂ = [T] - T_ref also lives here.
    // The eddy ones once for the stationary eddies and once for the transient,
    // NaN at the levels without them (trapInP skips those layers).
    const eddyInt = () => ({
        PE: new Float32Array(N),        // (R/2g)·⟨T*²⟩/(γp) per level (vertical integrand, J/m²/Pa weighted by dp later)
        KE: new Float32Array(N),        // (1/2g)·⟨u*²+v*²⟩
        PMPE_y: new Float32Array(N),    // -(R/g)·area-mean(⟨v*T*⟩/(γp) · ∂[T]/∂y)
        PMPE_p: new Float32Array(N),    // -(R/g)·area-mean(⟨ω*T*⟩ · p^-κ ∂(p^κ T̂/(γp))/∂p)
        PEKE: new Float32Array(N),      // -(R/g)·area-mean(⟨ω*T*⟩/p)
        KEKM_y: new Float32Array(N),    // (1/g)·area-mean(⟨u*v*⟩ · cos·∂([u]/cos)/∂y)
        KEKM_p: new Float32Array(N),    // (1/g)·area-mean(⟨u*ω*⟩ · ∂[u]/∂p)
    });
    const ST = eddyInt(), TR = tr ? eddyInt() : null;
    const PM_int = new Float32Array(N);    // (R/2g)·area-mean(T̂²/(γp))
    const KM_int = new Float32Array(N);    // (1/2g)·area-mean([u]²+[v]²)

    const cPMKM   = new Float32Array(N);   // -(R/g)·area-mean([ω]″[T]″/p)

    // p^κ T̂/(γp) at every (level, lat), indexed [k * nlat + i] for
    // dByDp_levels: what the vertical term of C(P_M → P_E) differentiates
    // (Peixoto-Oort's γ_PO p^κ T̂, up to the constant c_p/R). [u] likewise,
    // for ∂[u]/∂p. NaN where the level has no air at that latitude.
    const ThatScaled = new Float64Array(N * nlat);
    const UzmFlat = new Float64Array(N * nlat);
    for (let k = 0; k < N; k++) {
        const p = P[k] * 100;
        const s = Math.pow(p, KAPPA) / Math.max(gamma[k] * p, 1e-9);
        for (let i = 0; i < nlat; i++) {
            ThatScaled[k * nlat + i] = (Tzm[k][i] - Tref[k]) * s;
            UzmFlat[k * nlat + i] = Uzm[k][i];
        }
    }

    // For the meridional gradient ∂[T]/∂y we need [T] at each level and lat;
    // for ∂[u]/∂p and ∂(p^κ T̂/(γp))/∂p we need vertical neighbours.
    for (let k = 0; k < N; k++) {
        const p = P[k] * 100;
        const gp = gamma[k] * p;
        const pMinusKappa = Math.pow(p, -KAPPA);
        const fr = airFrac[k];

        // d[T]/dy at this level
        const dTdy = dByDy(Tzm[k], nlat);
        // u/cosφ for ∂(u/cos)/∂y
        const uOverCos = new Float32Array(nlat);
        for (let i = 0; i < nlat; i++) {
            const c = cosArr[i];
            uOverCos[i] = c > 1e-3 ? Uzm[k][i] / c : NaN;
        }
        const dUcosDy = dByDy(uOverCos, nlat);

        // Mean ω over the level's air: [ω]″ = [ω] - this, so ⟨[ω]″⟩ = 0.
        let sOmega = 0, wOmega = 0;
        for (let i = 0; i < nlat; i++) {
            const c = cosArr[i];
            if (c < 1e-3 || !(fr[i] > 0)) continue;
            sOmega += c * fr[i] * Wzm[k][i];
            wOmega += c * fr[i];
        }
        const omegaMean = wOmega > 0 ? sOmega / wOmega : 0;

        // Area-weighted accumulators. A latitude counts by cosφ × the share of
        // its circle above ground; ÷ Σcosφ over the whole sphere below.
        let acc_That2 = 0, acc_Kmean = 0, acc_PMKM = 0;
        const accSt = new Float64Array(7);
        const trk = tr && tr.tptp[k]
            ? LORENZ_INGREDIENTS.transients.map((name) => tr[name][k]) : null;
        const accTr = trk ? new Float64Array(7) : null;
        // Add one latitude's eddy moments (sums over its air ÷ nlon) to the
        // level's area sums: T², u² + v², vT, ωT, uv, uω.
        const add = (acc, T2, uv2, vT, wT, uv, uw, c, dTdyi, dThat_dp, dUcosDyi, dUbar_dp) => {
            // Reservoirs.
            acc[0] += T2 * c;
            acc[1] += uv2 * c;
            // C(P_M → P_E): the meridional eddy heat flux acting on the
            // gradient, plus the vertical one acting on the vertical structure
            // of T̂ (P&O form; small next to the meridional term).
            if (Number.isFinite(dTdyi)) acc[2] += vT * dTdyi * c;
            if (Number.isFinite(dThat_dp)) acc[3] += wT * dThat_dp * c;
            // C(P_E → K_E) — eddy buoyancy flux  -(R/g)·⟨ω*T*⟩/p
            acc[4] += wT * c;
            // C(K_E → K_M) — eddy momentum on the ∂([u]/cosφ)/∂y, plus vertical leg.
            if (Number.isFinite(dUcosDyi)) acc[5] += uv * c * c * dUcosDyi;   // include cosφ once explicitly
            if (Number.isFinite(dUbar_dp)) acc[6] += uw * dUbar_dp * c;
        };

        // (∂[u]/∂p and ∂(p^κ T̂/(γp))/∂p computed per-lat below.)

        for (let i = 0; i < nlat; i++) {
            const c = cosArr[i];
            if (c < 1e-3 || !(fr[i] > 0)) continue;
            // Stationary-eddy moments at (k, i): sum over the circle's air,
            // ÷ nlon = the circle's mean × its above-ground share.
            let s_T2 = 0, s_u2v2 = 0, s_vT = 0, s_wT = 0, s_uv = 0, s_uw = 0;
            const Tk = T[k], Uk = U[k], Vk = V[k], Wk = W[k];
            const Tbar = Tzm[k][i], Ubar = Uzm[k][i], Vbar = Vzm[k][i], Wbar = Wzm[k][i];
            for (let j = 0; j < nlon; j++) {
                const idx = i * nlon + j;
                if (P[k] > SP[idx]) continue;
                const Tv = Tk[idx], Uv = Uk[idx], Vv = Vk[idx], Wv = Wk[idx];
                if (!Number.isFinite(Tv) || !Number.isFinite(Uv) ||
                    !Number.isFinite(Vv) || !Number.isFinite(Wv)) continue;
                const Tp = Tv - Tbar, Up = Uv - Ubar, Vp = Vv - Vbar, Wp = Wv - Wbar;
                s_T2   += Tp * Tp;
                s_u2v2 += Up * Up + Vp * Vp;
                s_vT   += Vp * Tp;
                s_wT   += Wp * Tp;
                s_uv   += Up * Vp;
                s_uw   += Up * Wp;
            }
            const T2_zon  = s_T2   / nlon;
            const uv2_zon = s_u2v2 / nlon;
            const vT_zon  = s_vT   / nlon;
            const wT_zon  = s_wT   / nlon;
            const uv_zon  = s_uv   / nlon;
            const uw_zon  = s_uw   / nlon;

            // T̂ = [T] - T_ref, weighted like the eddy moments.
            const That = Tbar - Tref[k];
            const cf = c * fr[i];

            // ∂[u]/∂p and p^-κ ∂(p^κ T̂/(γp))/∂p, centred where both
            // neighbours have air.
            const dUbar_dp = dByDp_levels(UzmFlat, nlat, k, i, P);
            const dThat_dp = pMinusKappa * dByDp_levels(ThatScaled, nlat, k, i, P);

            acc_That2  += (That * That) * cf;
            acc_Kmean  += (Ubar * Ubar + Vbar * Vbar) * cf;

            add(accSt, T2_zon, uv2_zon, vT_zon, wT_zon, uv_zon, uw_zon, c,
                dTdy[i], dThat_dp, dUcosDy[i], dUbar_dp);
            if (trk) {
                const [TT, UU, VV, VT, WT, UV, UW] = trk;
                let t2 = 0, e2 = 0, vt = 0, wt = 0, uv = 0, uw = 0;
                for (let j = 0; j < nlon; j++) {
                    const idx = i * nlon + j;
                    if (P[k] > SP[idx] || !Number.isFinite(TT[idx])) continue;
                    t2 += TT[idx]; e2 += UU[idx] + VV[idx];
                    vt += VT[idx]; wt += WT[idx]; uv += UV[idx]; uw += UW[idx];
                }
                add(accTr, t2 / nlon, e2 / nlon, vt / nlon, wt / nlon, uv / nlon, uw / nlon, c,
                    dTdy[i], dThat_dp, dUcosDy[i], dUbar_dp);
            }

            // C(P_M → K_M) — mean meridional circulation: -(R/g)·[ω]″T̂/p
            // (= [ω]″[T]″: ⟨[ω]″⟩ = 0 takes T_ref out).
            acc_PMKM += (Wbar - omegaMean) * That * cf;
        }

        const cs = cosSum > 0 ? cosSum : 1;
        const gpSafe = Math.max(gp, 1e-9);

        // Per-level integrands (J/m²/Pa and W/m²/Pa, integrated in p later).
        // R/(2g) is the canonical Vallis/Holton-Hakim leading factor.
        PM_int[k] = (R_DRY / (2 * G)) * (acc_That2 / cs) / gpSafe;
        KM_int[k] = (1 / (2 * G)) * (acc_Kmean / cs);
        const store = (E, acc) => {
            E.PE[k] = (R_DRY / (2 * G)) * (acc[0] / cs) / gpSafe;
            E.KE[k] = (1 / (2 * G)) * (acc[1] / cs);
            E.PMPE_y[k] = -(R_DRY / G) * (acc[2] / cs) / gpSafe;
            E.PMPE_p[k] = -(R_DRY / G) * (acc[3] / cs);   // 1/(γp) is inside ThatScaled
            E.PEKE[k]   = -(R_DRY / G) * (acc[4] / cs) / p;
            E.KEKM_y[k] = (1 / G) * (acc[5] / cs);
            E.KEKM_p[k] = (1 / G) * (acc[6] / cs);
        };
        store(ST, accSt);
        if (TR) {
            if (accTr) store(TR, accTr);
            else for (const f of Object.values(TR)) f[k] = NaN;
        }
        cPMKM[k]   = -(R_DRY / G) * (acc_PMKM / cs) / p;
    }

    const PM = trapInP(PM_int, P);
    const KM = trapInP(KM_int, P);
    const C_PM_KM = trapInP(cPMKM, P);
    // K_E → K_M: positive when the eddies surrender momentum to the
    // zonal-mean flow (eddies decaying into the jet). The integrand
    // ⟨u*v*⟩ cosφ ∂([u]/cosφ)/∂y already carries the right sign.
    const total = (E) => ({
        PE: trapInP(E.PE, P),
        KE: trapInP(E.KE, P),
        C_PM_PE: trapInP(E.PMPE_y, P) + trapInP(E.PMPE_p, P),
        C_PE_KE: trapInP(E.PEKE, P),
        C_KE_KM: trapInP(E.KEKM_y, P) + trapInP(E.KEKM_p, P),
    });
    const st = total(ST);

    return {
        refType,
        eddies: 'stationary',
        split: TR ? { stationary: st, transient: total(TR) } : null,
        levels: P,                                            // hPa
        Tref,                                                 // K, at each levels[k]
        reservoirs: { PM, PE: st.PE, KM, KE: st.KE },         // J/m²
        conversions: { C_PM_PE: st.C_PM_PE, C_PE_KE: st.C_PE_KE, C_KE_KM: st.C_KE_KM, C_PM_KM },  // W/m²
    };
}
