// Finishing a dub: a short "Making your video" screen, then a full-window player.
// A session describes what's being shown:
//   title, starring, match (percentage or null), videoUrl, still, backLabel, back(), done()
//   solo:   mix, with separate voice and background levels
//   party:  sound, the finished mix from the host, and `guest` for players who can't control it
//   save()  starts the download
import { audioContext, playMix, playSound } from './audio.js';
import { follow } from './booth.js';
import { saveSettings, settings, toggleFullscreen } from './settings.js';
import { $, clamp, clock, defineScreen, el, icon, screenNow, show, toast } from './util.js';

const film = $('#film');
const premiere = $('#premiere');
const stage = () => premiere.dataset.state;
let session = null;
let screening = null; // set while playing
let idle;

function setStage(state) {
  premiere.dataset.state = state;
  wake();
}

/** Shows the processing screen. Report progress with makingProgress(). */
export function openMaking({ title, backLabel, back, still, guest = false }) {
  session = { back, guest };
  setStage('working');
  premiere.classList.toggle('guest', guest);
  $('#filmTitle').textContent = 'Making your video';
  $('#starring').textContent = '';
  $('#waveMatch').hidden = $('#headerMatch').hidden = true;
  $('#leaderboard').hidden = true;
  $('#premiere .packTitle').textContent = title;
  $('#premiere .back span').textContent = backLabel;
  $('#filmDone').hidden = true;
  $('.curtain').style.setProperty('--still', still ? `url("${still}")` : 'none');
  makingProgress(0, '');
  show('premiere');
}
export function makingProgress(done, note) {
  $('.working .bar i').style.width = `${done * 100}%`;
  $('.working .bar').setAttribute('aria-valuenow', Math.round(done * 100));
  if (note !== undefined) $('#workNote').textContent = note;
}

function showStandings(rows, playerId) {
  const board = $('#leaderboard');
  board.hidden = !rows?.length;
  if (board.hidden) return;
  const list = board.querySelector('ol');
  list.replaceChildren(...rows.map(({ id, name, rank, match }) => {
    const row = el('li', {},
      el('span', { textContent: rank === null ? '–' : `#${rank}` }),
      el('strong', { textContent: name, title: name }),
      id === playerId && el('small', { textContent: 'You' }),
      el('b', { textContent: match === null ? 'No score' : `${match}%` }),
    );
    row.classList.toggle('winner', rank === 1);
    row.classList.toggle('mine', id === playerId);
    return row;
  }));
  list.scrollTop = 0;
}

/** Resolves once the video can be played, and shows the title card with Play. */
export async function openPremiere(newSession) {
  session = newSession;
  if (!film.src.endsWith(session.videoUrl)) film.src = session.videoUrl;
  film.currentTime = 0;
  if (film.readyState < 1) {
    await new Promise((resolve, reject) => {
      film.addEventListener('loadedmetadata', resolve, { once: true });
      film.addEventListener('error', () => reject(new Error('The video couldn’t be opened.')), { once: true });
    });
  }
  $('#filmTitle').textContent = session.title;
  $('#starring').textContent = session.starring;
  showStandings(session.leaderboard, session.playerId);
  if (session.match != null) {
    const team = Boolean(session.leaderboard);
    $('#waveMatch strong').textContent = `${session.match}%`;
    $('#waveMatch span').textContent = team ? 'Team waveform match' : session.sound ? 'Your waveform match' : 'Waveform match';
    $('#headerMatch').textContent = team ? `${session.match}% team match` : `${session.match}% match`;
    $('#waveMatch').hidden = $('#headerMatch').hidden = false;
    $('#waveMatch').title = $('#headerMatch').title = team
      ? 'Average of all players’ waveform matches. Each player with a score counts equally.'
      : 'How closely the timing and volume changes of your final takes match the original lines.';
  }
  $('#filmDone').hidden = Boolean(session.guest);
  premiere.classList.toggle('together', Boolean(session.sound));
  premiere.classList.toggle('guest', Boolean(session.guest));
  for (const [id, key] of Object.entries(MIXER)) $(`#${id}`).value = settings[key];
  paintTiming();
  setStage('ready');
  paint();
  if (!session.guest) $('#playFilm').focus({ preventScroll: true });
}

// ---- Playing ----

const playThrough = (options) =>
  session.sound
    ? playSound(audioContext(), session.sound, { ...options, volume: settings.watchVolume })
    : playMix(audioContext(), session.mix, { ...options, voice: settings.voice, backing: settings.backing, sync: settings.sync });

function stopSound() {
  const was = screening;
  screening = null;
  was?.audio?.stop();
  film.playbackRate = 1;
}
function pause() {
  stopSound();
  film.pause();
  if (!['ready', 'working'].includes(stage())) setStage(film.ended ? 'ended' : 'paused');
  paint();
}

/** `shared` gives the current film time when the host is in control, so everyone sees the same moment. */
async function play(shared) {
  stopSound();
  const run = (screening = {});
  const ctx = audioContext();
  if (shared) film.currentTime = clamp(shared() + 0.15, 0, film.duration - 0.05);
  else if (film.ended || film.currentTime >= film.duration - 0.05) film.currentTime = 0;
  setStage('playing');
  paint();
  try {
    await ctx.resume();
    await film.play();
  } catch {
    if (screening === run) pause();
    return;
  }
  if (screening !== run) return;
  const startAt = ctx.currentTime + 0.05;
  const from = (shared ? shared() : film.currentTime) + 0.05;
  run.audio = playThrough({ from, startAt });
  session.onFilm?.(true, film.currentTime);
  (function tick() {
    if (screening !== run) return;
    if (film.ended) {
      pause();
      session.onFilm?.(false, film.duration);
      return;
    }
    const time = from + ctx.currentTime - startAt;
    if (Math.abs(time - film.currentTime) > 0.4) {
      play(shared); // the video stalled, so line the sound up again
      return;
    }
    follow(film, time);
    paint();
    requestAnimationFrame(tick);
  })();
}

function toggle() {
  if (session.guest) return;
  if (screening) {
    pause();
    session.onFilm?.(false, film.currentTime);
  } else {
    play();
  }
}

function seek(time) {
  if (session.guest) return;
  const again = Boolean(screening);
  stopSound();
  film.currentTime = clamp(time, 0, film.duration || 0);
  if (again) {
    play();
  } else {
    if (stage() === 'ended') setStage('paused');
    session.onFilm?.(false, film.currentTime);
    paint();
  }
}

/** The host pressed something. `age` is how long ago, in seconds. */
export function followFilm({ playing, at }, age) {
  if (!session?.guest || stage() === 'working') return;
  const heard = performance.now();
  const now = () => at + age + (performance.now() - heard) / 1000;
  if (playing) {
    play(now);
  } else {
    stopSound();
    film.pause();
    film.currentTime = at;
    setStage(at >= film.duration - 0.1 ? 'ended' : 'paused');
    paint();
  }
}

// ---- Controls ----

function paint() {
  const total = film.duration || 0;
  const name = screening ? 'Pause' : film.ended ? 'Watch again' : 'Play';
  const button = $('#toggleFilm');
  if (button.ariaLabel !== name) {
    button.ariaLabel = name;
    button.title = `${name} (Space)`;
    button.replaceChildren(icon(screening ? 'pause' : film.ended ? 'again' : 'play'));
  }
  $('#seek').max = total || 1;
  $('#seek').value = film.currentTime;
  $('#seek').style.setProperty('--at', `${total ? (film.currentTime / total) * 100 : 0}%`);
  $('#seek').setAttribute('aria-valuetext', clock(film.currentTime));
  $('#clock').textContent = `${clock(film.currentTime)} / ${clock(total)}`;
}
film.onseeked = film.onloadedmetadata = () => screenNow() === 'premiere' && paint();

/** Like any player: the controls and pointer disappear when the mouse is still. */
function wake() {
  premiere.classList.remove('idle');
  clearTimeout(idle);
  idle = setTimeout(() => {
    const using = !$('#mixer').hidden || premiere.querySelector('.controls:hover, header button:hover');
    if (stage() === 'playing' && !using) premiere.classList.add('idle');
  }, 2500);
}
let lastMove = '';
premiere.addEventListener('pointermove', (event) => {
  const at = `${event.screenX},${event.screenY}`; // fading the controls fires events without the mouse moving
  if (at === lastMove) return;
  lastMove = at;
  wake();
});
for (const type of ['pointerdown', 'focusin', 'keydown', 'pointerleave']) premiere.addEventListener(type, wake);

function showMixer(open) {
  $('#mixer').hidden = !open;
  $('#soundPanel').setAttribute('aria-expanded', open);
  wake();
}
const MIXER = { mixVoice: 'voice', mixBacking: 'backing', mixSync: 'sync', mixVolume: 'watchVolume' };
function paintTiming() {
  const ms = Math.round(settings.sync * 1000);
  $('#syncValue').textContent = `${ms > 0 ? '+' : ''}${ms} ms`;
}
for (const [id, key] of Object.entries(MIXER)) {
  $(`#${id}`).oninput = () => {
    saveSettings({ [key]: Number($(`#${id}`).value) });
    if (session.sound) screening?.audio?.setVolume(settings.watchVolume);
    else screening?.audio?.setVolumes(settings.voice, settings.backing);
    paintTiming();
  };
}
$('#mixSync').onchange = () => screening && play(); // timing needs rescheduling
$('#soundPanel').onclick = () => showMixer($('#mixer').hidden);

$('#playFilm').onclick = () => (session.retry ? session.retry() : play());
$('#toggleFilm').onclick = toggle;
$('#rewind').onclick = () => seek(film.currentTime - 10);
$('#skipOn').onclick = () => seek(film.currentTime + 10);
$('#filmWide').onclick = toggleFullscreen;
film.onclick = () => ($('#mixer').hidden ? toggle() : showMixer(false));
film.ondblclick = toggleFullscreen;

let resume = false;
$('#seek').oninput = () => {
  const to = Number($('#seek').value); // read first: pausing redraws the slider
  resume ||= Boolean(screening);
  stopSound();
  film.pause();
  film.currentTime = to;
  if (stage() === 'ended') setStage('paused');
  paint();
};
$('#seek').onchange = () => {
  if (resume) play();
  else session.onFilm?.(false, film.currentTime);
  resume = false;
};

$('#saveFilm').onclick = async () => {
  const button = $('#saveFilm');
  button.disabled = true;
  button.textContent = 'Saving…';
  try {
    await session.save(film.duration);
  } catch (error) {
    toast(`The video couldn’t be saved. ${error.message}`);
  } finally {
    button.disabled = false;
    button.textContent = 'Save video';
  }
};
$('#filmDone').onclick = () => session.done();

const playable = (action) => () => !['working', 'ready'].includes(stage()) && action();
defineScreen('premiere', {
  leave() {
    stopSound();
    film.pause();
    showMixer(false);
    clearTimeout(idle);
  },
  back: () => session.back(),
  escape() {
    if ($('#mixer').hidden) return false;
    showMixer(false);
    $('#soundPanel').focus();
    return true;
  },
  keys: {
    ' ': playable(toggle),
    arrowleft: playable(() => seek(film.currentTime - 5)),
    arrowright: playable(() => seek(film.currentTime + 5)),
    f: toggleFullscreen,
  },
});
