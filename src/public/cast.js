// Character tiles, and the solo "Who are you voicing?" screen.
import { characterOrder } from './casting.js';
import { loadLines, portrait, prepareVideo } from './pack.js';
import { $, $$, defineScreen, el, icon, moveFocus, plural, screenNow, show } from './util.js';

// ---- Tiles, also used by the multiplayer screens ----

/** Uses the largest tile that shows the whole cast at once. Past that, names stay readable and the wall scrolls. */
function layoutTiles(list) {
  const n = list.children.length;
  const W = list.clientWidth - 21;
  const H = list.clientHeight - 21;
  if (W <= 0 || H <= 0 || !n) return;
  const narrow = W < 500;
  const min = narrow ? 104 : 116;
  const max = Math.max(min, Math.min(W * (narrow ? 0.8 : 0.36), H * 0.95));
  let w = Math.floor(max);
  let gap;
  let font;
  let cols;
  for (; ; w--) {
    gap = Math.max(8, Math.round(w * 0.065));
    font = Math.max(13, Math.min(26, w * 0.078));
    cols = Math.max(1, Math.floor((W + gap) / (w + gap)));
    if (w <= min) break;
    const height = (w * 0.948 * 9) / 16 + w * 0.052 + font * 1.9 + 3;
    if (Math.ceil(n / cols) * (height + gap) - gap <= H) break;
  }
  // Even rows: four people are two pairs, not three and one.
  cols = Math.ceil(n / Math.ceil(n / cols));
  list.style.paddingInline = `${Math.max(10, Math.floor((list.clientWidth - cols * (w + gap) + gap) / 2) - 1)}px`;
  list.style.setProperty('--w', `${w}px`);
  list.style.setProperty('--f', `${font}px`);
  list.style.setProperty('--g', `${gap}px`);
}

/** Fills a wall with a pack's characters. Without `pick`, the tiles are read-only. */
export function fillTiles(list, pack, { mark, pick }) {
  list.replaceChildren(
    ...pack.roles.map((role) => {
      const picture = el('div');
      portrait(pack, role.name).then((src) => src && picture.append(el('img', { src, alt: '' })));
      const tile = el(
        pick ? 'button' : 'div',
        { className: 'pick', title: role.name },
        picture,
        el('strong', { textContent: role.name }),
        el('small', { textContent: plural(role.count, 'line') }),
        mark(),
      );
      if (pick) tile.onclick = () => pick(role);
      return tile;
    }),
  );
  list.scrollTop = 0;
  layoutTiles(list);
}

for (const list of $$('.tiles')) {
  new ResizeObserver(() => layoutTiles(list)).observe(list);
  list.onkeydown = (event) => list.querySelector('button') && moveFocus(event, [...list.children]);
}

// ---- Solo ----

let pack;
let selected = new Set();
let callbacks = {};
let busy = false;

const chosenLines = () => pack.lines.filter((l) => l.characters.some((name) => selected.has(name)));

/** The lines to record: one character after another, in the order they first speak. */
export const soloLines = () => characterOrder(pack.lines, chosenLines(), (name) => selected.has(name));
export const soloRoles = () => pack.roles.filter((r) => selected.has(r.name)).map((r) => r.name);

/** Opens a new pack. `enter` runs once it's loaded and the player is ready to record. */
export function openCast(newPack, { enter, back }) {
  pack = newPack;
  callbacks = { enter, back };
  selected = new Set(pack.roles.map((r) => r.name));
  busy = false;
  $('#castTitle').textContent = pack.title;
  $('#castTitle').title = pack.authors.length ? `by ${pack.authors.join(', ')}` : '';
  fillTiles($('#roleList'), pack, {
    mark: () => {
      const tick = el('i', { ariaHidden: 'true' });
      tick.append(icon('tick'));
      return tick;
    },
    pick: (role) => {
      if (!selected.delete(role.name)) selected.add(role.name);
      refresh();
    },
  });
  refresh();
  show('cast');
  // Get started while the player is choosing. Problems are reported when they press Enter.
  prepareVideo(pack).catch(() => {});
  loadLines(pack).catch(() => {});
}

function refresh() {
  [...$('#roleList').children].forEach((tile, i) => tile.setAttribute('aria-pressed', selected.has(pack.roles[i].name)));
  const n = chosenLines().length;
  if (!busy) $('#total').textContent = n ? `${plural(selected.size, 'voice')} · ${plural(n, 'line')}` : 'Select at least one voice';
  $('#enter').disabled = busy || !n;
  $('#toggleCast').textContent = selected.size === pack.roles.length ? 'Clear all' : 'Select all';
}

$('#toggleCast').onclick = () => {
  selected = new Set(selected.size === pack.roles.length ? [] : pack.roles.map((r) => r.name));
  refresh();
};

$('#enter').onclick = async () => {
  const target = pack;
  busy = true;
  refresh();
  const say = (text) => {
    if (pack === target) $('#total').textContent = text;
  };
  let problem;
  try {
    const slow = setTimeout(() => say('Getting the pack ready…'), 250);
    await Promise.all([
      loadLines(pack),
      prepareVideo(pack, (p) => (clearTimeout(slow), say(`Getting the video ready: ${Math.round(p * 100)}% (first time only)`))),
    ]).finally(() => clearTimeout(slow));
  } catch (error) {
    problem = error.message;
  }
  if (pack !== target) return;
  busy = false;
  refresh();
  if (problem) say(problem);
  else if (screenNow() === 'cast') callbacks.enter();
};

defineScreen('cast', {
  back: () => callbacks.back(),
  keys: { enter: () => $('#enter').click() },
});
