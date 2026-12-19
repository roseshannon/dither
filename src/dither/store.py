"""Where Dither keeps drawings on disk.

Each drawing is a folder under ``<data dir>/drawings/<id>/``:

- ``drawing.json``: name, created/updated times, the sheet size (``frame``,
  null for an endless canvas) and where the view was left.
- ``tiles/<tx>_<ty>.bin.gz``: the drawing itself, as the density of every dot
  (one byte per dot, 0 = paper, 255 = black) in 256 by 256 tiles. This is the
  raw record: the dots on screen and in exports are dithered from it.
- ``thumbnail.png``: the picture the gallery shows.

A deleted drawing is moved to ``<data dir>/trash/`` rather than erased.
"""

import gzip
import json
import os
import re
import secrets
import shutil
import struct
import threading
import time
from pathlib import Path
from typing import Any

TILE = 256
TILE_BYTES = TILE * TILE
MAX_NAME = 80
MIN_SIDE, MAX_SIDE = 16, 8000
_ID = re.compile(r"^[0-9a-f]{12}$")
_COLOUR = re.compile(r"^#[0-9a-fA-F]{6}$")
TEXTURES = ("dots", "glyphs", "grid")
_TILE_FILE = re.compile(r"^(-?\d+)_(-?\d+)\.bin\.gz$")
_lock = threading.Lock()


class NotFound(Exception):
    pass


class Invalid(Exception):
    pass


def _now() -> float:
    return round(time.time(), 3)


def _write_atomic(path: Path, data: bytes) -> None:
    tmp = path.with_name(path.name + f".tmp{os.getpid()}")
    tmp.write_bytes(data)
    os.replace(tmp, path)


class Store:
    def __init__(self, data_dir: Path) -> None:
        self.root = data_dir / "drawings"
        self.trash = data_dir / "trash"

    # ---- helpers ------------------------------------------------------------
    def _dir(self, drawing_id: str) -> Path:
        if not _ID.match(drawing_id):
            raise NotFound(drawing_id)
        path = self.root / drawing_id
        if not (path / "drawing.json").is_file():
            raise NotFound(drawing_id)
        return path

    def _read_meta(self, path: Path) -> dict[str, Any]:
        return json.loads((path / "drawing.json").read_text())

    def _write_meta(self, path: Path, meta: dict[str, Any]) -> None:
        _write_atomic(path / "drawing.json", json.dumps(meta, indent=2).encode())

    @staticmethod
    def clean_name(name: Any) -> str:
        if not isinstance(name, str) or not name.strip():
            raise Invalid("A drawing needs a name.")
        return name.strip()[:MAX_NAME]

    @staticmethod
    def clean_frame(frame: Any) -> dict[str, int] | None:
        if frame is None:
            return None
        try:
            w, h = int(frame["w"]), int(frame["h"])
        except (KeyError, TypeError, ValueError) as error:
            raise Invalid("A canvas size needs a width and a height.") from error
        if not (MIN_SIDE <= w <= MAX_SIDE and MIN_SIDE <= h <= MAX_SIDE):
            raise Invalid(f"Canvas sides must be between {MIN_SIDE} and {MAX_SIDE} pixels.")
        return {"w": w, "h": h}

    @staticmethod
    def clean_view(view: Any) -> dict[str, float]:
        try:
            return {k: float(view[k]) for k in ("x", "y", "scale")}
        except (KeyError, TypeError, ValueError) as error:
            raise Invalid("A view needs x, y and scale.") from error

    @staticmethod
    def clean_style(style: Any) -> dict[str, str]:
        """How the drawing is dithered: a texture and two colours (#rrggbb)."""
        try:
            texture, ink, paper = style["texture"], style["ink"], style["paper"]
        except (KeyError, TypeError) as error:
            raise Invalid("A style needs a texture, an ink colour and a paper colour.") from error
        if texture not in TEXTURES:
            raise Invalid(f"Texture must be one of: {', '.join(TEXTURES)}.")
        for colour in (ink, paper):
            if not isinstance(colour, str) or not _COLOUR.match(colour):
                raise Invalid("Colours must look like #1a2b3c.")
        return {"texture": texture, "ink": ink.lower(), "paper": paper.lower()}

    def _touch(self, path: Path) -> None:
        meta = self._read_meta(path)
        meta["updated"] = _now()
        self._write_meta(path, meta)

    # ---- drawings -----------------------------------------------------------
    def all(self) -> list[dict[str, Any]]:
        if not self.root.is_dir():
            return []
        drawings = []
        for path in self.root.iterdir():
            if (path / "drawing.json").is_file():
                meta = self._read_meta(path)
                meta["has_thumbnail"] = (path / "thumbnail.png").is_file()
                drawings.append(meta)
        drawings.sort(key=lambda m: m["updated"], reverse=True)
        return drawings

    def create(self, name: Any, frame: Any) -> dict[str, Any]:
        meta = {
            "id": secrets.token_hex(6),
            "name": self.clean_name(name),
            "frame": self.clean_frame(frame),
            "view": None,
            "created": _now(),
            "updated": _now(),
        }
        with _lock:
            path = self.root / meta["id"]
            (path / "tiles").mkdir(parents=True)
            self._write_meta(path, meta)
        return meta

    def get(self, drawing_id: str) -> dict[str, Any]:
        return self._read_meta(self._dir(drawing_id))

    def update(self, drawing_id: str, changes: dict[str, Any]) -> dict[str, Any]:
        with _lock:
            path = self._dir(drawing_id)
            meta = self._read_meta(path)
            if "name" in changes:
                meta["name"] = self.clean_name(changes["name"])
                meta["updated"] = _now()
            if "style" in changes:
                meta["style"] = self.clean_style(changes["style"])
                meta["updated"] = _now()
            if "view" in changes:
                # Where the view was left is not an edit, so it does not move the drawing up the gallery.
                meta["view"] = self.clean_view(changes["view"])
            self._write_meta(path, meta)
        return meta

    def delete(self, drawing_id: str) -> None:
        with _lock:
            path = self._dir(drawing_id)
            self.trash.mkdir(parents=True, exist_ok=True)
            shutil.move(str(path), str(self.trash / f"{drawing_id}-{int(time.time())}"))

    # ---- tiles --------------------------------------------------------------
    def tiles(self, drawing_id: str) -> bytes:
        """Every tile, as one body: repeated (tx int32, ty int32, 65536 bytes), little-endian."""
        path = self._dir(drawing_id) / "tiles"
        parts = []
        for tile_file in sorted(path.iterdir()):
            match = _TILE_FILE.match(tile_file.name)
            if not match:
                continue
            data = gzip.decompress(tile_file.read_bytes())
            if len(data) != TILE_BYTES:
                continue
            parts.append(struct.pack("<ii", int(match[1]), int(match[2])) + data)
        return b"".join(parts)

    def put_tile(self, drawing_id: str, tx: int, ty: int, data: bytes) -> None:
        if len(data) != TILE_BYTES:
            raise Invalid(f"A tile is exactly {TILE_BYTES} bytes.")
        with _lock:
            path = self._dir(drawing_id)
            _write_atomic(path / "tiles" / f"{tx}_{ty}.bin.gz", gzip.compress(data, compresslevel=6))
            self._touch(path)

    def delete_tile(self, drawing_id: str, tx: int, ty: int) -> None:
        with _lock:
            path = self._dir(drawing_id)
            (path / "tiles" / f"{tx}_{ty}.bin.gz").unlink(missing_ok=True)
            self._touch(path)

    # ---- thumbnail ----------------------------------------------------------
    def put_thumbnail(self, drawing_id: str, png: bytes) -> None:
        if not png.startswith(b"\x89PNG") or len(png) > 2_000_000:
            raise Invalid("A thumbnail is a PNG under 2 MB.")
        with _lock:
            _write_atomic(self._dir(drawing_id) / "thumbnail.png", png)

    def thumbnail_path(self, drawing_id: str) -> Path:
        path = self._dir(drawing_id) / "thumbnail.png"
        if not path.is_file():
            raise NotFound(drawing_id)
        return path
