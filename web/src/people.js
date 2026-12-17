// People in front of the corner. The iPhone sits on the projector, so it sees the corner from
// almost where the light comes from: where a person covers the wall in the camera's picture is
// where the projector's light would land on them. So, with the camera fitted to the walls:
//   - that area is kept dark (no mural on the person), and
//   - the mural's drawings move out of it, gathering around the person's outline, and drift back
//     home when they leave.
// The person's outline (a mask over the camera's picture) comes from Apple Vision in Zones.app,
// or from the simulated room.
import { apply, invert, solve } from "./homography.js";

const CELL = 2;          // cm: the size of a square in the grid that says where people are
const DARK = [5, 10];    // cm outside the outline: fully dark up to the first, fading out by the second
const CLEAR = DARK[1] + 1; // cm: how far the drawings keep from a person's outline (clear of the dark edge)
const FADE_S = 0.4;      // seconds a spot stays "occupied" after a person leaves it (covers the camera's lag)
const GLIDE_S = 0.25;    // how quickly drawings glide to where they're going (seconds, roughly)

// ---- Fitting the camera to the walls ---------------------------------------------------------
const MIN_DOTS = 5;      // dots a wall needs found, to fit the camera to it
const INLIER = 6;       // cm: how close a dot must land to a candidate fit to count as agreeing with it
const FOLD_GAP = 5;      // cm: how far apart the two walls' fits may put the fold
// The dots the projector shows, one at a time, for the camera to find: nine on each wall, spread
// out near its edges, and three on the fold itself, which both walls share. The fold's dots are
// what make the two walls meet in the fit from any camera angle; without them each wall's fit
// has to reach out to the corner on its own, and from a close or slanted camera they can miss.
export function calibrationDots(c) {
  const dots = [], V = [0.1, 0.5, 0.9];
  for (const [wall, x0, w] of [["left", 0, c.left.width], ["right", c.left.width, c.right.width]]) {
    for (const v of V) for (const u of [0.1, 0.5, 0.9]) dots.push({ wall, x: x0 + u * w, y: v * c.height });
  }
  for (const v of V) dots.push({ wall: "fold", x: c.left.width, y: v * c.height });
  return dots;
}

// A picture's brightness, pixel by pixel (ImageData in, Float32Array out).
export function brightness(img) {
  const out = new Float32Array(img.width * img.height), d = img.data;
  for (let i = 0; i < out.length; i++) out[i] = 0.3 * d[i * 4] + 0.59 * d[i * 4 + 1] + 0.11 * d[i * 4 + 2];
  return { w: img.width, h: img.height, data: out };
}

// Where a dot appeared: compares the camera's picture with the dot on (lit) and off (dark).
// people (optional): the person mask, whose pixels are ignored (someone moving isn't a dot).
// Returns its center in the picture (0..1), or { miss } saying why nothing lit up as one small, clear spot.
// area (optional): where the projector's picture is in the camera's picture (findArea); only
// there can a dot be.
export function findDot(dark, lit, { people, area } = {}) {
  const { w, h } = lit, d = new Float32Array(w * h);
  // A person, and a margin around them (Vision's outline lags and misses hair and edges).
  const person = people ? (x, y) => {
    const mx = Math.floor(x * people.w / w), my = Math.floor(y * people.h / h);
    for (const [j, k] of [[0, 0], [-3, 0], [3, 0], [0, -3], [0, 3]]) {
      const qx = mx + j, qy = my + k;
      if (qx >= 0 && qy >= 0 && qx < people.w && qy < people.h && people.data[qy * people.w + qx] > 60) return true;
    }
    return false;
  } : () => false;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { // a little blur, against single noisy pixels
    if (person(x, y) || (area && !area[y * w + x])) continue;
    let s = 0;
    for (let k = -1; k <= 1; k++) for (let j = -1; j <= 1; j++) { const i = (y + k) * w + x + j; s += lit.data[i] - dark.data[i]; }
    d[y * w + x] = s / 9;
  }
  let best = 0, at = -1;
  for (let i = 0; i < d.length; i++) if (d[i] > best) { best = d[i]; at = i; }
  if (best < 20) return { miss: "too faint", strength: Math.round(best) };
  const bx = at % w, by = Math.floor(at / w), R = Math.round(w * 0.05);
  let sx = 0, sy = 0, s = 0, near = 0, all = 0;
  for (let i = 0; i < d.length; i++) {
    if (d[i] < best * 0.5) continue;
    const x = i % w, y = Math.floor(i / w);
    all++;
    if (Math.abs(x - bx) <= R && Math.abs(y - by) <= R) near++;
  }
  if (near / all < 0.8) return { miss: "light changed in more than one place", strength: Math.round(best), clean: +(near / all).toFixed(2) };
  for (let y = Math.max(0, by - R); y <= Math.min(h - 1, by + R); y++) {
    for (let x = Math.max(0, bx - R); x <= Math.min(w - 1, bx + R); x++) {
      const v = d[y * w + x] - best * 0.4;
      if (v > 0) { sx += v * x; sy += v * y; s += v; }
    }
  }
  return { x: (sx / s + 0.5) / w, y: (sy / s + 0.5) / h, strength: Math.round(best) };
}

// Where the projector's picture lands in the camera's picture: what lit up when the whole corner
// went from black to white (with a margin). Returns a 0/1 map over the picture (its .strength:
// how much brighter the picture got), or null.
export function findArea(dark, lit) {
  const { w, h } = lit, d = new Float32Array(w * h);
  let best = 0;
  for (let i = 0; i < d.length; i++) { d[i] = lit.data[i] - dark.data[i]; if (d[i] > best) best = d[i]; }
  if (best < 20) return null;
  const on = new Uint8Array(w * h), R = Math.round(w * 0.01);
  let count = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (d[y * w + x] < best * 0.3) continue;
    count++;
    for (let k = -R; k <= R; k++) for (let j = -R; j <= R; j++) { const qx = x + j, qy = y + k; if (qx >= 0 && qy >= 0 && qx < w && qy < h) on[qy * w + qx] = 1; }
  }
  on.strength = Math.round(best); // how much brighter it got, at most
  return count > w * h * 0.01 ? on : null;
}

// The best flat mapping taking each src point to its dst point (4 or more pairs, least squares).
export function fitHomography(src, dst) {
  const S = 100; // corner space is in cm: scaled down while solving, to keep the numbers even
  const A = [], b = [];
  src.forEach(({ x, y }, i) => {
    const u = dst[i].x / S, v = dst[i].y / S;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  });
  const At = A[0].map((_, c) => A.map(r => r[c]));
  const h = solve(At.map(r => At.map(c => r.reduce((s, v, k) => s + v * c[k], 0))), At.map(r => r.reduce((s, v, k) => s + v * b[k], 0)));
  return [h[0] * S, h[1] * S, h[2] * S, h[3] * S, h[4] * S, h[5] * S, h[6], h[7], 1];
}

// The camera's fit from the dots it found: for each wall, camera picture (0..1) to corner space (cm).
export function fitCamera(found, c) {
  const fit = { size: { left: c.left.width, right: c.right.width, height: c.height } };
  let sum = 0, n = 0;
  const off = (H, p) => { const q = apply(H, p.cam); return Math.hypot(q.x - p.dot.x, q.y - p.dot.y); };
  for (const wall of ["left", "right"]) {
    let pts = found.filter(f => f.dot.wall === wall || f.dot.wall === "fold");
    const shown = calibrationDots(c).filter(d => d.wall === wall || d.wall === "fold").length;
    // Four dots always fit exactly, even wrong ones (three in a line): it takes five to be sure.
    if (pts.length < MIN_DOTS) return { failed: `the camera saw only ${pts.length} of the ${shown} dots on the ${c[wall].name.toLowerCase()}` };
    // Dots found in the wrong place (a reflection: two glossy walls meeting at a corner throw a
    // dot's light straight back to a camera by the projector, so it shows up at the fold; or
    // someone moving) would pull the fit. Every four dots make a candidate fit; the one most other
    // dots agree with (within INLIER cm) wins, and the fit is redone from those dots alone. Several
    // bad dots can be thrown out this way, not just the worst one.
    let best = pts;
    if (pts.length > MIN_DOTS) {
      let bestCount = 0, bestErr = Infinity;
      const n = pts.length;
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) for (let k = j + 1; k < n; k++) for (let l = k + 1; l < n; l++) {
        const four = [pts[i], pts[j], pts[k], pts[l]];
        let Hc;
        try { Hc = fitHomography(four.map(p => p.cam), four.map(p => p.dot)); } catch { continue; }
        if (!Hc.every(Number.isFinite)) continue;
        // Refined: refit from the dots that agree, and ask again who agrees, until it settles.
        let agree = pts.filter(p => off(Hc, p) < INLIER);
        for (let r = 0; r < 4 && agree.length >= 4; r++) {
          const Hr = fitHomography(agree.map(p => p.cam), agree.map(p => p.dot)), again = pts.filter(p => off(Hr, p) < INLIER);
          if (again.length <= agree.length) break;
          agree = again; Hc = Hr;
        }
        const err = agree.reduce((s, p) => s + off(Hc, p), 0);
        if (agree.length > bestCount || (agree.length === bestCount && err < bestErr)) { bestCount = agree.length; bestErr = err; best = agree; }
      }
      if (best.length < MIN_DOTS) return { failed: `the dots on the ${c[wall].name.toLowerCase()} don't agree with each other (reflections?)` };
    }
    pts = best;
    fit[wall] = fitHomography(pts.map(p => p.cam), pts.map(p => p.dot));
    fit.dropped = (fit.dropped || 0) + found.filter(f => f.dot.wall === wall || f.dot.wall === "fold").length - pts.length;
    for (const p of pts) { sum += off(fit[wall], p) ** 2; n++; }
  }
  if (Math.sqrt(sum / n) > 6) return { failed: `the dots the camera found don't line up (off by ${Math.sqrt(sum / n).toFixed(0)} cm)` };
  fit.error = Math.sqrt(sum / n);
  const wrong = implausible(fit, c);
  return wrong ? { failed: wrong } : fit;
}

// A fit can match its dots and still be nonsense. In the camera's picture, each wall should be a
// sensible four-sided shape of a reasonable size, and the two walls should meet along the fold.
export function implausible(fit, c) {
  const L = c.left.width, R = c.right.width, H = c.height, cam = p => cornerToCamera(fit, c, p);
  const walls = { left: [[0, 0], [L - 0.01, 0], [L - 0.01, H], [0, H]], right: [[L + 0.01, 0], [L + R, 0], [L + R, H], [L + 0.01, H]] };
  for (const [wall, corners] of Object.entries(walls)) {
    const q = corners.map(([x, y]) => cam({ x, y }));
    let area = 0, turns = 0;
    for (let i = 0; i < 4; i++) {
      const a = q[i], b = q[(i + 1) % 4], d = q[(i + 2) % 4];
      area += a.x * b.y - b.x * a.y;
      turns += Math.sign((b.x - a.x) * (d.y - b.y) - (b.y - a.y) * (d.x - b.x));
    }
    if (Math.abs(turns) !== 4) return `the ${c[wall].name.toLowerCase()} came out twisted`;
    if (Math.abs(area / 2) < 0.01) return `the ${c[wall].name.toLowerCase()} came out too small to be right`;
    if (q.some(p => p.x < -0.5 || p.x > 1.5 || p.y < -0.5 || p.y > 1.5)) return `the ${c[wall].name.toLowerCase()} came out far outside the picture`;
  }
  // On the wall, in cm (so it reads the same from a near or far camera): where the left wall's fit
  // puts the fold, taken through the right wall's fit, should land back on the fold.
  const gap = Math.max(...[0, H / 2, H].map(y => { const q = apply(fit.right, cam({ x: L - 0.01, y })); return Math.hypot(q.x - L, q.y - y); }));
  return gap > FOLD_GAP ? `the two walls don't meet at the fold (${gap.toFixed(0)} cm apart)` : null;
}

// ---- Has the camera moved since it was fitted? -------------------------------------------------
// A fit holds a small picture of what the camera saw with the projector dark (its edges: the room,
// the door, the corner), and later pictures are compared with it, shifted a little each way. If
// the room lines up best shifted, the camera has moved (a bump, or put somewhere else).
const LOOK = { w: 80, h: 45 };
function edgesOf(frame) {
  const { w, h, data } = frame, sx = w / LOOK.w, sy = h / LOOK.h, small = new Float32Array(LOOK.w * LOOK.h);
  for (let y = 0; y < LOOK.h; y++) for (let x = 0; x < LOOK.w; x++) {
    let s = 0, n = 0;
    for (let k = Math.floor(y * sy); k < Math.floor((y + 1) * sy); k++) for (let j = Math.floor(x * sx); j < Math.floor((x + 1) * sx); j++) { s += data[k * w + j]; n++; }
    small[y * LOOK.w + x] = s / (n || 1);
  }
  const e = new Uint8Array(LOOK.w * LOOK.h);
  let max = 1;
  const g = new Float32Array(e.length);
  for (let y = 1; y < LOOK.h - 1; y++) for (let x = 1; x < LOOK.w - 1; x++) {
    const i = y * LOOK.w + x, v = Math.abs(small[i + 1] - small[i - 1]) + Math.abs(small[i + LOOK.w] - small[i - LOOK.w]);
    g[i] = v; if (v > max) max = v;
  }
  for (let i = 0; i < e.length; i++) e[i] = Math.round(Math.min(1, g[i] / max * 2) * 255);
  return e;
}
// What to keep with a fit: the edges of a frame from grab() (as text, so it saves as JSON).
export const lookOf = frame => btoa(String.fromCharCode(...edgesOf(frame)));
// How far the camera seems to have moved since look was kept: { dx, dy } in % of the picture's
// width and height (0, 0: it hasn't), and how much better that shift lines up than none (0..1).
export function cameraShift(look, frame) {
  const a = Uint8Array.from(atob(look), ch => ch.charCodeAt(0)), b = edgesOf(frame), S = 6;
  const score = (dx, dy) => {
    let s = 0, n = 0;
    for (let y = S; y < LOOK.h - S; y++) for (let x = S; x < LOOK.w - S; x++) { const p = a[y * LOOK.w + x], q = b[(y + dy) * LOOK.w + x + dx]; s += p * q; n += p * p + q * q; }
    return n ? 2 * s / n : 0; // 1: identical edges
  };
  let best = { dx: 0, dy: 0, s: score(0, 0) };
  const still = best.s;
  for (let dy = -S; dy <= S; dy++) for (let dx = -S; dx <= S; dx++) { const v = score(dx, dy); if (v > best.s) best = { dx, dy, s: v }; }
  return { dx: best.dx / LOOK.w * 100, dy: best.dy / LOOK.h * 100, gain: best.s - still, match: still };
}

// Corner space (cm) to the camera's picture (0..1), through a fit.
export function cornerToCamera(fit, c, p) {
  return apply(invert(p.x <= c.left.width ? fit.left : fit.right), p);
}

// ---- Where people are, on the corner ---------------------------------------------------------
// Each update takes the person mask (over the camera picture: { w, h, data: 0..255 }) and gives:
//   cols, rows, cell: the grid over corner space;
//   sdf: each square's distance (cm) to the nearest person's outline, negative inside a person;
//   shield: how dark to keep each square (0..255), for the projector;
//   area: how much of the corner people cover (0..1).
export function createPresence() {
  let key = "", lookup = null, cols = 0, rows = 0, presence = null;

  function prepare(mask, fit, c) {
    const k = JSON.stringify([mask.w, mask.h, fit.left, fit.right, c.left.width, c.right.width, c.height]);
    if (k === key) return;
    key = k;
    cols = Math.ceil((c.left.width + c.right.width) / CELL); rows = Math.ceil(c.height / CELL);
    lookup = new Int32Array(cols * rows).fill(-1);
    presence = new Float32Array(cols * rows);
    const inv = { left: invert(fit.left), right: invert(fit.right) };
    for (let r = 0; r < rows; r++) for (let q = 0; q < cols; q++) {
      const x = (q + 0.5) * CELL, y = (r + 0.5) * CELL, cam = apply(x <= c.left.width ? inv.left : inv.right, { x, y });
      if (cam.x >= 0 && cam.x < 1 && cam.y >= 0 && cam.y < 1) lookup[r * cols + q] = Math.floor(cam.y * mask.h) * mask.w + Math.floor(cam.x * mask.w);
    }
  }

  function update(mask, fit, c, dt) {
    prepare(mask, fit, c);
    const fall = dt / FADE_S, inside = new Uint8Array(cols * rows);
    let covered = 0;
    for (let i = 0; i < presence.length; i++) {
      const seen = lookup[i] >= 0 ? mask.data[lookup[i]] / 255 : 0;
      presence[i] = Math.max(seen, presence[i] - fall); // appears at once, lingers a moment
      if (presence[i] > 0.5) { inside[i] = 1; covered++; }
    }
    const sdf = signedDistance(inside, cols, rows), shield = new Uint8Array(cols * rows);
    for (let i = 0; i < sdf.length; i++) shield[i] = 255 * Math.min(1, Math.max(0, (DARK[1] - sdf[i]) / (DARK[1] - DARK[0])));
    return { cols, rows, cell: CELL, sdf, shield, area: covered / (cols * rows) };
  }
  return { update };
}

// Distance (cm) from each square to the nearest outline: positive outside people, negative inside.
function signedDistance(inside, cols, rows) {
  const out = chamfer(inside, cols, rows, 1), into = chamfer(inside, cols, rows, 0), sdf = new Float32Array(cols * rows);
  for (let i = 0; i < sdf.length; i++) sdf[i] = (inside[i] ? -into[i] + 0.5 : out[i] - 0.5) * CELL;
  return sdf;
}
// Distance (in squares) to the nearest square whose `inside` equals `target` (two-pass chamfer).
function chamfer(inside, cols, rows, target) {
  const BIG = 1e6, d = new Float32Array(cols * rows), D = Math.SQRT2;
  for (let i = 0; i < d.length; i++) d[i] = inside[i] === target ? 0 : BIG;
  const relax = (i, j, cost) => { if (d[j] + cost < d[i]) d[i] = d[j] + cost; };
  for (let r = 0; r < rows; r++) for (let q = 0; q < cols; q++) {
    const i = r * cols + q;
    if (q > 0) relax(i, i - 1, 1);
    if (r > 0) { relax(i, i - cols, 1); if (q > 0) relax(i, i - cols - 1, D); if (q < cols - 1) relax(i, i - cols + 1, D); }
  }
  for (let r = rows - 1; r >= 0; r--) for (let q = cols - 1; q >= 0; q--) {
    const i = r * cols + q;
    if (q < cols - 1) relax(i, i + 1, 1);
    if (r < rows - 1) { relax(i, i + cols, 1); if (q < cols - 1) relax(i, i + cols + 1, D); if (q > 0) relax(i, i + cols - 1, D); }
  }
  return d;
}

// ---- Making way ------------------------------------------------------------------------------
// objects: [{ key, x, y, r }] (home and size, cm). moves: { key: [dx, dy] }, carried from one
// frame to the next and returned. field: the latest presence, or null when no one is tracked
// (then everything drifts home).
// hold: { x, y, r } or null: drawings within r of it stay where they are (what a hand is pointing at
// doesn't run away from it).
export function makeWay(objects, field, c, moves, dt, hold = null) {
  const W = c.left.width + c.right.width, H = c.height;
  const sdfAt = (x, y) => {
    const gx = Math.min(field.cols - 1.001, Math.max(0, x / field.cell - 0.5)), gy = Math.min(field.rows - 1.001, Math.max(0, y / field.cell - 0.5));
    const q = Math.floor(gx), r = Math.floor(gy), fx = gx - q, fy = gy - r, s = field.sdf, i = r * field.cols + q;
    return (s[i] * (1 - fx) + s[i + 1] * fx) * (1 - fy) + (s[i + field.cols] * (1 - fx) + s[i + field.cols + 1] * fx) * fy;
  };
  // On the walls, at least half its size in; or further, when it says so (edge, cm).
  const clamp = (p, o) => { const m = Math.max(o.r * 0.5, o.edge || 0); return { x: Math.min(W - m, Math.max(m, p.x)), y: Math.min(H - m, Math.max(m, p.y)) }; };
  // Out of a person: step along the distance's slope until far enough from their outline.
  const pushOut = (p, o) => {
    const need = o.r + CLEAR;
    for (let k = 0; k < 40; k++) {
      const d = sdfAt(p.x, p.y);
      if (d >= need) break;
      const gx = sdfAt(p.x + 1, p.y) - sdfAt(p.x - 1, p.y), gy = sdfAt(p.x, p.y + 1) - sdfAt(p.x, p.y - 1), n = Math.hypot(gx, gy);
      if (n < 1e-6) break;
      p = clamp({ x: p.x + gx / n * (need - d + 0.5), y: p.y + gy / n * (need - d + 0.5) }, o);
    }
    return p;
  };
  const targets = objects.map(o => (field ? pushOut({ x: o.x, y: o.y }, o) : { x: o.x, y: o.y }));
  // Drawings that had to move shouldn't pile up on each other: nudge them apart, then out of people again.
  if (field) for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < objects.length; i++) for (let j = i + 1; j < objects.length; j++) {
      const a = targets[i], b = targets[j], mi = a.x !== objects[i].x || a.y !== objects[i].y, mj = b.x !== objects[j].x || b.y !== objects[j].y;
      if (!mi && !mj) continue;
      const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 0.01, want = (objects[i].r + objects[j].r) * 0.8;
      if (d >= want) continue;
      const push = (want - d) / (mi && mj ? 2 : 1), ux = dx / d, uy = dy / d;
      if (mi) targets[i] = clamp({ x: a.x - ux * push, y: a.y - uy * push }, objects[i]);
      if (mj) targets[j] = clamp({ x: b.x + ux * push, y: b.y + uy * push }, objects[j]);
    }
    targets.forEach((t, i) => { if (t.x !== objects[i].x || t.y !== objects[i].y) targets[i] = pushOut(t, objects[i]); });
  }
  const k = 1 - Math.exp(-dt / GLIDE_S), next = {};
  objects.forEach((o, i) => {
    const [mx, my] = moves[o.key] || [0, 0];
    if (hold && Math.hypot(o.x + mx - hold.x, o.y + my - hold.y) < hold.r) { if (mx || my) next[o.key] = [mx, my]; return; }
    const tx = targets[i].x - o.x, ty = targets[i].y - o.y;
    const nx = mx + (tx - mx) * k, ny = my + (ty - my) * k;
    if (Math.abs(nx) > 0.05 || Math.abs(ny) > 0.05 || tx || ty) next[o.key] = [nx, ny];
  });
  return next;
}

// ---- Pointing with the index finger ---------------------------------------------------------
// hands: from Apple Vision, each { wrist, indexMCP, indexPIP, indexTip, middleTip, ... : [x, y] }
// in the camera's picture (0..1). A hand points when its index finger is straight and the other
// fingers are folded in.
const pt = (h, k) => h[k] && { x: h[k][0], y: h[k][1] };
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
// Seen from the projector, a player pointing at the wall points away from the camera, so the
// finger can look very short: it's judged against the hand itself, not the picture.
export function isPointing(h) {
  const wrist = pt(h, "wrist"), mcp = pt(h, "indexMCP"), pip = pt(h, "indexPIP"), tip = pt(h, "indexTip");
  if (!mcp || !tip || dist(mcp, tip) < 0.002) return false;
  if (pip && dist(mcp, tip) > 0.02) { // the index finger is straight (when it's long enough to tell)
    const a = { x: pip.x - mcp.x, y: pip.y - mcp.y }, b = { x: tip.x - pip.x, y: tip.y - pip.y };
    if ((a.x * b.x + a.y * b.y) / (Math.hypot(a.x, a.y) * Math.hypot(b.x, b.y) || 1) < 0.7) return false;
  }
  if (wrist) { // and reaches well past the other fingers, which are folded
    const reach = dist(wrist, tip);
    for (const k of ["middleTip", "ringTip", "littleTip"]) { const f = pt(h, k); if (f && dist(wrist, f) > reach * 0.85) return false; }
  }
  return true;
}

// A point in the camera's picture (0..1) to where it lies on the walls (cm), or null.
// past: how far past the walls' outer edges (cm) still counts, as if the walls carried on; such a
// point is returned where it is, not brought back to the edge.
export function cameraToCorner(fit, c, q, past = 0) {
  const L = c.left.width, R = c.right.width, H = c.height;
  // Each wall's fit, with a few cm of give at the fold and the outer edges: right at the corner the
  // two fits differ by a little, and a point there mustn't fall between them onto neither wall.
  const T = 3, out = Math.max(T, past), up = Math.max(10, past), inY = p => p.y >= -up && p.y <= H + up, a = apply(fit.left, q), b = apply(fit.right, q);
  const onLeft = inY(a) && a.x >= -out && a.x <= L + T, onRight = inY(b) && b.x >= L - T && b.x <= L + R + out;
  const p = onLeft && (a.x <= L || !onRight) ? a : onRight ? b : null;
  return p && (past ? { x: p.x, y: p.y } : { x: Math.min(L + R, Math.max(0, p.x)), y: p.y });
}

// Where a pointing hand aims: along its index finger (knuckle to tip, carried on past the tip).
// Seen from the camera, that line runs through the spot the finger points at; how far along it,
// one camera can't tell, so it takes the pickable thing the line passes closest to (relative to
// its size). Returns { from, to, scene }: the line on the walls (corner cm), ending at that thing
// (scene: its id) or where it leaves the walls (scene: null); null if it never meets a wall.
// tip, dir: the fingertip and the finger's direction in the camera's picture (dir a unit vector).
export function aimOf(tip, dir, fit, c, scenes) {
  let from = null, to = null, best = null, bestScore = 1;
  for (let s = 0; s < 1.5; s += 0.005) {
    const q = { x: tip.x + dir.x * s, y: tip.y + dir.y * s };
    if (q.x < 0 || q.x > 1 || q.y < 0 || q.y > 1) break;
    const p = cameraToCorner(fit, c, q);
    if (!p) { if (from) break; continue; }
    from ||= p;
    to = p;
    for (const sc of scenes) { const score = dist(sc, p) / sc.r; if (score < bestScore) { bestScore = score; best = sc; } }
  }
  if (best) return { from, to: { x: best.x, y: best.y }, scene: best.id };
  return from && { from, to, scene: null };
}

// ---- Steady pointing ----------------------------------------------------------------------------
// A One Euro filter (Casiez et al., 2012): smooths a jittery value a lot while it's still and
// little while it moves fast, so the cursor is calm yet doesn't lag behind a quick move.
function oneEuro(minCutoff, beta, dCutoff = 1) {
  let x = null, dx = 0, last = 0;
  const alpha = (cutoff, dt) => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));
  return (value, t) => {
    if (x === null) { x = value; last = t; return x; }
    const dt = Math.max(1e-3, t - last); last = t;
    const d = (value - x) / dt;
    dx += alpha(dCutoff, dt) * (d - dx);
    x += alpha(minCutoff + beta * Math.abs(dx), dt) * (value - x);
    return x;
  };
}

const HOLD_S = 0.35;  // a pointing hand lost for less than this is still pointing (Vision misses frames)
const SIDE_ON = 0.06;  // a hand's wrist-to-fingertip length (fraction of the picture) when seen side on
const REACH_CM = 12;   // the shadow cursor sits this far (on the wall) out ahead of the fingertip, along the finger,
                      // so it's clear of the hand and arm (which make the drawings move away)

// Follows one pointing hand from frame to frame and turns it into a steady place on the walls.
// mode "shadow": the cursor is the fingertip's shadow. The camera sits on the projector, so the
// spot on the wall right behind the fingertip, as the camera sees it, is where its shadow falls;
// the cursor is a little way out ahead of that, along the finger: put it on a drawing to pick it. mode "aim": along the finger, as aimOf.
// update({ hands, fit, c, t (seconds), mode, picks }) returns { mode, cursor, from, to, scene } or null.
export function createPointer() {
  let fx, fy, fdx, fdy, fwx, fwy, fhl, lastTip = null, lastSeen = -Infinity, last = null;
  const reset = () => { fx = oneEuro(1.0, 0.03); fy = oneEuro(1.0, 0.03); fdx = oneEuro(1.5, 0.3); fdy = oneEuro(1.5, 0.3); fwx = oneEuro(1.5, 0.3); fwy = oneEuro(1.5, 0.3); fhl = oneEuro(1, 0.1); lastTip = null; last = null; };
  reset();
  return function update({ hands, fit, c, t, mode = "shadow", picks = [] }) {
    if (!fit) { reset(); return null; }
    // The pointing hand; while it flickers out of the pointing pose, the hand nearest where it was.
    let hand = hands.filter(isPointing).sort((a, b) => (lastTip ? dist(pt(a, "indexTip"), lastTip) - dist(pt(b, "indexTip"), lastTip) : 0))[0];
    if (!hand && lastTip && t - lastSeen < HOLD_S) hand = hands.filter(h => pt(h, "indexTip") && pt(h, "indexMCP") && dist(pt(h, "indexTip"), lastTip) < 0.08)[0];
    if (!hand) {
      if (t - lastSeen < HOLD_S) return last; // a missed frame or two: stay put
      reset(); return null;
    }
    // Another hand took over (far from where the last one was): start its smoothing afresh, so
    // the cursor jumps to it instead of sweeping across the wall and over the drawings between.
    if (lastTip && dist(pt(hand, "indexTip"), lastTip) > 0.12) reset();
    const tip = pt(hand, "indexTip"), mcp = pt(hand, "indexMCP"), len = dist(mcp, tip) || 1e-3;
    lastTip = tip; lastSeen = t;
    // Smooth the finger in the camera's picture: its tip, and its direction.
    let dx = fdx((tip.x - mcp.x) / len, t), dy = fdy((tip.y - mcp.y) / len, t);
    const n = Math.hypot(dx, dy) || 1; dx /= n; dy /= n;
    const sTip = { x: fx(tip.x, t), y: fy(tip.y, t) };
    if (mode === "aim") {
      const a = aimOf(sTip, { x: dx, y: dy }, fit, c, picks);
      last = a && { mode, cursor: null, ...a };
      return last;
    }
    // Out ahead of the fingertip along the hand (wrist to fingertip: longer, so steadier, than the
    // finger alone), the full reach for a hand seen side on, less as it points away from the
    // camera; pointing straight at the wall, the fingertip's own shadow is already on the spot.
    const wrist = pt(hand, "wrist") || mcp, hl = dist(wrist, tip), hx = fwx((tip.x - wrist.x) / (hl || 1), t), hy = fwy((tip.y - wrist.y) / (hl || 1), t);
    // Near a wall's outer edge, the spot ahead (and a little of the fingertip) is past it: that
    // only gives the direction, so it counts; the cursor itself is kept on the walls.
    const shadow = cameraToCorner(fit, c, sTip, REACH_CM), ahead = cameraToCorner(fit, c, { x: sTip.x + hx * 0.05, y: sTip.y + hy * 0.05 }, 80);
    if (!shadow || !ahead) { last = null; return null; }
    const wl = dist(shadow, ahead) || 1, W = c.left.width + c.right.width, out = REACH_CM * Math.min(1, fhl(hl, t) / SIDE_ON);
    const cursor = { x: Math.min(W, Math.max(0, shadow.x + (ahead.x - shadow.x) / wl * out)), y: Math.min(c.height, Math.max(0, shadow.y + (ahead.y - shadow.y) / wl * out)) };
    const over = picks.filter(p => dist(p, cursor) < p.r).sort((a, b) => dist(a, cursor) - dist(b, cursor))[0];
    last = { mode, cursor, from: null, to: null, scene: over?.id || null };
    return last;
  };
}
