# /// script
# dependencies = ["pillow", "fonttools", "brotli"]
# ///
"""Draw Dither's link-preview picture: the picture a chat or social app shows when
someone pastes a link to the app.

Writes ``src/dither/assets/static/share.png`` (1200 by 630, the size link previews
expect): the dithered sphere from the icon beside the name "Dither", both made of
the app's own Atkinson dots, so the picture looks like something drawn in the app.

Run from the repo root: ``uv run --no-project system/apps/dither/scripts/make_share_image.py`` (its
dependencies are the script's own, above); it imports ``make_icons`` beside it, which a run by its path finds.
"""

import io
from pathlib import Path

from fontTools.ttLib import TTFont
from make_icons import atkinson, sphere_scene
from PIL import Image, ImageDraw, ImageFont

APP = Path(__file__).resolve().parent.parent
ASSETS = APP / "src" / "dither" / "assets"
WIDTH, HEIGHT, DOT = 1200, 630, 6  # each dither dot is DOT by DOT pixels


def geist(size: int, weight: int) -> ImageFont.FreeTypeFont:
    """The app's own typeface (shipped as woff2, which Pillow can't read directly)."""
    font = TTFont(ASSETS / "fonts" / "geist.woff2")
    font.flavor = None
    data = io.BytesIO()
    font.save(data)
    data.seek(0)
    face = ImageFont.truetype(data, size)
    try:
        face.set_variation_by_axes([weight])
    except OSError:
        pass  # a static (non-variable) build has only its one weight
    return face


def main() -> None:
    cols, rows = WIDTH // DOT, HEIGHT // DOT
    ink = [0.0] * (cols * rows)

    # The sphere beside the name and a short line under it, centred as a group.
    n = 84
    title = geist(31, 640)
    measure = ImageDraw.Draw(Image.new("L", (1, 1)))
    title_w = measure.textbbox((0, 0), "Dither", font=title, anchor="ls")[2]
    # The sphere fills only the middle of its square (0.19 to 0.81 across), so
    # centre what shows: from the sphere's left edge to the end of the name.
    gap = 4
    left = round((cols - n - gap - title_w - 0.19 * n) / 2)
    top = (rows - n) // 2 + 3
    sphere = sphere_scene(n)
    for y in range(n):
        for x in range(n):
            ink[(top + y) * cols + left + x] = sphere[y * n + x]

    # The name in solid letters with a few specks toward its end, the way a dense
    # stroke in the app looks.
    text_x, baseline = left + n + gap, rows // 2 + 4
    mask = Image.new("L", (cols, rows), 0)
    draw = ImageDraw.Draw(mask)
    draw.text((text_x, baseline), "Dither", font=title, fill=255, anchor="ls")
    for y in range(rows):
        for x in range(cols):
            fade = 1.0 - 0.1 * max(0.0, (x - text_x) / title_w)
            ink[y * cols + x] = max(
                ink[y * cols + x], mask.getpixel((x, y)) / 255 * fade
            )

    bits = atkinson(ink, cols, rows)
    out = Image.new("L", (WIDTH, HEIGHT), 255)
    draw = ImageDraw.Draw(out)
    for y in range(rows):
        for x in range(cols):
            if bits[y * cols + x]:
                draw.rectangle(
                    (x * DOT, y * DOT, x * DOT + DOT - 1, y * DOT + DOT - 1), fill=0
                )
    # The line under the name is ordinary type: at this size, dots would not read.
    draw.text(
        ((text_x + 1) * DOT, (baseline + 14) * DOT),
        "Draw in dots",
        font=geist(46, 450),
        fill=40,
        anchor="ls",
    )
    path = ASSETS / "static" / "share.png"
    out.save(path, optimize=True)
    print("wrote", path)


if __name__ == "__main__":
    main()
