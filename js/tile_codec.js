// GC-ATLAS — decoding a tile's bytes (after gunzip) into values.
//
// Three payloads share the .bin.gz extension, told apart by their size and
// first bytes, so a tree can hold any mixture:
//
//   float32   4 bytes a cell: the values themselves.
//   uint16    2 bytes a cell: steps over the tile's [vmin, vmax], which come
//             from the variable's metadata (compress_tiles.py).
//   packed    a 24-byte header ("GCT1", nlat, nlon, vmin, vmax) and the same
//             uint16 steps rearranged to compress better (pack_tiles.py):
//             each cell as its difference from the plane through its west,
//             north and north-west neighbours, modulo 2¹⁶, folded so small
//             differences of either sign are small numbers, high bytes
//             first, then low bytes. Lossless, about a third smaller.

const HEADER = 24;
const MAGIC = 0x31544347;                    // "GCT1", little-endian

/** 'float32' | 'uint16' | 'packed' */
export function payloadKind(buf, nCells) {
    if (buf.byteLength === HEADER + 2 * nCells && new DataView(buf).getUint32(0, true) === MAGIC) return 'packed';
    return buf.byteLength === 4 * nCells ? 'float32' : 'uint16';
}

function dequantise(u16, vmin, vmax) {
    const step = (vmax - vmin) / 65534;
    const out = new Float32Array(u16.length);
    for (let i = 0; i < u16.length; i++) out[i] = u16[i] === 0xFFFF ? NaN : vmin + u16[i] * step;
    return out;
}

/** The uint16 steps and range of a packed tile. */
export function unpackSteps(buf) {
    const h = new DataView(buf);
    const nlat = h.getUint16(4, true), nlon = h.getUint16(6, true), n = nlat * nlon;
    const hi = new Uint8Array(buf, HEADER, n), lo = new Uint8Array(buf, HEADER + n, n);
    const u16 = new Uint16Array(n);          // storing wraps modulo 2¹⁶
    for (let j = 0, i = 0; j < nlat; j++) {
        let row = 0;                         // running sum along the row
        for (let k = 0; k < nlon; k++, i++) {
            const z = hi[i] << 8 | lo[i];
            row += (z >> 1) ^ -(z & 1);
            u16[i] = row + (j ? u16[i - nlon] : 0);
        }
    }
    return { u16, vmin: h.getFloat64(8, true), vmax: h.getFloat64(16, true) };
}

/** Values of a gunzipped tile. `range()` supplies { vmin, vmax } for the
 *  uint16 payload; it is not called for the others. */
export async function decodeTile(buf, nCells, range) {
    const kind = payloadKind(buf, nCells);
    if (kind === 'float32') return new Float32Array(buf);
    if (kind === 'packed') {
        const { u16, vmin, vmax } = unpackSteps(buf);
        return dequantise(u16, vmin, vmax);
    }
    const { vmin, vmax } = await range();
    return dequantise(new Uint16Array(buf), vmin, vmax);
}
