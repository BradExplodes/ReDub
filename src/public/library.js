// The wall of packs: search, sort, favourites, pages and adding more.
import { openBrowse } from './browse.js';
import { saveSettings, settings } from './settings.js';
import { sfx } from './sfx.js';
import { $, $$, defineScreen, desktop, el, getJson, glide, icon, moveFocus, plural, screenNow, show, toast } from './util.js';

const PER_PAGE = 30;
let packs = [];
let loaded = false;
let page = 0;
let onlyStars = false;
let top = 0; // scroll position, kept for when you come back
let importing = []; // names shown as "Adding…"
let fresh = new Set(); // ids added since the app opened
let purpose = {};

const voices = (p) => new Set(p.lines.flatMap((l) => l.characters)).size;
const fileUrl = (p, file) => `/packs/${p.id}/files/${encodeURIComponent(file)}`;

/** `choose(pack)` runs when one is picked. Multiplayer reuses this screen with its own title and back button. */
export function openLibrary({ choose, back, title = 'Packs', backLabel = 'Menu', favourites }) {
  purpose = { choose, back };
  $('#libraryTitle').textContent = title;
  $('#library .back span').textContent = backLabel;
  if (favourites !== undefined && favourites !== onlyStars) {
    setStars(favourites);
    $('#find').value = '';
    page = 0;
    top = 0;
  }
  show('library');
  $('#scroll').scrollTop = top;
  refreshPacks();
}

export async function refreshPacks() {
  try {
    packs = await getJson('/packs');
    loaded = true;
  } catch {
    toast('Couldn’t read your packs. Restart ReDub and try again.');
  }
  render();
  return packs;
}

/** After packs arrive from somewhere else, such as GameBanana: shows them as new. */
export async function packsArrived() {
  const known = new Set(packs.map((p) => p.id));
  await refreshPacks();
  for (const p of packs) if (!known.has(p.id)) fresh.add(p.id);
  render();
  return packs;
}

export const choosePack = (p) => purpose.choose(p);

export function returnToLibrary() {
  show('library');
  $('#scroll').scrollTop = top;
  render();
}

/** Stills for the title screen, spread across different packs. */
export function someStills(count) {
  const usable = packs.filter((p) => !p.problem);
  const stills = [];
  for (let round = 0; stills.length < count && round < count; round++) {
    for (const p of usable) {
      const images = [...new Set(p.lines.map((l) => l.image).filter(Boolean))];
      const image = images[Math.floor(((round + 0.5) * images.length) / Math.ceil(count / usable.length))];
      if (image) stills.push(fileUrl(p, image));
    }
  }
  return [...new Set(stills)].slice(0, count);
}

function star(button, p) {
  const on = settings.favourites.includes(p.id);
  if (!button.firstChild) button.innerHTML = '<svg><use href="#i-star"/></svg>';
  button.setAttribute('aria-pressed', on);
  button.setAttribute('aria-label', `${on ? 'Remove from favourites' : 'Favourite'}: ${p.title}`);
}

function card(p) {
  const image = p.icon ?? p.lines.find((l) => l.image)?.image;
  const picture = image ? el('img', { src: fileUrl(p, image), alt: '', loading: 'lazy' }) : el('span', { className: 'blank' });
  const open = el(
    'button',
    {
      className: 'open',
      title: [p.title, p.authors.length && `by ${p.authors.join(', ')}`, p.readme].filter(Boolean).join('\n'),
      onclick: () => (p.problem ? toast(p.problem) : (sfx('open'), purpose.choose(p))),
    },
    picture,
    el('strong', { textContent: p.title }),
    el('small', { textContent: p.problem ? 'Can’t be played' : `${plural(voices(p), 'voice')} · ${plural(p.lines.length, 'line')}` }),
    fresh.has(p.id) && el('em', { textContent: 'New' }),
  );
  open.classList.toggle('broken', Boolean(p.problem));
  const favourite = el('button', { className: 'star' });
  star(favourite, p);
  favourite.onclick = () => {
    const others = settings.favourites.filter((id) => id !== p.id);
    saveSettings({ favourites: others.length === settings.favourites.length ? [...others, p.id] : others });
    if (onlyStars) render();
    else star(favourite, p);
  };
  return el('article', {}, open, favourite);
}

function adding(name) {
  return el(
    'div',
    { className: 'importing' },
    el('div', {}, el('span', { className: 'bar' }, el('i'))),
    el('strong', { textContent: name }),
    el('small', { textContent: 'Adding…' }),
  );
}

// Cards are kept, so their pictures don't have to load again and they can glide to a new place.
const cards = new Map();
function cardFor(p) {
  const about = JSON.stringify(p) + fresh.has(p.id);
  let kept = cards.get(p.id);
  if (kept?.about !== about) cards.set(p.id, (kept = { about, node: card(p) }));
  star(kept.node.querySelector('.star'), p);
  return kept.node;
}

function render({ toTop = false } = {}) {
  const words = $('#find').value.toLowerCase().trim().split(/\s+/);
  const list = packs.filter((p) => {
    if (onlyStars && !settings.favourites.includes(p.id)) return false;
    const text = [p.title, ...p.authors, ...p.lines.flatMap((l) => l.characters)].join(' ').toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const byTitle = (a, b) => a.title.localeCompare(b.title, undefined, { numeric: true });
  list.sort([(a, b) => b.added - a.added || byTitle(a, b), byTitle, (a, b) => b.lines.length - a.lines.length][$('#order').selectedIndex]);

  const pages = Math.max(1, Math.ceil(list.length / PER_PAGE));
  page = Math.max(0, Math.min(page, pages - 1));
  const empty = loaded && !packs.length && !importing.length;
  $('#count').textContent = loaded ? list.length : '';
  $('#page').textContent = `${page + 1} / ${pages}`;
  $('#prevPage').disabled = !page;
  $('#nextPage').disabled = page + 1 >= pages;
  $('#library').classList.toggle('single', pages === 1);
  $('#library').classList.toggle('bare', empty);
  if (empty) {
    if (!$('.noPacks')) {
      glide($('#packs'), [el('div', { className: 'noPacks' }, el('h3', { textContent: 'Add your first dub pack' }), addPanel(el('div', { className: 'addPanel' })))], { view: $('#scroll') });
    }
    return;
  }
  const items = [...(page ? [] : importing.map(adding)), ...list.slice(page * PER_PAGE, (page + 1) * PER_PAGE).map(cardFor)];
  if (loaded && !items.length) {
    items.push(el('p', { textContent: onlyStars && !settings.favourites.length ? 'Star a pack to see it here.' : 'No packs match your search.' }));
  }
  glide($('#packs'), items, { view: $('#scroll'), toTop });
}

function setStars(on) {
  onlyStars = on;
  $('#stars').setAttribute('aria-pressed', on);
}
function fromTheTop() {
  page = 0;
  render({ toTop: true });
}
function turnPage(step) {
  page += step;
  render({ toTop: true });
}
$('#find').oninput = fromTheTop;
$('#order').onchange = fromTheTop;
$('#stars').onclick = () => {
  setStars(!onlyStars);
  fromTheTop();
};
$('#prevPage').onclick = () => turnPage(-1);
$('#nextPage').onclick = () => turnPage(1);
$('#scroll').onscroll = () => {
  if (screenNow() === 'library') top = $('#scroll').scrollTop;
};

// ---- Adding packs ----

async function importPacks(names, job) {
  const known = new Set(packs.map((p) => p.id));
  importing = [...names, ...importing];
  $('#find').value = '';
  setStars(false);
  fromTheTop();
  let result;
  try {
    result = await job;
  } catch {
    result = { added: [], errors: ['Something went wrong while adding that.'] };
  }
  importing = importing.filter((name) => !names.includes(name));
  await refreshPacks();
  for (const p of packs) if (!known.has(p.id)) fresh.add(p.id);
  render();
  const { added, errors } = result;
  if (added.length) sfx('done');
  const messages = [...errors];
  if (added.length) messages.unshift(`Added ${added.length > 3 ? plural(added.length, 'pack') : added.join(', ')}`);
  if (messages.length) toast(messages.join('\n'));
}

async function choose(kind) {
  if ($('#addPacks').open) $('#addPacks').close();
  const paths = await desktop.pickPacks(kind);
  if (paths.length) importPacks(paths.map((p) => p.split(/[\\/]/).at(-1)), desktop.importPacks(paths));
}

function addPanel(box) {
  const svg = '<svg viewBox="0 0 24 24"><path d="M12 15V4m-4.5 4.5L12 4l4.5 4.5M4 15v5h16v-5"/></svg>';
  const zone = el(
    'div',
    { className: 'dropZone', innerHTML: svg },
    el('p', { textContent: 'Drop a dub pack’s folder, .zip or .rar anywhere in this window' }),
    el(
      'div',
      {},
      el('button', { type: 'button', textContent: 'Choose file', onclick: () => choose('zip') }),
      el('button', { type: 'button', textContent: 'Choose folder', onclick: () => choose('folder') }),
    ),
  );
  box.replaceChildren(
    el('button', { type: 'button', className: 'primary findOnline', onclick: findOnline }, icon('download'), 'Browse and download packs'),
    el('p', { className: 'hint', textContent: 'Right here in ReDub, from the thousands shared on GameBanana' }),
    el('div', { className: 'or' }, el('span', { textContent: 'or' })),
    zone,
    el('button', { type: 'button', className: 'flat', textContent: 'Open packs folder', onclick: () => desktop.revealPacks() }),
  );
  return box;
}

function findOnline() {
  if ($('#addPacks').open) $('#addPacks').close();
  openBrowse();
}

if (desktop) {
  addPanel($('#addPacks .addPanel'));
  $('#addButton').onclick = () => $('#addPacks').showModal();
  $('#findButton').onclick = findOnline;
} else {
  $('#addButton').hidden = true;
  $('#findButton').hidden = true;
}

const canDrop = () => desktop && screenNow() === 'library' && !$('#settings').open;
addEventListener('dragover', (event) => {
  event.preventDefault();
  const ok = canDrop() && event.dataTransfer.types.includes('Files');
  event.dataTransfer.dropEffect = ok ? 'copy' : 'none';
  if (ok && $('#addPacks').open) $('#addPacks').close();
  $('#dropHere').hidden = !ok;
});
addEventListener('dragleave', (event) => {
  if (event.relatedTarget === null) $('#dropHere').hidden = true;
});
addEventListener('drop', (event) => {
  event.preventDefault();
  $('#dropHere').hidden = true;
  const files = [...event.dataTransfer.files];
  if (canDrop() && files.length) importPacks(files.map((f) => f.name), desktop.importFiles(files));
});

defineScreen('library', {
  back: () => purpose.back(),
  keys: {
    '/': () => $('#find').focus(),
    ...Object.fromEntries(['arrowup', 'arrowdown', 'arrowleft', 'arrowright'].map((key) => [key, (event) => moveFocus(event, $$('.open'))])),
  },
});
