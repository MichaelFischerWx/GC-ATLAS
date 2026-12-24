"""Pack the ERA5 surface height for the viewer's relief shading.

Reads the 0.5° surface geopotential the pipeline already downloads
(era5_single_levels_oro.nc) and writes assets/relief/relief_0p5.bin.gz, one
static file (~165 KB) shared by every tile tree:

    int16 little-endian, 361 × 720, row 0 = 90°N, column 0 = 180°W,
    whole metres, each row stored as differences from the cell to its west
    (js/relief.js undoes that with a running sum).

Usage:
    python pipeline/build_relief.py                 # from data/raw
    python pipeline/build_relief.py --raw path.nc --out file.bin.gz
"""
from __future__ import annotations

import argparse
import gzip
from pathlib import Path

import numpy as np
import xarray as xr

ROOT = Path(__file__).resolve().parent.parent
G = 9.80665


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--raw", type=Path, default=ROOT / "data/raw/era5_single_levels_oro.nc")
    ap.add_argument("--out", type=Path, default=ROOT / "assets/relief/relief_0p5.bin.gz")
    args = ap.parse_args()

    with xr.open_dataset(args.raw) as ds:
        z = ds["z"]
        if z.ndim == 3:                       # the same field every month
            z = z.isel({z.dims[0]: 0})
        z = z.sortby("latitude", ascending=False)
        z = z.assign_coords(longitude=((z.longitude + 180) % 360) - 180).sortby("longitude")
        h = z.values.astype("f8") / G
    if h.shape != (361, 720):
        raise SystemExit(f"expected a 0.5 degree global grid, got {h.shape}")

    metres = np.rint(h).astype("<i2")
    delta = metres.copy()
    delta[:, 1:] = metres[:, 1:] - metres[:, :-1]
    if not np.array_equal(np.cumsum(delta, axis=1, dtype="<i2"), metres):
        raise SystemExit("row differences do not undo exactly")
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_bytes(gzip.compress(delta.tobytes(), 9, mtime=0))
    print(f"{args.out}: {args.out.stat().st_size / 1024:.0f} KB, "
          f"{metres.min()} to {metres.max()} m")


if __name__ == "__main__":
    main()
