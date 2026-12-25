// GC-ATLAS — Eliassen–Palm flux on the (lat, p) plane.
//
// Quasi-geostrophic form in pressure coordinates (Edmon–Hoskins–McIntyre
// 1980), [·] the zonal mean and θ = T·(1000/p)^κ:
//
//   F_φ = -a cos φ · [uv]_e
//   F_p =  a cos φ · f · [vθ]_e / (∂[θ]/∂p)
//
// Divergence (the eddy forcing of [u]):
//
//   ∇·F = (1/(a cos φ))·∂(F_φ cos φ)/∂φ + ∂F_p/∂p
//
// The eddy fluxes [·]_e come in two parts that add up (`eddies`):
//
//   stationary  [u*v*], [v*θ*]    departures of the monthly-mean fields from
//                                 their zonal means: planetary waves locked
//                                 to topography and land–sea contrast
//   transient   [u′v′], [v′θ′]    departures of 6-hourly ERA5 from the month's
//                                 own mean (pipeline/build_transients.py),
//                                 averaged over the climatology: the storm
//                                 tracks, and slower sub-monthly variability
//   all         their sum. The year-to-year changes of the monthly means are
//               in neither (3–8 % of the winter peaks of [uv] at 250 hPa and
//               [vT] at 850 hPa, up to 15 % in northern summer).
//
// Both use the stratification of the monthly-mean state, so F and ∇·F are
// linear in the eddy fluxes and the parts add exactly. The transient tiles
// exist for the 30-year climatologies only and start at 50 hPa
// (diag_source.js hasTransients): with them ∇·F starts at 100 hPa, since at
// 50 hPa it would need F_p above. A season or an annual mean averages the
// monthly F and ∇·F (`all`, `transient`); `stationary` on its own keeps the
// waves of the averaged flow, as it does for years and composites.
//
// Below ground (air_mask.js). ERA5's extrapolations under the surface made
// eddies that aren't there: under the Antarctic plateau the 700 hPa row held
// −3 (Jan) to −8 m s⁻¹ day⁻¹ (Jul) of spurious convergence. The zonal means,
// the eddy covariances and the stratification count only cells above the
// surface (Boer 1982), and a level with less than a quarter of its latitude
// circle above ground is blank.
// Two details keep a circle that is partly underground from inventing
// vertical structure, because its air covers different longitudes at
// different levels:
//   - ∂[θ]/∂p is the mean over the air of each column's own ∂θ/∂p. The
//     difference of the air-part means compared different places: at 48°N
//     in January the 1000 hPa air is mostly the warm oceans', the 925 hPa
//     air takes in the cold continents, and the layer came out unstable.
//   - ∂F_p/∂p compares F_p at the two levels over the same columns, those
//     with air at the lower one.
// Near the ground F_p still grows where the stratification is weak (the
// wintertime marine surface layer), as any QG EP flux does there.
//
// Vertical derivatives, in ln p. θ ∝ p^−κ curves so much between the levels
// that a secant in p misses the stratification at the level: across the
// 10–50 hPa gap it was 3½× too small (F_p 3½× too large), and at 300 hPa it
// spanned 250–500 hPa. So ∂θ/∂p = (θ/p) ∂ln θ/∂ln p, from the three-point
// second-order derivative at the level, or the two-point secant at the top
// and where the level below is underground (both exact for an isothermal
// layer; air_mask.js columnStability, shared with N²). ∂F_p/∂p = (1/p) ∂F_p/∂ln p, the centred secant in ln p: against
// the 37 levels it is within 0.05 m s⁻¹ day⁻¹ rms of the secant in p except
// at 300 hPa, where it is better; the three-point form lost as often as won.
// Checked against ERA5 on all 37 levels (NCAR GDEX d633001, 1991–2020): in
// January the rms error of the 250 hPa row falls from 1.6 to 0.4 m s⁻¹ day⁻¹
// and the convergence maximum moves from 250 hPa, 51°N (−7.7) to 300 hPa,
// 59°N (−4.4); on 37 levels it is −6.5 at 350 hPa, 57°N (−4.9 at 300 hPa,
// −5.5 at 400). The tree may also hold 400 and 600 hPa (diag_source.js
// sourceLevels: the 1991–2020 climatology does): then they are used too, the
// 250 hPa error is 0.2 and the maximum −4.8 at 400 hPa, 57°N.
//
// The 10 hPa row is still wrong: nothing above it, nothing between 10 and
// 50 hPa, and its ∂F_p/∂p across that gap doesn't see where the waves
// converge in the vortex (January rms error 1.6 m s⁻¹ day⁻¹, against 0.2–0.6
// at 50–500 hPa; 72°N: +2.2 where 37 levels have −2.3). Its ∇·F is left out
// and hatched as the top of the grid (`edge`). Its arrows stay: F_p is within
// 10–20 % of the 37-level value (it was 3½× too large).
//
// Output:
//   - values: ∇·F shading (m s⁻¹ day⁻¹) on the (nlev × nlat) panel grid,
//     nlev = levels.length (12, or 14 with 400 and 600 hPa)
//   - arrows: per-(lat, level) (F_φ, F_p) for vector rendering, in panel-
//     normalised units so arrow length is visually proportional in (φ, log p)
//     space (Edmon–Hoskins–McIntyre convention).
//   - ground: 1 where the level doesn't take part (air_mask.js; hatched)
//   - edge: 1 on the rows at the top of the grid that have no ∇·F (10 hPa; also
//     50 hPa with the transient eddies; hatched)
//   - vmin/vmax: symmetric colour range from the panel's interior (below)

import { sourceMonth, sourceLevels, hasTransients, climoWindowMonths, TRANSIENT_TOP } from './diag_source.js';
import { GRID } from './data.js';
import { getActivePeriod } from './era5.js';
import { airShare, airZonalMean, airZonalCov, ddy, groundCells, MIN_AIR_SHARE,
         columnStability, thetaTiles } from './air_mask.js';

/** Tiles the panel reads: u, v, T on every level it uses (diag_source.js
 *  sourceLevels: LEVELS, plus 400 and 600 hPa where the tree has them), and
 *  the surface pressure that says which are underground. */
export const EP_FLUX_INGREDIENTS = { pl: ['u', 'v', 't'], sl: ['sp'], extraLevels: true,
                                     transients: ['upvp', 'vptp'] };

const A_EARTH = 6.371e6;
const OMEGA   = 7.2921e-5;
const KAPPA   = 0.2854;          // R_dry / cp
const D2R     = Math.PI / 180;
const DAY_SEC = 86400;
const DIV_UNIT = 1;              // m s⁻¹ day⁻¹  (typical |∇·F| ≈ 1–10)

// Subsample arrow positions so the panel doesn't get cluttered. One arrow
// every ARROW_LAT_STRIDE latitudes, and every ARROW_LEV_STRIDE levels.
// Values tuned for the standard panel; the renderer further trims arrows
// shorter than a dust threshold so the visible density stays sensible at
// any panel size.
const ARROW_LAT_STRIDE = 12;
const ARROW_LEV_STRIDE = 2;

// The auto colour range comes from the cells that are read quantitatively:
// RANGE_P_TOP–RANGE_P_BOT hPa (not the top two rows or the bottom two),
// within RANGE_LAT of the equator, and only where the level below has air all
// round the latitude circle, so ∂F_p/∂p isn't taken over the part of a circle
// beside the terrain. Next to the Antarctic plateau 700 hPa is the lowest
// level with air, and its F_p is several times that at 500 and 850 hPa: at
// 70–80°S in July the 500 hPa row reads −5 to −8 m s⁻¹ day⁻¹, where ERA5 on
// all 37 levels has −0.6 to +0.5, and it would set the April–October scale.
const RANGE_P_TOP = 100;
const RANGE_P_BOT = 850;
const RANGE_LAT   = 80;

/** F_p = a cos φ · f · [vθ]_e / (∂θ/∂p) (Pa·m²·s⁻²) at level m, its zonal
 *  statistics over the columns with air at pressure pDom (≥ level m's); the
 *  stratification is the mean over those columns of their own ∂θ/∂p (`S`,
 *  columnStability). The eddy heat flux is [v*θ*], or with `VTH` (v′θ′ tiles
 *  per level, null where there are none) the transient [v′θ′].
 *  Float32Array(nlat); NaN where the level doesn't take part (air_mask.js) or
 *  the stratification is ~neutral. */
function verticalFlux({ V, TH, S, SP, VTH }, m, pDom) {
    const { nlat, nlon } = GRID;
    const Vm = V[m], THm = TH[m], Sm = S[m];
    const tr = VTH ? VTH[m] : null;
    const out = new Float32Array(nlat);
    if (VTH && !tr) return out.fill(NaN);
    for (let i = 0; i < nlat; i++) {
        const lat = 90 - i;
        const cosPhi = Math.cos(lat * D2R);
        // One pass, NaN-safe: [v*θ*] = [vθ] - [v][θ] (float64 sums) and [∂θ/∂p].
        let n = 0, sv = 0, st = 0, svt = 0, sd = 0, se = 0;
        const row = i * nlon;
        for (let j = 0; j < nlon; j++) {
            const idx = row + j;
            if (pDom > SP[idx]) continue;
            const v = Vm[idx], th = THm[idx], d = Sm[idx];
            if (!Number.isFinite(v) || !Number.isFinite(th) || !Number.isFinite(d)) continue;
            sv += v; st += th; svt += v * th; sd += d;
            if (tr) se += tr[idx];
            n++;
        }
        if (n < MIN_AIR_SHARE * nlon || cosPhi < 1e-3) { out[i] = NaN; continue; }
        const vT = tr ? se / n : svt / n - (sv / n) * (st / n);
        const dth = sd / n;
        // ∂θ/∂p is negative in the troposphere — ratio [vθ]/(∂θ/∂p) carries
        // the right sign. Tiny |∂θ/∂p| near the model top can blow up; cap.
        out[i] = (!Number.isFinite(vT) || !Number.isFinite(dth) || Math.abs(dth) < 1e-7)
            ? NaN
            : A_EARTH * cosPhi * 2 * OMEGA * Math.sin(lat * D2R) * vT / dth;
    }
    return out;
}

/** What both parts of the flux are computed from, on levels `P` (hPa) for one
 *  time slice (diag_source.js): the fields, θ, its stratification and the
 *  cells below ground. Null while any tile is missing. */
function loadState(month, seasonal, source, P) {
    const { nlat } = GRID;
    const nlev = P.length;
    const SP = sourceMonth('sp', month, null, source, seasonal);   // hPa
    if (!SP) return null;

    const U = [], V = [], T = [];
    for (let k = 0; k < nlev; k++) {
        const tU = sourceMonth('u', month, P[k], source, seasonal);
        const tV = sourceMonth('v', month, P[k], source, seasonal);
        const tT = sourceMonth('t', month, P[k], source, seasonal);
        if (!tU || !tV || !tT) return null;
        U.push(tU); V.push(tV); T.push(tT);
    }
    const { TH, LNTH } = thetaTiles(T, P, KAPPA);
    const S = TH.map((_, m) => columnStability(TH, LNTH, SP, P, m));
    const ground = groundCells(SP, P);
    // 1 where the level below has air all round the circle, at this latitude
    // and the ones either side (colour range, arrow scale). Next to the
    // Antarctic plateau the row above the lowest level with air carries
    // strong convergence on all 37 levels too, and the panel puts its edge a
    // degree or two too far north: July, 600 hPa, 69°S: −4.5 here, +0.3 on 37
    // levels, the one cell of that band whose own level below is all air
    // (it set the April, July and October scales).
    const fullBelow = new Uint8Array(nlev * nlat);
    for (let k = 0; k + 1 < nlev; k++) {
        const share = airShare(SP, P[k + 1]);
        for (let i = 0; i < nlat; i++) {
            fullBelow[k * nlat + i] = share[i] >= 1 && !(share[i - 1] < 1) && !(share[i + 1] < 1) ? 1 : 0;
        }
    }
    return { P, SP, U, V, TH, S, ground, fullBelow };
}

/** u′v′ and v′θ′ tiles of one climatological month on levels `P`, null at the
 *  levels above TRANSIENT_TOP; null while any tile is missing. */
function loadTransients(month, P) {
    const UV = [], VTH = [];
    for (const p of P) {
        if (p < TRANSIENT_TOP) { UV.push(null); VTH.push(null); continue; }
        const uv = sourceMonth('upvp', month, p, null), vt = sourceMonth('vptp', month, p, null);
        if (!uv || !vt) return null;
        const f = Math.pow(1000 / p, KAPPA);           // v′θ′ = v′T′ (1000/p)^κ
        UV.push(uv); VTH.push(vt.map((x) => x * f));
    }
    return { UV, VTH };
}

/** F_φ, F_p (SI) and ∇·F / (a cos φ) (m s⁻¹ day⁻¹) on the (k, i) panel grid
 *  for the state of loadState: of the stationary eddies, or of the transient
 *  ones when `tr` (loadTransients) is given. `edge` marks the rows at the top
 *  of the grid without a ∇·F. */
function fluxFields(state, tr = null) {
    const { P, SP, U, V, ground, fullBelow } = state;
    const { nlat } = GRID;
    const nlev = P.length;
    const heat = tr ? { ...state, VTH: tr.VTH } : state;
    // The first level with a flux: ∇·F needs one above it, so starts below.
    const kTop = tr ? tr.UV.findIndex((x) => x) : 0;
    const edge = new Uint8Array(nlev * nlat);
    for (let k = 0; k <= kTop; k++) {
        for (let i = 0; i < nlat; i++) edge[k * nlat + i] = ground[k * nlat + i] ? 0 : 1;
    }

    // F_φ, F_p on the (k, i) grid in SI, each level's zonal statistics over
    // its own air. F_φ cos φ for the meridional divergence.
    //   F_φ = -a cos φ · [uv]_e                 units: m³ s⁻²
    //   F_p =  a cos φ · f · [vθ]_e / (∂θ/∂p)   units: Pa·m²·s⁻²
    const Fphi = new Float32Array(nlev * nlat);
    const Fp   = new Float32Array(nlev * nlat);
    const FphiCos = new Float32Array(nlev * nlat);
    for (let k = 0; k < nlev; k++) {
        const p = P[k];
        let uv;
        if (!tr) uv = airZonalCov(U[k], V[k], airZonalMean(U[k], SP, p), airZonalMean(V[k], SP, p), SP, p);
        else uv = tr.UV[k] ? airZonalMean(tr.UV[k], SP, p) : new Float32Array(nlat).fill(NaN);
        const fp = verticalFlux(heat, k, p);
        for (let i = 0; i < nlat; i++) {
            const idx = k * nlat + i;
            const cosPhi = Math.cos((90 - i) * D2R);
            Fphi[idx] = (!Number.isFinite(uv[i]) || cosPhi < 1e-3) ? NaN : -A_EARTH * cosPhi * uv[i];
            Fp[idx] = fp[i];
            FphiCos[idx] = Fphi[idx] * cosPhi;
        }
    }

    // ∇·F = (1/(a cos φ)) · ∂(F_φ cos φ)/∂φ + ∂F_p/∂p     units: m³ s⁻² / m = m² s⁻²
    // To get the eddy forcing ON [u]: divide by (a cos φ). Convert to m s⁻¹ day⁻¹.
    // ∂/∂φ = a ∂/∂y (northward), centred, one-sided next to a latitude with
    // no air at the level. ∂F_p/∂p = (1/p) ∂F_p/∂ln p, centred where the
    // level below has air on the circle, from F_p at the levels above and
    // below over the columns with air at the lower one; one-sided (this
    // level and the one above, over this level's air) at the bottom of the
    // air. Not at the top (`edge`).
    const divF = new Float32Array(nlev * nlat);
    divF.fill(NaN, 0, (kTop + 1) * nlat);
    for (let k = kTop + 1; k < nlev; k++) {
        const kUp = k - 1;
        const kDn = Math.min(nlev - 1, k + 1);
        const pDn = P[kDn];
        const centred = kDn > k
            ? { up: verticalFlux(heat, kUp, pDn), dn: Fp.subarray(kDn * nlat, (kDn + 1) * nlat) }
            : null;
        const oneSided = { up: verticalFlux(heat, kUp, P[k]), dn: Fp.subarray(k * nlat, (k + 1) * nlat) };
        const pk = P[k] * 100;
        for (let i = 0; i < nlat; i++) {
            const idx = k * nlat + i;
            // The pole rows have no F_φ, and the rows next to them take no
            // one-sided difference across the pole either.
            if (i < 2 || i > nlat - 3 || ground[idx]) { divF[idx] = NaN; continue; }
            const cosPhi = Math.cos((90 - i) * D2R);
            const aCos = A_EARTH * cosPhi;
            const pair = centred && !ground[kDn * nlat + i] ? centred : oneSided;
            const dFphi_dy = ddy(FphiCos, k, i);
            const dFp_dp = (pair.dn[i] - pair.up[i])
                / (Math.log(P[pair === centred ? kDn : k] / P[kUp]) * pk);
            if (!Number.isFinite(dFphi_dy) || !Number.isFinite(dFp_dp)) {
                divF[idx] = NaN; continue;
            }
            // ∇·F in m² s⁻²; eddy momentum forcing on [u] = (∇·F)/(a cos φ) m/s²
            // Convert to m/s/day for readability.
            const div_si = dFphi_dy / cosPhi + dFp_dp;
            divF[idx] = (div_si / aCos) * DAY_SEC / DIV_UNIT;
        }
    }
    return { Fphi, Fp, divF, ground, edge, fullBelow };
}

/** Sum of two flux fields on the same grid (F and ∇·F are linear). */
function addFlux(A, B, wB = 1) {
    const sum = (x, y) => x.map((v, i) => v + wB * y[i]);
    const both = (x, y) => x.map((v, i) => v | y[i]);
    return { Fphi: sum(A.Fphi, B.Fphi), Fp: sum(A.Fp, B.Fp), divF: sum(A.divF, B.divF),
             ground: both(A.ground, B.ground), edge: both(A.edge, B.edge),
             fullBelow: A.fullBelow.map((v, i) => v & B.fullBelow[i]) };
}

// Both parts of each climatological month, as computed: the panel redraws
// whenever a tile lands, and an annual mean needs twelve of them.
const _months = new Map();
const MAX_MONTHS = 24;

/** { stationary, transient } flux fields of one month of the active
 *  climatology, or null while a tile is missing. */
function climoMonthFlux(month, P) {
    const key = `${getActivePeriod()}|${month}|${P.length}`;
    const hit = _months.get(key);
    if (hit) return hit;
    const state = loadState(month, false, null, P);
    const tr = state && loadTransients(month, P);
    if (!tr) return null;
    const out = { stationary: fluxFields(state), transient: fluxFields(state, tr) };
    _months.set(key, out);
    while (_months.size > MAX_MONTHS) _months.delete(_months.keys().next().value);
    return out;
}

/** Flux of `eddies` ('all' | 'transient') for a month of the active
 *  climatology, or the mean of the monthly fluxes over a season or the year.
 *  Every month is tried, so they are computed as their tiles land. */
function transientFlux(month, seasonal, P, eddies) {
    const { nlat } = GRID;
    const months = climoWindowMonths(month, seasonal).map((m) => climoMonthFlux(m, P));
    if (months.some((m) => !m)) return null;
    const parts = months.map((m) => (eddies === 'all' ? addFlux(m.stationary, m.transient) : m.transient));
    if (parts.length === 1) return parts[0];
    // Cells under ground in every month are ground; the rest average the
    // months that have air there.
    const n = P.length * nlat;
    const mean = (name) => {
        const out = new Float32Array(n);
        for (let c = 0; c < n; c++) {
            let s = 0, m = 0;
            for (const p of parts) { const v = p[name][c]; if (Number.isFinite(v)) { s += v; m++; } }
            out[c] = m ? s / m : NaN;
        }
        return out;
    };
    const every = (name) => parts[0][name].map((_, c) => (parts.every((p) => p[name][c]) ? 1 : 0));
    const some = (name) => parts[0][name].map((_, c) => (parts.some((p) => p[name][c]) ? 1 : 0));
    return { Fphi: mean('Fphi'), Fp: mean('Fp'), divF: mean('divF'),
             ground: every('ground'), edge: some('edge'), fullBelow: every('fullBelow') };
}

const EDDY_NAMES = { all: 'all eddies', stationary: 'stationary eddies', transient: 'transient eddies' };

/**
 * EP flux of `eddies` ('all' | 'stationary' | 'transient') for `source` (null =
 * active climatology). A slice without the transient tiles gets its
 * stationary eddies whatever was asked (`eddies` in the result says which).
 * `anomaly: true` with a year / composite source returns the departure from
 * the active climatology instead: F(source) − F(climatology), arrows and
 * divergence alike (∇·F is linear in F).
 */
export function computeEPFlux(month, { seasonal = false, source = null, anomaly = false, eddies = 'stationary' } = {}) {
    const { nlat } = GRID;
    const isAnomaly = anomaly && source != null;
    let part = 'stationary';
    if (eddies !== 'stationary') {
        const has = hasTransients(source, EP_FLUX_INGREDIENTS.transients);
        if (has == null) return null;
        if (has) part = eddies;
    }
    // The selection and its reference on one set of levels.
    const P = sourceLevels(isAnomaly ? [source, null] : [source], EP_FLUX_INGREDIENTS.pl);
    const nlev = P.length;
    const stationary = (src) => {
        const state = loadState(month, seasonal, src, P);
        return state && fluxFields(state);
    };
    let F = part === 'stationary' ? stationary(source) : transientFlux(month, seasonal, P, part);
    if (!F) return null;
    if (isAnomaly) {
        const ref = stationary(null);
        if (!ref) return null;
        F = addFlux(F, ref, -1);
    }
    const { Fphi, Fp, divF, ground, edge, fullBelow } = F;

    // The cells read quantitatively (RANGE_*).
    const interior = (k, i) => P[k] >= RANGE_P_TOP && P[k] <= RANGE_P_BOT
        && Math.abs(90 - i) <= RANGE_LAT && fullBelow[k * nlat + i] === 1;

    // Symmetric range so the divergent colormap centres on zero, from the
    // interior cells and clamped to [1, 20]. Taken over the whole panel it
    // was set every month by a row to read qualitatively or a polar cap
    // (January +14.8 at 10 hPa, 72°N, against −7.7 at 250 hPa, 51°N); those
    // cells now saturate, and the hover still reads them.
    let absMax = 0;
    for (let k = 0; k < nlev; k++) {
        for (let i = 0; i < nlat; i++) {
            if (!interior(k, i)) continue;
            const v = Math.abs(divF[k * nlat + i]);
            if (v > absMax) absMax = v;
        }
    }
    if (absMax > 20) absMax = 20;
    if (absMax < 1) absMax = 1;
    const vmin = -absMax, vmax = absMax;

    // Build the arrow sample grid. Visual normalisation (Edmon–Hoskins–McIntyre):
    // we plot vectors in (φ, log p) space, so the components must be scaled
    // into the same display units. We use:
    //   dx ∝ F_φ        (will be scaled to panel-φ in the renderer)
    //   dy ∝ F_p · A    where A gives F_φ and F_p at their largest the same
    //                   visual length, both taken over the interior cells.
    // Over the whole panel the largest F_p was in the near-neutral surface
    // layer (January: 1000 hPa, 41°N, 2.4× the interior's), and every arrow
    // came out about twice as flat. The renderer draws the longest interior
    // arrow (maxLen) at its standard length; longer ones, near the ground
    // and at the top, saturate there.
    const arrowLats = [];
    const arrowPress = [];
    const arrowDx   = [];
    const arrowDy   = [];
    let absFphiMax = 0, absFpMax = 0;
    for (let i = 0; i < nlat; i++) {
        for (let k = 0; k < nlev; k++) {
            if (!interior(k, i)) continue;
            const fp = Fphi[k * nlat + i];
            const vp = Fp  [k * nlat + i];
            if (Number.isFinite(fp) && Math.abs(fp) > absFphiMax) absFphiMax = Math.abs(fp);
            if (Number.isFinite(vp) && Math.abs(vp) > absFpMax)   absFpMax   = Math.abs(vp);
        }
    }
    if (absFphiMax === 0) absFphiMax = 1;
    if (absFpMax   === 0) absFpMax   = 1;
    const vGain = absFphiMax / absFpMax;
    let maxLen = 0;
    for (let i = ARROW_LAT_STRIDE; i < nlat; i += ARROW_LAT_STRIDE) {
        const lat = 90 - i;
        if (Math.abs(lat) > 80) continue;
        for (let k = 0; k < nlev; k++) {
            const fp = Fphi[k * nlat + i];
            const vp = Fp  [k * nlat + i];
            if (!Number.isFinite(fp) || !Number.isFinite(vp)) continue;
            arrowLats.push(lat);
            arrowPress.push(P[k]);
            arrowDx.push(fp);
            arrowDy.push(vp * vGain);
            if (interior(k, i)) maxLen = Math.max(maxLen, Math.hypot(fp, vp * vGain));
        }
    }

    return {
        kind: 'zonal',
        type: 'pl',
        values: divF,
        vmin, vmax,
        levels: P.slice(),
        ground,
        edge,
        eddies: part,
        name: `EP flux${isAnomaly ? ' anomaly' : ''} (${EDDY_NAMES[part]})`,
        units: 'm s⁻¹ day⁻¹',
        isSymmetric: true,
        isDiagnostic: true,
        arrows: {
            lats:  Float32Array.from(arrowLats),
            pressures: Float32Array.from(arrowPress),
            dx:    Float32Array.from(arrowDx),
            dy:    Float32Array.from(arrowDy),
            maxLen,
            vGain,      // dy = F_p · vGain, for the reference arrow's F_p
        },
    };
}
