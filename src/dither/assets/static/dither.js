"use strict";
// Dither's drawing core: Atkinson dithering and painting dots onto a canvas.
// Shared by the canvas, the splash, the slider art and the gallery thumbnails.

// ---- Atkinson dithering -------------------------------------------------
// Plain Atkinson dithering, worked row by row in one direction, lets the carried
// error settle into a rhythm on flat areas, and the dots line up into diagonal
// streaks ("worms"). Two standard remedies break that rhythm while keeping
// Atkinson's look:
//   - serpentine order: even rows run left to right, odd rows right to left;
//   - a small, fixed jitter on the black/white threshold.
// Both depend only on a dot's position in the drawing (ox, oy is where this
// buffer starts), never on where a tile or screen begins, so neighbouring tiles
// agree and a drawing dithers the same way every time.
const DITHER_JITTER = 0.1;

// A stable pseudo-random value in [-0.5, 0.5) for a dot position.
function ditherNoise(x, y) {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296 - 0.5;
}

// ink: 0 = paper, 1 = black. Returns a Uint8Array of 0/1 per dot.
function atkinson(ink, w, h, ox = 0, oy = 0) {
  const buf = new Float32Array(ink);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const ltr = ((oy + y) & 1) === 0;
    const dir = ltr ? 1 : -1;
    for (let n = 0; n < w; n++) {
      const x = ltr ? n : w - 1 - n;
      const i = y * w + x;
      const v = buf[i];
      // Pure paper and pure black stay exact, so empty space never picks up stray dots.
      const t = v <= 0 || v >= 1 ? 0.5 : 0.5 + DITHER_JITTER * ditherNoise(ox + x, oy + y);
      const o = v >= t ? 1 : 0;
      out[i] = o;
      const e = (v - o) / 8;
      const x1 = x + dir, x2 = x + 2 * dir, xb = x - dir;
      if (x1 >= 0 && x1 < w) buf[i + dir] += e;
      if (x2 >= 0 && x2 < w) buf[i + 2 * dir] += e;
      if (y + 1 < h) {
        if (xb >= 0 && xb < w) buf[i + w - dir] += e;
        buf[i + w] += e;
        if (x1 >= 0 && x1 < w) buf[i + w + dir] += e;
      }
      if (y + 2 < h) buf[i + 2 * w] += e;
    }
  }
  return out;
}

// Error diffusion is a chain reaction: change one spot and every dot after it in
// the buffer can move, so re-dithering a tile for one new mark would reshuffle
// the dots all over it and the drawing would shimmer as you draw. This keeps the
// dots already on screen wherever the ink under them is the same as when they
// were drawn, and takes the fresh dots only where the ink changed.
function keepSettledDots(shownBits, shownInk, freshBits, ink) {
  for (let i = 0; i < freshBits.length; i++) {
    if (ink[i] === shownInk[i]) freshBits[i] = shownBits[i];
  }
  return freshBits;
}

// colours: { ink, paper } as [r, g, b]; black on white when left out.
function paintBits(ctx, bits, w, h, opaque, colours) {
  const ink = colours ? colours.ink : [0, 0, 0], paper = colours ? colours.paper : [255, 255, 255];
  const img = ctx.createImageData(w, h);
  const d = img.data;
  for (let i = 0; i < bits.length; i++) {
    const p = i * 4;
    if (bits[i]) { d[p] = ink[0]; d[p + 1] = ink[1]; d[p + 2] = ink[2]; d[p + 3] = 255; }
    else if (opaque) { d[p] = paper[0]; d[p + 1] = paper[1]; d[p + 2] = paper[2]; d[p + 3] = 255; }
  }
  ctx.putImageData(img, 0, 0);
}

// The density a person picks (0 to 1) turned into ink for the ditherer, so that
// the share of black dots equals the chosen density all the way up: 95% is 95%
// black, 99% leaves a few white specks, and only 100% is solid. Atkinson
// dithering is not linear at the ends (no dots below about 0.11 ink, solid above
// about 0.89), and a straight line from ink to density ran out of white specks a
// few percent early, so the dark end jumped to black. INK_FOR_SHARE is measured
// from this file's own dithering by scripts/measure_ink_table.cjs; re-run it if
// the dithering changes.
const INK_FOR_SHARE = [
  0.1123, 0.1180, 0.1278, 0.1382, 0.1493, 0.1608, 0.1723, 0.1839,
  0.1963, 0.2091, 0.2234, 0.2387, 0.2507, 0.2622, 0.2741, 0.2860,
  0.2977, 0.3101, 0.3228, 0.3356, 0.3483, 0.3610, 0.3741, 0.3864,
  0.3985, 0.4108, 0.4232, 0.4360, 0.4498, 0.4628, 0.4753, 0.4876,
  0.5001, 0.5125, 0.5248, 0.5372, 0.5504, 0.5643, 0.5769, 0.5895,
  0.6016, 0.6138, 0.6259, 0.6392, 0.6519, 0.6646, 0.6776, 0.6901,
  0.7023, 0.7145, 0.7263, 0.7377, 0.7495, 0.7611, 0.7767, 0.7909,
  0.8040, 0.8161, 0.8279, 0.8394, 0.8506, 0.8618, 0.8724, 0.8821,
  0.8877,
];
function inkFor(density) {
  if (density <= 0) return 0;
  if (density >= 1) return 1;
  const at = density * (INK_FOR_SHARE.length - 1), k = Math.floor(at);
  return INK_FOR_SHARE[k] + (INK_FOR_SHARE[k + 1] - INK_FOR_SHARE[k]) * (at - k);
}

// ---- Textures ---------------------------------------------------------------
// The same density can be drawn three ways:
//   dots   - one Atkinson dot per pixel (the original look);
//   glyphs - the drawing is split into 8 by 8 cells, the cells are dithered, and
//            each inked cell gets a small mark: a dot, a plus, a cross or a star.
//            Dark areas fill with stars, light areas scatter the smaller marks;
//   grid   - an ordered (Bayer) pattern: an even crosshatch with no randomness.
const TEXTURES = ["dots", "glyphs", "grid"];
const DEFAULT_STYLE = { texture: "dots", ink: "#000000", paper: "#ffffff" };
const CELL = 8;

// The share of black dots Atkinson gives for an ink value: inkFor run backwards.
// The grid texture uses it so a density looks equally dark in every texture.
function shareFor(ink) {
  if (ink <= INK_FOR_SHARE[0]) return 0;
  const last = INK_FOR_SHARE.length - 1;
  if (ink >= INK_FOR_SHARE[last]) return 1;
  let k = 0;
  while (INK_FOR_SHARE[k + 1] < ink) k++;
  const a = INK_FOR_SHARE[k], b = INK_FOR_SHARE[k + 1];
  return (k + (ink - a) / (b - a)) / last;
}

const BAYER8 = (() => {
  const m = [[0, 2], [3, 1]];
  let n = m;
  for (let size = 2; size < 8; size *= 2) {
    const next = [];
    for (let y = 0; y < size * 2; y++) {
      next.push([]);
      for (let x = 0; x < size * 2; x++) next[y].push(4 * n[y % size][x % size] + m[(y / size) | 0][(x / size) | 0]);
    }
    n = next;
  }
  return n.flat();
})();

function gridBits(ink, w, h, ox = 0, oy = 0) {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = (((oy + y) % 8) + 8) % 8 * 8;
    for (let x = 0; x < w; x++) {
      const v = ink[y * w + x];
      if (v <= 0) continue;
      if (v >= 1) { out[y * w + x] = 1; continue; }
      out[y * w + x] = shareFor(v) > (BAYER8[row + ((((ox + x) % 8) + 8) % 8)] + 0.5) / 64 ? 1 : 0;
    }
  }
  return out;
}

// Each glyph is a 7 by 7 picture ("#" is ink) that sits in an 8 by 8 cell, so
// neighbouring marks keep a one-dot gap even where the stars crowd together.
const GLYPHS = [
  [".......", ".......", "...#...", "..###..", "...#...", ".......", "......."], // dot
  [".......", "...#...", "...#...", ".#####.", "...#...", "...#...", "......."], // plus
  [".......", ".#...#.", "..#.#..", "...#...", "..#.#..", ".#...#.", "......."], // cross
  ["...#...", "...#...", "..###..", "#######", "..###..", "...#...", "...#..."], // star
].map((rows) => rows.join("").split("").map((c) => (c === "#" ? 1 : 0)));
const STAR = 3;

// Which mark an inked cell gets. Dark cells are mostly stars; lighter cells pick
// a dot, plus or cross. Fixed per cell position, so a drawing never reshuffles.
function glyphFor(cx, cy, cellInk) {
  const s = shareFor(cellInk);
  if (ditherNoise(cx * 3 + 11, cy * 5 + 7) + 0.5 < s * s) return STAR;
  return Math.min(3, Math.floor((ditherNoise(cx * 7 + 1, cy * 13 + 5) + 0.5) * 4));
}

// The average ink of each cell. (ox, oy) must be whole cells from the drawing's
// origin for tiles to line up; cells cut off at the right or bottom average what
// they hold.
function cellAverages(ink, w, h) {
  const cw = Math.ceil(w / CELL), ch = Math.ceil(h / CELL);
  const sum = new Float32Array(cw * ch), count = new Uint16Array(cw * ch);
  for (let y = 0; y < h; y++) {
    const crow = ((y / CELL) | 0) * cw;
    for (let x = 0; x < w; x++) { const c = crow + ((x / CELL) | 0); sum[c] += ink[y * w + x]; count[c]++; }
  }
  for (let i = 0; i < sum.length; i++) sum[i] /= count[i];
  return { avg: sum, cw, ch };
}

// Draws the marks for a block of cells (on: 0/1 per cell) as dots, w by h.
// (cox, coy) is the block's first cell, counted from the drawing's origin.
function glyphRaster(on, avg, cw, ch, cox, coy, w, h) {
  const out = new Uint8Array(w * h);
  for (let cy = 0; cy < ch; cy++) {
    for (let cx = 0; cx < cw; cx++) {
      const c = cy * cw + cx;
      if (!on[c]) continue;
      const g = GLYPHS[glyphFor(cox + cx, coy + cy, avg[c])];
      for (let gy = 0; gy < 7; gy++) {
        const y = cy * CELL + gy;
        if (y >= h) break;
        for (let gx = 0; gx < 7; gx++) {
          const x = cx * CELL + gx;
          if (x < w && g[gy * 7 + gx]) out[y * w + x] = 1;
        }
      }
    }
  }
  return out;
}

function glyphBits(ink, w, h, ox = 0, oy = 0) {
  const { avg, cw, ch } = cellAverages(ink, w, h);
  const cox = Math.floor(ox / CELL), coy = Math.floor(oy / CELL);
  return glyphRaster(atkinson(avg, cw, ch, cox, coy), avg, cw, ch, cox, coy, w, h);
}

// Any texture, for pictures drawn in one go (previews, thumbnails, slider art).
function textureBits(texture, ink, w, h, ox = 0, oy = 0) {
  if (texture === "glyphs") return glyphBits(ink, w, h, ox, oy);
  if (texture === "grid") return gridBits(ink, w, h, ox, oy);
  return atkinson(ink, w, h, ox, oy);
}

function hexRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
