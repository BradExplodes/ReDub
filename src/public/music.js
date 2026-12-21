// Background music: one track for the menus, another for casting and the lobby.
// The booth and the premiere have none, so it can't end up in a take or play over a dub.
import { audioContext } from './audio.js';
import { inParty } from './party.js';
import { micTesting, settings } from './settings.js';
import { $, screenNow } from './util.js';

const LOUDEST = 0.5; // the files are mastered loud, so even full volume sits behind everything else
const FADE_IN = 1.2; // seconds
const FADE_OUT = 0.5;
const tracks = { menu: { audio: $('#menuMusic'), file: 'music/menu.mp3' }, lobby: { audio: $('#lobbyMusic'), file: 'music/lobby.mp3' } };
const SCREENS = { title: 'menu', multi: 'menu', cast: 'lobby', room: 'lobby', host: 'lobby', guest: 'lobby' };

function wanted() {
  if (!settings.music || micTesting()) return null;
  const screen = screenNow();
  // The host can look for a pack without leaving the lobby.
  if (screen === 'library' || screen === 'browse') return inParty() ? 'lobby' : 'menu';
  return SCREENS[screen] ?? null;
}

/** Fetches the whole track first: for a friend in a browser, the host may close the lobby while it plays. */
async function load(track) {
  const response = await fetch(track.file);
  if (!response.ok) throw new Error(`Could not load ${track.file}`);
  track.audio.src = URL.createObjectURL(await response.blob());
}

/** Glides to a level from wherever the last fade had got to. */
function fade(track, level, seconds) {
  const { gain } = track.gain;
  const now = audioContext().currentTime;
  gain.cancelScheduledValues(now);
  gain.setTargetAtTime(level, now, seconds / 4);
}

async function play(track) {
  const ctx = audioContext();
  if (!track.gain) {
    track.gain = new GainNode(ctx, { gain: 0 });
    ctx.createMediaElementSource(track.audio).connect(track.gain).connect(ctx.destination);
  }
  clearTimeout(track.pausing);
  const starting = !track.on;
  track.on = true;
  try {
    await (track.loading ??= load(track));
    if (!track.on) return; // they moved on while it loaded
    fade(track, settings.music ** 2 * LOUDEST, starting ? FADE_IN : 0.1);
    if (track.audio.paused) await track.audio.play();
  } catch {
    // Browsers refuse until the first click or key press, which tries again. So does a failed download.
    track.on = false;
    if (!track.audio.src) track.loading = null;
  }
}

function stop(track) {
  if (!track.on) return;
  track.on = false;
  fade(track, 0, FADE_OUT);
  // Paused rather than rewound, so coming back picks up where it left off.
  track.pausing = setTimeout(() => track.audio.pause(), FADE_OUT * 1000 + 200);
}

function update() {
  const name = wanted();
  for (const [key, track] of Object.entries(tracks)) {
    if (key === name) play(track);
    else stop(track);
  }
}

document.addEventListener('screen', update);
document.addEventListener('setting', ({ detail }) => ['music', 'testing'].includes(detail) && update());
for (const type of ['click', 'keydown']) {
  addEventListener(type, () => {
    const name = wanted();
    if (name && !tracks[name].on) update();
  });
}
