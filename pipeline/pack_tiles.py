"""Copy a tile tree into a smaller, lossless encoding.

Reads a tree that compress_tiles.py wrote and writes the same tiles, about a
third smaller, to a separate directory. The source is never changed.

    python pipeline/pack_tiles.py --src data/tiles --dst data_packed/tiles
    python pipeline/pack_tiles.py --src data/tiles --dst data_packed/tiles --check

A tile's uint16 steps are kept bit for bit. Each cell is stored as its
difference from the plane through its west, north and north-west neighbours
(modulo 2^16), folded so that small differences of either sign are small
numbers, with all the high bytes first and then all the low bytes. gzip then
finds far more to compress. A 24-byte header carries the grid size, vmin and
vmax, so a packed tile needs no entry in meta.json. js/tile_codec.js decodes
it and still reads the old tiles.

The few legacy tiles that hold raw float32 (400 / 600 hPa, part of chi / psi)
are quantised to uint16 like every other tile first; that step rounds to
1 / 131068 of the tile's range.

Every tile is decoded again and compared before it is written. Re-running
skips tiles that are already up to date, so it can be stopped and restarted.
The packed manifest leaves out the per-tile ranges, which makes it small.
"""
from __future__ import annotations

import argparse
import gzip
import json
import os
import struct
import sys
import time
import zlib
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

MAGIC = b"GCT1"
HEADER = struct.Struct("<4sHHdd")
NAN = 0xFFFF


def quantise(a: np.ndarray) -> tuple[np.ndarray, float, float]:
    """uint16 steps over [vmin, vmax], as compress_tiles.encode_f16_gz."""
    ok = np.isfinite(a)
    if not ok.any():
        return np.full(a.shape, NAN, "<u2"), 0.0, 0.0
    vmin, vmax = float(a[ok].min()), float(a[ok].max())
    span = vmax - vmin
    q = np.zeros(a.shape) if span <= 0 else np.clip(np.round((np.where(ok, a, vmin).astype("f8") - vmin) / span * 65534), 0, 65534)
    return np.where(ok, q, NAN).astype("<u2"), vmin, vmax


def pack(steps: np.ndarray, vmin: float, vmax: float) -> bytes:
    d = steps.astype(np.int64)
    d[:, 1:] -= steps[:, :-1].astype(np.int64)
    r = d.copy()
    r[1:] -= d[:-1]
    s = (r & 0xFFFF).astype(np.uint16).astype(np.int16).astype(np.int32)
    z = (((s << 1) ^ (s >> 31)) & 0xFFFF).astype("<u2")
    b = np.frombuffer(z.tobytes(), np.uint8).reshape(-1, 2)
    return HEADER.pack(MAGIC, *steps.shape, vmin, vmax) + b[:, 1].tobytes() + b[:, 0].tobytes()


def unpack(buf: bytes) -> tuple[np.ndarray, float, float]:
    magic, nlat, nlon, vmin, vmax = HEADER.unpack_from(buf)
    n = nlat * nlon
    if magic != MAGIC or len(buf) != HEADER.size + 2 * n:
        raise ValueError("not a packed tile")
    b = np.frombuffer(buf, np.uint8, offset=HEADER.size)
    z = (b[:n].astype(np.int64) << 8) | b[n:]
    s = (z >> 1) ^ -(z & 1)
    return (np.cumsum(np.cumsum(s.reshape(nlat, nlon), 0), 1) & 0xFFFF).astype("<u2"), vmin, vmax


def read_source(path: Path, shape: list[int], ranges: dict) -> tuple[np.ndarray, float, float]:
    raw = gzip.decompress(path.read_bytes())
    n = shape[0] * shape[1]
    if len(raw) == HEADER.size + 2 * n and raw[:4] == MAGIC:
        return unpack(raw)
    if len(raw) == 4 * n:
        return quantise(np.frombuffer(raw, "<f4").reshape(shape))
    if len(raw) != 2 * n:
        raise ValueError(f"{path}: {len(raw)} bytes, expected {2 * n} or {4 * n}")
    t = ranges.get(path.name.removesuffix(".bin.gz"))
    if t is None:
        raise ValueError(f"{path}: no vmin / vmax in meta.json")
    return np.frombuffer(raw, "<u2").reshape(shape), t["vmin"], t["vmax"]


def gz(data: bytes) -> bytes:
    """gzip without a timestamp, so an unchanged tile stays byte-identical."""
    c = zlib.compressobj(9, zlib.DEFLATED, 31)
    return c.compress(data) + c.flush()


def do_var(args: tuple[str, str, bool]) -> dict:
    src, dst, check = Path(args[0]), Path(args[1]), args[2]
    out = {"name": f"{src.parent.name}/{src.name}", "tiles": 0, "skipped": 0, "src": 0, "dst": 0, "errors": []}
    meta = json.loads((src / "meta.json").read_text())
    ranges, shape = meta.get("tiles", {}), meta["shape"]
    dst.mkdir(parents=True, exist_ok=True)
    for f in sorted(src.glob("*.bin.gz")):
        g = dst / f.name
        try:
            fresh = g.exists() and g.stat().st_mtime >= f.stat().st_mtime
            if fresh and not check:
                out["skipped"] += 1
            else:
                steps, vmin, vmax = read_source(f, shape, ranges)
                packed = gzip.decompress(g.read_bytes()) if check else pack(steps, vmin, vmax)
                back, a, b = unpack(packed)
                if not np.array_equal(back, steps) or (a, b) != (vmin, vmax):
                    raise ValueError(f"{f}: does not decode to the source")
                if not check:
                    tmp = g.with_suffix(".tmp")
                    tmp.write_bytes(gz(packed))
                    os.replace(tmp, g)
            out["tiles"] += 1
            out["src"] += f.stat().st_size
            out["dst"] += g.stat().st_size
        except (OSError, ValueError) as e:
            out["errors"].append(str(e))
    if not check and not out["errors"]:
        meta.pop("tiles", None)
        meta["packed"] = True
        (dst / "meta.json").write_text(json.dumps(meta))
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--src", required=True, type=Path)
    ap.add_argument("--dst", required=True, type=Path)
    ap.add_argument("--var", help="only this short name")
    ap.add_argument("--jobs", type=int, default=max(1, (os.cpu_count() or 4) // 2))
    ap.add_argument("--check", action="store_true", help="compare an existing packed tree with its source; writes nothing")
    a = ap.parse_args()
    src, dst = a.src.resolve(), a.dst.resolve()
    if src == dst or src in dst.parents or dst in src.parents:
        ap.error("--dst must be a separate directory")
    todo = [m.parent for m in sorted(src.glob("*/*/meta.json")) if a.var in (None, m.parent.name)]
    if not todo:
        ap.error(f"no variables under {src}")
    t0, tot = time.time(), {"tiles": 0, "skipped": 0, "src": 0, "dst": 0}
    errors: list[str] = []
    with ProcessPoolExecutor(a.jobs) as ex:
        for r in ex.map(do_var, [(str(v), str(dst / v.relative_to(src)), a.check) for v in todo]):
            for k in tot:
                tot[k] += r[k]
            errors += r["errors"]
            print(f"{r['name']:32s} {r['tiles']:6d} tiles  {r['src'] / 1e6:8.1f} -> {r['dst'] / 1e6:8.1f} MB"
                  + (f"  {len(r['errors'])} ERRORS" if r["errors"] else ""), flush=True)
    for e in errors[:20]:
        print("ERROR", e, file=sys.stderr)
    # The manifest last, and only for a complete tree.
    if not a.check and not errors and a.var is None:
        m = json.loads((src / "manifest.json").read_text())
        for vars_ in m["groups"].values():
            for v in vars_.values():
                v.pop("tiles", None)
                v["packed"] = True
        (dst / "manifest.json").write_text(json.dumps(m))
    print(f"{'checked' if a.check else 'packed'} {tot['tiles']} tiles ({tot['skipped']} already up to date), "
          f"{tot['src'] / 1e9:.2f} -> {tot['dst'] / 1e9:.2f} GB in {time.time() - t0:.0f} s, {len(errors)} errors")
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
