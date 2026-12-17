// The game around the hunt (mural.js), in three phases:
//   "intro":    the north wall introduces the game, in three pages, while the east wall shows the
//               scoreboard. The pages teach by doing: the first is started by pointing and holding,
//               the second is a practice round, the third explains the trail and the clock.
//   "hunt":     the hunt itself, with a small clock at the north wall's top left. It starts when
//               the compass is reached and stops at the treasure.
//   "initials": the east wall asks for the players' initials, picked by pointing. Saving them goes
//               back to the intro, with the new time marked on the scoreboard.
// Panels are laid out on a 110 x 110 square, scaled to fit their wall.
import { SCENES, TIMER, DWELL, NOPE_MS, INK, newHunt, hold, huntHeld, reachNext, stepBack, pickables, muralObjects, drawMural, drawFinale, drawCharacter, trail, poster, pointerMarks, title } from "./mural.js";
import { formatTime, ordinal, placeOf } from "./scores.js";

const PAGES = 3;
const CELEBRATE_MS = 4500;  // the treasure's celebration, before the initials
const IDLE_INTRO_MS = 45000;    // the intro goes back to its first page when nobody has pointed for this long
const IDLE_INITIALS_MS = 60000; // and the initials give up: they save what's been typed, if anything
const LEAVE_CM = 8, LEAVE_MS = 1500; // after a page turns, a hand still in place doesn't pick right away
const ROWS = 8;             // the scoreboard's
const LETTERS = 3;
const PANEL_SCALE = 0.85;   // the size of the intro, the scoreboard and the initials, against filling their wall
const KEYS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ", "DEL", "OK"], COLS = 7;

// The practice round: who's on the poster, and the three to choose from.
const PRACTICE = { base: "mermaid", acc: "pirateHat" };
const PRACTICE_SET = [{ base: "mermaid", x: 25 }, { base: "parrot", acc: "pirateHat", x: 55 }, { base: "mermaid", acc: "pirateHat", x: 85 }];
const PRACTICE_Y = 71;

// fresh: the score just saved, to mark it on the scoreboard.
export const newGame = (c, now = Date.now(), fresh = null) =>
  ({ ...newHunt(c, now), phase: "intro", page: 0, pageAt: now, leave: null, letters: "", fresh, nope: null, pointerSeen: now, pausedAt: 0, lost: 0, skipped: false });

// ---- The clock -------------------------------------------------------------------------------
// How long the hunt has taken (ms), without its pauses: 0 before the compass, still after the treasure.
export function elapsed(hunt, now) {
  const start = hunt.reached.compass;
  if (!start) return 0;
  return Math.max(0, Math.min(now, hunt.finished || now, hunt.pausedAt || now) - start - hunt.lost);
}
// Stops or restarts the clock. Fine to call every frame.
export function setPaused(hunt, paused, now) {
  if (paused === !!hunt.pausedAt) return;
  if (paused) { hunt.pausedAt = now; return; }
  if (hunt.reached.compass) hunt.lost += Math.max(0, (hunt.finished || now) - Math.max(hunt.pausedAt, hunt.reached.compass));
  hunt.pausedAt = 0; hunt.pointerSeen = now;
}

// ---- What can be pointed at ------------------------------------------------------------------
// A wall's panel: where its 110 x 110 square sits on the corner (cm), and its scale.
// scale: smaller than its wall, around its center.
function panel(c, side, scale = 1) {
  const w = c[side].width, k = Math.min(w, c.height) / 110 * scale;
  return { k, x: (side === "left" ? 0 : c.left.width) + (w - 110 * k) / 2, y: (c.height - 110 * k) / 2 };
}
const spot = (p, id, x, y, r, size) => ({ id, x: p.x + x * p.k, y: p.y + y * p.k, r: r * p.k, size: size * p.k });
// The keyboard, kept toward the fold: the cursor runs ahead of the fingertip, so near the wall's
// outer edge a hand slides off the wall. With every letter in, two big keys take its place.
// [{ key, x, y, r, size }]
function keysOf(hunt) {
  if (hunt.letters.length >= LETTERS) return [{ key: "DEL", x: 28, y: 68, r: 11, size: 13 }, { key: "OK", x: 60, y: 68, r: 15, size: 18 }];
  return KEYS.map((key, i) => ({ key, x: 51 + (i % COLS - 3) * 13.4, y: 50 + Math.floor(i / COLS) * 14, r: 6.6, size: 8 }));
}

export function gamePickables(hunt, moves, now) {
  if (!hunt?.layout) return [];
  const c = hunt.layout.corner;
  if (hunt.phase === "hunt") return pickables(hunt, moves, now);
  if (hunt.phase === "initials") {
    const p = panel(c, "right", PANEL_SCALE);
    return keysOf(hunt).filter(k => hunt.letters || k.key.length === 1).map(k => spot(p, `key:${k.key}`, k.x, k.y, k.r, k.size));
  }
  const p = panel(c, "left", PANEL_SCALE);
  if (hunt.page === 0) return [spot(p, "begin", 55, 74, 12, 15)];
  if (hunt.page === 1) return [...PRACTICE_SET.map((o, i) => spot(p, `practice:${i}`, o.x, PRACTICE_Y, 13, 17)), spot(p, "skip", 96, 95, 9, 9)];
  return [spot(p, "ready", 55, 80, 12, 14)];
}
// What's right to point at now (for the simulated person, who signs as REM).
export function wantedId(hunt) {
  if (hunt.phase === "hunt") return SCENES[hunt.step]?.id;
  if (hunt.phase === "initials") return `key:${"REM"[hunt.letters.length] || "OK"}`;
  return ["begin", "practice:2", "ready"][hunt.page];
}
// Only the hunt's drawings make way for people; the panels stay put.
export const gameObjects = hunt => (hunt?.phase === "intro" ? [] : muralObjects(hunt));

// ---- Playing ---------------------------------------------------------------------------------
function turnTo(hunt, page, now, pointer = null) {
  hunt.hover = null; hunt.nope = null; hunt.pageAt = now; hunt.pointerSeen = now;
  hunt.leave = pointer && { x: pointer.x, y: pointer.y };
  if (page < PAGES) { hunt.phase = "intro"; hunt.page = page; }
  else { hunt.phase = "hunt"; hunt.started = now; hunt.fresh = null; } // the map opens around the compass
}

// pointer, moves: as in mural.js. save(score) stores a score and returns its id. play(name) makes a
// sound (sound.js): "right" when the right pirate's picked, "wrong" when a look-alike is.
export function updateGame(hunt, pointer, now, moves, save, play = () => {}) {
  if (hunt.leave && (!pointer || now - hunt.pageAt > LEAVE_MS || Math.hypot(pointer.x - hunt.leave.x, pointer.y - hunt.leave.y) > LEAVE_CM)) hunt.leave = null;
  const held = hold(hunt, gamePickables(hunt, moves, now), hunt.leave ? null : pointer, now);
  if (pointer) hunt.pointerSeen = now;
  const idle = now - hunt.pointerSeen;

  if (hunt.phase === "hunt") {
    const looking = hunt.step > 0; // for a pirate, not the compass
    huntHeld(hunt, held, now);
    if (held && looking) play(held.startsWith("decoy:") ? "wrong" : "right");
    if (hunt.finished && now - hunt.finished > CELEBRATE_MS) { hunt.phase = "initials"; hunt.letters = ""; hunt.hover = null; hunt.pageAt = hunt.pointerSeen = now; hunt.leave = pointer && { x: pointer.x, y: pointer.y }; }
  } else if (hunt.phase === "initials") {
    if (held) {
      typeKey(hunt, held.slice(4), now, save);
      hunt.hoverSince = now + 500; // a moment before the same letter again
      if (hunt.letters.length >= LETTERS || (held === "key:DEL" && hunt.letters.length === LETTERS - 1)) { hunt.hover = null; hunt.pageAt = now; hunt.leave = pointer && { x: pointer.x, y: pointer.y }; } // the keys change under the hand
    }
    else if (idle > IDLE_INITIALS_MS) finish(hunt, now, save);
  } else if (held) {
    if (held === "begin") turnTo(hunt, 1, now, pointer);
    else if (held === "practice:2") { play("right"); turnTo(hunt, 2, now, pointer); }
    else if (held === "ready" || held === "skip") turnTo(hunt, PAGES, now, pointer);
    else { play("wrong"); hunt.nope = { id: held, at: now }; hunt.hoverSince = now + NOPE_MS; }
  } else if (hunt.page > 0 && idle > IDLE_INTRO_MS) turnTo(hunt, 0, now);
}

// A key of the initials' letters: pointed at, or typed on the corner page. key: A to Z, DEL or OK.
export function typeKey(hunt, key, now, save) {
  if (hunt.phase !== "initials") return;
  hunt.pointerSeen = now;
  if (key === "OK") { if (hunt.letters) finish(hunt, now, save); }
  else if (key === "DEL") hunt.letters = hunt.letters.slice(0, -1);
  else if (/^[A-Z]$/.test(key) && hunt.letters.length < LETTERS) hunt.letters += key;
}
// Saves the time, if it was signed, and goes back to the intro and its scoreboard.
function finish(hunt, now, save) {
  const id = hunt.letters ? save({ initials: hunt.letters, ms: elapsed(hunt, now), skipped: hunt.skipped }) : null;
  Object.assign(hunt, newGame(hunt.layout.corner, now, id));
}

// Skip and Back, from the corner page: the intro's pages, then the hunt's stops.
export function skipAhead(hunt, now, save) {
  if (hunt.phase === "intro") turnTo(hunt, hunt.page + 1, now);
  else if (hunt.phase === "initials") finish(hunt, now, save);
  else if (!hunt.finished) { if (hunt.step > 0) hunt.skipped = true; reachNext(hunt, now); }
}
export function goBack(hunt, now) {
  if (hunt.phase === "intro") { if (hunt.page > 0) turnTo(hunt, hunt.page - 1, now); }
  else if (hunt.phase === "hunt" && hunt.step === 0) turnTo(hunt, PAGES - 1, now);
  else {
    hunt.phase = "hunt"; hunt.hover = null;
    stepBack(hunt);
    if (hunt.step === 0) { hunt.lost = 0; hunt.skipped = false; } // the clock starts over with the compass
  }
}

// ---- Drawing ---------------------------------------------------------------------------------
function words(ctx, text, x, y, size, { align = "center", weight = 700 } = {}) {
  ctx.font = `${weight} ${size}px system-ui`; ctx.textAlign = align; ctx.textBaseline = "middle"; ctx.fillStyle = INK;
  ctx.fillText(text, x, y);
}
const boil = now => Math.floor(now / 125) % 6;
// Runs draw() on a wall's 110 x 110 panel.
function onPanel(ctx, c, side, draw, scale = 1) {
  const p = panel(c, side, scale);
  ctx.save(); ctx.translate(p.x, p.y); ctx.scale(p.k, p.k);
  draw();
  ctx.restore();
}
const fillOf = (hunt, id, now) => (hunt.hover === id ? Math.max(0, Math.min(1, (now - hunt.hoverSince) / DWELL)) : 0);

// scores: the scoreboard's, fastest first. The rest is as for drawMural.
export function drawGame(ctx, artist, c, px, hunt, now, moves, aim, scores = []) {
  const W = c.left.width + c.right.width;
  if (hunt.phase === "intro") { ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W * px, c.height * px); }
  else drawMural(ctx, artist, c, px, hunt, now, moves, aim);
  ctx.save(); ctx.scale(px, px);
  ctx.lineCap = ctx.lineJoin = "round";
  if (hunt.phase === "intro") {
    onPanel(ctx, c, "left", () => { ctx.globalAlpha = Math.min(1, (now - hunt.pageAt) / 350); [welcome, practice, journey][hunt.page](ctx, artist, hunt, now); }, PANEL_SCALE);
    onPanel(ctx, c, "right", () => scoreboard(ctx, artist, hunt, now, scores), PANEL_SCALE);
  } else {
    if (hunt.phase === "initials") {
      ctx.fillStyle = "#000"; ctx.fillRect(c.left.width, 0, c.right.width, c.height); // the east wall, wiped clean
      ctx.fillStyle = "rgba(0,0,0,.8)"; ctx.fillRect(0, 0, c.left.width, c.height); // the map on the north one, faint
      onPanel(ctx, c, "left", () => found(ctx, artist, hunt, now));
      onPanel(ctx, c, "right", () => initials(ctx, artist, hunt, now, scores), PANEL_SCALE);
    } else if (hunt.finished) drawFinale(ctx, artist, c, hunt, now);
    clock(ctx, artist, hunt, now);
  }
  if (hunt.phase !== "hunt") pointerMarks(ctx, artist, hunt, aim, gamePickables(hunt, moves, now), now);
  ctx.restore();
}

function welcome(ctx, artist, hunt, now) {
  drawCharacter(artist, "skull", "pirateHat", 55, 23 + Math.sin(now / 900) * 0.6, 20, { seed: 1, now, line: 0.5, rotate: Math.sin(now / 1300) * 0.04 });
  title(ctx, "PIRATE HUNT", 55, 41, 12.5);
  words(ctx, "A TREASURE IS HIDDEN ON THESE WALLS.", 55, 53.5, 3.2);
  words(ctx, "BE THE FASTEST CREW TO FIND IT.", 55, 58.2, 3.2);
  artist.draw("map", 55, 74, 15 * (1 + Math.sin(now / 320) * 0.04), { seed: 2, now, line: 0.5 });
  words(ctx, "POINT AT THE MAP TO BEGIN.", 55, 93, 3.6, { weight: 800 });
  words(ctx, "HOLD STILL UNTIL THE RING FILLS.", 55, 98.5, 3.2);
}

function practice(ctx, artist, hunt, now) {
  title(ctx, "FIND WHO'S ON THE POSTER", 55, 10, 6);
  ctx.save(); ctx.translate(55, 32); ctx.scale(1.4, 1.4); // bigger than in the hunt, to read from across the room
  poster(ctx, artist, { x: 0, y: 0, w: 34, h: 21 }, PRACTICE, now, Math.min(1, (now - hunt.pageAt) / 450));
  ctx.restore();
  const wrong = hunt.nope && now - hunt.nope.at < 2500;
  words(ctx, wrong ? "NOT THAT ONE. LOOK CLOSER." : "TRY IT: POINT AT THE EXACT MATCH.", 55, 54, 3.6, { weight: 800 });
  PRACTICE_SET.forEach((o, i) => {
    const nope = hunt.nope?.id === `practice:${i}` ? Math.max(0, 1 - (now - hunt.nope.at) / NOPE_MS) : 0;
    drawCharacter(artist, o.base, o.acc, o.x, PRACTICE_Y + Math.sin(now / 1500 + i * 1.7) * 0.5, 18, { seed: 10 + i, now, line: 0.45, rotate: nope * Math.sin(now / 35) * 0.35 });
  });
  words(ctx, "LOOK-ALIKES WILL TRY TO FOOL YOU.", 8, 93, 3, { align: "left" });
  words(ctx, "ONLY ONE IS RIGHT.", 8, 97.5, 3, { align: "left" });
  artist.draw("arrow", 96, 93, 9, { seed: 4, now, line: 0.45 });
  words(ctx, "SKIP", 96, 101, 2.8, { weight: 800 });
}

const JOURNEY = [[13, 37], [34, 26], [55, 38], [76, 26], [97, 37]];
function journey(ctx, artist, hunt, now) {
  title(ctx, "FOLLOW THE TRAIL", 55, 11, 8.5);
  const t = (now - hunt.pageAt) / 450; // the stops appear one after another, with the trail between them
  const stops = JOURNEY.map(([x, y], i) => ({ ...SCENES[i], x, y, r: 8.5 }));
  stops.forEach((s, i) => {
    if (t < i) return;
    if (i > 0) trail(ctx, stops[i - 1], s, Math.min(1, t - i));
    artist.draw(s.art, s.x, s.y, 13 * Math.min(1, (t - i) * 2), { seed: 20 + i, now, line: 0.45 });
  });
  words(ctx, "EVERY FIND OPENS MORE OF THE MAP.", 55, 52, 3.2);
  words(ctx, "THE CLOCK STARTS AT THE COMPASS", 55, 57.5, 3.2);
  words(ctx, "AND STOPS AT THE TREASURE.", 55, 62, 3.2);
  artist.draw("swords", 55, 80, 14 * (1 + Math.sin(now / 320) * 0.04), { seed: 6, now, line: 0.5 });
  words(ctx, "POINT AT THE SWORDS WHEN YOU'RE READY.", 55, 98.5, 3.6, { weight: 800 });
}

function scoreboard(ctx, artist, hunt, now, scores) {
  title(ctx, "FASTEST CREWS", 55, 11, 8.5);
  // The top rows; a new time below them takes the last row, with its own place.
  const rows = scores.slice(0, ROWS).map((s, i) => ({ ...s, place: i + 1 })), at = scores.findIndex(s => s.id === hunt.fresh);
  if (hunt.fresh && at >= ROWS) rows[ROWS - 1] = { ...scores[at], place: at + 1 };
  for (let i = 0; i < ROWS; i++) {
    const s = rows[i], y = 25 + i * 9.6;
    ctx.globalAlpha = s ? 1 : 0.4;
    words(ctx, `${s?.place ?? i + 1}`, 19, y, 5, { align: "right" });
    words(ctx, s ? s.initials : "– – –", 26, y, 6, { align: "left", weight: 800 });
    words(ctx, s ? formatTime(s.ms, true) : "–:––", 98, y, 5.5, { align: "right" });
    for (let x = 47; x < 78; x += 2.4) { ctx.beginPath(); ctx.arc(x, y + 1.2, 0.35, 0, Math.PI * 2); ctx.fill(); }
    if (s && s.id === hunt.fresh) artist.rect(8, y - 4.4, 94, 8.8, { seed: boil(now) + 70, roughness: 1, strokeWidth: 0.45 + 0.35 * Math.abs(Math.sin(now / 300)) });
  }
  ctx.globalAlpha = 1;
  if (!scores.length) words(ctx, "NO TIMES YET. YOURS COULD BE FIRST.", 55, 103, 3.2);
}

// The small clock, always at the north wall's top left.
function clock(ctx, artist, hunt, now) {
  const { x, y, w, h } = TIMER;
  ctx.fillStyle = "#000"; ctx.fillRect(x - w / 2, y - h / 2, w, h);
  artist.rect(x - w / 2 + 0.8, y - h / 2 + 0.8, w - 1.6, h - 1.6, { seed: boil(now) + 90, roughness: 0.8, strokeWidth: 0.35 });
  words(ctx, formatTime(elapsed(hunt, now), !!hunt.finished), x, y + 0.2, 4.6, { weight: 800 });
}

// On the north wall, while the east one takes the initials.
function found(ctx, artist, hunt, now) {
  artist.draw("crown", 55, 40, 18, { seed: 9, now, line: 0.5 });
  title(ctx, "TREASURE FOUND", 55, 57, 9.5);
  words(ctx, "SIGN YOUR NAME ON THE NEXT WALL.", 55, 69, 3.6);
}

function initials(ctx, artist, hunt, now, scores) {
  const ms = elapsed(hunt, now), full = hunt.letters.length >= LETTERS;
  title(ctx, "WRITE YOUR INITIALS", 55, 7.5, 7.5);
  words(ctx, `${formatTime(ms, true)}  ·  ${ordinal(placeOf(scores, ms))} PLACE`, 55, 17, 4);
  for (let i = 0; i < LETTERS; i++) {
    const x = 37 + i * 18, next = i === hunt.letters.length;
    artist.rect(x - 7, 22, 14, 16, { seed: boil(now) + 100 + i, roughness: 0.8, strokeWidth: next ? 0.8 : 0.35 });
    if (hunt.letters[i]) words(ctx, hunt.letters[i], x, 30.5, 11, { weight: 800 });
    else if (next && now % 1000 < 600) { ctx.fillStyle = INK; ctx.fillRect(x - 3.5, 34, 7, 0.7); }
  }
  for (const { key, x, y, size } of keysOf(hunt)) {
    const command = key.length > 1, grow = 1 + fillOf(hunt, `key:${key}`, now) * 0.2;
    ctx.globalAlpha = command && !hunt.letters ? 0.3 : 1;
    if (command) artist.ellipse(x, y, size * 1.45, size * 1.1, { seed: boil(now) + 110 + x, roughness: 0.6, strokeWidth: key === "OK" && full ? 0.8 : 0.3 });
    words(ctx, key, x, y + 0.3, (command ? size * 0.48 : 7.5) * grow, { weight: 800 });
  }
  ctx.globalAlpha = 1;
  words(ctx, full ? "POINT AT OK TO SAVE YOUR TIME" : "POINT AT A LETTER AND HOLD", 55, 103.5, 3.2);
}
