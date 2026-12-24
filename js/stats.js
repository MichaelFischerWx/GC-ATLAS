// GC-ATLAS — percentile range of a grid, for colour bars.

/** [lo, hi] percentiles (fractions in [0, 1]) of the finite values, by
 *  nearest rank. A typed-array sort: ~6× faster than sorting an Array with
 *  a comparator, which every arriving tile of a clamped field paid. */
export function percentileBounds(values, lo, hi) {
    const sorted = new Float32Array(values.length);
    let n = 0;
    for (let i = 0; i < values.length; i++) {
        const v = values[i];
        if (v - v === 0) sorted[n++] = v;
    }
    if (!n) return [0, 1];
    const s = sorted.subarray(0, n).sort();
    const at = (f) => s[Math.max(0, Math.min(n - 1, Math.floor(f * (n - 1))))];
    return [at(lo), at(hi)];
}
