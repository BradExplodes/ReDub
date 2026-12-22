// The recording booth. Solo and multiplayer both use it, through a session:
//   pack, lines       what to go through, in order
//   takes             Map of line id -> { buffer, gain, wave }, filled in as lines are recorded
//   role              'record': the player has the controls
//                     'follow': the host has them, but this player records along
//                     'watch':  someone else is recording, and this player only sees the line
//   speaker(line)     what to write above the buttons
//   progress()        { done, total } lines across every player. Multiplayer only
//   canMove(line)     whether Next line is available
//   onMove(index), onCue(mode), onCut(kept), onTake(line, take), onSilent(line), onFinish(), back()
import { LEAD, audioContext, loudness, matchGain } from './audio.js';
import { WAVE_RATE } from './pack.js';
import { dropMic, holdMic, mic, settings } from './settings.js';
import { sfx } from './sfx.js';
import { $, clamp, defineScreen, screenNow, show, toast, wait } from './util.js';

const WINDOW = 4; // seconds of sound across the full width, whatever the line's length
const video = $('#picture');
const wave = $('#wave');

let session = null;
let index = 0;
let run = null; // what's playing or recording right now
let lead = 0; // run-up shown before the line. Followers use the host's.
let position = 0; // seconds from the start of the line

export const boothLine = () => session?.lines[index];
export const boothBusy = () => run?.mode ?? '';
export const boothIndex = () => index;

// ---- Waveform ----

/** Loudness as a share of the box. Originals are already scaled so their loudest point is 1. */
const takeLevel = (peak) => Math.min(1, Math.sqrt(peak) * 1.25);

function draw(time = position) {
  position = time;
  const line = boothLine();
  const { width: w, height: h } = wave;
  if (!line?.original || !w || !h) return;
  const total = lead + line.original.duration + settings.tail;
  // Leave some of the line visible even with the longest run-up.
  const visible = Math.min(Math.max(WINDOW, lead + 1), total);
  const elapsed = clamp(time + lead, 0, total);
  const left = clamp(elapsed - visible / 2, 0, total - visible) - lead; // time at the left edge
  const track = $('#booth .track');
  track.style.width = `${Math.min(1, visible / WINDOW) * 100}%`;
  track.style.setProperty('--p', `${((elapsed - lead - left) / visible) * 100}%`);

  const ctx = wave.getContext('2d');
  const pixel = devicePixelRatio;
  const middle = h / 2;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#8abcca45';
  ctx.fillRect(0, middle, w, pixel);
  const shade = (edge, centre) => {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, edge);
    g.addColorStop(0.5, centre);
    g.addColorStop(1, edge);
    return g;
  };
  const silver = shade('#85bbde', '#edf8ff');
  const blue = shade('#138aff', '#44dcff');
  const take = run?.live ?? session.takes.get(line.id)?.wave;
  const step = 3.5 * pixel;
  const span = (visible / w) * step; // seconds per bar
  const bar = Math.max(1, step - 0.75 * pixel);
  const loudest = (data, i) => {
    let peak;
    const end = Math.max(Math.floor((i + 1) * span * WAVE_RATE), Math.floor(i * span * WAVE_RATE) + 1);
    for (let k = Math.floor(i * span * WAVE_RATE); k < end; k++) if (data[k] !== undefined) peak = Math.max(peak ?? 0, data[k]);
    return peak;
  };
  for (let i = Math.max(0, Math.floor(left / span)); i * span < left + visible; i++) {
    const x = (i * span - left) * (w / visible);
    const original = loudest(line.wave, i);
    if (original !== undefined) {
      const half = Math.max(pixel, original * h * 0.43);
      ctx.fillStyle = silver;
      ctx.fillRect(x, middle - half, bar, half * 2);
    }
    const mine = take && loudest(take, i);
    if (mine !== undefined) {
      const half = Math.max(pixel, takeLevel(mine) * h * 0.43);
      ctx.fillStyle = blue;
      ctx.fillRect(x + bar * 0.11, middle - half, bar * 0.78, half * 2);
    }
  }
}
new ResizeObserver(() => {
  wave.width = Math.round(wave.clientWidth * devicePixelRatio);
  wave.height = Math.round(wave.clientHeight * devicePixelRatio);
  draw();
}).observe(wave);

// ---- Controls ----

const label = (id, text) => {
  const span = $(`#${id} span`);
  if (span.textContent !== text) span.textContent = text;
};

/** The whole game's progress, which brightens for a moment when it goes up. */
function paintTotal() {
  const total = $('#linesDone');
  const progress = session.progress?.();
  const text = progress ? `${progress.done} of ${progress.total} lines done` : '';
  const changed = !total.hidden && total.textContent !== text;
  total.hidden = !text;
  if (total.textContent !== text) total.textContent = text;
  if (text && changed) total.animate({ color: ['#78e1ff', getComputedStyle(total).color] }, { duration: 600, easing: 'ease-out' });
}

/** Redraws the buttons. Call it when something outside the booth changes what's allowed. */
export function refreshBooth() {
  if (!session) return;
  paintTotal();
  const line = boothLine();
  const recording = run?.mode === 'record';
  const last = index === session.lines.length - 1;
  const ready = !recording && session.canMove(line);
  $('#record').classList.toggle('taking', recording && run.started);
  if (!recording) label('record', session.takes.has(line.id) ? 'Retake' : 'Record');
  label('listen', run?.mode === 'listen' ? 'Stop' : 'Original');
  label('next', last ? 'Finish' : 'Next line');
  $('#next').disabled = !ready;
  $('#next').title = ready ? 'Continue (→)' : 'Record this line to continue';
  for (const id of ['listen', 'record', 'next']) $(`#${id}`).hidden = session.role !== 'record';
}

/** Shows a line. Whoever has the controls hears the original straight away. */
export function goTo(i) {
  stop(false);
  index = i;
  lead = settings.delay;
  const line = boothLine();
  $('#line').textContent = `Line ${i + 1} of ${session.lines.length}`;
  $('#speaker').textContent = session.speaker(line);
  $('#words').textContent = line.text;
  video.currentTime = line.times[0];
  refreshBooth();
  draw(-lead);
  // Wait a moment, so other players hear about the new line before the cue to play it.
  const shown = session;
  if (shown.role === 'record') queueMicrotask(() => session === shown && index === i && !run && start('listen'));
}

export function openBooth(newSession, at = 0) {
  stop(false);
  session = newSession;
  if (!video.src.endsWith(session.videoUrl)) video.src = session.videoUrl;
  show('booth');
  if (session.role === 'record') holdMic('booth');
  goTo(at);
}

function move(step) {
  if (session.role !== 'record' || run?.mode === 'record') return;
  if (step > 0 && !session.canMove(boothLine())) return;
  if (index + step >= session.lines.length) {
    stop(false);
    session.onFinish();
  } else if (index + step >= 0) {
    goTo(index + step);
    session.onMove?.(index);
  }
}

// ---- Playing and recording ----

function seekTo(time) {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      video.removeEventListener('seeked', done);
      resolve();
    };
    const timer = setTimeout(done, 1500);
    video.addEventListener('seeked', done);
    video.currentTime = time;
  });
}

/** Keeps a playing video on the audio clock by adjusting its speed very slightly. */
export function follow(player, time) {
  const drift = time - player.currentTime;
  player.playbackRate = Math.abs(drift) < 0.015 ? 1 : 1 + clamp(drift * 1.5, -0.12, 0.12);
}

/**
 * Plays the picture around the current line, with the original voice or with the microphone.
 * Nothing makes a sound while recording, or it would end up in the take.
 */
async function start(mode, runUp) {
  stop(false);
  const line = boothLine();
  const at = line.times[0];
  const mine = (run = { mode, line, started: false });
  const records = mode === 'record' && session.role !== 'watch';
  lead = mode === 'record' ? (runUp ?? settings.delay) : settings.delay;
  if (records) label('record', 'Connecting');
  refreshBooth();

  if (records && !(await holdMic('booth'))) {
    if (run !== mine) return;
    stop(true);
    session.onSilent?.(line);
    return;
  }
  if (run !== mine) return;
  session.onCue?.(mode, lead);
  const ctx = audioContext();
  await ctx.resume();
  const before = mode === 'record' ? lead : 0.15;
  await seekTo(Math.max(0, at - before));
  if (run !== mine) return;

  mine.zero = ctx.currentTime + before + 0.05; // when the line begins, on the audio clock
  mine.end = line.original.duration + (mode === 'record' ? settings.tail : 0.1);
  if (records) {
    mine.live = [];
    mic.start();
    mic.onpeak = (t, peak, length) => {
      const first = Math.floor((t - mine.zero) * WAVE_RATE);
      const end = Math.ceil((t + length - mine.zero) * WAVE_RATE);
      for (let i = Math.max(0, first); i < end; i++) mine.live[i] = Math.max(mine.live[i] ?? 0, peak);
    };
  }
  if (mode === 'listen') {
    mine.source = new AudioBufferSourceNode(ctx, { buffer: line.original });
    mine.source.connect(new GainNode(ctx, { gain: settings.volume })).connect(ctx.destination);
    mine.source.start(mine.zero);
  }
  (function tick() {
    if (run !== mine) return;
    const time = ctx.currentTime - mine.zero;
    if (time >= mine.end) {
      finish();
      return;
    }
    if (at + time >= 0 && video.paused && !video.ended) video.play().catch(() => {});
    follow(video, at + time);
    if (mode === 'record') {
      if (time < 0) label('record', `Ready in ${Math.ceil(-time)}`);
      else if (!mine.started) {
        mine.started = true;
        label('record', 'Stop');
        refreshBooth();
        session.onStarted?.();
      }
    }
    draw(mode === 'listen' ? Math.max(-lead, time) : time);
    requestAnimationFrame(tick);
  })();
}

/** Ends whatever is running without keeping it. */
function stop(tell) {
  if (!run) return;
  const was = run;
  run = null;
  was.source?.stop();
  if (was.mode === 'record' && was.live) mic.stop(0, 0);
  mic.onpeak = null;
  video.pause();
  video.playbackRate = 1;
  if (tell) session.onCut?.(false);
  video.currentTime = was.line.times[0];
  refreshBooth();
  draw(-lead);
  session.onStopped?.();
}

async function finish() {
  const mine = run;
  if (mine.finishing) return;
  mine.finishing = true;
  const { line } = mine;
  let take;
  if (mine.live) {
    const to = audioContext().currentTime;
    video.pause();
    await wait(80); // the last bit of sound is still on its way from the microphone
    if (run !== mine) return;
    // In multiplayer the host mixes everyone, so each player's own timing goes into the take itself.
    const shift = session.ownTiming ? settings.sync : 0;
    const buffer = mic.stop(mine.zero - LEAD - shift, to - shift);
    if (loudness(buffer) >= 0.0005) {
      take = { buffer, gain: matchGain(buffer, line.original), wave: mine.live };
      session.takes.set(line.id, take);
    }
  }
  stop(false);
  if (take) {
    sfx('done');
    session.onTake?.(line, take);
  } else if (mine.live) {
    toast('That take was silent. Check your microphone in Settings.');
    session.onSilent?.(line);
  }
  refreshBooth();
}

/** The same button starts and stops. Stopping once the line has begun keeps what was said. */
function toggle(mode) {
  if (session.role !== 'record') return;
  if (run?.mode !== mode) {
    start(mode);
  } else if (mode === 'record' && run.started) {
    session.onCut?.(true);
    finish();
  } else {
    stop(true);
  }
}

// ---- Being led by another player ----

export function followCue(mode, runUp) {
  if (session && screenNow() === 'booth') start(mode, runUp);
}
export function followCut(kept) {
  if (!run) return;
  if (kept && run.started) finish();
  else stop(false);
}

$('#listen').onclick = () => toggle('listen');
$('#record').onclick = () => toggle('record');
$('#next').onclick = () => move(1);
const covered = () => !$('#card').hidden;
defineScreen('booth', {
  leave() {
    stop(false);
    $('#card').hidden = true;
    dropMic('booth');
  },
  back: () => session.back(),
  escape() {
    if (!run || session.role !== 'record') return false;
    stop(true);
    return true;
  },
  keys: {
    ' ': () => (covered() ? $('#card .primary').click() : toggle('record')),
    enter: () => covered() && $('#card .primary').click(),
    l: () => covered() || toggle('listen'),
    arrowright: () => covered() || move(1),
    arrowleft: () => covered() || move(-1),
  },
});
document.addEventListener('setting', ({ detail }) => {
  if (screenNow() !== 'booth') return;
  if (detail === 'open' && session.role === 'record') stop(true);
  if (['delay', 'tail'].includes(detail) && !run) {
    lead = settings.delay;
    draw(-lead);
  }
});
