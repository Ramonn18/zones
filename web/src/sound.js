// The game's song and its chimes. Only the corner page plays them, so they're heard once, from the
// Mac's own sound output. The song, "A sailor's chant" by Thimras (CC0, vendor/music), loops while
// the game is on: soft in the introduction and the initials, fuller in the hunt. The chimes are
// made in code:
//   right: the right pirate: a ship's bell, three notes rising (D, A, D)
//   wrong: a look-alike: two low, dull knocks, falling

// One bell note: a few partials, the higher ones dying out sooner.
function bell(ctx, out, freq, at, level, length) {
  for (const [ratio, amount, life] of [[1, 1, 1], [2, 0.5, 0.7], [3.01, 0.25, 0.45], [4.2, 0.15, 0.25]]) {
    const osc = ctx.createOscillator(), gain = ctx.createGain(), end = at + length * life;
    osc.frequency.value = freq * ratio;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(level * amount, at + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, end);
    osc.connect(gain).connect(out); osc.start(at); osc.stop(end);
  }
}
// One knock: a low note that sags as it dies, its edges taken off.
function knock(ctx, out, freq, at, level) {
  const osc = ctx.createOscillator(), gain = ctx.createGain(), soft = ctx.createBiquadFilter();
  osc.type = "square"; soft.type = "lowpass"; soft.frequency.value = 900;
  osc.frequency.setValueAtTime(freq, at); osc.frequency.exponentialRampToValueAtTime(freq * 0.8, at + 0.22);
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(level, at + 0.005);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.24);
  osc.connect(soft).connect(gain).connect(out); osc.start(at); osc.stop(at + 0.25);
}
export const CHIMES = {
  right(ctx, out, at) { [587.33, 880, 1174.66].forEach((f, i) => bell(ctx, out, f, at + i * 0.11, 0.22, i === 2 ? 1.4 : 0.7)); },
  wrong(ctx, out, at) { [196, 138.59].forEach((f, i) => knock(ctx, out, f, at + i * 0.17, 0.5)); },
};

const SONG = new URL("../vendor/music/a-sailors-chant.ogg", import.meta.url);
// How loud the song is in each part of the game, against its slider. None (silence): not playing.
const SONG_LEVELS = { intro: 0.45, hunt: 1, initials: 0.45 };
const FADE_S = 0.5; // how gently it changes
const DUCK = 0.35;  // what's left of the song under a chime

// A page may only make sound once it's been clicked or typed in: the first click or key turns it on.
export function createSound() {
  const ctx = new AudioContext(), out = ctx.createGain(), song = ctx.createGain(), duck = ctx.createGain();
  out.connect(ctx.destination);
  song.gain.value = 0;
  song.connect(duck).connect(ctx.destination);
  let tune = null, playing = null, level = 0, songVolume = 0, songError = "";
  fetch(SONG).then(r => { if (!r.ok) throw new Error(`${r.status}`); return r.arrayBuffer(); }).then(b => ctx.decodeAudioData(b))
    .then(decoded => { tune = decoded; }).catch(err => { songError = "The song couldn't be loaded"; console.error("The song didn't load:", err); });
  const wake = () => { if (ctx.state !== "running") ctx.resume().catch(() => {}); };
  for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, wake, true);
  return {
    get on() { return ctx.state === "running"; },
    set volume(v) { out.gain.value = v; },
    get songError() { return songError; },
    set songVolume(v) { songVolume = v; },
    // part: "intro", "hunt" or "initials", or null for silence. Fine to call every frame. After a
    // silence, the song starts from its beginning.
    music(part) {
      if (!tune || ctx.state !== "running") return;
      const want = (SONG_LEVELS[part] || 0) * songVolume;
      if (want && !playing) {
        playing = ctx.createBufferSource(); playing.buffer = tune; playing.loop = true;
        playing.connect(song); playing.start();
      }
      if (want !== level) { level = want; song.gain.cancelScheduledValues(ctx.currentTime); song.gain.setTargetAtTime(want, ctx.currentTime, FADE_S); }
      if (!want && playing && song.gain.value < 0.002) { playing.stop(); playing.disconnect(); playing = null; }
    },
    // name: "right" or "wrong". Skipped while sound is off, rather than all at once when it comes on.
    // The song dips under it.
    play(name) {
      if (ctx.state !== "running" || !CHIMES[name]) return;
      const now = ctx.currentTime;
      CHIMES[name](ctx, out, now + 0.01);
      duck.gain.cancelScheduledValues(now);
      duck.gain.setTargetAtTime(DUCK, now, 0.02);
      duck.gain.setTargetAtTime(1, now + 0.5, 0.35);
    },
  };
}
