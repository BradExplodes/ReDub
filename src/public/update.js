// Offers a newer version of ReDub, once each time the app opens. Only ever on the title screen.
import { $, desktop, openDialog, resizing, screenNow } from './util.js';

const dialog = $('#update');
const go = dialog.querySelector('.go');
const later = dialog.querySelector('.later');
let found = null; // { version, current }, until it has been offered

function paint(state, text) {
  resizing(dialog, () => {
    dialog.dataset.state = state;
    $('#updateText').textContent = text;
    go.disabled = state === 'working' || state === 'restarting';
    go.textContent = { working: 'Updating…', restarting: 'Restarting…', failed: 'Try again' }[state] ?? 'Update and restart';
    later.disabled = state === 'restarting';
    later.textContent = state === 'working' ? 'Cancel' : 'Not now';
  });
}

function progress(share) {
  dialog.querySelector('.bar i').style.width = `${share * 100}%`;
  if (share >= 1 && dialog.dataset.state === 'working') paint('restarting', 'ReDub will open again in a moment.');
}

export async function offerUpdate() {
  if (!found || screenNow() !== 'title') return;
  const other = $('dialog[open]');
  if (other) {
    other.addEventListener('close', offerUpdate, { once: true });
    return;
  }
  const { version, current } = found;
  found = null;
  paint('', `ReDub ${version} is out. You have ${current}. Your packs and settings will stay as they are.`);
  await openDialog(dialog);
  if (dialog.dataset.state === 'working') desktop.cancelUpdate();
}

go.onclick = async () => {
  progress(0);
  paint('working', 'Getting the new version. ReDub will restart when it’s ready.');
  const result = await desktop.installUpdate();
  if (result === 'failed' && dialog.open) paint('failed', 'The update didn’t work. Check your connection and try again.');
};
// Once it's restarting, there's nothing left to cancel.
dialog.addEventListener('cancel', (event) => dialog.dataset.state === 'restarting' && event.preventDefault());

if (desktop) {
  desktop.onUpdateProgress(progress);
  desktop.checkForUpdate().then((update) => {
    found = update;
    offerUpdate();
  });
}
