// Small helpers used everywhere, and moving between screens.

export const $ = (selector) => document.querySelector(selector);
export const $$ = (selector) => [...document.querySelectorAll(selector)];
export const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
};
/** One of the symbols at the top of index.html. */
export const icon = (name) => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.innerHTML = `<use href="#i-${name}"/>`;
  return svg;
};

export const desktop = window.desktop; // missing when a friend plays in a normal browser
export const visitor = document.documentElement.classList.contains('visitor');

export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const clamp = (v, low, high) => Math.max(low, Math.min(high, v));
export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
export const listNames = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
export const clock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

export async function getJson(url, options) {
  const response = await fetch(url, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? 'Something went wrong.');
  return data;
}
export const postJson = (url, data = {}) =>
  getJson(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });

export const postFile = (url, body, headers) => getJson(url, { method: 'POST', body, headers });

export function toast(message) {
  $('#toast').textContent = message;
  $('#toast').hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => ($('#toast').hidden = true), 6000);
}

/** Opens a dialog and resolves with the value of the button that closed it ('' for Esc). */
export async function openDialog(dialog) {
  dialog.returnValue = '';
  dialog.showModal();
  await new Promise((resolve) => dialog.addEventListener('close', resolve, { once: true }));
  return dialog.returnValue;
}

/** "Are you sure?" Resolves true to go ahead. */
export async function confirmLeave({ title, text, stay, leave }) {
  const dialog = $('#confirm');
  if (dialog.open) return false;
  $('#confirmTitle').textContent = title;
  $('#confirmText').textContent = text;
  dialog.querySelector('[value=stay]').textContent = stay;
  dialog.querySelector('[value=leave]').textContent = leave;
  return (await openDialog(dialog)) === 'leave';
}

// ---- Screens ----

const screens = {};
let current = '';

/** `leave` runs when the screen closes. `back` is its back button and Esc. `keys` are its shortcuts. */
export function defineScreen(name, screen) {
  screens[name] = screen;
  const button = $(`#${name} .back`);
  if (button) button.onclick = () => screen.back();
}
export const screenNow = () => current;

export function show(name) {
  if (name === current) return;
  $('#toast').hidden = true;
  screens[current]?.leave?.();
  current = name;
  for (const main of $$('main')) main.hidden = main.id !== name;
  screens[name]?.enter?.();
}

document.addEventListener('keydown', (event) => {
  if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || $('dialog[open]')) return;
  const screen = screens[current];
  const typing = event.target.matches('input:not([type=range], [type=checkbox]), select');
  if (event.key === 'Escape') {
    // Otherwise the same key press would close a dialog that going back opens.
    event.preventDefault();
    if (typing && event.target.value && event.target.type === 'search') event.target.value = '';
    else if (!screen.escape?.()) screen.back?.();
    return;
  }
  if (typing) return;
  // A focused button keeps its own Space and Enter.
  if ([' ', 'Enter'].includes(event.key) && event.target.closest('button')) return;
  const action = screen.keys?.[event.key.toLowerCase()];
  if (!action) return;
  event.preventDefault();
  action(event);
});

/** Arrow keys move between things laid out in rows, even when the rows don't line up. */
export function moveFocus(event, items) {
  if (!event.key.startsWith('Arrow') || !items.length) return;
  event.preventDefault();
  const from = document.activeElement;
  const at = items.indexOf(from);
  if (at < 0) {
    items[0].focus();
  } else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
    items[at + (event.key === 'ArrowRight' ? 1 : -1)]?.focus();
  } else {
    const place = (item) => item.getBoundingClientRect();
    const down = event.key === 'ArrowDown';
    const beyond = items.filter((b) => (down ? place(b).top > place(from).top + 5 : place(b).top < place(from).top - 5));
    if (!beyond.length) return;
    const row = place(down ? beyond[0] : beyond.at(-1)).top;
    const distance = (b) => Math.abs(place(b).left - place(from).left);
    beyond.filter((b) => Math.abs(place(b).top - row) < 5).sort((a, b) => distance(a) - distance(b))[0].focus();
  }
}
