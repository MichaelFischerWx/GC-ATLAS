// GC-ATLAS — ERA5 tile loader (async fetch + in-memory cache).
// Serves real ERA5 climatology tiles to the globe, with a subscribe-on-ready
// pattern so callers can keep a synchronous API: they get synthetic data until
// the real tile lands, then we fire an event and they re-render.

import { percentileBounds } from './stats.js';
import { decodeTile } from './tile_codec.js';

const IS_LOCAL = location.hostname === 'localhost' || location.hostname === '127.0.0.1';

// Multi-period tile trees. The 'default' period is our 1991-2020 climatology
// (present from day 1). Additional periods (e.g. '1961-1990') get their own
// cache + manifest so reference-period anomalies can be computed without
// confusing the primary loader.
function tileBaseFor(period) {
    // Literal alias for the 1991-2020 tile tree so callers can refer to it
    // unambiguously (the 'default' sentinel resolves to whatever the user
    // has chosen as the active climatology, which can be 1961-1990).
    if (period === 'default' || period === '1991-2020') {
        return IS_LOCAL ? 'data/tiles' : 'https://storage.googleapis.com/gc-atlas-era5/tiles';
    }
    if (period === 'per_year') {
        // The per-year tree spans 1961 → present (raw_1961_1990 + raw +
        // raw_2021_*) and is keyed by both year and month. Tiles are
        // float16+gzip per pipeline/compress_tiles.py.
        return IS_LOCAL ? 'data/tiles_per_year' : 'https://storage.googleapis.com/gc-atlas-era5/tiles_per_year';
    }
    // Period like '1961-1990' → folder 'tiles_1961_1990'.
    const folder = `tiles_${period.replace('-', '_')}`;
    return IS_LOCAL ? `data/${folder}` : `https://storage.googleapis.com/gc-atlas-era5/${folder}`;
}

const manifests = new Map();    // period → manifest JSON (or null while loading)
const cache = new Map();        // key (with period prefix) → { values } | 'pending'
const subscribers = new Set();  // fns({ name, month, level, period })
// Tile-progress subscribers — fire on every tile asked for + completed so the
// loading overlay can show "X of Y tiles loaded" instead of an indefinite
// spinner. `totalThisBatch` resets to the current pending count whenever
// pending falls to 0 (i.e., between user-driven load bursts), so a gallery
// tile click that kicks off 24 fetches reports "0 → 24" cleanly rather
// than accumulating forever.
const progressSubscribers = new Set();
let tilesPending = 0;
let tilesInBatch = 0;
function notifyProgress() {
    for (const fn of progressSubscribers) {
        fn({ pending: tilesPending, total: tilesInBatch });
    }
}
export function onTileProgress(fn) {
    progressSubscribers.add(fn);
    return () => progressSubscribers.delete(fn);
}

// Back-compat: many callers still reference `manifest` as the default tree.
// Keep a getter that returns the default-period manifest.
let manifest = null;

// Active climatology period — the tree that callers get when they don't
// pass an explicit `period` (or pass the legacy 'default' sentinel). UI sets
// this via setActivePeriod(); reference-period anomaly callers continue to
// pass an explicit period (e.g. '1961-1990') and bypass this lookup.
let activePeriod = 'default';
export function setActivePeriod(p) { activePeriod = p || 'default'; }
export function getActivePeriod() { return activePeriod; }
function resolvePeriod(p) { return (p == null || p === 'default') ? activePeriod : p; }
// Map the active-period sentinel back to its literal label so reference
// dropdowns can show "Self · 1991-2020" / "Self · 1961-1990" honestly.
export function activePeriodLabel() {
    if (activePeriod === 'default' || activePeriod === '1991-2020') return '1991–2020';
    if (activePeriod === '1961-1990') return '1961–1990';
    return activePeriod;
}

const pad = (n) => String(n).padStart(2, '0');
// Cache key includes period + kind + year so a single field can hold
// mean/std, multiple base periods, and any number of individual years
// concurrently for the same (month, level).
const keyOf = (name, month, level, kind = 'mean', period = 'default', year = null) =>
    level == null
        ? `${period}|${name}|sl|${month}|${year ?? '_'}|${kind}`
        : `${period}|${name}|${level}|${month}|${year ?? '_'}|${kind}`;

// Build the URL for a tile. Honours per-year naming (year_month) and the
// f16-gz encoding (.bin.gz extension) declared in the variable's manifest.
function tilePathFor(meta, group, name, level, month, kind, period, year) {
    const base = tileBaseFor(period);
    const ext = meta.encoding === 'f16-gz' ? '.bin.gz' : '.bin';
    if (period === 'per_year' && year != null) {
        if (meta.levels) return `${base}/${group}/${name}/${level}_${year}_${pad(month)}${ext}`;
        return `${base}/${group}/${name}/${year}_${pad(month)}${ext}`;
    }
    const stdPrefix = kind === 'std' ? 'std_' : '';
    if (meta.levels) return `${base}/${group}/${name}/${stdPrefix}${level}_${pad(month)}${ext}`;
    return `${base}/${group}/${name}/${stdPrefix}${pad(month)}${ext}`;
}

// Per-tile metadata key (matches the pipeline's tile basename, so σ tiles
// carry the std_ prefix — without it a σ tile was dequantized with its
// mean tile's range, e.g. Jan t2m σ came out as 230–307 K).
function tileMetaKey(meta, level, month, kind, period, year) {
    if (period === 'per_year' && year != null) {
        return meta.levels ? `${level}_${year}_${pad(month)}` : `${year}_${pad(month)}`;
    }
    const stdPrefix = kind === 'std' ? 'std_' : '';
    return meta.levels ? `${stdPrefix}${level}_${pad(month)}` : `${stdPrefix}${pad(month)}`;
}

/** Load the manifest for a period (default or a reference). Returns true if found. */
export function loadManifest(period = 'default') {
    if (manifests.get(period)) {
        if (period === 'default') manifest = manifests.get(period);
        return Promise.resolve(true);
    }
    // Callers that ask while it is on its way share the one request.
    if (!manifestLoads.has(period)) {
        manifestLoads.set(period, fetchManifest(period).finally(() => manifestLoads.delete(period)));
    }
    return manifestLoads.get(period);
}
const manifestLoads = new Map();
async function fetchManifest(period) {
    try {
        const resp = await fetch(`${tileBaseFor(period)}/manifest.json`, { cache: 'no-cache' });
        if (!resp.ok) {
            manifests.set(period, null);
            return false;
        }
        const m = await resp.json();
        manifests.set(period, m);
        // Alias the literal '1991-2020' name to the same manifest as
        // 'default' (and vice versa) so callers can ask for the current
        // climatology by its proper name.
        if (period === 'default') {
            manifest = m;
            manifests.set('1991-2020', m);
        } else if (period === '1991-2020') {
            if (!manifests.get('default')) manifests.set('default', m);
            if (!manifest) manifest = m;
        }
        return true;
    } catch (_err) {
        manifests.set(period, null);
        return false;
    }
}

export function isReady(period = 'default') { return !!manifests.get(period); }

// (year, month) pairs present in the per-year tree, as Sets of y*100+m,
// built lazily from each var's `year_months`. Requests for months ERA5
// hasn't published yet (or years outside the archive) are never fired —
// they used to 404 on every re-render and leave the globe on an endless
// "Loading" spinner (e.g. Single year → 2026 with the month set to Oct).
const _perYearMonths = new Map();   // var name | '*' → Set
function perYearMonthSet(name) {
    const m = manifests.get('per_year');
    if (!m) return null;
    const key = name || '*';
    if (_perYearMonths.has(key)) return _perYearMonths.get(key);
    let ym = null;
    if (name) ym = resolveField(name, 'per_year')?.meta.year_months || null;
    if (!ym) {
        // Derived fields (wspd, mse, …) have no per-year entry of their own;
        // every per-year var comes out of the same pipeline run, so the
        // first var's list stands for the tree.
        for (const vars_ of Object.values(m.groups)) {
            for (const meta of Object.values(vars_)) {
                if (Array.isArray(meta.year_months) && meta.year_months.length) { ym = meta.year_months; break; }
            }
            if (ym) break;
        }
    }
    const set = ym ? new Set(ym.map(([y, mo]) => y * 100 + mo)) : null;
    _perYearMonths.set(key, set);
    return set;
}

/** Is (year, month) in the per-year archive (for `name`, if given)?
 *  Optimistic (true) until the per-year manifest has loaded. */
export function perYearHasMonth(year, month, name = null) {
    const set = perYearMonthSet(name);
    return !set || set.has(year * 100 + month);
}

/** Latest { year, month } in the per-year archive, or null. */
export function latestPerYearMonth() {
    const set = perYearMonthSet(null);
    if (!set || !set.size) return null;
    const k = Math.max(...set);
    return { year: Math.floor(k / 100), month: k % 100 };
}

/** Read-only view of a loaded manifest (or null). For UI code that wants to
 *  enumerate available years / levels / vars without round-tripping fetch. */
export function getManifest(period = 'default') { return manifests.get(period) || null; }

/** Return { group, meta } for a short name in a given period's manifest. */
function resolveField(name, period = 'default') {
    const m = manifests.get(period);
    if (!m) return null;
    for (const [group, vars_] of Object.entries(m.groups)) {
        if (vars_[name]) return { group, meta: vars_[name] };
    }
    return null;
}

/** Short names the manifest currently lists. */
export function availableFields() {
    if (!manifest) return [];
    const out = [];
    for (const vars_ of Object.values(manifest.groups)) {
        for (const name of Object.keys(vars_)) out.push(name);
    }
    return out;
}

/** Levels present for a pressure-level variable (or null). */
export function availableLevels(name) {
    const r = resolveField(name);
    return r && r.meta.levels ? r.meta.levels.slice() : null;
}

// Window means (seasonal / annual) of cached tiles. Tiles never change once
// cached, so a mean is computed once: the panels recompute on every tile
// arrival, and re-averaging 12 months of each of an annual budget's 72
// stacks per arrival froze the page. Bounded LRU (~260 KB each).
const windowMeans = new Map();
const MAX_WINDOW_MEANS = 160;
export function rememberWindowMean(key, values) {
    windowMeans.delete(key);
    windowMeans.set(key, values);
    while (windowMeans.size > MAX_WINDOW_MEANS) windowMeans.delete(windowMeans.keys().next().value);
}
export function windowMean(key) { return windowMeans.get(key) || null; }

/** The months a view averages: [month]; with `seasonal` true the three
 *  centred on it (wrapping at Dec); with `seasonal === 'annual'` all twelve,
 *  or an explicit month list (the published months of a year's annual mean,
 *  so its climatology reference averages the same months). The same option
 *  name flows through getField, sourceMonth and the diagnostics, so the
 *  annual mean rides the seasonal-mean plumbing. */
export function windowMonths(month, seasonal = false) {
    if (Array.isArray(seasonal)) return seasonal;
    if (seasonal === 'annual') return [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    if (seasonal) return [((month + 10) % 12) + 1, month, (month % 12) + 1];
    return [month];
}

/** windowMonths, each with its calendar-year offset from the displayed
 *  month: [{ month, offset }]. A year's 3-month season crosses the calendar
 *  year — DJF of Y is Dec Y−1 + Jan + Feb Y, NDJ centred on Dec Y is Nov +
 *  Dec Y + Jan Y+1 — while an annual mean stays Jan–Dec of Y. Every per-year
 *  reader (cachedMonth, data.js getField, diag_source.js sourceWindow, the
 *  transport panel, the globe's prefetch) shifts its year(s) by the offset;
 *  a composite shifts each of its years. */
export function windowSlots(month, seasonal = false) {
    const season = !!seasonal && seasonal !== 'annual' && !Array.isArray(seasonal);
    return windowMonths(month, seasonal).map((m) => ({
        month: m,
        offset: !season ? 0 : m - month > 6 ? -1 : month - m > 6 ? 1 : 0,
    }));
}

/** The calendar years `year`'s window spans, for labels: "1998", or
 *  "1997–98" for a season across the year boundary (DJF 1998 is Dec 1997 –
 *  Feb 1998; NDJ 1999 → "1999–2000"). */
export function windowYearsLabel(year, month, seasonal = false) {
    const offs = windowSlots(month, seasonal).map((s) => s.offset);
    const a = year + Math.min(...offs), b = year + Math.max(...offs);
    if (a === b) return String(year);
    return `${a}–${Math.floor(a / 100) === Math.floor(b / 100) ? String(b).slice(2) : b}`;
}

/** Cached-only lookup — no fetch side-effect. Returns Float32Array | null.
 *  `seasonal: true` returns the NaN-safe pointwise mean of the three tiles
 *  centered on `month` (wrapping at Dec); `seasonal: 'annual'` the mean of
 *  all twelve. A single year's window takes each month from its own calendar
 *  year (windowSlots: DJF 1998 reads Dec 1997) and leaves out months outside
 *  the per-year archive, which never load (Dec 1960 for DJF 1961, months not
 *  yet published). If any of the rest is missing, returns null — caller
 *  should treat that as "not ready yet" and retry on the next tile-loaded
 *  event. */
export function cachedMonth(name, month, level = null, kind = 'mean', period = 'default', year = null, seasonal = false) {
    if (seasonal) {
        const slots = windowSlots(month, seasonal)
            .map(({ month: m, offset }) => ({ m, y: year == null ? null : year + offset }))
            .filter(({ m, y }) => y == null || perYearHasMonth(y, m, name));
        if (!slots.length) return null;
        const key = `${resolvePeriod(period)}|${name}|${level}|${kind}|`
            + slots.map(({ m, y }) => `${y ?? '_'}-${m}`).join(',');
        const hit = windowMeans.get(key);
        if (hit) return hit;
        const tiles = [];
        for (const { m, y } of slots) {
            const t = cachedMonth(name, m, level, kind, period, y, false);
            if (!t) return null;
            tiles.push(t);
        }
        const N = tiles[0].length;
        const out = new Float32Array(N);
        for (let i = 0; i < N; i++) {
            let s = 0, n = 0;
            for (const t of tiles) {
                const v = t[i];
                if (Number.isFinite(v)) { s += v; n += 1; }
            }
            out[i] = n > 0 ? s / n : NaN;
        }
        rememberWindowMean(key, out);
        return out;
    }
    const eff = resolvePeriod(period);
    const r = resolveField(name, eff);
    if (!r) return null;
    const useLevel = r.meta.levels ? level : null;
    const hit = cache.get(keyOf(name, month, useLevel, kind, eff, year));
    if (!hit || hit === 'pending') return null;
    hit.used = performance.now();
    return hit.values;
}

/**
 * Return the field synchronously if cached; otherwise kick off a fetch,
 * return null, and notify subscribers when the tile arrives.
 */
export function requestField(name, { month, level, kind = 'mean', period = 'default', year = null } = {}) {
    const eff = resolvePeriod(period);
    const r = resolveField(name, eff);
    if (!r) return null;
    if (eff === 'per_year' && year != null && !perYearHasMonth(year, month, name)) return null;
    const useLevel = r.meta.levels ? level : null;
    if (useLevel != null && !r.meta.levels.includes(useLevel)) return null;   // no such tile (transients at 10 hPa)
    const key = keyOf(name, month, useLevel, kind, eff, year);
    const hit = cache.get(key);
    if (hit && hit !== 'pending') {
        // Aggregate-across-cached-months only makes sense for climatology
        // tiles; per-year tiles are single snapshots, so use the per-tile
        // range directly.
        // Pool vmin/vmax across all 12 months of the same (name, level,
        // kind, period, year) slice. Works for climatology (year=null)
        // AND single-year (year=YYYY) so the colorbar doesn't shift as
        // the user scrubs months within a fixed year.
        const { vmin, vmax } = sliceRange(name, useLevel, kind, eff, year);
        hit.used = performance.now();
        return {
            values: hit.values,
            vmin,
            vmax,
            shape: r.meta.shape,
            units: r.meta.units,
            long_name: r.meta.long_name,
            lat_descending: r.meta.lat_descending,
            isReal: true,
            kind,
            period: eff,
            year,
        };
    }
    askTile(VIEW, key, name, r.group, r.meta, month, useLevel, kind, eff, year);
    return null;
}

// ── request queue ────────────────────────────────────────────────────
// Tiles wait their turn here rather than in the browser. A panel's level
// stacks over the year are 700–800 tiles, ~100 MB: asked for at once they
// share the connection evenly, so the month on screen arrives with the last
// of them, and so does the globe's own map. (Past ~1,000 requests Chrome
// starts refusing them.) What is being drawn goes first; then what an open
// panel waits for; then the rest of the year, fetched so that stepping
// through the months is smooth. Within a rank the latest asked for go first,
// in the order they were asked: a panel asks again on every redraw, so its
// tiles stay ahead of those of a view the user has left.
const VIEW = 0, NEEDED = 1, IDLE = 2;
// Requests under way at which a rank waits. HTTP/2 allows about 100 at once;
// the ranks that can wait leave room for one that can't.
const MAX_ACTIVE = [96, 32, 16];
const queue = new Map();        // cache key → { rank, turn, tile }
let active = 0;
let turn = 0, turnOpen = false;

/** Queue a tile, or move it up if it is still waiting. Not for cached ones. */
function askTile(rank, key, ...tile) {
    // One turn per burst of calls; the burst is sorted before any is sent.
    if (!turnOpen) {
        turnOpen = true;
        turn += 1;
        queueMicrotask(() => { turnOpen = false; sendTiles(); });
    }
    const job = queue.get(key);
    if (job) {
        if (rank > job.rank) return;
        if (job.rank === IDLE && rank < IDLE) countTile();
        job.rank = rank;
        job.turn = turn;
    } else if (!cache.has(key)) {
        cache.set(key, 'pending');
        queue.set(key, { rank, turn, tile });
        if (rank < IDLE) countTile();
    }
}

function sendTiles() {
    while (queue.size) {
        let key = null, job = null;
        for (const [k, j] of queue) {
            if (!job || j.rank < job.rank || (j.rank === job.rank && j.turn > job.turn)) { key = k; job = j; }
        }
        if (active >= MAX_ACTIVE[job.rank]) return;
        queue.delete(key);
        active += 1;
        fetchTile(job.rank, key, ...job.tile).finally(() => { active -= 1; sendTiles(); });
    }
}

/** Forget the queued tiles nothing on screen needs. The globe calls this
 *  when its panels or time slice change; the panels ask again for theirs. */
export function dropIdleTiles() {
    for (const [key, job] of queue) {
        if (job.rank === IDLE) { queue.delete(key); cache.delete(key); }
    }
}

// Progress: a tile counts once something on screen needs it. The batch total
// starts over if we were idle, otherwise it grows.
function countTile() {
    if (tilesPending === 0) tilesInBatch = 0;
    tilesPending += 1;
    tilesInBatch += 1;
    notifyProgress();
}

// Per-tile dequantization ranges (meta.tiles) used to ride along in the
// root manifest, which made the per-year manifest 10-20 MB. A slim
// manifest (compress_tiles.py --slim-manifest) leaves them out; they're
// then fetched once per variable from <group>/<var>/meta.json, which the
// pipeline already publishes next to the tiles. Fat manifests still work.
const tileMetaLoads = new Map();   // `${period}|${group}|${name}` → Promise
function ensureTileMeta(group, name, meta, period) {
    if (meta.tiles) return Promise.resolve(meta.tiles);
    const key = `${period}|${group}|${name}`;
    if (!tileMetaLoads.has(key)) {
        tileMetaLoads.set(key, (async () => {
            try {
                const resp = await fetch(`${tileBaseFor(period)}/${group}/${name}/meta.json`, { cache: 'no-cache' });
                if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                const full = await resp.json();
                meta.tiles = full.tiles || {};
            } catch (err) {
                console.warn(`[era5] per-tile metadata failed for ${group}/${name}:`, err);
                tileMetaLoads.delete(key);   // let a later request retry
            }
            return meta.tiles || null;
        })());
    }
    return tileMetaLoads.get(key);
}

async function fetchTile(rank, key, name, group, meta, month, level, kind, period, year) {
    const url = tilePathFor(meta, group, name, level, month, kind, period, year);
    try {
        // Start the per-tile metadata load alongside the tile itself (a no-op
        // with a fat manifest; packed tiles carry their own range).
        if (meta.encoding === 'f16-gz' && !meta.packed) ensureTileMeta(group, name, meta, period);
        const resp = await fetch(url, { priority: rank === VIEW ? 'high' : 'low' });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        let values;
        if (meta.encoding === 'f16-gz') {
            const buf = await new Response(resp.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
            values = await decodeTile(buf, meta.shape[0] * meta.shape[1], async () => {
                const tk = tileMetaKey(meta, level, month, kind, period, year);
                const t = (await ensureTileMeta(group, name, meta, period))?.[tk];
                if (!t) throw new Error(`no per-tile metadata for ${tk}`);
                return t;
            });
        } else {
            const buf = await resp.arrayBuffer();
            values = new Float32Array(buf);
        }
        // Apply the same unit conversions to std tiles — std of a linear
        // transform is the same transform of the std (modulo abs sign), so
        // multiplying by 1000 (q) or dividing by DAY (radiative fluxes) is
        // valid for both mean and std variants.
        applyUnitConversions(name, values);
        cache.set(key, { values, used: performance.now() });
        noteRange(key, name, level, kind, period, year);
        evictStaleTiles();
        for (const fn of subscribers) fn({ name, month, level, period, year });
    } catch (err) {
        console.warn(`[era5] tile failed ${url}:`, err);
        cache.delete(key);
    }
    // Progress: decrement and notify regardless of success/failure so a
    // 404'd tile doesn't leave the counter stuck below zero.
    if (rank === IDLE) return;
    tilesPending = Math.max(0, tilesPending - 1);
    notifyProgress();
}

// Per-field percentile clamp registry, populated lazily on first request from
// FIELDS metadata (avoids a circular import). Set by registerClamps() below.
const CLAMPS = new Map();
export function registerClamps(fields) {
    for (const [name, meta] of Object.entries(fields)) {
        if (meta.clamp) CLAMPS.set(name, meta.clamp);
    }
}

export function onFieldLoaded(fn) { subscribers.add(fn); return () => subscribers.delete(fn); }

/** One tile's colour-bar range. For most fields the true min/max, but a few
 *  (vorticity, divergence, vertical velocity, precipitation) are dominated by
 *  isolated topographic / convective spikes that squash the colorbar — for
 *  those a percentile clamp set in the FIELDS metadata as `clamp: { lo, hi }`
 *  (fractions in [0,1]). */
function tileRange(name, values) {
    const clamp = CLAMPS.get(name);
    if (clamp) return percentileBounds(values, clamp.lo, clamp.hi);
    let vmin = Infinity, vmax = -Infinity;
    for (let i = 0; i < values.length; i++) {
        const v = values[i];
        if (v < vmin) vmin = v;
        if (v > vmax) vmax = v;
    }
    return [vmin, vmax];
}

/** Range over every month loaded so far of one (name, level, kind, period,
 *  year) slice, so the colour bar stays put while the user scrubs months.
 *  A climatology slice (year null) never mixes with single years. Worked out
 *  once the slice is shown: a percentile range takes ~4 ms, and the panels
 *  read hundreds of tiles that never get a colour bar. */
const sliceRanges = new Map();
const unranged = new Map();     // slice not shown yet → its tiles' cache keys
const sliceKey = (name, level, kind, period, year) => `${period}|${name}|${level ?? 'sl'}|${year ?? '_'}|${kind}`;
function poolRange(range, name, values) {
    const [vmin, vmax] = tileRange(name, values);
    range.vmin = Math.min(range.vmin, vmin);
    range.vmax = Math.max(range.vmax, vmax);
}
function noteRange(tileKey, name, level, kind, period, year) {
    const key = sliceKey(name, level, kind, period, year), range = sliceRanges.get(key);
    if (range) poolRange(range, name, cache.get(tileKey).values);
    else if (unranged.has(key)) unranged.get(key).push(tileKey);
    else unranged.set(key, [tileKey]);
}
function sliceRange(name, level, kind, period, year) {
    const key = sliceKey(name, level, kind, period, year);
    let range = sliceRanges.get(key);
    if (!range) {
        sliceRanges.set(key, range = { vmin: Infinity, vmax: -Infinity });
        for (const k of unranged.get(key) || []) {
            const t = cache.get(k);
            if (t && t !== 'pending') poolRange(range, name, t.values);
        }
        unranged.delete(key);
    }
    return range;
}

/** Past MAX_TILES (~650 MB), drop tiles nothing has read for a few minutes.
 *  Recently read ones always stay, however many: a long composite needs all
 *  of its tiles at once, and dropping any would fetch it again forever. */
const MAX_TILES = 2500, STALE_MS = 180000;
function evictStaleTiles() {
    if (cache.size <= MAX_TILES) return;
    const before = performance.now() - STALE_MS;
    for (const [key, t] of cache) {
        if (t !== 'pending' && t.used < before) cache.delete(key);
        if (cache.size <= MAX_TILES * 0.8) break;
    }
}

/** Ask for many months ahead of drawing them (all twelve for the "play"
 *  seasonal cycle). `idle`: nothing on screen waits for these, so they load
 *  after everything else. */
export function prefetchField(name, { level = null, months = [1,2,3,4,5,6,7,8,9,10,11,12], kind = 'mean', period = 'default', year = null, idle = false } = {}) {
    const eff = resolvePeriod(period);
    const r = resolveField(name, eff);
    if (!r) return;
    if (kind === 'std' && r.meta.has_std === false) return;
    // Derived-σ vars (wspd / mse / dls) declare has_mean: false in their
    // manifest entry — the mean is computed client-side from components,
    // so chasing a non-existent mean tile would 404-loop. Guard here.
    if (kind === 'mean' && r.meta.has_mean === false) return;
    const useLevel = r.meta.levels ? level : null;
    if (useLevel != null && !r.meta.levels.includes(useLevel)) return;
    for (const m of months) {
        if (eff === 'per_year' && year != null && !perYearHasMonth(year, m, name)) continue;
        const key = keyOf(name, m, useLevel, kind, eff, year);
        if (cache.has(key) && !queue.has(key)) continue;   // loaded, or on its way
        askTile(idle ? IDLE : NEEDED, key, name, r.group, r.meta, m, useLevel, kind, eff, year);
    }
}

// ── per-variable unit normalisations ─────────────────────────────────────
// Applied once at tile load, before caching, so all downstream code sees
// values in the units advertised in data.js FIELDS metadata.
const G   = 9.80665;
const DAY = 86400;
const RADIATIVE_FLUX_VARS = new Set(['sshf', 'slhf', 'ssr', 'str', 'tisr', 'ttr', 'tsr', 'tsrc', 'ttrc']);
// Vertically integrated energy fluxes (W m⁻¹) and column mass fluxes
// (kg m⁻¹ s⁻¹). Instantaneous in ERA5 — no 86400 — just rescaled to
// readable display units. js/transport.js undoes these.
const COLUMN_ENERGY_FLUX_VARS = new Set(['vitoen', 'vitoee', 'vithen', 'vign', 'viken']);
const COLUMN_MASS_FLUX_VARS   = new Set(['viman', 'vimae']);

function applyUnitConversions(name, values) {
    const n = values.length;
    if (name === 'z' || name === 'oro') {
        // ERA5 geopotential (m² s⁻²) → geopotential height (m).
        // 'oro' is the surface geopotential (model orography invariant).
        for (let i = 0; i < n; i++) values[i] /= G;
    } else if (name === 'msl' || name === 'sp') {
        // Pa → hPa
        for (let i = 0; i < n; i++) values[i] /= 100;
    } else if (name === 'tp') {
        // Monthly means provide m per day — convert to mm/day.
        for (let i = 0; i < n; i++) values[i] *= 1000;
    } else if (RADIATIVE_FLUX_VARS.has(name)) {
        // Monthly means provide J m⁻² per day — convert to W m⁻².
        for (let i = 0; i < n; i++) values[i] /= DAY;
    } else if (COLUMN_ENERGY_FLUX_VARS.has(name)) {
        // W m⁻¹ → 10⁹ W m⁻¹ (GW per metre of latitude circle).
        for (let i = 0; i < n; i++) values[i] /= 1e9;
    } else if (COLUMN_MASS_FLUX_VARS.has(name)) {
        // kg m⁻¹ s⁻¹ → 10³ kg m⁻¹ s⁻¹.
        for (let i = 0; i < n; i++) values[i] /= 1e3;
    } else if (name === 'viwvd') {
        // Vapour-flux divergence kg m⁻² s⁻¹ → mm day⁻¹ (1 kg m⁻² = 1 mm water).
        for (let i = 0; i < n; i++) values[i] *= DAY;
    } else if (name === 'ews') {
        // Eastward turbulent surface stress: monthly mean in N m⁻² s
        // (accumulated over a day). Divide by DAY to get instantaneous N m⁻².
        for (let i = 0; i < n; i++) values[i] /= DAY;
    } else if (name === 'q' || name === 'vpqp' || name === 'wpqp') {
        // kg/kg → g/kg (typical surface tropics ≈ 18 g/kg, stratosphere ≈ 0)
        for (let i = 0; i < n; i++) values[i] *= 1000;
    } else if (name === 'd' || name === 'vo') {
        // s⁻¹ → 10⁻⁵ s⁻¹ (gen-circ teaching unit; mid-trop ζ scales ~10⁻⁵)
        for (let i = 0; i < n; i++) values[i] *= 1e5;
    } else if (name === 'chi' || name === 'psi') {
        // m² s⁻¹ → 10⁶ m² s⁻¹ ("Mm²/s") for readability. 200 hPa ψ peaks
        // at ±100 Mm²/s; χ peaks ~±10 Mm²/s.
        for (let i = 0; i < n; i++) values[i] /= 1e6;
    } else if (name === 'pv') {
        // K m² kg⁻¹ s⁻¹ → PVU (1 PVU = 10⁻⁶ K m² kg⁻¹ s⁻¹). Tropopause sits
        // around 2 PVU; stratospheric values reach 10+ PVU.
        for (let i = 0; i < n; i++) values[i] *= 1e6;
    }
}
