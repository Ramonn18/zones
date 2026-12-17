// The scoreboard's times, fastest first, saved in the browser (or in Zones.app, which keeps its own).
// A score: { id, initials, ms, at (ISO date), skipped (whether a stop was skipped from the corner page) }.
const KEY = "zones-corner-scores", KEEP = 500;

export function loadScores() {
  try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; }
}
export function storeScores(scores) {
  try { localStorage.setItem(KEY, JSON.stringify(scores)); } catch {}
}
// The list with one more score in its place (after any with the same time: first come, first listed).
export const withScore = (scores, score) => [...scores, score].sort((a, b) => a.ms - b.ms).slice(0, KEEP);
// The place a time would take: 1 is the fastest.
export const placeOf = (scores, ms) => 1 + scores.filter(s => s.ms <= ms).length;

// 83400 -> "1:23", or "1:23.4" with tenths.
export function formatTime(ms, tenths = false) {
  const t = Math.floor(Math.max(0, ms) / 100), s = Math.floor(t / 10);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}${tenths ? `.${t % 10}` : ""}`;
}
export function ordinal(n) {
  const tail = n % 100 > 10 && n % 100 < 14 ? "TH" : { 1: "ST", 2: "ND", 3: "RD" }[n % 10] || "TH";
  return `${n}${tail}`;
}
