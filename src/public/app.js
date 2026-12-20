import { LEAD, Mic, audioContext, buildMix, loadBuffer, loudness, matchGain, peaks, playMix, renderWav } from './audio.js';
import { art, placeArt } from './art.js';
import { Band } from './band.js';
import { setVolume, sfx } from './sfx.js';

const COLORS = ['#2f8fd6', '#e8772e', '#36a862', '#b452bd', '#e0486a', '#7666dd', '#1d9c94', '#b08a1f'];

placeArt();

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c !== null));
  return node;
};
const clean = (caption) => caption.replace(/^[“"]+|[”"]+$/g, '').replace(/\s+/g, ' ').trim();
const clock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const calm = matchMedia('(prefers-reduced-motion: reduce)');

const settings = {
  deviceId: '',
  noise: false,
  delay: 1,
  tail: 0.6,
  sounds: 0.6,
  hearTakes: false,
  voice: 1,
  backing: 1,
  sync: 0,
  ...JSON.parse(localStorage.getItem('settings') ?? '{}'),
};
const saveSettings = () => localStorage.setItem('settings', JSON.stringify(settings));
setVolume(settings.sounds);

const mic = new Mic();
const tape = new Band($('tape'));

let packs = [];
let pack = null; // the open pack; its lines also hold decoded audio and takes
let colors = new Map();
let queue = []; // the lines being dubbed, in order
let index = 0;
let cue = null; // what the booth is playing or recording right now
let unsaved = false;

// ---------- Moving between screens ----------

let view = 'title';
let moving = false;

function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => ($('toast').hidden = true), 6000);
}

/** Closes a cartoon iris, swaps the screen with `setup`, and opens it again. */
async function go(name, setup) {
  if (moving) return false;
  moving = true;
  stopCue();
  stopPremiere();
  const iris = $('iris');
  const sweep = async (from, to) => {
    if (calm.matches) return;
    iris.style.visibility = 'visible';
    const size = (v) => ({ width: v, height: v });
    await iris.animate([size(from), size(to)], { duration: 260, easing: 'ease-in-out', fill: 'forwards' }).finished;
  };
  sfx('swish');
  await sweep('125vmax', '0');
  view = name;
  for (const screen of document.querySelectorAll('main')) screen.hidden = screen.id !== name;
  setup?.();
  if (!micWanted()) mic.close();
  await wait(60);
  await sweep('0', '125vmax');
  iris.style.visibility = 'hidden';
  moving = false;
  return true;
}

async function leaveBooth() {
  if (unsaved) {
    $('confirm').returnValue = '';
    $('confirm').showModal();
    await new Promise((r) => $('confirm').addEventListener('close', r, { once: true }));
    if ($('confirm').returnValue !== 'leave') return;
  }
  unsaved = false;
  for (const line of pack.lines) line.take = null;
  go('cast');
}

const BACK = {
  library: () => go('title'),
  cast: () => openLibrary(),
  booth: leaveBooth,
  premiere: () => enterBooth(index),
};
for (const button of document.querySelectorAll('[data-back]')) button.onclick = () => BACK[view]();
$('play-game').onclick = () => openLibrary();
if (window.desktop) $('quit').onclick = () => window.desktop.quit();
else $('quit').hidden = true;

addEventListener('beforeunload', (event) => unsaved && event.preventDefault());
addEventListener('click', (event) => {
  const button = event.target.closest?.('button');
  if (!button) return;
  // The record button stays silent, because the mic may be about to listen.
  if (button.id !== 'record' && cue?.mode !== 'record') sfx('pop');
  // After a mouse click, hand the keyboard back to the booth shortcuts.
  if (event.detail) button.blur();
});

// ---------- The shelf ----------

const fileUrl = (p, file) => `/packs/${p.id}/files/${encodeURIComponent(file)}`;

async function refreshPacks() {
  try {
    packs = await (await fetch('/packs')).json();
  } catch {
    toast('Could not read your packs. Restart ReDub and try again.');
  }
  renderPacks();
}

const openLibrary = () => go('library', refreshPacks);

function vhs(p, props) {
  const cast = new Set(p.lines.flatMap((l) => l.characters)).size;
  const summary = `${p.lines.length} lines, ${cast} ${cast === 1 ? 'voice' : 'voices'}`;
  const box = el(
    props ? 'button' : 'div',
    { className: 'vhs', disabled: Boolean(p.problem), ...props },
    p.icon ? el('img', { src: fileUrl(p, p.icon), alt: '', loading: 'lazy' }) : el('span', { className: 'no-art' }),
    el(
      'div',
      {},
      el('strong', { textContent: p.title }),
      p.problem
        ? el('small', { className: 'problem', textContent: p.problem })
        : el('small', { textContent: p.authors.length ? `by ${p.authors.join(', ')}` : summary }),
      p.problem || !p.authors.length ? null : el('small', { textContent: summary }),
    ),
  );
  box.style.setProperty('--color', COLORS[parseInt(p.id.slice(0, 6), 16) % COLORS.length]);
  return box;
}

function renderPacks() {
  const query = $('search').value.trim().toLowerCase();
  const matches = packs.filter((p) => [p.title, ...p.authors].some((s) => s.toLowerCase().includes(query)));
  $('packs').replaceChildren(...matches.map((p) => el('li', {}, vhs(p, { onclick: () => openPack(p) }))));
  $('no-packs').hidden = packs.length > 0;
  $('search').hidden = packs.length === 0;
}
$('search').oninput = renderPacks;

async function importing(job) {
  const { added, errors } = await job;
  const messages = [...errors];
  if (added.length) messages.unshift(`Added ${added.join(', ')}`);
  if (messages.length) toast(messages.join('\n'));
  if (added.length) {
    sfx('tape');
    refreshPacks();
  }
}

const desktop = window.desktop; // missing when the page runs in a normal browser
if (desktop) {
  $('add-zip').onclick = () => importing(desktop.choosePacks('zip'));
  $('add-folder').onclick = () => importing(desktop.choosePacks('folder'));
  $('reveal').onclick = () => desktop.revealPacks();
} else {
  $('import-actions').hidden = true;
}

addEventListener('dragover', (event) => {
  event.preventDefault();
  const ok = desktop && view === 'library' && event.dataTransfer.types.includes('Files');
  event.dataTransfer.dropEffect = ok ? 'copy' : 'none';
  $('drop').hidden = !ok;
});
addEventListener('dragleave', (event) => {
  if (event.relatedTarget === null) $('drop').hidden = true;
});
addEventListener('drop', (event) => {
  event.preventDefault();
  $('drop').hidden = true;
  if (desktop && view === 'library') importing(desktop.importFiles([...event.dataTransfer.files]));
});

// ---------- Casting ----------

const chosen = () => new Set([...$('characters').querySelectorAll('input:checked')].map((box) => box.value));
const updateStart = () => ($('start').disabled = chosen().size === 0);

/** Picks the character's brightest picture, since many clips start on a black frame. */
async function portrait(name) {
  const files = [...new Set(pack.lines.filter((l) => l.characters.includes(name) && l.image).map((l) => l.image))];
  const canvas = new OffscreenCanvas(16, 9);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const source = pack;
  let best = null;
  for (const file of files.slice(0, 6)) {
    const image = new Image();
    image.src = fileUrl(source, file);
    if (!(await image.decode().then(() => true, () => false))) continue;
    ctx.drawImage(image, 0, 0, 16, 9);
    const light = ctx.getImageData(0, 0, 16, 9).data.reduce((sum, v, i) => (i % 4 === 3 ? sum : sum + v), 0) / 432;
    if (!best || light > best.light) best = { light, image };
    if (light > 70) break;
  }
  return best?.image;
}

function polaroid(name) {
  const count = pack.lines.filter((l) => l.characters.includes(name)).length;
  const blank = el('span', { className: 'no-art' });
  const card = el(
    'label',
    { className: 'polaroid' },
    el('input', { type: 'checkbox', checked: true, value: name, onchange: () => (sfx('pop'), updateStart()) }),
    blank,
    el('strong', { textContent: name }),
    el('small', { textContent: count === 1 ? '1 line' : `${count} lines` }),
    el('span', { className: 'sticker', textContent: 'You!' }),
  );
  card.style.setProperty('--color', colors.get(name));
  portrait(name).then((image) => {
    if (!image) return;
    image.alt = '';
    blank.replaceWith(image);
  });
  return card;
}

function openPack(source) {
  if (moving) return;
  pack = { ...source, lines: source.lines.map((l) => ({ ...l, text: clean(l.caption) || '…', take: null, tries: 0 })) };
  const names = [...new Set(pack.lines.flatMap((l) => l.characters))];
  colors = new Map(names.map((name, i) => [name, COLORS[i % COLORS.length]]));
  // Convert the video in the background while the player picks characters.
  fetch(`/packs/${pack.id}/prepare`).catch(() => {});
  sfx('tape');
  go('cast', () => {
    $('cast-tape').replaceChildren(vhs(pack));
    $('cast-readme').textContent = pack.readme;
    $('prepare').textContent = '';
    $('characters').replaceChildren(...names.map(polaroid));
    for (const node of document.querySelectorAll('[data-pack-title]')) node.textContent = pack.title;
    updateStart();
  });
}

async function loadPack(target, report) {
  if (target.loaded) return;
  const load = async (file) => {
    try {
      return await loadBuffer(fileUrl(target, file));
    } catch {
      throw new Error(`This pack’s file “${file}” could not be read.`);
    }
  };
  const [bed] = await Promise.all([
    target.backing ? load(target.backing) : null,
    ...target.lines.map(async (line) => {
      line.original = await load(line.audio);
      line.wave = peaks(line.original);
    }),
    document.fonts.load('800 20px Grandstander'),
  ]);
  for (;;) {
    const state = await (await fetch(`/packs/${target.id}/prepare`)).json();
    if (state.error) throw new Error(state.error);
    if (state.ready) break;
    report(`Rewinding the tape… ${Math.round(state.progress * 100)}% (first time only)`);
    await wait(300);
  }
  target.bed = bed;
  if (!bed) {
    // No backing track, so use the video's own sound, if it has any.
    target.bed = await loadBuffer(`/packs/${target.id}/video`).catch(() => null);
    target.bedHasVoices = Boolean(target.bed);
  }
  target.loaded = true;
}

$('start').onclick = async () => {
  const target = pack;
  const cast = chosen();
  $('start').disabled = true;
  $('prepare').textContent = 'Setting up the booth…';
  try {
    await loadPack(target, (message) => {
      if (pack === target) $('prepare').textContent = message;
    });
    if (pack !== target || view !== 'cast') return;
    $('prepare').textContent = '';
    const src = `/packs/${pack.id}/video`;
    for (const id of ['booth-video', 'premiere-video']) {
      if (!$(id).src.endsWith(src)) $(id).src = src;
    }
    queue = pack.lines.filter((l) => l.characters.some((c) => cast.has(c)));
    for (const line of pack.lines) line.heard = false;
    enterBooth(0);
  } catch (error) {
    if (pack === target) $('prepare').textContent = error.message;
  } finally {
    if (pack === target) updateStart();
  }
};

// ---------- Booth ----------
// Every line goes: hear the original in full, then record, then keep it or go again.

const buddy = document.querySelector('.right-wall .mascot');
const reels = document.querySelectorAll('.deck .reel');
const bulbs = document.querySelectorAll('.bulbs i');
const micWanted = () => view === 'booth' || $('settings').open;

async function openMic() {
  try {
    await mic.open({ deviceId: settings.deviceId, noiseSuppression: settings.noise });
    if (!micWanted()) mic.close();
    return true;
  } catch (error) {
    console.error(error);
    toast(
      error.name === 'NotFoundError'
        ? 'No microphone found. Plug one in and try again.'
        : 'ReDub can’t use your microphone. Check that your system lets apps use it and that no other app has locked it.',
    );
    return false;
  }
}

function say(text) {
  if ($('bubble').textContent === text) return;
  const bubble = $('bubble').cloneNode(); // a fresh node replays the pop animation
  bubble.textContent = text;
  $('bubble').replaceWith(bubble);
}

async function enterBooth(at) {
  const arrived = await go('booth', () => {
    $('lines').replaceChildren(
      ...queue.map((line, i) => {
        const button = el('button', { title: line.text, ariaLabel: `Line ${i + 1}`, onclick: () => selectLine(i) });
        button.style.setProperty('--color', colors.get(line.characters[0]));
        return el('li', {}, button);
      }),
    );
    showLine(at);
  });
  if (!arrived) return;
  openMic();
  if (!queue[at].heard) runCue('listen');
}

/** Puts a line on the stand without playing it. */
function showLine(i) {
  stopCue();
  index = i;
  const line = queue[i];
  const color = colors.get(line.characters[0]);
  tape.setCue({ start: line.times[0], duration: line.original.duration, text: line.text, wave: line.wave, color });
  $('booth-video').currentTime = line.times[0];
  $('line-number').textContent = `Line ${i + 1} of ${queue.length}`;
  $('speaker').textContent = line.characters.join(' & ');
  $('speaker').style.setProperty('--color', color);
  $('caption').textContent = line.text;
  $('stamp').hidden = true;
  updateBooth();
}

function selectLine(i) {
  if (moving || i < 0 || i >= queue.length) return;
  showLine(i);
  runCue('listen');
}

function updateBooth() {
  const line = queue[index];
  const recording = cue?.mode === 'record';
  const done = queue.filter((l) => l.take).length;
  const all = done === queue.length;
  const last = index === queue.length - 1;
  $('record').classList.toggle('stop', recording);
  $('record').ariaDisabled = !line.heard;
  $('record').querySelector('b').textContent = recording ? 'Stop' : !line.heard ? 'Listen…' : line.take ? 'Retake' : 'Record';
  $('listen').disabled = recording;
  $('hear').hidden = !settings.hearTakes;
  $('hear').disabled = recording || !line.take;
  $('next').disabled = recording || last;
  $('next').classList.toggle('ready', Boolean(line.take) && !last);
  $('to-premiere').disabled = done === 0 || recording;
  $('to-premiere').title = all ? '' : 'Lines you haven’t recorded keep the original voice';
  $('to-premiere').classList.toggle('ready', all);
  [...$('lines').children].forEach(({ firstChild: button }, i) => {
    button.setAttribute('aria-current', i === index);
    button.classList.toggle('done', Boolean(queue[i].take));
  });
  buddy.classList.toggle('looking', cue?.mode === 'listen');

  if (recording) say(cue.live.length ? 'Go!' : 'Get ready…');
  else if (cue) say(cue.mode === 'hear' ? 'That’s you!' : 'Listen up!');
  else if (!line.heard) say('Hear it first!');
  else if (all) say('That’s a wrap! Premiere time!');
  else say(line.take ? 'Nice one!' : 'Your turn!');
}

function seekTo(video, time) {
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
function follow(video, time) {
  const drift = time - video.currentTime;
  video.playbackRate = Math.abs(drift) < 0.015 ? 1 : 1 + Math.max(-0.12, Math.min(0.12, drift * 1.5));
}

function setTalk(amount) {
  buddy.classList.toggle('talking', amount > 0.12);
  buddy.style.setProperty('--talk', Math.min(1, amount).toFixed(2));
}

/**
 * Plays the picture around the current line. mode: 'listen' | 'hear' | 'record'.
 * Listening plays only that line's clip. Recording plays no sound at all.
 */
async function runCue(mode) {
  stopCue();
  const line = queue[index];
  const video = $('booth-video');
  const start = line.times[0];
  const lead = mode === 'record' ? settings.delay : 0.4;
  const run = (cue = { mode, line, live: [] });
  $('stamp').hidden = true;
  updateBooth();

  if (mode === 'record' && !(await openMic())) {
    if (cue === run) stopCue();
    return;
  }
  const ctx = audioContext();
  await ctx.resume();
  await seekTo(video, Math.max(0, start - lead));
  if (cue !== run) return;

  run.zero = ctx.currentTime + lead + 0.05; // when the line begins, on the audio clock
  run.end = start + line.original.duration + (mode === 'record' ? settings.tail : 0.2);
  if (mode === 'record') {
    mic.start();
    mic.onpeak = (t, peak) => {
      if (t >= run.zero) run.live.push([start + t - run.zero, peak]);
    };
  } else {
    const hear = mode === 'hear';
    run.source = new AudioBufferSourceNode(ctx, { buffer: hear ? line.take : line.original });
    run.source.connect(new GainNode(ctx, { gain: hear ? line.gain : 1 })).connect(ctx.destination);
    run.source.start(run.zero - (hear ? LEAD : 0));
    if (hear) run.end = start + line.take.duration - LEAD;
  }

  const tick = () => {
    if (cue !== run) return;
    const time = start + ctx.currentTime - run.zero;
    if (time >= run.end) {
      finishCue();
      return;
    }
    if (time >= 0 && video.paused && !video.ended) video.play().catch(() => {});
    follow(video, time);
    tape.draw(time, run.live);
    for (const reel of reels) reel.style.setProperty('--spin', (time * -110).toFixed(1));
    if (mode === 'record') {
      const live = time >= start;
      const progress = live ? 1 : 1 - (start - time) / lead;
      bulbs.forEach((bulb, i) => bulb.classList.toggle('on', progress >= (i + 1) / (bulbs.length + 1)));
      $('sign').classList.toggle('live', live);
      if (live) say('Go!');
      setTalk(Math.sqrt(mic.level) * 1.3);
    } else if (mode === 'listen') {
      setTalk(0);
    }
    requestAnimationFrame(tick);
  };
  tick();
}

function stopCue() {
  if (!cue) return;
  const run = cue;
  cue = null;
  run.source?.stop();
  if (run.mode === 'record') mic.stop(0, 0);
  mic.onpeak = null;
  $('booth-video').pause();
  $('booth-video').playbackRate = 1;
  $('sign').classList.remove('live');
  for (const bulb of bulbs) bulb.classList.remove('on');
  setTalk(0);
  updateBooth();
}

async function finishCue() {
  const run = cue;
  const { line } = run;
  if (run.mode === 'listen') line.heard = true;
  let kept = false;
  if (run.mode === 'record') {
    if (run.finishing) return;
    run.finishing = true;
    const to = audioContext().currentTime;
    await wait(80); // the last bit of audio is still on its way from the mic
    if (cue !== run) return;
    const take = mic.stop(run.zero - LEAD, to);
    if (loudness(take) < 0.0005) {
      toast('That take was silent. Check your microphone in Settings.');
    } else {
      kept = unsaved = true;
      line.take = take;
      line.gain = matchGain(take, line.original);
      line.tries++;
    }
  }
  showLine(index);
  if (kept) {
    sfx('stamp');
    $('stamp').textContent = `Take ${line.tries}!`;
    $('stamp').hidden = false;
  }
}

$('record').onclick = () => {
  if (moving) return;
  if (cue?.mode === 'record') {
    // Stopping during the countdown means there's nothing to keep.
    if (cue.zero && audioContext().currentTime > cue.zero + 0.15) finishCue();
    else showLine(index);
  } else if (queue[index].heard) {
    runCue('record');
  } else {
    sfx('nope');
    $('record').classList.remove('shake');
    void $('record').offsetWidth; // restarts the animation
    $('record').classList.add('shake');
    if (!cue) runCue('listen');
  }
};
$('listen').onclick = () => !moving && runCue('listen');
$('hear').onclick = () => !moving && runCue('hear');
$('next').onclick = () => selectLine(index + 1);
$('to-premiere').onclick = () => enterPremiere();

const press = (id) => {
  if (!$(id).disabled && !$(id).hidden) $(id).click();
};
const KEYS = {
  booth: {
    ' ': () => press('record'),
    l: () => press('listen'),
    h: () => press('hear'),
    enter: () => press('next'),
    arrowright: () => press('next'),
    arrowleft: () => cue?.mode !== 'record' && selectLine(index - 1),
    escape: () => cue && showLine(index),
  },
  premiere: { ' ': () => press('play') },
};

addEventListener('keydown', (event) => {
  if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || document.querySelector('dialog[open]')) return;
  // A focused control keeps its own Space and Enter behaviour.
  if ([' ', 'Enter'].includes(event.key) && event.target.closest?.('button, input, select')) return;
  const action = KEYS[view]?.[event.key.toLowerCase()];
  if (!action) return;
  event.preventDefault();
  action();
});

// ---------- Premiere ----------

const screening = $('premiere-video');
let mix;
let playing = null;

const levels = () => ({ voice: settings.voice, backing: settings.backing, sync: settings.sync });

function showCard(top, credits) {
  $('card-top').textContent = top;
  $('card-title').textContent = pack.title;
  $('card-credits').textContent = credits;
  $('card').hidden = false;
}

async function enterPremiere() {
  const arrived = await go('premiere', () => {
    mix = buildMix(pack);
    const roles = [...new Set(queue.filter((l) => l.take).flatMap((l) => l.characters))];
    showCard('Tonight’s premiere', `with you as ${roles.join(', ')}`);
    screening.currentTime = 0;
    for (const id of ['voice', 'backing', 'sync']) $(id).value = settings[id];
    updatePremiere();
  });
  if (!arrived) return;
  const opening = (playing = { intro: true });
  updatePremiere();
  await wait(2400);
  if (playing === opening) playPremiere();
}

async function playPremiere() {
  stopPremiere();
  const run = (playing = {});
  $('card').hidden = true;
  updatePremiere();
  const ctx = audioContext();
  await ctx.resume();
  if (screening.ended || screening.currentTime >= screening.duration - 0.05) screening.currentTime = 0;
  try {
    await screening.play();
  } catch {
    if (playing === run) stopPremiere();
    return;
  }
  if (playing !== run) return;
  run.startAt = ctx.currentTime + 0.05;
  run.from = screening.currentTime + 0.05;
  run.audio = playMix(ctx, mix, { ...levels(), from: run.from, startAt: run.startAt });
  const tick = () => {
    if (playing !== run) return;
    if (screening.ended) {
      stopPremiere();
      showCard('That’s a wrap!', 'Save it, or press play to watch it again');
      sfx('applause');
      return;
    }
    const time = run.from + ctx.currentTime - run.startAt;
    if (Math.abs(time - screening.currentTime) > 0.4) {
      playPremiere(); // the video stalled, so line the audio up again
      return;
    }
    follow(screening, time);
    updatePremiere();
    requestAnimationFrame(tick);
  };
  tick();
}

function stopPremiere() {
  if (!playing) return;
  playing.audio?.stop();
  playing = null;
  screening.pause();
  screening.playbackRate = 1;
  updatePremiere();
}

function updatePremiere() {
  const total = screening.duration || 0;
  const label = playing ? 'Pause' : 'Play';
  if ($('play').ariaLabel !== label) {
    $('play').ariaLabel = label;
    $('play').innerHTML = art(label.toLowerCase());
  }
  $('seek').max = total;
  $('seek').value = screening.currentTime;
  $('clock').textContent = `${clock(screening.currentTime)} / ${clock(total)}`;
  const ms = Math.round(settings.sync * 1000);
  $('sync-value').textContent = `${ms > 0 ? '+' : ''}${ms} ms`;
}

screening.onseeked = screening.onloadedmetadata = () => {
  if (view === 'premiere') updatePremiere();
};
const togglePlay = () => (playing && !playing.intro ? stopPremiere() : playPremiere());
$('play').onclick = togglePlay;
$('card').onclick = togglePlay;

let resumeAfterSeek = false;
$('seek').oninput = () => {
  const to = Number($('seek').value); // read first: stopping redraws the slider
  resumeAfterSeek ||= Boolean(playing);
  stopPremiere();
  $('card').hidden = true;
  screening.currentTime = to;
};
$('seek').onchange = () => {
  if (resumeAfterSeek) playPremiere();
  resumeAfterSeek = false;
};
$('fullscreen').onclick = () => $('screening').requestFullscreen();

for (const id of ['voice', 'backing', 'sync']) {
  $(id).oninput = () => {
    settings[id] = Number($(id).value);
    saveSettings();
    playing?.audio?.setVolumes(settings.voice, settings.backing);
    updatePremiere();
  };
}
$('sync').onchange = () => playing && playPremiere(); // timing needs rescheduling

$('save').onclick = async () => {
  $('save').disabled = true;
  $('save').textContent = 'Saving…';
  try {
    const body = await renderWav(mix, screening.duration, levels());
    const response = await fetch(`/packs/${pack.id}/export`, { method: 'POST', body });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    el('a', { href: result.url, download: '' }).click();
    unsaved = false;
  } catch (error) {
    toast(`The video could not be saved. ${error.message}`);
  } finally {
    $('save').disabled = false;
    $('save').textContent = 'Save video';
  }
};

// ---------- Settings ----------

const seconds = (v) => (v ? `${v.toFixed(1)}s` : 'Off');
const SLIDERS = { delay: seconds, tail: seconds, sounds: (v) => (v ? `${Math.round(v * 100)}%` : 'Off') };
const CHECKS = { noise: 'noise', 'hear-takes': 'hearTakes' };

async function openSettings() {
  if (moving) return;
  if (cue) showLine(index);
  stopPremiere();
  for (const [id, format] of Object.entries(SLIDERS)) {
    $(id).value = settings[id];
    $(`${id}-value`).textContent = format(settings[id]);
  }
  for (const [id, key] of Object.entries(CHECKS)) $(id).checked = settings[key];
  $('window-row').hidden = !desktop;
  $('settings').showModal();
  if (desktop) $('window-full').checked = await desktop.isFullscreen();
  await openMic(); // device names are hidden until the mic has been allowed
  const devices = (await navigator.mediaDevices.enumerateDevices()).filter(
    (d) => d.kind === 'audioinput' && d.deviceId && !['default', 'communications'].includes(d.deviceId),
  );
  $('device').replaceChildren(
    el('option', { value: '', textContent: 'System default' }),
    ...devices.map((d) => el('option', { value: d.deviceId, textContent: d.label || 'Microphone' })),
  );
  $('device').value = devices.some((d) => d.deviceId === settings.deviceId) ? settings.deviceId : '';
}
for (const button of document.querySelectorAll('[data-settings]')) button.onclick = openSettings;

for (const [id, format] of Object.entries(SLIDERS)) {
  $(id).oninput = () => {
    settings[id] = Number($(id).value);
    $(`${id}-value`).textContent = format(settings[id]);
    saveSettings();
  };
}
$('sounds').onchange = () => {
  setVolume(settings.sounds);
  sfx('pop');
};
for (const [id, key] of Object.entries(CHECKS)) {
  $(id).onchange = () => {
    settings[key] = $(id).checked;
    saveSettings();
    if (id === 'noise') openMic();
  };
}
$('device').onchange = () => {
  settings.deviceId = $('device').value;
  saveSettings();
  openMic();
};
$('window-full').onchange = () => desktop.setFullscreen($('window-full').checked);
$('settings').onclose = () => {
  if (view === 'booth') updateBooth();
  if (!micWanted()) mic.close();
};

// ---------- Always running ----------

const host = document.querySelector('#title .mascot');
(function frame(now = 0) {
  if ($('settings').open) $('vu').style.clipPath = `inset(0 ${100 - Math.min(1, Math.sqrt(mic.level)) * 100}% 0 0)`;
  if (view === 'title' && !calm.matches) {
    const beat = (now / 1000) % 5; // chats for a moment every five seconds
    const talk = beat > 0.6 && beat < 2 ? Math.abs(Math.sin(beat * 9)) : 0;
    host.classList.toggle('talking', talk > 0.12);
    host.style.setProperty('--talk', talk.toFixed(2));
  }
  requestAnimationFrame(frame);
})();
