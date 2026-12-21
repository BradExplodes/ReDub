// Finding dub packs on GameBanana and downloading them into the library.
// The app's own server does the talking to GameBanana, so this only works in the app.
import { choosePack, packsArrived, returnToLibrary } from './library.js';
import { sfx } from './sfx.js';
import { $, defineScreen, desktop, el, getJson, glide, icon, moveFocus, openDialog, postJson, show, toast } from './util.js';

let page = 1;
let data = null; // the page being shown
let problem = '';
let asking = 0;
let categoriesLoaded = false;
const owned = new Set(); // GameBanana ids already in the library
let jobs = new Map(); // GameBanana id -> download, as the server reports it
const failed = new Map(); // GameBanana id -> why, until tried again
let polling = null;
let showing = null; // the pack in the details pop-up

const ACTIVE = ['waiting', 'downloading', 'adding'];
const megabytes = (bytes) => `${bytes < 10e6 ? (bytes / 1e6).toFixed(1) : Math.round(bytes / 1e6)} MB`;

export function openBrowse() {
  show('browse');
  if (!categoriesLoaded) loadCategories();
  if (!data || problem) load();
  else render();
}

async function loadCategories() {
  try {
    const list = await getJson('/gamebanana/categories');
    $('#gbCategory').append(...list.map((c) => el('option', { value: c.id, textContent: c.name })));
    categoriesLoaded = true;
  } catch {
    // The list itself will say what's wrong.
  }
}

async function load({ toTop = false } = {}) {
  const ask = ++asking;
  $('#browse').classList.add('loading');
  const query = new URLSearchParams({ page, sort: $('#gbSort').value, category: $('#gbCategory').value, search: $('#gbFind').value.trim() });
  try {
    data = await getJson(`/gamebanana/packs?${query}`);
    problem = '';
    for (const p of data.packs) if (p.installed) owned.add(p.id);
  } catch (error) {
    problem = error.message;
  }
  if (ask !== asking) return;
  $('#browse').classList.remove('loading');
  render({ toTop });
  if (!categoriesLoaded && !problem) loadCategories();
}

// ---- The wall of packs ----

const cards = new Map(); // kept, so pictures don't load again
function cardFor(p) {
  const about = JSON.stringify({ ...p, installed: 0 });
  let kept = cards.get(p.id);
  if (kept?.about !== about) cards.set(p.id, (kept = { about, node: card(p), pack: p }));
  paintCard(kept.node, p);
  return kept.node;
}

function card(p) {
  const blank = () => el('span', { className: 'blank' });
  const picture = p.image ? el('img', { src: p.image, alt: '', loading: 'lazy', onerror: () => picture.replaceWith(blank()) }) : blank();
  const open = el(
    'button',
    { className: 'open', title: p.name, onclick: () => openDetails(p) },
    el('span', { className: 'shot' }, picture, el('span', { className: 'bar' }, el('i'))),
    el('strong', { textContent: p.name }),
    el('small'),
    p.mature && el('em', { textContent: 'Mature' }),
  );
  const get = el('button', { className: 'get', onclick: () => getButton(p) });
  get.append(icon('download'), icon('cross'), icon('tick'));
  const node = el('article', { className: 'online' }, open, get);
  node.classList.toggle('mature', p.mature);
  return node;
}

/** What a pack is doing right now: '', 'waiting', 'downloading', 'adding', 'have', 'failed', or 'locked' if ReDub can't open its file. */
function stateOf(p) {
  if (owned.has(p.id)) return 'have';
  if (p.archive && !['zip', 'rar'].includes(p.archive)) return 'locked';
  const job = jobs.get(p.id);
  if (job && ACTIVE.includes(job.state)) return job.state;
  return failed.has(p.id) ? 'failed' : '';
}

function progressOf(p) {
  const job = jobs.get(p.id);
  if (!job) return { share: 0, text: '' };
  if (job.state === 'adding') return { share: 1, text: 'Adding…' };
  if (job.state === 'waiting') return { share: 0, text: 'Waiting…' };
  return { share: job.size ? job.received / job.size : 0, text: job.size ? `${megabytes(job.received)} of ${megabytes(job.size)}` : megabytes(job.received) };
}

function paintCard(node, p) {
  const state = stateOf(p);
  node.dataset.state = state;
  const { share, text } = progressOf(p);
  node.querySelector('.bar i').style.width = `${Math.round(share * 100)}%`;
  const small = node.querySelector('small');
  const words = { have: 'In your library', failed: 'Couldn’t download' }[state] ?? (ACTIVE.includes(state) ? text : p.author ? `by ${p.author}` : 'GameBanana');
  if (small.textContent !== words) small.textContent = words;
  const get = node.querySelector('.get');
  get.disabled = state === 'have';
  // Not disabled, so hovering still shows why. Pressing it does nothing.
  get.ariaDisabled = state === 'locked' ? 'true' : null;
  const label = { have: 'In your library', waiting: 'Cancel', downloading: 'Cancel', adding: 'Adding', locked: `Can’t add .${p.archive} packs yet` }[state] ?? 'Download';
  get.ariaLabel = `${label}: ${p.name}`;
  get.title = label;
}

function getButton(p) {
  const state = stateOf(p);
  if (state === 'waiting' || state === 'downloading') cancel(p);
  else if (!state || state === 'failed') download(p);
}

function render({ toTop = false } = {}) {
  const pages = data ? Math.max(1, Math.ceil(data.total / data.perPage)) : 1;
  $('#gbCount').textContent = data && !problem ? data.total.toLocaleString() : '';
  $('#gbPage').textContent = `${page} / ${pages.toLocaleString()}`;
  $('#gbPrev').disabled = page <= 1;
  $('#gbNext').disabled = page >= pages;
  $('#browse').classList.toggle('single', pages === 1 || Boolean(problem));
  let items;
  if (problem) {
    items = [el('div', { className: 'offline' }, el('p', { textContent: problem }), el('button', { type: 'button', textContent: 'Try again', onclick: () => load() }))];
  } else if (!data) {
    items = [el('p', { className: 'waiting', textContent: 'Finding packs…' })];
  } else if (!data.packs.length) {
    items = [el('p', { textContent: 'No packs match your search.' })];
  } else {
    items = data.packs.map(cardFor);
  }
  glide($('#gbPacks'), items, { view: $('#gbScroll'), toTop });
}

function repaint() {
  for (const { node, pack } of cards.values()) if (node.isConnected) paintCard(node, pack);
  if (showing) paintDetails();
}

let typing;
$('#gbFind').oninput = () => {
  clearTimeout(typing);
  typing = setTimeout(() => {
    page = 1;
    load({ toTop: true });
  }, 350);
};
for (const id of ['#gbSort', '#gbCategory']) {
  $(id).onchange = () => {
    page = 1;
    load({ toTop: true });
  };
}
$('#gbPrev').onclick = () => {
  page = Math.max(1, page - 1);
  load({ toTop: true });
};
$('#gbNext').onclick = () => {
  page += 1;
  load({ toTop: true });
};

// ---- Downloading ----

async function download(p) {
  failed.delete(p.id);
  jobs.set(p.id, { id: p.id, state: 'waiting', received: 0, size: 0 });
  repaint();
  try {
    track(await postJson(`/gamebanana/downloads/${p.id}`, { name: p.name }));
  } catch (error) {
    jobs.delete(p.id);
    failed.set(p.id, error.message);
    toast(error.message);
    repaint();
  }
}

async function cancel(p) {
  try {
    track(await postJson(`/gamebanana/downloads/${p.id}/cancel`));
  } catch {
    // The next check shows where it got to.
  }
}

/** Takes the server's list of downloads, and announces the ones that finished. */
function track(list) {
  jobs = new Map(list.map((job) => [job.id, job]));
  let arrived = false;
  for (const job of list) {
    if (job.state === 'done') {
      owned.add(job.id);
      arrived = true;
      sfx('done');
      toast(`Added ${job.titles.join(', ') || job.name}`);
      postJson(`/gamebanana/downloads/${job.id}/dismiss`).catch(() => {});
      jobs.delete(job.id);
    } else if (job.state === 'failed') {
      failed.set(job.id, job.error);
      toast(`${job.name}: ${job.error}`);
      postJson(`/gamebanana/downloads/${job.id}/dismiss`).catch(() => {});
      jobs.delete(job.id);
    }
  }
  if (arrived) packsArrived();
  repaint();
  const busy = [...jobs.values()].some((job) => ACTIVE.includes(job.state));
  if (busy && !polling) polling = setInterval(check, 400);
  if (!busy && polling) {
    clearInterval(polling);
    polling = null;
  }
}

async function check() {
  try {
    track(await getJson('/gamebanana/downloads'));
  } catch {
    // Try again on the next tick.
  }
}

// ---- Details ----

/** Makes a change to the pop-up, and lets its height ease to fit instead of jumping. */
function resizing(change) {
  const dialog = $('#gbPack');
  const before = dialog.open ? dialog.offsetHeight : 0;
  change();
  if (!before || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const after = dialog.offsetHeight;
  if (Math.abs(after - before) > 1) dialog.animate({ height: [`${before}px`, `${after}px`] }, { duration: 240, easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)' });
}

async function openDetails(p) {
  const dialog = $('#gbPack');
  showing = { ...p, loading: true };
  const img = dialog.querySelector('img');
  img.src = p.image ?? '';
  img.hidden = !p.image;
  dialog.querySelector('.shot').classList.toggle('mature', p.mature);
  dialog.querySelector('h2').textContent = p.name;
  dialog.querySelector('.by').textContent = p.author ? `by ${p.author}` : '';
  dialog.querySelector('.facts').textContent = '';
  dialog.querySelector('.about').textContent = '';
  dialog.querySelector('.licence').textContent = '';
  dialog.classList.add('loading');
  paintDetails();
  const asked = showing;
  const closed = openDialog(dialog);
  let more;
  try {
    more = await getJson(`/gamebanana/packs/${p.id}`);
  } catch (error) {
    more = { ...p, problem: error.message };
  }
  if (showing !== asked) return;
  resizing(() => fill(p, more));
  await closed;
  if (showing?.id === p.id) showing = null;
}

function fill(p, more) {
  const dialog = $('#gbPack');
  const img = dialog.querySelector('img');
  showing = more;
  dialog.classList.remove('loading');
  if (more.problem && !more.text) {
    dialog.querySelector('.about').textContent = more.problem;
  } else {
    if (more.installed) owned.add(more.id);
    if (more.image && more.image !== p.image) {
      img.hidden = false;
      img.src = more.image;
    }
    dialog.querySelector('h2').textContent = more.name || p.name;
    const facts = [more.problem, more.category, more.downloads && `${more.downloads.toLocaleString()} downloads`, more.size && megabytes(more.size), ...more.ratings];
    dialog.querySelector('.facts').textContent = facts.filter(Boolean).join(' · ');
    const credits = more.credits.filter((name) => name !== more.author);
    dialog.querySelector('.by').textContent = [more.author && `by ${more.author}`, credits.length && `with ${credits.join(', ')}`].filter(Boolean).join(' ');
    dialog.querySelector('.about').textContent = more.text;
    dialog.querySelector('.licence').textContent = more.licence;
  }
  paintDetails();
}

function paintDetails() {
  const dialog = $('#gbPack');
  const p = showing;
  const state = stateOf(p);
  if (dialog.dataset.state !== state) resizing(() => (dialog.dataset.state = state));
  const { share, text } = progressOf(p);
  dialog.querySelector('.state i').style.width = `${Math.round(share * 100)}%`;
  dialog.querySelector('.state small').textContent = state === 'failed' ? failed.get(p.id) : text;
  const get = dialog.querySelector('.fetch');
  get.disabled = Boolean(p.problem) || state === 'adding' || p.loading;
  get.textContent =
    { have: 'Play it', waiting: 'Cancel download', downloading: 'Cancel download', adding: 'Adding…', failed: 'Try again' }[state] ??
    (p.problem ? 'Can’t be added here' : p.size ? `Download · ${megabytes(p.size)}` : 'Download');
}

$('#gbPack .fetch').onclick = async () => {
  const p = showing;
  if (!p) return;
  if (stateOf(p) !== 'have') return getButton(p);
  const pack = (await packsArrived()).find((q) => q.origin?.gamebanana === p.id && !q.problem);
  $('#gbPack').close();
  if (pack) choosePack(pack);
  else toast('That pack can’t be played. It may be missing its video or timestamps.');
};
$('#gbPack .site').onclick = () => showing && desktop?.openSite(showing.url);
$('#gbPack img').onerror = (event) => (event.currentTarget.hidden = true);
$('#gbPack .shot').onclick = (event) => event.currentTarget.classList.remove('mature');

defineScreen('browse', {
  back: () => returnToLibrary(),
  keys: {
    '/': () => $('#gbFind').focus(),
    ...Object.fromEntries(['arrowup', 'arrowdown', 'arrowleft', 'arrowright'].map((key) => [key, (event) => moveFocus(event, [...document.querySelectorAll('#gbPacks .open')])])),
  },
});

// Downloads carry on when this screen isn't showing, so finishing ones are still announced.
if (desktop) check();
