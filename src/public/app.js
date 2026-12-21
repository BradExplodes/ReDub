// Starts everything up and runs the title screen.
import { audioContext } from './audio.js';
import { playIntro } from './intro.js';
import { boothBusy } from './booth.js';
import { refreshPacks, someStills } from './library.js';
import './music.js';
import { measure } from './pack.js';
import { inParty } from './party.js';
import { sfx } from './sfx.js';
import { soloUnsaved } from './solo.js';
import { settings } from './settings.js';
import { offerUpdate } from './update.js';
import { $, $$, defineScreen, desktop, el, screenNow, show, visitor } from './util.js';

const step = (by) => () => {
  const buttons = $$('#title button');
  const at = buttons.indexOf(document.activeElement);
  buttons[at < 0 ? 0 : (at + by + buttons.length) % buttons.length].focus();
};
defineScreen('title', {
  enter() {
    showStills();
    offerUpdate(); // in case it was found while they were elsewhere
  },
  leave: () => cancelAnimationFrame(strip.frame),
  keys: { arrowdown: step(1), arrowright: step(1), arrowup: step(-1), arrowleft: step(-1), enter: () => $('#start').click() },
});
$('#guide').onclick = () => $('#help').showModal();
$('#github').onclick = () => {
  const url = 'https://github.com/BradExplodes/ReDub';
  if (desktop) desktop.openSite(url);
  else window.open(url, '_blank', 'noopener');
};

// ---- Stills from the player's own packs drift across the title screen ----
// They can be dragged, and flung. Then they ease back to drifting.

const LAP = 61; // seconds for the stills to go round once on their own
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const strip = { x: 0, speed: 0, width: 0, frame: 0, last: 0, held: null };

async function showStills() {
  await refreshPacks();
  if (!$('.drift')) {
    const stills = [];
    for (const src of someStills(28)) {
      if (stills.length < 16 && (await measure(src)) > 35) stills.push(src); // many clips start on a black frame
    }
    if (stills.length < 4 || $('.drift')) return;
    const group = () => el('div', { className: 'stills' }, ...stills.map((src) => el('img', { src, alt: '', draggable: false })));
    const track = el('div', { className: 'reel' }, group(), group()); // twice, so the loop has no seam
    const drift = el('div', { className: 'drift', ariaHidden: 'true' }, track);
    $('#title').append(drift);
    new ResizeObserver(() => (strip.width = track.firstChild.offsetWidth)).observe(track.firstChild);
    holdable(drift);
  }
  if (screenNow() !== 'title') return;
  cancelAnimationFrame(strip.frame);
  strip.last = performance.now();
  strip.frame = requestAnimationFrame(moveStrip);
}

/** How fast the stills drift by themselves. Still when motion is turned off. */
const cruise = () => (!settings.motion || calm.matches || !strip.width ? 0 : -strip.width / LAP);

function moveStrip(now) {
  const dt = Math.min(0.1, (now - strip.last) / 1000);
  strip.last = now;
  if (!strip.held) {
    // A fling slows down to the usual drift, a little more each frame.
    strip.speed = cruise() + (strip.speed - cruise()) * Math.exp(-dt * 2.2);
    strip.x += strip.speed * dt;
  }
  if (strip.width) strip.x = (((strip.x % strip.width) - strip.width) % strip.width) || 0; // keeps it between -width and 0
  $('.drift .reel').style.translate = `${strip.x}px`;
  strip.frame = requestAnimationFrame(moveStrip);
}

function holdable(drift) {
  drift.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    drift.setPointerCapture(event.pointerId);
    drift.classList.add('held');
    strip.held = { id: event.pointerId, x: event.clientX, at: event.timeStamp, speed: 0 };
  });
  drift.addEventListener('pointermove', (event) => {
    const held = strip.held;
    if (held?.id !== event.pointerId) return;
    const moved = event.clientX - held.x;
    const dt = Math.max(1, event.timeStamp - held.at) / 1000;
    strip.x += moved;
    // Smoothed, so one jittery event doesn't decide the fling.
    held.speed = held.speed * 0.6 + (moved / dt) * 0.4;
    held.x = event.clientX;
    held.at = event.timeStamp;
  });
  const letGo = (event) => {
    const held = strip.held;
    if (held?.id !== event.pointerId) return;
    strip.held = null;
    drift.classList.remove('held');
    // Holding still before letting go means no fling.
    const fresh = event.timeStamp - held.at < 80;
    strip.speed = calm.matches || !fresh ? cruise() : Math.max(-4000, Math.min(4000, held.speed));
  };
  drift.addEventListener('pointerup', letGo);
  drift.addEventListener('pointercancel', letGo);
}

// Silent in the booth, where the microphone may be about to listen.
const quiet = (button) => button.closest('#booth') || boothBusy();
// With a mouse, buttons sound as they go down and again as they come up. A finger might only be scrolling.
let held = false;
let clicked = false;
document.addEventListener('pointerdown', (event) => {
  const button = event.pointerType === 'mouse' && event.button === 0 && event.target.closest?.('button:not(:disabled), .switch');
  held = clicked = Boolean(button) && !quiet(button);
  if (held) sfx('press');
});
document.addEventListener('pointerup', () => {
  if (held) sfx('release');
  held = false;
});
document.addEventListener('keydown', () => (clicked = false));
document.addEventListener('click', (event) => {
  const button = event.target.closest?.('button, .switch input');
  if (!button) return;
  audioContext();
  if (!clicked && !quiet(button)) sfx('tap');
  // After a mouse click, hand the keyboard back to the booth's shortcuts.
  if (event.detail && button.closest('#booth')) button.blur();
});
addEventListener('beforeunload', (event) => {
  if (soloUnsaved() || inParty()) event.preventDefault();
});

function startIntro() {
  show('intro');
  playIntro(calm, settings.sounds, () => show('title'));
}

$('#replayIntro').onclick = () => {
  $('#settings').close();
  startIntro();
};

if (visitor) show('multi');
else if (settings.motion && !calm.matches) startIntro();
else show('title');
