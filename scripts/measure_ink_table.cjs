// Measures INK_FOR_SHARE in static/dither.js: for each share of black dots from
// 0 to 1 in 64 steps, the ink that Dither's own Atkinson dithering needs to
// produce that share on a flat area. The first and last entries are where the
// dots start and where they close into solid black; inkFor itself returns
// exactly 0 and 1 for no density and full density.
//
// Run from the repo root: node system/apps/dither/scripts/measure_ink_table.cjs
// and paste the printed table over INK_FOR_SHARE.
"use strict";
const fs = require("fs");
const path = require("path");

const source = fs.readFileSync(path.join(__dirname, "../src/dither/assets/static/dither.js"), "utf8");
const atkinson = new Function(source + "\nreturn atkinson;")();

const LEVELS = 2048, SIDE = 160, STEPS = 64;
const share = new Float64Array(LEVELS + 1);
for (let k = 0; k <= LEVELS; k++) {
  const ink = new Float32Array(SIDE * SIDE).fill(k / LEVELS);
  const bits = atkinson(ink, SIDE, SIDE);
  let black = 0;
  for (const b of bits) black += b;
  share[k] = black / bits.length;
  if (k > 0) share[k] = Math.max(share[k], share[k - 1]);
}
const table = [];
for (let s = 0; s <= STEPS; s++) {
  const want = s / STEPS;
  // The ends are the last ink that still shows no dots and the first that is
  // solid black, so the steps next to them run all the way to empty and to solid.
  if (want <= 0) { let k = 0; while (share[k + 1] <= 0) k++; table.push(k / LEVELS); continue; }
  if (want >= 1) { let k = LEVELS; while (share[k - 1] >= 1) k--; table.push(k / LEVELS); continue; }
  let k = 0;
  while (k < LEVELS && share[k + 1] < want) k++;
  const a = share[k], b = share[k + 1];
  table.push((k + (b > a ? (want - a) / (b - a) : 0)) / LEVELS);
}
const lines = [];
for (let i = 0; i < table.length; i += 8) lines.push("  " + table.slice(i, i + 8).map((v) => v.toFixed(4)).join(", ") + ",");
process.stdout.write("const INK_FOR_SHARE = [\n" + lines.join("\n") + "\n];\n");
