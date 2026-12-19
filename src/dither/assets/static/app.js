"use strict";
// ---- Settings -----------------------------------------------------------------
const settings = Object.assign({ theme: "auto", pressure: true, tapUndo: true },
  JSON.parse(localStorage.getItem("dither.settings") || "{}"));
const darkQuery = matchMedia("(prefers-color-scheme: dark)");
function applyTheme() {
  const dark = settings.theme === "dark" || (settings.theme === "auto" && darkQuery.matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}
darkQuery.addEventListener("change", applyTheme);
applyTheme();
function saveSettings() { localStorage.setItem("dither.settings", JSON.stringify(settings)); }

// ---- Splash -------------------------------------------------------------------
// The whole screen is a dithered field, darker toward the edges, with the word
// "Dither" set dense and nearly solid in the middle. Density rises gradually from
// the field into each letter: a wide, faint glow around the word, then soft
// letter edges that ramp up to the solid core. The dots develop in over about a second, then the
// splash fades to the app.
const SPLASH_DOT = 4;           // screen pixels per dot
const SPLASH_DEVELOP_MS = 1100; // time for the dots to build up
const SPLASH_HOLD_MS = 400;     // pause on the finished screen
const splashStarted = performance.now();
const splashReady = (async () => {
  try { await Promise.race([document.fonts.load('800 100px "Geist"'), new Promise((r) => setTimeout(r, 600))]); } catch (e) {}
  const c = document.getElementById("splashArt");
  const w = Math.ceil(innerWidth / SPLASH_DOT), h = Math.ceil(innerHeight / SPLASH_DOT);
  c.width = w; c.height = h;

  // Letters, and a blurred copy of them for the clearing around the word.
  const m = document.createElement("canvas");
  m.width = w; m.height = h;
  const mx = m.getContext("2d");
  const font = (px) => `800 ${px}px Geist, ui-sans-serif, system-ui, sans-serif`;
  let size = Math.round(h * 0.3);
  mx.font = font(size);
  size = Math.floor(size * Math.min(1, (Math.min(w * 0.7, 190)) / mx.measureText("Dither").width));
  mx.font = font(size);
  mx.textAlign = "center"; mx.textBaseline = "middle";
  const ty = h / 2 + size * 0.04;
  const glowAt = (blur) => {
    mx.clearRect(0, 0, w, h);
    mx.shadowColor = "#000"; mx.shadowBlur = blur;
    mx.fillText("Dither", w / 2, ty);
    return mx.getImageData(0, 0, w, h).data;
  };
  const wide = glowAt(size * 0.7), edge = glowAt(size * 0.2);
  mx.clearRect(0, 0, w, h); mx.shadowBlur = 0;
  mx.fillText("Dither", w / 2, ty);
  const letters = mx.getImageData(0, 0, w, h).data;

  const field = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const dx = (x - w / 2) / (w / 2), dy = (y - h / 2) / (h / 2);
      const bg = 0.2 + 0.32 * Math.min(1, (dx * dx + dy * dy) / 1.6); // light centre, darker edges
      const base = bg + 0.22 * (wide[i * 4 + 3] / 255);
      // A long, even ramp across each letter's edge. Atkinson dots go solid
      // above about 0.75, so the ramp tops out there and only the core is solid.
      const e = edge[i * 4 + 3] / 255;
      const ramp = base + (0.78 - base) * Math.min(1, e * 1.1);
      field[i] = Math.max(base, ramp, (letters[i * 4 + 3] / 255) * 0.97 * Math.min(1, e * 1.6));
    }
  }
  const ctx2 = c.getContext("2d");
  const ink = new Float32Array(w * h);
  return new Promise((resolve) => {
    const frame = () => {
      const t = Math.min(1, (performance.now() - splashStarted) / SPLASH_DEVELOP_MS);
      const k = 1 - Math.pow(1 - t, 3);
      for (let i = 0; i < ink.length; i++) ink[i] = field[i] * k;
      paintBits(ctx2, atkinson(ink, w, h), w, h, false);
      if (t < 1) requestAnimationFrame(frame);
      else setTimeout(resolve, SPLASH_HOLD_MS);
    };
    requestAnimationFrame(frame);
  });
})();
function hideSplash() {
  const el = document.getElementById("splash");
  el.classList.add("done");
  setTimeout(() => el.remove(), 500);
}

// ---- Infinite tiled canvas ---------------------------------------------
const TILE = 256;
let tiles = new Map();
function tileKey(tx, ty) { return tx + "," + ty; }
function getTile(tx, ty, create) {
  const k = tileKey(tx, ty);
  let t = tiles.get(k);
  if (!t && create) {
    const c = document.createElement("canvas");
    c.width = c.height = TILE;
    t = { tx, ty, ink: new Float32Array(TILE * TILE), canvas: c, ctx: c.getContext("2d"), dirty: true };
    tiles.set(k, t);
  }
  return t;
}
// Each tile is dithered with a margin borrowed from its neighbours, so the
// pattern runs on across tile edges instead of restarting there (a visible seam).
const PAD = 24;
function ditherTile(t) {
  const w = TILE + 2 * PAD, h = TILE + PAD;
  const ink = new Float32Array(w * h);
  for (let ny = -1; ny <= 0; ny++) {
    for (let nx = -1; nx <= 1; nx++) {
      const n = nx === 0 && ny === 0 ? t : getTile(t.tx + nx, t.ty + ny, false);
      if (!n) continue;
      const x0 = Math.max(0, nx * TILE + PAD), x1 = Math.min(w, nx * TILE + PAD + TILE);
      const y0 = Math.max(0, ny * TILE + PAD), y1 = Math.min(h, ny * TILE + PAD + TILE);
      for (let y = y0; y < y1; y++) {
        const sy = y - (ny * TILE + PAD), sx0 = x0 - (nx * TILE + PAD);
        ink.set(n.ink.subarray(sy * TILE + sx0, sy * TILE + sx0 + (x1 - x0)), y * w + x0);
      }
    }
  }
  const ox = t.tx * TILE - PAD, oy = t.ty * TILE - PAD;
  let bits;
  if (style.texture === "glyphs") bits = glyphTile(t, ink, w, h, ox, oy);
  else if (style.texture === "grid") bits = gridBits(t.ink, TILE, TILE, t.tx * TILE, t.ty * TILE);
  else {
    const all = atkinson(ink, w, h, ox, oy);
    bits = new Uint8Array(TILE * TILE);
    for (let y = 0; y < TILE; y++) bits.set(all.subarray((y + PAD) * w + PAD, (y + PAD) * w + PAD + TILE), y * TILE);
    // Only the dots under changed ink move; the rest of the drawing holds still.
    if (t.shownBits) keepSettledDots(t.shownBits, t.shownInk, bits, t.ink);
    t.shownBits = bits; t.shownInk = t.ink.slice();
  }
  t.ctx.clearRect(0, 0, TILE, TILE);
  paintBits(t.ctx, bits, TILE, TILE, false, colours);
  t.dirty = false;
}
// The glyph texture dithers whole cells, and like the dots it keeps the marks
// already on screen wherever a cell's ink is unchanged.
const TILE_CELLS = TILE / CELL, PAD_CELLS = PAD / CELL;
function glyphTile(t, ink, w, h, ox, oy) {
  const { avg, cw, ch } = cellAverages(ink, w, h);
  const all = atkinson(avg, cw, ch, ox / CELL, oy / CELL);
  const on = new Uint8Array(TILE_CELLS * TILE_CELLS), mine = new Float32Array(TILE_CELLS * TILE_CELLS);
  for (let y = 0; y < TILE_CELLS; y++) {
    const from = (y + PAD_CELLS) * cw + PAD_CELLS;
    on.set(all.subarray(from, from + TILE_CELLS), y * TILE_CELLS);
    mine.set(avg.subarray(from, from + TILE_CELLS), y * TILE_CELLS);
  }
  if (t.shownCells) keepSettledDots(t.shownCells, t.shownCellInk, on, mine);
  t.shownCells = on; t.shownCellInk = mine;
  return glyphRaster(on, mine, TILE_CELLS, TILE_CELLS, t.tx * TILE_CELLS, t.ty * TILE_CELLS, TILE, TILE);
}

// ---- Style ------------------------------------------------------------------
// Each drawing has its own texture and colours. Changing them re-draws every tile
// from the saved density, so nothing about the drawing itself is lost.
let style = { ...DEFAULT_STYLE };
let colours = { ink: hexRgb(style.ink), paper: hexRgb(style.paper) };
function setStyle(next) {
  style = { ...DEFAULT_STYLE, ...next };
  colours = { ink: hexRgb(style.ink), paper: hexRgb(style.paper) };
  // Dark mode flips black and white on screen; a coloured drawing keeps its colours.
  const plain = style.ink === DEFAULT_STYLE.ink && style.paper === DEFAULT_STYLE.paper;
  document.documentElement.toggleAttribute("data-coloured", !plain);
  for (const t of tiles.values()) { t.dirty = true; t.shownBits = t.shownCells = null; }
  needsRender = true;
  if (typeof drawSideArt === "function") drawSideArt();
}
// A tile borrows from its left, right and upper neighbours when it dithers, so a
// change here must re-dither the tiles that borrow from this one: left, right and
// the three below.
function markNeighboursDirty(tx, ty) {
  for (const [dx, dy] of [[-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]]) {
    const n = getTile(tx + dx, ty + dy, false);
    if (n) n.dirty = true;
  }
}

// ---- View ---------------------------------------------------------------
const canvas = document.getElementById("canvas");
const ctx = canvas.getContext("2d");
const view = { x: 0, y: 0, scale: 2 }; // scale = screen px per dither pixel
let needsRender = true;
// Where the canvas really is on screen, in CSS pixels. Everything that turns a
// touch into a drawing position, or decides what is visible, uses this rather than
// the window size: on iPad Safari the two differ while the toolbar shows.
const screenBox = { left: 0, top: 0, w: innerWidth, h: innerHeight };
function resize() {
  const r = canvas.getBoundingClientRect();
  screenBox.left = r.left; screenBox.top = r.top; screenBox.w = r.width; screenBox.h = r.height;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(r.width * dpr);
  canvas.height = Math.round(r.height * dpr);
  needsRender = true;
}
window.addEventListener("resize", resize);
if (window.visualViewport) visualViewport.addEventListener("resize", resize);
new ResizeObserver(resize).observe(canvas);
// Client (page) coordinates to drawing coordinates.
function toWorld(cx, cy) {
  return { x: view.x + (cx - screenBox.left) / view.scale, y: view.y + (cy - screenBox.top) / view.scale };
}
// Move the view so drawing point p sits under client point (cx, cy).
function placeUnder(p, cx, cy) {
  view.x = p.x - (cx - screenBox.left) / view.scale;
  view.y = p.y - (cy - screenBox.top) / view.scale;
}
function centerOn(wx, wy) { view.x = wx - screenBox.w / 2 / view.scale; view.y = wy - screenBox.h / 2 / view.scale; }

function render() {
  if (needsRender) {
    needsRender = false;
    noteViewMoved();
    const dpr = window.devicePixelRatio || 1;
    const s = view.scale * dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    let sheet = null;
    if (frame) {
      sheet = { x: Math.round(-view.x * s), y: Math.round(-view.y * s) };
      sheet.w = Math.round((frame.w - view.x) * s) - sheet.x; sheet.h = Math.round((frame.h - view.y) * s) - sheet.y;
      ctx.fillStyle = "#e8e8e8";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = style.paper;
      ctx.fillRect(sheet.x, sheet.y, sheet.w, sheet.h);
    } else {
      ctx.fillStyle = style.paper;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.imageSmoothingEnabled = false;
    const tx0 = Math.floor(view.x / TILE), ty0 = Math.floor(view.y / TILE);
    const tx1 = Math.floor((view.x + screenBox.w / view.scale) / TILE);
    const ty1 = Math.floor((view.y + screenBox.h / view.scale) / TILE);
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const t = getTile(tx, ty, false);
        if (!t) continue;
        if (t.dirty) ditherTile(t);
        const x0 = Math.round((tx * TILE - view.x) * s), y0 = Math.round((ty * TILE - view.y) * s);
        const x1 = Math.round(((tx + 1) * TILE - view.x) * s), y1 = Math.round(((ty + 1) * TILE - view.y) * s);
        ctx.drawImage(t.canvas, x0, y0, x1 - x0, y1 - y0);
      }
    }
    if (sheet) {
      ctx.strokeStyle = "#000"; ctx.lineWidth = dpr;
      ctx.strokeRect(sheet.x - dpr / 2, sheet.y - dpr / 2, sheet.w + dpr, sheet.h + dpr);
    }
  }
  requestAnimationFrame(render);
}

// ---- Brush --------------------------------------------------------------
const state = { tool: "brush", shape: "free", fill: false, density: 0.5, sizeT: 0.35 };
const sizeOf = (t) => 1 + 59 * t * t; // radius in dither pixels
let strokeBackup = null;
// A fixed-size canvas is a sheet from (0, 0) to (w, h); marks stay inside it.
// null means the canvas is endless.
let frame = null;
function clipToFrame(box) {
  if (!frame) return box;
  return { minX: Math.max(box.minX, 0), maxX: Math.min(box.maxX, frame.w - 1),
           minY: Math.max(box.minY, 0), maxY: Math.min(box.maxY, frame.h - 1) };
}

// Returns the tile to paint into, remembering its state before this stroke.
function touchTile(tx, ty, erase) {
  const existing = getTile(tx, ty, false);
  if (erase && !existing) return null;
  const t = existing || getTile(tx, ty, true);
  if (strokeBackup && !strokeBackup.has(t)) strokeBackup.set(t, existing ? t.ink.slice() : null);
  unsaved.add(tileKey(tx, ty));
  return t;
}

function dab(wx, wy, r, value, erase) {
  const { minX, maxX, minY, maxY } = clipToFrame({
    minX: Math.floor(wx - r), maxX: Math.ceil(wx + r), minY: Math.floor(wy - r), maxY: Math.ceil(wy + r) });
  if (minX > maxX || minY > maxY) return;
  for (let ty = Math.floor(minY / TILE); ty <= Math.floor(maxY / TILE); ty++) {
    for (let tx = Math.floor(minX / TILE); tx <= Math.floor(maxX / TILE); tx++) {
      const t = touchTile(tx, ty, erase);
      if (!t) continue;
      const ox = tx * TILE, oy = ty * TILE;
      const x0 = Math.max(minX, ox), x1 = Math.min(maxX, ox + TILE - 1);
      const y0 = Math.max(minY, oy), y1 = Math.min(maxY, oy + TILE - 1);
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const d = Math.hypot(x + 0.5 - wx, y + 0.5 - wy) / r;
          if (d > 1) continue;
          const a = d < 0.6 ? 1 : (1 - d) / 0.4;
          const i = (y - oy) * TILE + (x - ox);
          if (erase) t.ink[i] *= 1 - a;
          else { const v = value * a; if (v > t.ink[i]) t.ink[i] = v; }
        }
      }
      t.dirty = true;
      markNeighboursDirty(tx, ty);
    }
  }
  needsRender = true;
}

// How much of the chosen density a Pencil press gives. An ordinary drawing touch
// on an iPad reports about a quarter of full pressure (saved drawings put it at
// 0.23 to 0.26), so the curve reaches the full chosen density just below that
// ordinary touch; only a lighter touch gives less. Set higher, everyday strokes
// at the top density stopped short of solid black.
const FULL_AT_PRESSURE = 0.2;
function pressureShare(pressure) {
  return 0.35 + 0.65 * Math.pow(Math.min(1, pressure / FULL_AT_PRESSURE), 0.7);
}

let last = null;
function strokeTo(wx, wy, pressure, isPen) {
  const r = Math.max(0.6, sizeOf(state.sizeT));
  if (state.tool === "blend") {
    // Pressing harder blends more strongly.
    strokeWith(wx, wy, r, isPen && settings.pressure ? 0.7 * pressureShare(pressure) : 0.45);
    return;
  }
  const value = inkFor(state.density * (isPen && settings.pressure ? pressureShare(pressure) : 1));
  strokeWith(wx, wy, r, value);
}
// One stamp of the current tool. For the blender, "value" is how strongly it blends.
function stamp(wx, wy, r, value, erase) {
  if (state.tool === "blend") blendDab(wx, wy, r, value);
  else dab(wx, wy, r, value, erase);
}

function strokeWith(wx, wy, r, value) {
  const erase = state.tool === "eraser";
  const dab = stamp;
  if (!last) { dab(wx, wy, r, value, erase); last = { x: wx, y: wy }; return; }
  const dist = Math.hypot(wx - last.x, wy - last.y);
  const step = Math.max(0.5, r * 0.3);
  const n = Math.floor(dist / step);
  for (let k = 1; k <= n; k++) {
    const f = (k * step) / dist;
    dab(last.x + (wx - last.x) * f, last.y + (wy - last.y) * f, r, value, erase);
  }
  if (n > 0) last = { x: last.x + (wx - last.x) * (n * step) / dist, y: last.y + (wy - last.y) * (n * step) / dist };
}

// ---- Blender ----------------------------------------------------------------
// Softens the step between two densities: inside the brush, each spot's density
// moves part of the way toward the average of its neighbourhood. It works on the
// densities underneath, so the dots re-form into a smooth gradient.
function forTileRanges(minX, maxX, minY, maxY, fn) {
  for (let ty = Math.floor(minY / TILE); ty <= Math.floor(maxY / TILE); ty++) {
    for (let tx = Math.floor(minX / TILE); tx <= Math.floor(maxX / TILE); tx++) {
      const ox = tx * TILE, oy = ty * TILE;
      fn(tx, ty, ox, oy, Math.max(minX, ox), Math.min(maxX, ox + TILE - 1), Math.max(minY, oy), Math.min(maxY, oy + TILE - 1));
    }
  }
}
function boxBlur(src, w, h, k) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let sum = 0;
    for (let x = -k; x <= k; x++) sum += src[y * w + Math.min(w - 1, Math.max(0, x))];
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = sum / (2 * k + 1);
      sum += src[y * w + Math.min(w - 1, x + k + 1)] - src[y * w + Math.max(0, x - k)];
    }
  }
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let y = -k; y <= k; y++) sum += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / (2 * k + 1);
      sum += tmp[Math.min(h - 1, y + k + 1) * w + x] - tmp[Math.max(0, y - k) * w + x];
    }
  }
  return out;
}
function blendDab(wx, wy, r, strength) {
  // Average over most of the brush width, so a pass lays down an even ramp from
  // one density to the other instead of a narrow smudged band.
  const k = Math.max(1, Math.round(r * 0.85));
  const box = clipToFrame({ minX: Math.floor(wx - r) - k, maxX: Math.ceil(wx + r) + k,
                            minY: Math.floor(wy - r) - k, maxY: Math.ceil(wy + r) + k });
  if (box.minX > box.maxX || box.minY > box.maxY) return;
  const w = box.maxX - box.minX + 1, h = box.maxY - box.minY + 1;
  const ink = new Float32Array(w * h);
  forTileRanges(box.minX, box.maxX, box.minY, box.maxY, (tx, ty, ox, oy, x0, x1, y0, y1) => {
    const t = getTile(tx, ty, false);
    if (!t) return;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++)
      ink[(y - box.minY) * w + (x - box.minX)] = t.ink[(y - oy) * TILE + (x - ox)];
  });
  const soft = boxBlur(ink, w, h, k);
  const iMinX = Math.max(box.minX, Math.floor(wx - r)), iMaxX = Math.min(box.maxX, Math.ceil(wx + r));
  const iMinY = Math.max(box.minY, Math.floor(wy - r)), iMaxY = Math.min(box.maxY, Math.ceil(wy + r));
  forTileRanges(iMinX, iMaxX, iMinY, iMaxY, (tx, ty, ox, oy, x0, x1, y0, y1) => {
    let any = false;
    for (let y = y0; y <= y1 && !any; y++) for (let x = x0; x <= x1; x++)
      if (soft[(y - box.minY) * w + (x - box.minX)] > 0.002) { any = true; break; }
    if (!any) return;
    const t = touchTile(tx, ty, false);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const d = Math.hypot(x + 0.5 - wx, y + 0.5 - wy) / r;
        if (d > 1) continue;
        const a = (d < 0.35 ? 1 : (1 - d) / 0.65) * strength;
        const j = (y - box.minY) * w + (x - box.minX);
        const i = (y - oy) * TILE + (x - ox);
        t.ink[i] += (soft[j] - t.ink[i]) * a;
      }
    }
    t.dirty = true; markNeighboursDirty(tx, ty);
  });
  needsRender = true;
}

// ---- Shapes ---------------------------------------------------------------
// A shape is redrawn from scratch on every move: the tiles go back to how they
// were when the drag began, then the shape is painted at its new size.
let shapeDrag = null; // { start, end, snapped, stillSince, stillAt }

function restoreStroke() {
  for (const [t, ink] of strokeBackup) {
    if (ink === null) t.ink.fill(0); else t.ink.set(ink);
    t.dirty = true; markNeighboursDirty(t.tx, t.ty);
  }
}
function shapeBox(a, b, snapped, shape) {
  let dx = b.x - a.x, dy = b.y - a.y;
  if (snapped && shape === "line") {
    const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4), len = Math.hypot(dx, dy);
    dx = Math.cos(ang) * len; dy = Math.sin(ang) * len;
  } else if (snapped && shape === "triangle") {
    // Equilateral: the height is the side times sqrt(3)/2.
    const side = Math.max(Math.abs(dx), Math.abs(dy) / (Math.sqrt(3) / 2));
    dx = Math.sign(dx || 1) * side; dy = Math.sign(dy || 1) * side * Math.sqrt(3) / 2;
  } else if (snapped) {
    // Circle or square.
    const m = Math.max(Math.abs(dx), Math.abs(dy));
    dx = Math.sign(dx || 1) * m; dy = Math.sign(dy || 1) * m;
  }
  return { x0: a.x, y0: a.y, x1: a.x + dx, y1: a.y + dy };
}
function shapeOutline(shape, b) {
  const l = Math.min(b.x0, b.x1), r = Math.max(b.x0, b.x1), t = Math.min(b.y0, b.y1), btm = Math.max(b.y0, b.y1);
  if (shape === "line") return { pts: [{ x: b.x0, y: b.y0 }, { x: b.x1, y: b.y1 }], closed: false };
  if (shape === "rect") return { pts: [{ x: l, y: t }, { x: r, y: t }, { x: r, y: btm }, { x: l, y: btm }], closed: true };
  if (shape === "triangle") return { pts: [{ x: (l + r) / 2, y: t }, { x: r, y: btm }, { x: l, y: btm }], closed: true };
  const cx = (l + r) / 2, cy = (t + btm) / 2, rx = (r - l) / 2, ry = (btm - t) / 2;
  const n = Math.max(24, Math.ceil((rx + ry) / 3));
  const pts = [];
  for (let k = 0; k < n; k++) pts.push({ x: cx + rx * Math.cos((k / n) * 2 * Math.PI), y: cy + ry * Math.sin((k / n) * 2 * Math.PI) });
  return { pts, closed: true };
}
function insidePolygon(pts, x, y) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.y > y) !== (b.y > y) && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
function fillShape(outline) {
  const erase = state.tool === "eraser";
  const fillInk = inkFor(state.density);
  const xs = outline.pts.map((p) => p.x), ys = outline.pts.map((p) => p.y);
  const { minX, maxX, minY, maxY } = clipToFrame({
    minX: Math.floor(Math.min(...xs)), maxX: Math.ceil(Math.max(...xs)),
    minY: Math.floor(Math.min(...ys)), maxY: Math.ceil(Math.max(...ys)) });
  if (minX > maxX || minY > maxY) return;
  for (let ty = Math.floor(minY / TILE); ty <= Math.floor(maxY / TILE); ty++) {
    for (let tx = Math.floor(minX / TILE); tx <= Math.floor(maxX / TILE); tx++) {
      const t = touchTile(tx, ty, erase);
      if (!t) continue;
      const ox = tx * TILE, oy = ty * TILE;
      for (let y = Math.max(minY, oy); y <= Math.min(maxY, oy + TILE - 1); y++) {
        for (let x = Math.max(minX, ox); x <= Math.min(maxX, ox + TILE - 1); x++) {
          if (!insidePolygon(outline.pts, x + 0.5, y + 0.5)) continue;
          const i = (y - oy) * TILE + (x - ox);
          if (erase) t.ink[i] = 0; else if (fillInk > t.ink[i]) t.ink[i] = fillInk;
        }
      }
      t.dirty = true; markNeighboursDirty(tx, ty);
    }
  }
  needsRender = true;
}
function paintShape() {
  restoreStroke();
  const box = shapeBox(shapeDrag.start, shapeDrag.end, shapeDrag.snapped || shiftDown || fingerSnaps.size > 0, state.shape);
  const outline = shapeOutline(state.shape, box);
  if (state.fill && state.shape !== "line" && state.tool !== "blend") { fillShape(outline); return; }
  const r = Math.max(0.6, sizeOf(state.sizeT));
  const pts = outline.closed ? [...outline.pts, outline.pts[0]] : outline.pts;
  last = null;
  for (const p of pts) strokeWith(p.x, p.y, r, state.tool === "blend" ? 0.35 : inkFor(state.density));
  last = null;
}
// Holding the Pencil still mid-drag snaps the shape (perfect circle or square,
// a line at 45-degree steps), as in Procreate. Shift does the same with a mouse.
const SNAP_HOLD_MS = 450;
function trackShapeHold(sx, sy) {
  const d = shapeDrag;
  if (!d.stillAt || Math.hypot(sx - d.stillAt.x, sy - d.stillAt.y) > 3) { d.stillAt = { x: sx, y: sy }; d.stillSince = performance.now(); }
  clearTimeout(d.timer);
  d.timer = setTimeout(() => {
    if (shapeDrag === d && !d.snapped) { d.snapped = true; paintShape(); }
  }, SNAP_HOLD_MS);
}

// ---- Undo / redo ---------------------------------------------------------
const undoStack = [], redoStack = [];
function snapshot(map) { const after = new Map(); for (const t of map.keys()) after.set(t, t.ink.slice()); return after; }
function apply(map) {
  for (const [t, ink] of map) {
    unsaved.add(tileKey(t.tx, t.ty));
    if (ink === null) tiles.delete(tileKey(t.tx, t.ty));
    else { t.ink = ink.slice(); t.dirty = true; tiles.set(tileKey(t.tx, t.ty), t); }
    markNeighboursDirty(t.tx, t.ty);
  }
  needsRender = true;
}
function undo() { const e = undoStack.pop(); if (!e) return; apply(e.before); redoStack.push(e); syncButtons(); scheduleSave(); }
function redo() { const e = redoStack.pop(); if (!e) return; apply(e.after); undoStack.push(e); syncButtons(); scheduleSave(); }
function syncButtons() {
  document.getElementById("undoButton").disabled = !undoStack.length;
  document.getElementById("redoButton").disabled = !redoStack.length;
}

// ---- Input ----------------------------------------------------------------
const cursorRing = document.getElementById("cursor");
let drawingId = null, isPenStroke = false;
let panDrag = null, spaceDown = false, shiftDown = false;
const touches = new Map();
let gesture = null; // { startDist, startScale, anchor, maxTouches, t0, moved }

function showCursor(e) {
  if (e.pointerType === "touch") { cursorRing.style.display = "none"; return; }
  const d = sizeOf(state.sizeT) * 2 * view.scale;
  cursorRing.style.display = d >= 6 ? "block" : "none";
  cursorRing.style.width = cursorRing.style.height = d + "px";
  cursorRing.style.left = e.clientX - d / 2 + "px";
  cursorRing.style.top = e.clientY - d / 2 + "px";
}

function touchCenter() {
  const pts = [...touches.values()];
  const cx = pts.reduce((a, p) => a + p.x, 0) / pts.length, cy = pts.reduce((a, p) => a + p.y, 0) / pts.length;
  const dist = pts.length > 1 ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) : 0;
  return { cx, cy, dist };
}
function startGestureFrame() {
  const c = touchCenter();
  gesture.startDist = c.dist; gesture.startScale = view.scale;
  gesture.anchor = toWorld(c.cx, c.cy); gesture.startCenter = c;
}

// ---- Palm rejection ------------------------------------------------------------
// Drawing near an edge or corner means resting your hand on the glass, often a
// moment before the Pencil lands. So, as in Procreate:
//   - one finger does nothing; moving and zooming take two fingers;
//   - a touch that lands while the Pencil is down, hovering, or was just lifted is
//     your hand, and is ignored for as long as it stays down;
//   - if the Pencil lands while a hand is already moving the canvas, that move is
//     undone and the hand is ignored from then on.
const PEN_GRACE_MS = 800;
let lastPenAt = -Infinity;
const ignoredTouches = new Set();
// While the Pencil drags out a shape, a finger on the screen makes it perfect:
// a level, upright or 45-degree line, a circle, a square, an equilateral triangle.
// It lasts while the finger stays down, like holding Shift on a keyboard.
const fingerSnaps = new Set();
function notePen(e) { if (e.pointerType === "pen") lastPenAt = performance.now(); }
function penIsNear() { return drawingId !== null || performance.now() - lastPenAt < PEN_GRACE_MS; }
function dropTouchGesture() {
  if (gesture && gesture.startView) { Object.assign(view, gesture.startView); needsRender = true; }
  for (const id of touches.keys()) ignoredTouches.add(id);
  touches.clear();
  gesture = null;
}

canvas.addEventListener("pointerdown", (e) => {
  try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* already released */ }
  notePen(e);
  if (e.pointerType === "touch") {
    if (shapeDrag && drawingId !== null) {
      fingerSnaps.add(e.pointerId); ignoredTouches.add(e.pointerId);
      paintShape();
      return;
    }
    if (penIsNear()) { ignoredTouches.add(e.pointerId); return; }
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!gesture) gesture = { maxTouches: 0, t0: performance.now(), moved: 0, startView: { ...view } };
    gesture.maxTouches = Math.max(gesture.maxTouches, touches.size);
    startGestureFrame();
    return;
  }
  if (e.pointerType === "pen" && touches.size) dropTouchGesture();
  if (e.button === 1 || (e.button === 0 && spaceDown)) {
    panDrag = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
    return;
  }
  if (e.button !== 0 || drawingId !== null) return;
  drawingId = e.pointerId; isPenStroke = e.pointerType === "pen";
  strokeBackup = new Map(); last = null;
  const w = toWorld(e.clientX, e.clientY);
  if (state.shape !== "free") {
    shapeDrag = { start: w, end: w, snapped: false };
    trackShapeHold(e.clientX, e.clientY);
    return;
  }
  strokeTo(w.x, w.y, e.pressure || 0.5, isPenStroke);
});

canvas.addEventListener("pointermove", (e) => {
  showCursor(e);
  notePen(e);
  if (e.pointerType === "touch" && touches.has(e.pointerId)) {
    const prev = touches.get(e.pointerId);
    gesture.moved += Math.hypot(e.clientX - prev.x, e.clientY - prev.y);
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    // A single finger or resting hand does not move the canvas; two fingers do.
    if (touches.size < 2 && gesture.maxTouches < 2) return;
    const c = touchCenter();
    if (touches.size > 1 && gesture.startDist > 0) {
      view.scale = Math.min(24, Math.max(0.25, gesture.startScale * c.dist / gesture.startDist));
      showZoom();
    }
    placeUnder(gesture.anchor, c.cx, c.cy);
    needsRender = true;
    return;
  }
  if (panDrag) {
    view.x = panDrag.vx - (e.clientX - panDrag.x) / view.scale;
    view.y = panDrag.vy - (e.clientY - panDrag.y) / view.scale;
    needsRender = true;
    return;
  }
  if (e.pointerId !== drawingId) return;
  if (shapeDrag) {
    shapeDrag.end = toWorld(e.clientX, e.clientY);
    if (!shapeDrag.snapped) trackShapeHold(e.clientX, e.clientY);
    paintShape();
    return;
  }
  const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
  for (const ev of (events.length ? events : [e])) {
    const w = toWorld(ev.clientX, ev.clientY);
    strokeTo(w.x, w.y, ev.pressure || 0.5, isPenStroke);
  }
});

function endPointer(e) {
  notePen(e);
  if (fingerSnaps.delete(e.pointerId) && shapeDrag) paintShape();
  if (ignoredTouches.delete(e.pointerId)) return;
  if (e.pointerType === "touch" && touches.has(e.pointerId)) {
    touches.delete(e.pointerId);
    if (touches.size === 0) {
      if (gesture.maxTouches >= 2) settleZoom(e.clientX, e.clientY);
      const quick = settings.tapUndo && performance.now() - gesture.t0 < 300 && gesture.moved < 20;
      if (quick && gesture.maxTouches === 2) undo();
      else if (quick && gesture.maxTouches === 3) redo();
      gesture = null;
    } else startGestureFrame();
    return;
  }
  if (panDrag) { panDrag = null; return; }
  if (e.pointerId !== drawingId) return;
  drawingId = null; last = null;
  if (shapeDrag) { clearTimeout(shapeDrag.timer); shapeDrag = null; }
  if (strokeBackup && strokeBackup.size) {
    undoStack.push({ before: strokeBackup, after: snapshot(strokeBackup) });
    redoStack.length = 0; syncButtons();
    scheduleSave();
  }
  strokeBackup = null;
}
// Claim every touch on the canvas for drawing. Without this, Safari treats a
// stroke that starts near an edge as a scroll, a back swipe or a text-selection
// press, and cuts the stroke short. Pointer events still arrive as usual.
for (const type of ["touchstart", "touchmove"]) {
  canvas.addEventListener(type, (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
}
canvas.addEventListener("pointerup", endPointer);
canvas.addEventListener("pointercancel", endPointer);
canvas.addEventListener("pointerleave", () => { cursorRing.style.display = "none"; });

canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) {
    const a = toWorld(e.clientX, e.clientY);
    view.scale = Math.min(24, Math.max(0.25, view.scale * Math.exp(-e.deltaY * 0.01)));
    placeUnder(a, e.clientX, e.clientY);
    showZoom();
    clearTimeout(wheelSettle);
    wheelSettle = setTimeout(() => settleZoom(e.clientX, e.clientY), 160);
  } else {
    view.x += e.deltaX / view.scale; view.y += e.deltaY / view.scale;
  }
  needsRender = true;
}, { passive: false });

// Stop Safari's own pinch-zoom of the page.
document.addEventListener("gesturestart", (e) => e.preventDefault());

window.addEventListener("keydown", (e) => {
  if (e.target.closest && e.target.closest("input")) { if (e.key === "Escape") { closeNewDialog(); closeRename(); } return; }
  if (e.key === "Escape") { closeNewDialog(); closeSettings(); closeRename(); closeDelete(); closeCardMenu(); closeExport(); return; }
  if (e.code === "Space") { spaceDown = true; return; }
  if (e.key === "Shift") { shiftDown = true; if (shapeDrag) paintShape(); return; }
  const shapeKeys = { f: "free", l: "line", r: "rect", o: "ellipse", t: "triangle" };
  if (!e.metaKey && !e.ctrlKey && shapeKeys[e.key]) setShape(shapeKeys[e.key]);
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (e.key === "b") setTool("brush");
  if (e.key === "e") setTool("eraser");
  if (e.key === "s") setTool("blend");
  if (e.key === "[") setSize(state.sizeT - 0.05);
  if (e.key === "]") setSize(state.sizeT + 0.05);
});
window.addEventListener("keyup", (e) => {
  if (e.code === "Space") spaceDown = false;
  if (e.key === "Shift") { shiftDown = false; if (shapeDrag) paintShape(); }
});

// ---- Crisp zoom ---------------------------------------------------------------
// Every dot must cover a whole number of screen pixels, or neighbouring dots come
// out different sizes and flat areas ripple. Zooming moves freely while fingers
// are down; when they lift, the zoom eases to the nearest level where dots are
// whole pixels (or, zoomed far out, where each screen pixel shows whole dots).
let wheelSettle = null, settleAnim = null;
function crispScale(scale) {
  const dpr = window.devicePixelRatio || 1;
  const d = scale * dpr; // screen pixels per dot
  if (d >= 1) return Math.round(d) / dpr;
  return 1 / (Math.round(1 / d) * dpr);
}
function settleZoom(cx, cy) {
  const target = crispScale(view.scale);
  if (Math.abs(target - view.scale) < 1e-6) return;
  const anchor = toWorld(cx, cy), from = view.scale, t0 = performance.now();
  cancelAnimationFrame(settleAnim);
  const step = () => {
    const t = Math.min(1, (performance.now() - t0) / 140);
    view.scale = from + (target - from) * (1 - Math.pow(1 - t, 3));
    if (t === 1) view.scale = target;
    placeUnder(anchor, cx, cy);
    needsRender = true;
    if (t < 1) settleAnim = requestAnimationFrame(step); else showZoom();
  };
  settleAnim = requestAnimationFrame(step);
}

let zoomTimer = null;
function showZoom() {
  const z = document.getElementById("zoom");
  z.textContent = Math.round(view.scale / 2 * 100) + "%";
  z.classList.add("show");
  clearTimeout(zoomTimer);
  zoomTimer = setTimeout(() => z.classList.remove("show"), 900);
}

// ---- Tools and sliders ----------------------------------------------------
function setTool(tool) {
  state.tool = tool;
  document.getElementById("brushButton").classList.toggle("active", tool === "brush");
  document.getElementById("eraserButton").classList.toggle("active", tool === "eraser");
  document.getElementById("blendButton").classList.toggle("active", tool === "blend");
}
function setShape(shape) {
  state.shape = shape;
  document.querySelectorAll(".shape").forEach((b) => b.classList.toggle("active", b.dataset.shape === shape));
  const fillable = shape !== "free" && shape !== "line";
  document.getElementById("outlineButton").disabled = !fillable;
  document.getElementById("fillButton").disabled = !fillable;
}
function setFill(fill) {
  state.fill = fill;
  document.getElementById("outlineButton").classList.toggle("active", !fill);
  document.getElementById("fillButton").classList.toggle("active", fill);
}
document.querySelectorAll(".shape").forEach((b) => { b.onclick = () => setShape(b.dataset.shape); });
document.getElementById("outlineButton").onclick = () => setFill(false);
document.getElementById("fillButton").onclick = () => setFill(true);
setShape("free");
document.getElementById("brushButton").onclick = () => setTool("brush");
document.getElementById("eraserButton").onclick = () => setTool("eraser");
document.getElementById("blendButton").onclick = () => setTool("blend");
document.getElementById("undoButton").onclick = undo;
document.getElementById("redoButton").onclick = redo;

// The density track shows the real dither pattern, dark at the top.
// It follows the drawing's texture and colours.
function drawDensityTrack() {
  const c = document.getElementById("densityArt");
  const w = style.texture === "glyphs" ? 40 : 20, h = style.texture === "glyphs" ? 150 : 75;
  c.width = w; c.height = h;
  const ink = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) ink[y * w + x] = inkFor(1 - y / (h - 1));
  paintBits(c.getContext("2d"), textureBits(style.texture, ink, w, h), w, h, true, colours);
}
function drawSideArt() { drawDensityTrack(); drawPreview(); }
drawDensityTrack();

const preview = document.getElementById("preview");
function drawPreview() {
  const c = document.getElementById("previewArt");
  const n = 70;
  const r = Math.min(n / 2 - 1, sizeOf(state.sizeT));
  const ink = new Float32Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const d = Math.hypot(x + 0.5 - n / 2, y + 0.5 - n / 2) / r;
    if (d <= 1) ink[y * n + x] = inkFor(state.density) * (d < 0.6 ? 1 : (1 - d) / 0.4);
  }
  paintBits(c.getContext("2d"), textureBits(style.texture, ink, n, n), n, n, true, colours);
  document.getElementById("readout").textContent =
    "Density " + Math.round(state.density * 100) + "%  ·  Size " + Math.round(sizeOf(state.sizeT) * 2) + " px";
}

function makeSlider(el, get, set) {
  const thumb = el.querySelector(".thumb"), fill = el.querySelector(".fill");
  const place = () => {
    const h = el.clientHeight, y = 7 + (1 - get()) * (h - 14);
    thumb.style.top = y + "px";
    if (fill) fill.style.height = h - y + "px";
  };
  const fromEvent = (e) => {
    const r = el.getBoundingClientRect();
    set(Math.min(1, Math.max(0, 1 - (e.clientY - r.top - 7) / (r.height - 14))));
    place(); drawPreview();
  };
  el.addEventListener("pointerdown", (e) => {
    el.setPointerCapture(e.pointerId); fromEvent(e); preview.classList.add("show");
  });
  el.addEventListener("pointermove", (e) => { if (el.hasPointerCapture(e.pointerId)) fromEvent(e); });
  const end = () => preview.classList.remove("show");
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
  place();
  return place;
}
const densityMin = 0.05;
const placeDensity = makeSlider(document.getElementById("densitySlider"),
  () => (state.density - densityMin) / (1 - densityMin),
  (v) => { state.density = densityMin + v * (1 - densityMin); });
const placeSize = makeSlider(document.getElementById("sizeSlider"), () => state.sizeT, (v) => { state.sizeT = v; });
function setSize(v) { state.sizeT = Math.min(1, Math.max(0, v)); placeSize(); }

// ---- Saving -------------------------------------------------------------------
// Drawings live on the workspace. A drawing saves itself a moment after each
// stroke (only the 256 by 256 tiles that changed), when you go back to the
// gallery, and when the app is put in the background. Each dot's density is
// stored as one byte, so what is saved is the drawing itself, not a picture of it.
let current = null;            // { id, name, frame } of the open drawing
const unsaved = new Set();     // tile keys changed since the last save
let saveTimer = null, saving = null, viewTimer = null, lastSavedView = "";
const SAVE_DELAY_MS = 1200;

async function api(method, path, body, type) {
  const opts = { method, headers: {} };
  if (body !== undefined) {
    if (type) { opts.body = body; opts.headers["Content-Type"] = type; }
    else { opts.body = JSON.stringify(body); opts.headers["Content-Type"] = "application/json"; }
  }
  const res = await fetch("/api/drawings" + path, opts);
  if (!res.ok) {
    let message = "Something went wrong.";
    try { message = (await res.json()).error || message; } catch (e) {}
    throw new Error(message);
  }
  return res;
}

let toastTimer = null;
function showToast(text, ms = 2600) {
  const t = document.getElementById("toast");
  t.textContent = text; t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), ms);
}

function scheduleSave() {
  if (!current) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, SAVE_DELAY_MS);
}

function tileBytes(t) {
  const out = new Uint8Array(TILE * TILE);
  for (let i = 0; i < out.length; i++) out[i] = Math.round(Math.min(1, Math.max(0, t.ink[i])) * 255);
  return out;
}

// Save every changed tile, then the thumbnail. Runs one at a time; a save asked
// for while one is running follows straight after it.
async function saveNow() {
  clearTimeout(saveTimer);
  if (saving) { await saving; if (!unsaved.size) return; }
  if (!current || !unsaved.size) return;
  const id = current.id;
  const keys = [...unsaved];
  unsaved.clear();
  saving = (async () => {
    try {
      for (const key of keys) {
        const [tx, ty] = key.split(",").map(Number);
        const t = tiles.get(key);
        // A tile that holds no ink is removed rather than stored.
        const empty = !t || !t.ink.some((v) => v > 0.002);
        if (empty) await api("DELETE", `/${id}/tiles/${tx}/${ty}`);
        else await api("PUT", `/${id}/tiles/${tx}/${ty}`, tileBytes(t), "application/octet-stream");
      }
      const png = await thumbnailBlob();
      await api("PUT", `/${id}/thumbnail.png`, png, "image/png");
      await saveView(true);
    } catch (err) {
      keys.forEach((k) => unsaved.add(k));
      showToast("Couldn't save just now. Trying again shortly.");
      clearTimeout(saveTimer);
      saveTimer = setTimeout(saveNow, 5000);
    }
  })();
  await saving;
  saving = null;
}

function noteViewMoved() {
  if (!current) return;
  clearTimeout(viewTimer);
  viewTimer = setTimeout(() => saveView(false), 1500);
}
async function saveView(quiet) {
  if (!current) return;
  const v = { x: +view.x.toFixed(2), y: +view.y.toFixed(2), scale: view.scale };
  const key = JSON.stringify(v);
  if (key === lastSavedView) return;
  try { await api("PATCH", `/${current.id}`, { view: v }); lastSavedView = key; }
  catch (err) { if (!quiet) { /* the view is a convenience; a missed save is not worth an alert */ } }
}

document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") saveNow(); });
window.addEventListener("pagehide", () => saveNow());

// ---- Thumbnails -----------------------------------------------------------------
// The gallery picture of a drawing: the whole sheet, or for an endless canvas the
// area that has ink in it. Small drawings are shown dot for dot (enlarged by a
// whole number); large ones are shrunk by averaging density and dithering again.
const THUMB_W = 480, THUMB_H = 360;
function contentBounds() {
  if (frame) return { x: 0, y: 0, w: frame.w, h: frame.h };
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const t of tiles.values()) {
    for (let y = 0; y < TILE; y++) {
      const row = y * TILE;
      for (let x = 0; x < TILE; x++) {
        if (t.ink[row + x] > 0.002) {
          const wx = t.tx * TILE + x, wy = t.ty * TILE + y;
          if (wx < minX) minX = wx; if (wx > maxX) maxX = wx;
          if (wy < minY) minY = wy; if (wy > maxY) maxY = wy;
        }
      }
    }
  }
  if (minX === Infinity) return null;
  const m = 16; // a little paper around the drawing
  return { x: minX - m, y: minY - m, w: maxX - minX + 1 + 2 * m, h: maxY - minY + 1 + 2 * m };
}
function inkAt(wx, wy) {
  const t = tiles.get(tileKey(Math.floor(wx / TILE), Math.floor(wy / TILE)));
  return t ? t.ink[(wy - t.ty * TILE) * TILE + (wx - t.tx * TILE)] : 0;
}
// The region's density, one value per dot.
function regionInk(b) {
  const ink = new Float32Array(b.w * b.h);
  for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) ink[y * b.w + x] = inkAt(b.x + x, b.y + y);
  return ink;
}
function thumbnailBlob() {
  const c = document.createElement("canvas");
  c.width = THUMB_W; c.height = THUMB_H;
  const cx = c.getContext("2d");
  cx.fillStyle = style.paper; cx.fillRect(0, 0, THUMB_W, THUMB_H);
  const b = contentBounds();
  if (b) {
    const f = Math.max(b.w / THUMB_W, b.h / THUMB_H); // dots per thumbnail pixel
    if (f <= 1) {
      const k = Math.max(1, Math.floor(1 / f));
      const bits = textureBits(style.texture, regionInk(b), b.w, b.h, b.x, b.y);
      const part = document.createElement("canvas"); part.width = b.w; part.height = b.h;
      paintBits(part.getContext("2d"), bits, b.w, b.h, true, colours);
      cx.imageSmoothingEnabled = false;
      cx.drawImage(part, Math.round((THUMB_W - b.w * k) / 2), Math.round((THUMB_H - b.h * k) / 2), b.w * k, b.h * k);
    } else {
      const w = Math.max(1, Math.round(b.w / f)), h = Math.max(1, Math.round(b.h / f));
      const ink = new Float32Array(w * h);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          let sum = 0, n = 0;
          const x0 = Math.floor(b.x + x * f), x1 = Math.floor(b.x + (x + 1) * f);
          const y0 = Math.floor(b.y + y * f), y1 = Math.floor(b.y + (y + 1) * f);
          for (let yy = y0; yy < Math.max(y1, y0 + 1); yy++) for (let xx = x0; xx < Math.max(x1, x0 + 1); xx++) { sum += inkAt(xx, yy); n++; }
          ink[y * w + x] = sum / n;
        }
      }
      const part = document.createElement("canvas"); part.width = w; part.height = h;
      paintBits(part.getContext("2d"), textureBits(style.texture, ink, w, h), w, h, true, colours);
      cx.drawImage(part, Math.round((THUMB_W - w) / 2), Math.round((THUMB_H - h) / 2));
    }
  }
  return new Promise((resolve) => c.toBlob(resolve, "image/png"));
}

// ---- Gallery ----------------------------------------------------------------
let galleryItems = [];
const gallery = document.getElementById("gallery");
const grid = document.getElementById("grid");
const MORE_ICON = '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>';

function whenText(seconds) {
  const d = new Date(seconds * 1000), now = new Date();
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  if (diff === 0) return "Today, " + d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (diff === 1) return "Yesterday";
  return d.toLocaleDateString([], { month: "short", day: "numeric", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}

async function showGallery() {
  await saveNow();
  closeCardMenu();
  gallery.classList.add("show");
  try {
    galleryItems = (await (await api("GET", "")).json()).drawings;
  } catch (err) {
    showToast("Couldn't load your drawings. Check the connection and reopen the gallery.");
  }
  renderGallery();
}

function renderGallery() {
  grid.replaceChildren();
  document.getElementById("galleryEmpty").hidden = galleryItems.length > 0;
  for (const d of galleryItems) {
    const card = document.createElement("div");
    card.className = "art"; card.id = "drawing-" + d.id; card.dataset.drawingId = d.id;
    const open = document.createElement("button");
    open.className = "art-open"; open.setAttribute("aria-label", "Open " + d.name);
    const img = document.createElement("img");
    img.alt = ""; img.loading = "lazy";
    if (d.style && (d.style.ink !== DEFAULT_STYLE.ink || d.style.paper !== DEFAULT_STYLE.paper)) img.classList.add("coloured");
    img.src = d.has_thumbnail ? `/api/drawings/${d.id}/thumbnail.png?v=${d.updated}`
      : "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3"><rect width="4" height="3" fill="#fff"/></svg>');
    const name = document.createElement("div"); name.className = "name"; name.textContent = d.name;
    const when = document.createElement("div"); when.className = "when";
    when.textContent = whenText(d.updated) + (d.frame ? ` · ${d.frame.w} × ${d.frame.h}` : " · Endless");
    open.append(img, name, when);
    open.onclick = () => openDrawing(d.id);
    const more = document.createElement("button");
    more.className = "art-more"; more.innerHTML = MORE_ICON;
    more.setAttribute("aria-label", "More for " + d.name);
    more.onclick = (e) => { e.stopPropagation(); openCardMenu(d, more); };
    card.append(open, more);
    grid.append(card);
  }
}

// ---- Opening a drawing -------------------------------------------------------------
function fitView() {
  if (frame) {
    // Fit the whole sheet on screen, never larger than 100%.
    view.scale = crispScale(Math.min(2, (screenBox.w - 200) / frame.w, (screenBox.h - 160) / frame.h));
    // Rounding to a crisp level can overshoot the screen; step down until it fits.
    for (let i = 0; i < 8 && (view.scale * frame.w > screenBox.w - 120 || view.scale * frame.h > screenBox.h - 100); i++) {
      view.scale = crispScale(view.scale * 0.8);
    }
    centerOn(frame.w / 2, frame.h / 2);
  } else { view.scale = crispScale(2); centerOn(0, 0); }
}

async function openDrawing(id) {
  let meta, bundle;
  try {
    meta = await (await api("GET", `/${id}`)).json();
    bundle = await (await api("GET", `/${id}/tiles`)).arrayBuffer();
  } catch (err) {
    showToast(err.message || "Couldn't open that drawing.");
    return;
  }
  const loaded = new Map();
  const dv = new DataView(bundle);
  const size = 8 + TILE * TILE;
  for (let off = 0; off + size <= bundle.byteLength; off += size) {
    const tx = dv.getInt32(off, true), ty = dv.getInt32(off + 4, true);
    const bytes = new Uint8Array(bundle, off + 8, TILE * TILE);
    const c = document.createElement("canvas"); c.width = c.height = TILE;
    const t = { tx, ty, ink: new Float32Array(TILE * TILE), canvas: c, ctx: c.getContext("2d"), dirty: true };
    for (let i = 0; i < bytes.length; i++) t.ink[i] = bytes[i] / 255;
    loaded.set(tileKey(tx, ty), t);
  }
  tiles = loaded;
  unsaved.clear();
  current = { id: meta.id, name: meta.name, frame: meta.frame };
  frame = meta.frame;
  setStyle(meta.style || DEFAULT_STYLE);
  closeStylePanel();
  document.getElementById("title").textContent = meta.name;
  undoStack.length = 0; redoStack.length = 0; syncButtons();
  if (meta.view) { view.x = meta.view.x; view.y = meta.view.y; view.scale = crispScale(meta.view.scale); }
  else fitView();
  lastSavedView = meta.view ? JSON.stringify(meta.view) : "";
  gallery.classList.remove("show");
  needsRender = true;
}

document.getElementById("galleryButton").onclick = showGallery;

// ---- Rename and delete ------------------------------------------------------------
let menuFor = null;
const cardMenu = document.getElementById("cardMenu");
function openCardMenu(d, anchor) {
  menuFor = d;
  const r = anchor.getBoundingClientRect();
  cardMenu.hidden = false;
  const w = cardMenu.offsetWidth, h = cardMenu.offsetHeight;
  cardMenu.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w)) + "px";
  cardMenu.style.top = (r.bottom + 4 + h > innerHeight ? r.top - h - 4 : r.bottom + 4) + "px";
}
function closeCardMenu() { cardMenu.hidden = true; }
document.addEventListener("pointerdown", (e) => { if (!cardMenu.hidden && !cardMenu.contains(e.target)) closeCardMenu(); });

const renameDialog = document.getElementById("renameDialog");
let renaming = null; // { id, name }
function openRename(d) {
  renaming = d;
  closeCardMenu();
  const input = document.getElementById("renameName");
  input.value = d.name;
  renameDialog.classList.add("show");
  input.focus(); input.select();
}
const closeRename = () => renameDialog.classList.remove("show");
document.getElementById("cardRename").onclick = () => openRename(menuFor);
document.getElementById("title").onclick = () => { if (current) openRename(current); };
document.getElementById("renameCancel").onclick = closeRename;
renameDialog.addEventListener("pointerdown", (e) => { if (e.target === renameDialog) closeRename(); });
document.getElementById("renameForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = document.getElementById("renameName").value.trim();
  if (!name) return;
  try {
    const meta = await (await api("PATCH", `/${renaming.id}`, { name })).json();
    if (current && current.id === meta.id) { current.name = meta.name; document.getElementById("title").textContent = meta.name; }
    const item = galleryItems.find((g) => g.id === meta.id);
    if (item) { item.name = meta.name; item.updated = meta.updated; }
    closeRename();
    renderGallery();
  } catch (err) { showToast(err.message); }
});

const deleteDialog = document.getElementById("deleteDialog");
let deleting = null;
document.getElementById("cardDelete").onclick = () => {
  deleting = menuFor;
  closeCardMenu();
  document.getElementById("deleteText").textContent = `“${deleting.name}” will be removed from your gallery.`;
  deleteDialog.classList.add("show");
};
const closeDelete = () => deleteDialog.classList.remove("show");
document.getElementById("deleteCancel").onclick = closeDelete;
deleteDialog.addEventListener("pointerdown", (e) => { if (e.target === deleteDialog) closeDelete(); });
document.getElementById("deleteConfirm").onclick = async () => {
  try {
    await api("DELETE", `/${deleting.id}`);
    if (current && current.id === deleting.id) { current = null; tiles = new Map(); unsaved.clear(); }
    galleryItems = galleryItems.filter((g) => g.id !== deleting.id);
    closeDelete();
    renderGallery();
    showToast("Deleted");
  } catch (err) { showToast(err.message); }
};

// ---- New drawing dialog --------------------------------------------------------
const SIZES = [
  { id: "endless", name: "Endless", dims: "No edges", w: null, h: null },
  { id: "square", name: "Square", w: 1200, h: 1200 },
  { id: "portrait", name: "Portrait", w: 900, h: 1200 },
  { id: "landscape", name: "Landscape", w: 1200, h: 900 },
  { id: "wide", name: "Wide", w: 1600, h: 900 },
  { id: "custom", name: "Custom", dims: "Your size", w: 1000, h: 1000 },
];
let chosenSize = "endless";
const newDialog = document.getElementById("newDialog");
const sizesEl = document.getElementById("sizes");
SIZES.forEach((z) => {
  const b = document.createElement("button");
  b.type = "button"; b.className = "size-option"; b.id = "size-" + z.id; b.dataset.size = z.id;
  const k = 40 / Math.max(z.w || 1, z.h || 1);
  const box = z.id === "endless" ? '<span class="endless" style="width:40px;height:30px"></span>'
    : z.id === "custom" ? '<span style="width:34px;height:34px;border-style:dotted"></span>'
    : `<span style="width:${Math.round(z.w * k)}px;height:${Math.round(z.h * k)}px"></span>`;
  b.innerHTML = `<div class="shape-box">${box}</div><div class="size-name">${z.name}</div>` +
    `<div class="size-dims">${z.dims || z.w + " × " + z.h}</div>`;
  b.onclick = () => chooseSize(z.id);
  sizesEl.append(b);
});
function chooseSize(id) {
  chosenSize = id;
  sizesEl.querySelectorAll(".size-option").forEach((b) => b.classList.toggle("active", b.dataset.size === id));
  document.getElementById("customRow").classList.toggle("show", id === "custom");
}
function nextUntitledName() {
  let n = 1;
  const taken = new Set(galleryItems.map((d) => d.name));
  while (taken.has("Untitled " + n)) n++;
  return "Untitled " + n;
}
function openNewDialog() {
  const input = document.getElementById("newName");
  input.value = nextUntitledName();
  chooseSize("endless");
  newDialog.classList.add("show");
  input.focus(); input.select();
}
function closeNewDialog() { newDialog.classList.remove("show"); }
document.getElementById("newButton").onclick = openNewDialog;
document.getElementById("emptyNewButton").onclick = openNewDialog;
document.getElementById("newCancel").onclick = closeNewDialog;
newDialog.addEventListener("pointerdown", (e) => { if (e.target === newDialog) closeNewDialog(); });
document.getElementById("newForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = document.getElementById("newName").value.trim() || nextUntitledName();
  const z = SIZES.find((s) => s.id === chosenSize);
  let size = null;
  if (z.id === "custom") {
    const clamp = (v) => Math.min(8000, Math.max(16, Math.round(Number(v) || 1000)));
    size = { w: clamp(document.getElementById("customW").value), h: clamp(document.getElementById("customH").value) };
  } else if (z.w) size = { w: z.w, h: z.h };
  try {
    const meta = await (await api("POST", "", { name, frame: size })).json();
    galleryItems.unshift({ ...meta, has_thumbnail: false });
    closeNewDialog();
    await openDrawing(meta.id);
  } catch (err) { showToast(err.message); }
});

// ---- Export ----------------------------------------------------------------------
// Saves a PNG of the whole sheet, or for an endless canvas the area with ink in it
// plus a margin. The dots are the same ones on screen: each tile's dithered dots
// are copied out exactly, then each dot is enlarged to a whole number of pixels.
const MAX_EXPORT_PIXELS = 16_000_000; // the largest canvas an iPad will make
const exportDialog = document.getElementById("exportDialog");
const exportChoice = { scale: 2, colours: "light" };

function exportRegion() {
  const b = contentBounds();
  if (!b || frame) return b;
  // contentBounds keeps a little paper around an endless drawing; make it a bit roomier for a picture.
  const m = 24;
  return { x: b.x - m, y: b.y - m, w: b.w + 2 * m, h: b.h + 2 * m };
}

function syncExport() {
  const b = exportRegion();
  document.querySelectorAll("#exportScale button").forEach((btn) => {
    const k = Number(btn.dataset.scale);
    btn.disabled = !b || b.w * k * b.h * k > MAX_EXPORT_PIXELS;
    btn.classList.toggle("active", k === exportChoice.scale);
    btn.setAttribute("aria-checked", k === exportChoice.scale);
  });
  document.querySelectorAll("#exportColours button").forEach((btn) => {
    const on = btn.dataset.colours === exportChoice.colours;
    btn.classList.toggle("active", on); btn.setAttribute("aria-checked", on);
  });
  document.getElementById("exportDims").textContent = b
    ? `${b.w * exportChoice.scale} × ${b.h * exportChoice.scale} pixels`
    : "Nothing drawn yet.";
  document.getElementById("exportSave").disabled = !b;
}

function openExport() {
  const plain = style.ink === DEFAULT_STYLE.ink && style.paper === DEFAULT_STYLE.paper;
  document.querySelector('#exportColours [data-colours="light"]').textContent = plain ? "Black on white" : "As drawn";
  document.querySelector('#exportColours [data-colours="dark"]').textContent = plain ? "White on black" : "Colours swapped";
  const b = exportRegion();
  if (!b) { showToast("Draw something first, then export it."); return; }
  // Start at the largest size that fits, up to 2×.
  exportChoice.scale = [2, 1].find((k) => b.w * k * b.h * k <= MAX_EXPORT_PIXELS) || 1;
  syncExport();
  exportDialog.classList.add("show");
}
const closeExport = () => exportDialog.classList.remove("show");

function renderExport(b, k, scheme) {
  // Dots at one pixel each, copied straight from the dithered tiles; "dark"
  // swaps the drawing's ink and paper colours.
  const marks = document.createElement("canvas");
  marks.width = b.w; marks.height = b.h;
  const mx = marks.getContext("2d");
  for (let ty = Math.floor(b.y / TILE); ty <= Math.floor((b.y + b.h - 1) / TILE); ty++) {
    for (let tx = Math.floor(b.x / TILE); tx <= Math.floor((b.x + b.w - 1) / TILE); tx++) {
      const t = getTile(tx, ty, false);
      if (!t) continue;
      if (t.dirty) ditherTile(t);
      mx.drawImage(t.canvas, tx * TILE - b.x, ty * TILE - b.y);
    }
  }
  const swap = scheme === "dark";
  mx.globalCompositeOperation = "source-in";
  mx.fillStyle = swap ? style.paper : style.ink; mx.fillRect(0, 0, b.w, b.h);
  const dots = document.createElement("canvas");
  dots.width = b.w; dots.height = b.h;
  const dx = dots.getContext("2d");
  dx.fillStyle = swap ? style.ink : style.paper; dx.fillRect(0, 0, b.w, b.h);
  dx.drawImage(marks, 0, 0);
  if (k === 1) return dots;
  const out = document.createElement("canvas");
  out.width = b.w * k; out.height = b.h * k;
  const ox = out.getContext("2d");
  ox.imageSmoothingEnabled = false;
  ox.drawImage(dots, 0, 0, out.width, out.height);
  return out;
}

async function saveExport() {
  const b = exportRegion();
  if (!b) return;
  const pic = renderExport(b, exportChoice.scale, exportChoice.colours);
  const blob = await new Promise((resolve) => pic.toBlob(resolve, "image/png"));
  const base = (current ? current.name : "Dither").replace(/[\\/:*?"<>|]+/g, " ").trim() || "Dither";
  const file = new File([blob], base + ".png", { type: "image/png" });
  closeExport();
  // On iPad this opens the share sheet, where "Save Image" puts it in Photos.
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: base }); return; }
    catch (err) { if (err && err.name === "AbortError") return; }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = file.name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  showToast("Picture saved");
}

document.getElementById("exportButton").onclick = openExport;
document.getElementById("exportCancel").onclick = closeExport;
document.getElementById("exportSave").onclick = saveExport;
exportDialog.addEventListener("pointerdown", (e) => { if (e.target === exportDialog) closeExport(); });
document.querySelectorAll("#exportScale button").forEach((btn) => {
  btn.onclick = () => { exportChoice.scale = Number(btn.dataset.scale); syncExport(); };
});
document.querySelectorAll("#exportColours button").forEach((btn) => {
  btn.onclick = () => { exportChoice.colours = btn.dataset.colours; syncExport(); };
});

// ---- Texture and colour panel -------------------------------------------------
const INK_COLOURS = ["#000000", "#ffffff", "#e5322d", "#2346d1", "#1f7a4d", "#ff6a13", "#d6338b"];
const PAPER_COLOURS = ["#ffffff", "#121110", "#f3ecdf", "#0e1a3a", "#ffe8e0", "#dfeee4"];
const stylePanel = document.getElementById("stylePanel");
const styleButton = document.getElementById("styleButton");

function chooseStyle(changes) {
  if (!current) return;
  setStyle({ ...style, ...changes });
  syncStylePanel();
  saveStyle();
}
let styleTimer = null;
function saveStyle() {
  // A colour picker sends many changes while it is dragged; save the last one.
  clearTimeout(styleTimer);
  const id = current.id;
  styleTimer = setTimeout(async () => {
    try {
      await api("PATCH", `/${id}`, { style });
      if (current && current.id === id) await api("PUT", `/${id}/thumbnail.png`, await thumbnailBlob(), "image/png");
    } catch (err) { showToast(err.message || "Couldn't save the style."); }
  }, 400);
}

function swatchRow(el, list, key) {
  el.textContent = "";
  for (const c of list) {
    const b = document.createElement("button");
    b.type = "button"; b.dataset.colour = c; b.setAttribute("role", "radio");
    b.style.background = c; b.title = c; b.setAttribute("aria-label", c);
    b.onclick = () => chooseStyle({ [key]: c });
    el.append(b);
  }
  // Any other colour, from the system colour picker.
  const custom = document.createElement("label");
  custom.title = "Other colour";
  const input = document.createElement("input");
  input.type = "color"; input.setAttribute("aria-label", "Other colour");
  input.oninput = () => chooseStyle({ [key]: input.value });
  custom.append(input);
  el.append(custom);
}
swatchRow(document.getElementById("inkChoice"), INK_COLOURS, "ink");
swatchRow(document.getElementById("paperChoice"), PAPER_COLOURS, "paper");

// Each texture button shows a light-to-dark ramp in that texture and the drawing's colours.
function drawTextureSamples() {
  document.querySelectorAll("#textureChoice button").forEach((b) => {
    const c = b.querySelector("canvas");
    const w = 76, h = 56;
    c.width = w; c.height = h;
    const ink = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) ink[y * w + x] = inkFor(0.08 + 0.92 * x / (w - 1));
    paintBits(c.getContext("2d"), textureBits(b.dataset.texture, ink, w, h), w, h, true, colours);
  });
}
function syncStylePanel() {
  drawTextureSamples();
  document.querySelectorAll("#textureChoice button").forEach((b) => {
    const on = b.dataset.texture === style.texture;
    b.classList.toggle("active", on); b.setAttribute("aria-checked", on);
  });
  for (const [id, key] of [["inkChoice", "ink"], ["paperChoice", "paper"]]) {
    const el = document.getElementById(id);
    let matched = false;
    el.querySelectorAll("button").forEach((b) => {
      const on = b.dataset.colour === style[key];
      matched = matched || on;
      b.classList.toggle("active", on); b.setAttribute("aria-checked", on);
    });
    const custom = el.querySelector("label");
    custom.classList.toggle("active", !matched);
    custom.style.background = matched ? "" : style[key];
    custom.querySelector("input").value = style[key];
  }
}
document.querySelectorAll("#textureChoice button").forEach((b) => {
  b.onclick = () => chooseStyle({ texture: b.dataset.texture });
});
function openStylePanel() {
  syncStylePanel();
  stylePanel.hidden = false;
  styleButton.classList.add("active"); styleButton.setAttribute("aria-expanded", "true");
}
function closeStylePanel() {
  stylePanel.hidden = true;
  styleButton.classList.remove("active"); styleButton.setAttribute("aria-expanded", "false");
}
styleButton.onclick = () => (stylePanel.hidden ? openStylePanel() : closeStylePanel());
// Touching the drawing (or anything else) puts the panel away.
document.addEventListener("pointerdown", (e) => {
  if (!stylePanel.hidden && !stylePanel.contains(e.target) && !styleButton.contains(e.target)) closeStylePanel();
}, true);

// ---- Version -------------------------------------------------------------------
// The page carries the version it was built from. A Home Screen app can sit in
// the background for days, so when it comes back to the front it asks for the
// current version and, if there is a newer one, saves and reloads into it.
const BUILD = Number(document.querySelector('meta[name="dither-build"]').content) || 0;
document.getElementById("appVersion").textContent = BUILD
  ? "Version " + new Date(BUILD * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
  : "";
async function reloadIfUpdated() {
  if (drawingId !== null) return; // never in the middle of a stroke
  try {
    const { build } = await (await fetch("/version", { cache: "no-store" })).json();
    if (build && BUILD && build !== BUILD) { await saveNow(); location.reload(); }
  } catch (err) { /* offline: keep going on this version */ }
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reloadIfUpdated(); });

// ---- Settings window -------------------------------------------------------------
const settingsDialog = document.getElementById("settingsDialog");
function syncSettings() {
  document.querySelectorAll("[data-theme-choice]").forEach((b) => {
    const on = b.dataset.themeChoice === settings.theme;
    b.classList.toggle("active", on); b.setAttribute("aria-checked", on);
  });
  document.getElementById("pressureSwitch").setAttribute("aria-checked", settings.pressure);
  document.getElementById("tapUndoSwitch").setAttribute("aria-checked", settings.tapUndo);
}
document.querySelectorAll("[data-theme-choice]").forEach((b) => {
  b.onclick = () => { settings.theme = b.dataset.themeChoice; saveSettings(); applyTheme(); syncSettings(); };
});
document.getElementById("pressureSwitch").onclick = () => { settings.pressure = !settings.pressure; saveSettings(); syncSettings(); };
document.getElementById("tapUndoSwitch").onclick = () => { settings.tapUndo = !settings.tapUndo; saveSettings(); syncSettings(); };
document.getElementById("settingsButton").onclick = () => { syncSettings(); settingsDialog.classList.add("show"); };
const closeSettings = () => settingsDialog.classList.remove("show");
document.getElementById("settingsDone").onclick = closeSettings;
settingsDialog.addEventListener("pointerdown", (e) => { if (e.target === settingsDialog) closeSettings(); });

// ---- Start ----------------------------------------------------------------
// Let the splash paint its first frame before the heavier start-up work runs,
// then fade it once both the app and the splash animation are ready.
requestAnimationFrame(() => setTimeout(async () => {
  resize();
  requestAnimationFrame(render);
  await showGallery();
  splashReady.then(hideSplash);
}, 0));
