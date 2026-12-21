// Saved settings, the settings window, and the microphone they control.
import { Mic } from './audio.js';
import { setVolume, sfx } from './sfx.js';
import { $, $$, desktop, el, toast } from './util.js';

const KEY = 'redub-settings';
export const settings = {
  deviceId: '',
  noise: false,
  delay: 2, // seconds of run-up before the line
  tail: 0.5, // seconds to keep recording after it
  volume: 0.8, // of original lines in the booth
  sounds: 0.5,
  music: 0.6,
  motion: !matchMedia('(prefers-reduced-motion: reduce)').matches,
  voice: 1, // levels in the finished video
  backing: 1,
  sync: 0,
  watchVolume: 1, // for a multiplayer premiere
  name: '',
  favourites: [],
  sharePacks: true, // offer my packs to the host of a lobby I join
};
try {
  Object.assign(settings, JSON.parse(localStorage.getItem(KEY)));
} catch {
  // Damaged settings are no reason to refuse to start.
}
export function saveSettings(changes) {
  Object.assign(settings, changes);
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // Private browsing. They last until the page closes.
  }
}

// ---- Microphone ----
// It's asked for once, then kept open for as long as anything needs it.

export const mic = new Mic();
const needs = new Set();

function micError(message) {
  $('#micError').textContent = message;
  $('#micError').hidden = !message;
  if (message && !$('#settings').open) toast(message);
}

/** `reason` is who needs it: 'booth', 'party' or 'settings'. Resolves false if it isn't available. */
export async function holdMic(reason) {
  needs.add(reason);
  const { deviceId, noise } = settings;
  let problem;
  try {
    await mic.open({ deviceId, noiseSuppression: noise });
  } catch (error) {
    problem = error;
  }
  if (!needs.size) mic.close();
  if (!needs.has(reason)) return false;
  // The player may have switched inputs while permission was pending.
  if (deviceId !== settings.deviceId || noise !== settings.noise) return holdMic(reason);
  if (!problem) {
    micError('');
    return true;
  }
  console.warn(problem);
  if (deviceId && ['NotFoundError', 'OverconstrainedError'].includes(problem.name)) {
    micError('The selected microphone is unavailable. Reconnect it or choose another input in Settings.');
  } else if (problem.name === 'NotFoundError') {
    micError('No microphone found. Plug one in and try again.');
  } else {
    micError('ReDub can’t use your microphone. Check its permissions and close any app that has locked it.');
  }
  return false;
}
export function dropMic(reason) {
  needs.delete(reason);
  if (!needs.size) mic.close();
}

// ---- Full screen ----

export async function toggleFullscreen() {
  if (desktop) await desktop.setFullscreen(!(await desktop.isFullscreen()));
  else if (document.fullscreenElement) await document.exitFullscreen();
  else await document.documentElement.requestFullscreen();
}
const showFullscreen = (on) => ($('#fullSetting').checked = on);
if (desktop) {
  desktop.isFullscreen().then(showFullscreen);
  desktop.onFullscreen(showFullscreen);
} else {
  document.addEventListener('fullscreenchange', () => showFullscreen(Boolean(document.fullscreenElement)));
}
$('#fullSetting').onchange = toggleFullscreen;

// ---- The window ----

const seconds = (v) => (v ? `${v} s` : 'Off');
const percent = (v) => `${Math.round(v * 100)}%`;
const SLIDERS = { delay: seconds, tail: seconds, volume: percent, sounds: percent, music: percent };

/** Screens that need to react to a change listen for this, with the setting's name in detail. */
const changed = (name) => document.dispatchEvent(new CustomEvent('setting', { detail: name }));

for (const [id, format] of Object.entries(SLIDERS)) {
  const input = $(`#${id}`);
  const write = () => (input.previousElementSibling.value = format(Number(input.value)));
  input.value = settings[id];
  write();
  input.oninput = () => {
    saveSettings({ [id]: Number(input.value) });
    write();
    if (id === 'sounds') setVolume(settings.sounds);
    changed(id);
  };
}
$('#sounds').onchange = () => sfx('tap');
setVolume(settings.sounds);

$('#motion').checked = settings.motion;
$('#motion').onchange = () => {
  saveSettings({ motion: $('#motion').checked });
  document.documentElement.classList.toggle('still', !settings.motion);
};
document.documentElement.classList.toggle('still', !settings.motion);

async function listMics() {
  const devices = (await navigator.mediaDevices.enumerateDevices()).filter(
    (d) => d.kind === 'audioinput' && d.deviceId && !['default', 'communications'].includes(d.deviceId),
  );
  $('#device').replaceChildren(
    el('option', { value: '', textContent: 'Default microphone' }),
    ...devices.map((d) => el('option', { value: d.deviceId, textContent: d.label || 'Microphone' })),
  );
  // Keep a disconnected selection visible. Showing Default here would make
  // it impossible to explicitly switch back to the default device.
  if (settings.deviceId && !devices.some((d) => d.deviceId === settings.deviceId)) {
    $('#device').append(el('option', { value: settings.deviceId, textContent: 'Saved microphone (unavailable)', disabled: true }));
  }
  $('#device').value = settings.deviceId;
}
navigator.mediaDevices?.addEventListener('devicechange', () => {
  if ($('#settings').open) listMics();
});

let testing = false;
let meterFrame;
export const micTesting = () => testing;
async function testMic(on) {
  testing = on;
  changed('testing'); // music would show up on the meter
  $('#testMic').textContent = on ? 'Stop' : 'Test';
  if (!on) {
    cancelAnimationFrame(meterFrame);
    $('#meter').style.width = '0%';
    dropMic('settings');
    return;
  }
  const opened = await holdMic('settings');
  if (!testing) return;
  if (!opened) {
    testMic(false);
    return;
  }
  listMics(); // names are hidden until the microphone has been allowed
  cancelAnimationFrame(meterFrame);
  (function tick() {
    if (!testing) return;
    $('#meter').style.width = `${Math.min(1, Math.sqrt(mic.level) * 1.2) * 100}%`;
    meterFrame = requestAnimationFrame(tick);
  })();
}
$('#testMic').onclick = () => testMic(!testing);
$('#noise').checked = settings.noise;
$('#device').onchange = $('#noise').onchange = async (event) => {
  saveSettings(event.target.id === 'device' ? { deviceId: $('#device').value } : { noise: $('#noise').checked });
  micError('');
  if (needs.size) {
    const opened = await holdMic(testing ? 'settings' : needs.values().next().value);
    if (!opened && testing) testMic(false);
  }
};

for (const button of $$('.settings')) {
  button.onclick = () => {
    changed('open');
    $('#introRow').hidden = !button.closest('#title');
    $('#settings').showModal();
    navigator.mediaDevices && listMics();
  };
}
$('#settings').addEventListener('close', () => {
  if (testing) testMic(false);
  // Otherwise Space in the booth would open this again instead of recording.
  document.activeElement.blur();
});
