"""Draw Dither's icon -- a shaded sphere in Atkinson dither dots -- in every size it needs.

Writes, next to the app:

- ``src/dither/assets/static/icon-180.png``: the iPad Home Screen icon.
- ``src/dither/assets/static/icon-192.png`` and ``icon-512.png``: the install icons.
- ``icon.svg``: the workspace tile, as dots in the app-icon palette.

Run from the repo root: ``python3 system/apps/dither/scripts/make_icons.py``.
Standard library only; the dithering matches the app's (serpentine Atkinson with
the same fixed threshold jitter).
"""

import math
import struct
import zlib
from pathlib import Path

APP = Path(__file__).resolve().parent.parent
STATIC = APP / "src" / "dither" / "assets" / "static"
JITTER = 0.1


def noise(x: int, y: int) -> float:
    """The app's ditherNoise, bit for bit."""

    def imul(a: int, b: int) -> int:
        return ((a & 0xFFFFFFFF) * (b & 0xFFFFFFFF)) & 0xFFFFFFFF

    h = imul(x, 0x27D4EB2D) ^ imul(y, 0x165667B1)
    h = imul(h ^ (h >> 15), 0x85EBCA6B)
    h = imul(h ^ (h >> 13), 0xC2B2AE35)
    h ^= h >> 16
    return h / 4294967296 - 0.5


def atkinson(ink: list[float], w: int, h: int) -> list[int]:
    buf = list(ink)
    out = [0] * (w * h)
    for y in range(h):
        ltr = y % 2 == 0
        d = 1 if ltr else -1
        for n in range(w):
            x = n if ltr else w - 1 - n
            i = y * w + x
            v = buf[i]
            t = 0.5 if v <= 0 or v >= 1 else 0.5 + JITTER * noise(x, y)
            o = 1 if v >= t else 0
            out[i] = o
            e = (v - o) / 8
            for dx, dy in ((d, 0), (2 * d, 0), (-d, 1), (0, 1), (d, 1), (0, 2)):
                xx, yy = x + dx, y + dy
                if 0 <= xx < w and yy < h:
                    buf[yy * w + xx] += e
    return out


def sphere_scene(n: int) -> list[float]:
    """Density (0 paper .. 1 black) for an n by n dot grid: a sphere lit from the top
    left, sitting a little above a soft shadow."""
    ink = [0.0] * (n * n)
    cx, cy, r = n * 0.5, n * 0.45, n * 0.31
    for y in range(n):
        for x in range(n):
            px, py = x + 0.5, y + 0.5
            # Shadow on the ground.
            sd = math.hypot((px - cx) / (r * 1.1), (py - (cy + r * 1.22)) / (r * 0.2))
            shadow = 0.75 * (1 - sd * sd) if sd < 1 else 0.0
            dx, dy = (px - cx) / r, (py - cy) / r
            d2 = dx * dx + dy * dy
            if d2 <= 1:
                nz = math.sqrt(1 - d2)
                light = max(0.0, -0.55 * dx - 0.6 * dy + 0.58 * nz)
                # Even the brightest spot keeps a few dots, so the sphere's edge reads.
                ink[y * n + x] = min(1.0, 0.27 + 0.73 * (1 - light) ** 2)
            else:
                ink[y * n + x] = shadow
    return ink


def png(path: Path, bits: list[int], n: int, scale: int, size: int) -> None:
    """Black dots on white, each dot scale by scale pixels, centred on a size by size square."""
    pad = (size - n * scale) // 2
    rows = []
    for py in range(size):
        row = bytearray([0])  # filter: none
        gy = (py - pad) // scale
        for px in range(size):
            gx = (px - pad) // scale
            black = 0 <= gx < n and 0 <= gy < n and bits[gy * n + gx]
            row.append(0 if black else 255)
        rows.append(bytes(row))
    raw = zlib.compress(b"".join(rows), 9)

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    header = struct.pack(">IIBBBBB", size, size, 8, 0, 0, 0, 0)  # 8-bit greyscale
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", raw) + chunk(b"IEND", b""))


def svg(path: Path) -> None:
    """The workspace tile: the same dithered sphere, dark dots on the light colour of
    the tile's palette pair, inside the 144-unit glyph box (docs/system/app-icons.md)."""
    n, dot = 36, 4  # 36 dots of 4 units fill the 144 box
    bits = atkinson(sphere_scene(n), n, n)
    d = "".join(f"M{36 + x * dot} {36 + y * dot}h{dot}v{dot}h-{dot}z" for y in range(n) for x in range(n) if bits[y * n + x])
    path.write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" width="216" height="216" viewBox="0 0 216 216" fill="none">\n'
        '<rect width="216" height="216" rx="69.12" fill="#E9ECD9"/>\n'
        f'<path d="{d}" fill="#492222"/>\n'
        "</svg>\n"
    )


def main() -> None:
    for size, n in ((180, 45), (192, 48), (512, 64)):
        bits = atkinson(sphere_scene(n), n, n)
        png(STATIC / f"icon-{size}.png", bits, n, size // n, size)
    svg(APP / "icon.svg")
    print("wrote", ", ".join(f"icon-{s}.png" for s in (180, 192, 512)), "and icon.svg")


if __name__ == "__main__":
    main()
