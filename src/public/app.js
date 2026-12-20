// Starts everything up and runs the title screen.
import { audioContext } from './audio.js';
import { boothBusy } from './booth.js';
import { refreshPacks, someStills } from './library.js';
import { measure } from './pack.js';
import { inParty } from './party.js';
import { sfx } from './sfx.js';
import { soloUnsaved } from './solo.js';
import { $, $$, defineScreen, el, show, visitor } from './util.js';

const step = (by) => () => {
  const buttons = $$('#title button');
  const at = buttons.indexOf(document.activeElement);
  buttons[at < 0 ? 0 : (at + by + buttons.length) % buttons.length].focus();
};
defineScreen('title', {
  enter: showStills,
  keys: { arrowdown: step(1), arrowright: step(1), arrowup: step(-1), arrowleft: step(-1), enter: () => $('#start').click() },
});
$('#guide').onclick = () => $('#help').showModal();

/** Stills from the player's own packs drift across the title screen. */
async function showStills() {
  await refreshPacks();
  if ($('.drift')) return;
  const stills = [];
  for (const src of someStills(28)) {
    if (stills.length < 16 && (await measure(src)) > 35) stills.push(src); // many clips start on a black frame
  }
  if (stills.length < 4 || $('.drift')) return;
  const group = () => el('div', {}, ...stills.map((src) => el('img', { src, alt: '' })));
  $('#title').append(el('div', { className: 'drift', ariaHidden: 'true' }, group(), group())); // twice, so the loop has no seam
}

document.addEventListener('click', (event) => {
  const button = event.target.closest?.('button, .switch input');
  if (!button) return;
  audioContext();
  // Silent in the booth, where the microphone may be about to listen.
  if (!button.closest('#booth') && !boothBusy()) sfx('tap');
  // After a mouse click, hand the keyboard back to the booth's shortcuts.
  if (event.detail && button.closest('#booth')) button.blur();
});
addEventListener('beforeunload', (event) => {
  if (soloUnsaved() || inParty()) event.preventDefault();
});

show(visitor ? 'multi' : 'title');
