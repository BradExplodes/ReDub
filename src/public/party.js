// Multiplayer, as the page sees it. The host's computer keeps the real state (see server/lobby.js)
// and sends it to everyone on every change. This file draws it and sends back what the player does.
import { LEAD, audioContext, buildMix, loadBuffer, matchGain, peaks, renderWav, toWav } from './audio.js';
import { boothBusy, boothIndex, followCue, followCut, goTo, openBooth, refreshBooth } from './booth.js';
import { openBrowse } from './browse.js';
import { ALL, playerLines, records, voices } from './casting.js';
import { fillTiles } from './cast.js';
import { openLibrary, packsArrived, setBorrowing, setFriendPacks } from './library.js';
import { WAVE_RATE, loadBacking, loadLines, makePack, portrait, prepareVideo } from './pack.js';
import { followFilm, makingProgress, openMaking, openPremiere } from './premiere.js';
import { PROTOCOL } from './protocol.js';
import { dropMic, holdMic, saveSettings, settings } from './settings.js';
import { sfx } from './sfx.js';
import { teamMatch, waveformMatch } from './similarity.js';
import { download } from './solo.js';
import { $, $$, confirmLeave, defineScreen, el, fadeIn, getJson, glide, icon, listNames, openDialog, plural, postFile, postJson, resizing, screenNow, show, toast, visitor, wait } from './util.js';

const ALL_COLOUR = '#24435b';
const SHARED_COLOUR = '#5c788d';

let socket = null;
let active = false; // in a lobby, or trying to get back into one
let token = '';
let state = null;
let me = null; // this player's entry in state.players
let cast = new Map();
let pack = null;
let packKey = 0;
let videoUrl = '';
let place = 'room'; // room, library, waiting for a friend's pack in the library, host or browse
let brush = ''; // the player (or ALL) the host is handing characters to
let lag = 0.05; // seconds for a message from the host to arrive
let shelfSent = false; // this player's packs have been offered to the host since connecting
let shelfSeen = -1; // the host's last look at friends' packs
let friendPacks = [];
let borrowSeen = ''; // the last pack from a friend that finished, one way or the other

export const inParty = () => active;
const isHost = () => Boolean(me?.host);
const player = (id) => state.players.find((p) => p.id === id);
const nameOf = (id) => (id === me.id ? 'You' : player(id)?.name ?? 'Someone');
const inSentence = (p) => (p.id === me.id ? 'you' : p.name);
const hostName = () => state.players.find((p) => p.host)?.name ?? 'the host';
const send = (message) => socket?.readyState === WebSocket.OPEN && socket.send(JSON.stringify(message));

// ---- Connecting ----

function connect() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/party/socket`);
    let pinged = 0;
    let beat;
    const ping = () => {
      pinged = performance.now();
      ws.send('{"type":"ping"}');
    };
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'hello', name: settings.name, token, protocol: PROTOCOL }));
      ping();
      beat = setInterval(ping, 4000);
    };
    ws.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.type === 'pong') {
        const now = (performance.now() - pinged) / 2000;
        lag = Math.min(now, lag * 0.8 + now * 0.2 + 0.002);
      } else if (message.type === 'welcome') {
        socket = ws;
        token = message.token;
        shelfSent = false;
        if (visitor) sessionStorage.setItem('token', token);
        resolve();
      } else if (message.type === 'closed') {
        ws.onclose = null;
        clearInterval(beat);
        if (socket === ws) leaveParty(message.reason);
        reject(Object.assign(new Error(message.reason), { final: true }));
      } else if (socket === ws) {
        receive(message);
      }
    };
    ws.onclose = () => {
      clearInterval(beat);
      reject(new Error('Couldn’t connect to the lobby.'));
      if (socket !== ws) return;
      socket = null;
      if (active) reconnect();
    };
  });
}

async function reconnect() {
  toast('Connection lost. Getting you back in…');
  for (const delay of [0.5, 1, 2, 4, 5, 5, 5, 5]) {
    await wait(delay * 1000);
    if (!active) return;
    try {
      await connect();
      toast('You’re back.');
      return;
    } catch (error) {
      if (error.final) return leaveParty(error.message);
    }
  }
  return leaveParty('The connection to the lobby was lost.');
}

/** Opens or joins a lobby. `reach` makes sure there's something to connect to. */
async function enter(button, reach) {
  const name = $('#playerName').value.trim();
  if (!name) {
    $('#playerName').focus();
    toast('Enter your name first.');
    return;
  }
  saveSettings({ name });
  audioContext(); // browsers only allow sound after a click, and this is one
  const text = button.textContent;
  button.disabled = true;
  button.textContent = 'Connecting…';
  try {
    await reach();
    token = (visitor && sessionStorage.getItem('token')) || '';
    active = true;
    await connect();
    holdMic('party'); // asked for once, then kept until they leave
  } catch (error) {
    active = false;
    toast(error.message);
  } finally {
    button.disabled = false;
    button.textContent = text;
  }
}

/** Leaves, or tidies up after being dropped when there's a `reason`. */
function leaveParty(reason) {
  if (!active) return;
  if (!reason) send({ type: 'leave' });
  active = false;
  const ws = socket;
  socket = null;
  ws?.close();
  sessionStorage.removeItem('token');
  if (!visitor) postJson('/party/leave').catch(() => {});
  if (videoUrl.startsWith('blob:')) URL.revokeObjectURL(videoUrl);
  state = me = pack = null;
  packKey = 0;
  friendPacks = [];
  shelfSeen = -1;
  setBorrowing(null);
  videoUrl = '';
  token = '';
  place = 'room';
  endGame();
  for (const dialog of $$('#absent[open], #confirm[open]')) dialog.close();
  dropMic('party');
  show('multi');
  if (reason) toast(reason);
}

async function askToLeave() {
  const others = state.players.length > 1;
  const busy = state.phase !== 'lobby';
  if (others || busy) {
    const sure = await confirmLeave({
      title: isHost() ? 'Close the lobby?' : 'Leave the lobby?',
      text: isHost() ? 'Everyone will be sent back to the start.' : busy ? 'The game will go on without you.' : 'You can come back with the same link.',
      stay: 'Stay',
      leave: isHost() ? 'Close it' : 'Leave',
    });
    if (!sure) return;
  }
  leaveParty();
}

function receive(message) {
  const { type } = message;
  if (type === 'state') update(message);
  else if (type === 'problem') toast(message.message);
  else if (type === 'lend') lend(message);
  else if (type === 'cue') {
    if (session?.role === 'follow') $('#card').hidden = true;
    followCue(message.mode, message.lead);
    paintWatching();
  } else if (type === 'cut') followCut(message.kept);
  else if (type === 'film') {
    heardFilm = { film: message, time: performance.now() };
    if (seated) followFilm(message, lag);
  }
}

function update(next) {
  state = next;
  if (state.phase !== 'lobby' && place === 'browse') place = 'room';
  me = player(state.you);
  cast = new Map(state.cast);
  if (!shelfSent && !isHost() && !visitor) offerPacks();
  if (isHost()) followBorrow();
  if (state.pack && state.pack.key !== packKey) loadPack();
  videoReady?.();
  if (state.phase === 'lobby') {
    endGame();
    paintLobby();
  } else if (!pack?.ready) {
    // Came back after a refresh, and the pack is still on its way.
    if (pack) show(isHost() ? 'host' : 'guest');
    paintLobby();
  } else if (state.phase === 'recording') {
    if (state.sameTime) paintQueue();
    else paintTurn();
  } else if (state.phase === 'making') {
    if (!making) makeFilm();
    makingProgress(state.making, !isHost() ? `${hostName()}’s computer is putting it together` : state.making ? undefined : 'Collecting everyone’s takes');
  } else {
    if (!premiering) openShow();
    paintSeats();
  }
}

// ---- Getting the pack ----

let videoReady = null;

/** Resolves once the host's computer has the video ready to send. */
function waitForVideo(key) {
  return new Promise((resolve, reject) => {
    videoReady = () => {
      if (packKey !== key || !state) reject(new Error(''));
      else if (state.video.error) reject(new Error(state.video.error));
      else if (state.video.ready) resolve();
      else return;
      videoReady = null;
    };
    videoReady();
  });
}

/** Downloads a file in pieces, so a hiccup only costs a retry of one piece. */
async function fetchInPieces(url, report) {
  const SIZE = 2 * 1024 * 1024;
  const piece = async (i) => {
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch(url, { headers: { Range: `bytes=${i * SIZE}-${(i + 1) * SIZE - 1}` } });
        if (response.status !== 206) throw new Error(`The host answered ${response.status}`);
        return { data: await response.blob(), total: Number(response.headers.get('content-range').split('/')[1]) };
      } catch (error) {
        if (attempt === 5 || !active) throw error;
        await wait(600 * 2 ** attempt);
      }
    }
  };
  const first = await piece(0);
  const pieces = [first.data];
  const count = Math.ceil(first.total / SIZE);
  let next = 1;
  let done = 1;
  report(done / count);
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      while (next < count) {
        const i = next++;
        pieces[i] = (await piece(i)).data;
        report(++done / count);
      }
    }),
  );
  return new Blob(pieces, { type: 'video/mp4' });
}

async function loadPack() {
  const key = (packKey = state.pack.key);
  pack = null;
  if (videoUrl.startsWith('blob:')) URL.revokeObjectURL(videoUrl);
  videoUrl = '';
  let told = -1;
  const tell = (progress, loaded = false) => {
    if (key !== packKey || (!loaded && progress - told < 0.02)) return;
    told = progress;
    send({ type: 'loading', key, progress, loaded });
  };
  try {
    let loading;
    if (isHost()) {
      // The host has the files already.
      const own = (await getJson('/packs')).find((p) => p.id === state.pack.id);
      loading = makePack(own, `/packs/${own.id}`);
    } else {
      loading = makePack(await getJson('/party/pack'), '/party');
    }
    if (key !== packKey) return;
    pack = loading;
    fillWalls();
    update(state); // now there's something to show
    await loadLines(loading, (p) => tell(p * 0.2));
    await waitForVideo(key);
    if (isHost()) {
      await prepareVideo(loading);
      videoUrl = loading.videoUrl;
    } else {
      const blob = await fetchInPieces(loading.videoUrl, (p) => tell(0.2 + p * 0.8));
      if (key !== packKey) return;
      videoUrl = URL.createObjectURL(blob);
    }
    loading.ready = true;
    tell(1, true);
    if (state?.phase !== 'lobby') update(state);
  } catch (error) {
    if (key !== packKey || !active) return;
    console.error(error);
    toast(`The pack couldn’t be loaded. ${error.message}`);
  }
}

// ---- The lobby ----

function roster(list, { pick, remove, everyone, detail, count }) {
  const people = [...state.players.map((p) => ({ ...p, label: `${p.id === me.id ? 'You' : p.name}${p.host ? ' (host)' : ''}` }))];
  if (everyone) people.push({ id: ALL, colour: ALL_COLOUR, label: 'Everyone' });
  // Only rebuild when people come or go, so hovering, focus and fades carry on undisturbed.
  const key = JSON.stringify(people.map((p) => [p.id, p.label])) + Boolean(pick);
  if (list.dataset.key !== key) {
    list.dataset.key = key;
    const rows = new Map([...list.children].map((row) => [row.dataset.key, row]));
    glide(
      list,
      people.map((p) => {
        const same = JSON.stringify([p.id, p.label, Boolean(pick)]);
        if (rows.has(same)) return rows.get(same);
        const badge = el('i', { ariaHidden: 'true' }, p.id === ALL ? icon('people') : p.host ? '★' : p.name[0].toUpperCase());
        const text = el('span', {}, el('strong', { textContent: p.label }), el('small'));
        const row = el(pick ? 'button' : 'div', { className: 'player', type: 'button' }, badge, text, el('output'));
        row.dataset.key = same;
        row.style.setProperty('--who', p.colour);
        if (p.id === ALL) row.classList.add('everyone');
        if (pick) row.onclick = () => pick(p.id);
        if (remove && !p.host) {
          row.append(el('button', { className: 'flat remove', title: `Remove ${p.name}`, ariaLabel: `Remove ${p.name}`, textContent: '×', onclick: () => remove(p.id) }));
        }
        return row;
      }),
    );
  }
  people.forEach((p, i) => {
    const row = list.children[i];
    row.classList.toggle('gone', p.connected === false);
    row.querySelector('small').textContent = detail(p) ?? '';
    row.querySelector('output').textContent = count?.(p) ?? '';
  });
}

const gettingPack = (p) => {
  if (p.connected === false) return 'Reconnecting…';
  if (!state.pack || p.loaded || p.id === ALL) return null;
  return state.video.ready ? `Getting the pack: ${Math.round(p.progress * 100)}%` : 'Waiting for the pack';
};

function paintLobby() {
  if (state.phase === 'lobby' && place !== 'browse') {
    if (isHost()) {
      if (place === 'room' || (place === 'host' && pack)) show(place);
    } else {
      show(state.pack && pack ? 'guest' : 'room');
    }
  }
  for (const box of $$('.sameTime')) box.checked = state.sameTime;
  paintRoom();
  if (pack) paintWalls();
}

/** What a guest sees while the host is getting a friend's pack. */
function borrowText() {
  const b = state.borrow;
  if (!b || ['done', 'failed'].includes(b.state)) return null;
  const percent = b.total ? `: ${Math.floor((b.received / b.total) * 100)}%` : '…';
  if (b.from === me.id && b.via !== 'gamebanana') return `Sending “${b.title}” to ${hostName()}${percent}`;
  const from = b.via === 'gamebanana' ? 'GameBanana' : (player(b.from)?.name ?? 'a friend');
  return `${hostName()} is getting “${b.title}” from ${from}${b.state === 'adding' ? '' : percent}`;
}

function paintRoom() {
  const { link } = state;
  $('#room').classList.toggle('guest', !isHost());
  $('#roomTitle').textContent = isHost() ? 'Your lobby' : `${hostName()}’s lobby`;
  roster($('#roomPlayers'), {
    detail: (p) => gettingPack(p) ?? (p.host ? 'Host' : 'Ready'),
    remove: isHost() && ((id) => send({ type: 'remove', player: id })),
  });
  const n = state.players.length;
  $('#roomStatus').textContent = n === 1 ? 'Waiting for friends to join' : plural(n, 'player');
  $('#room .waiting span').textContent = borrowText() ?? `Waiting for ${hostName()} to choose a pack`;
  // Once there's a pack, the main button goes back to casting it, and another one changes it.
  const chosen = Boolean(state.pack);
  $('#changePack').hidden = !chosen;
  const label = chosen ? 'Back to casting' : 'Choose a pack';
  if ($('#choosePack').firstChild.textContent.trim() !== label) $('#choosePack').firstChild.textContent = `${label} `;

  const open = link.status === 'open';
  const failed = link.status === 'failed';
  const direct = link.kind === 'direct';
  const panel = open ? 'linkReady' : failed ? 'linkFailed' : 'linkWorking';
  const paint = () => paintLink(link, panel, direct);
  // Only a change of contents eases, not the first look at it. Progress along the bar repaints this many times a second.
  const look = [panel, direct].join();
  if (look === linkLook || !linkLook) paint();
  else {
    resizing($('.invitePanel'), paint);
    fadeIn($(`#${panel}`));
  }
  linkLook = look;
}

let linkLook = '';

/** Why friends elsewhere can't use this address, when the router couldn't open a port. */
const HOME_ONLY = {
  none: 'Your router didn’t answer, so ReDub couldn’t open a port.',
  refused: 'Your router wouldn’t let ReDub open a port. Turning on UPnP in its settings may fix that.',
  shared: 'Your internet provider shares your address with other homes, so friends can’t reach it.',
};

function directHelp({ outside, reason, others }) {
  const list = others.join(' or ');
  if (outside) return `Friends type this into the ReDub app. Only give it to people you trust, as it includes your IP address.${list ? ` On your own Wi-Fi, use ${list} if it doesn’t work.` : ''}`;
  return `${HOME_ONLY[reason] ?? HOME_ONLY.refused} This code only works on your home network or through Tailscale.${list ? ` Also try ${list}.` : ''}`;
}

function paintLink(link, panel, direct) {
  for (const id of ['linkWorking', 'linkReady', 'linkFailed']) $(`#${id}`).hidden = id !== panel;
  const open = panel === 'linkReady';
  const downloading = link.status === 'downloading';
  $('#linkNote').textContent = direct ? 'Asking your router to let friends in…' : downloading ? 'Getting the link tool (first time only)…' : 'Making your link…';
  $('#linkWorking .orDirect').hidden = direct;
  $('#linkWorking .bar').classList.toggle('busy', !downloading);
  $('#linkWorking .bar i').style.width = downloading ? `${link.progress * 100}%` : '';
  if (panel === 'linkFailed') $('#linkProblem').textContent = link.message;
  if (open) {
    $('#code').textContent = link.code;
    $('#copyLink').hidden = direct;
    // Changing how friends connect would cut off anyone already here.
    $('#useLink').hidden = !direct || state.players.length > 1;
    $('#copyCode').classList.toggle('primary', direct);
    $('#codeHelp').textContent = direct ? directHelp(link) : 'Friends open the link in a browser, or type the code in ReDub.';
  }
}

async function copy(text, button) {
  const label = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
  } catch {
    button.textContent = 'Couldn’t copy';
  }
  await wait(1600);
  button.textContent = label;
}
$('#copyLink').onclick = () => copy(state.link.url, $('#copyLink'));
$('#copyCode').onclick = () => copy(state.link.code, $('#copyCode'));
for (const id of ['retryLink', 'useLink']) $(`#${id}`).onclick = () => send({ type: 'link' });
for (const button of $$('.goDirect')) button.onclick = () => send({ type: 'link', direct: true });
for (const box of $$('.sameTime')) box.onchange = () => send({ type: 'sameTime', on: box.checked });

$('#choosePack').onclick = () => {
  if (state.pack && pack) {
    place = 'host';
    paintLobby();
  } else {
    choosePack();
  }
};
$('#changePack').onclick = () => choosePack('room');
$('#swapPack').onclick = () => choosePack('host');

// Only the local app has a pack library. A browser invite never grants access
// to the host's download queue.
if (!visitor) {
  for (const id of ['room', 'host', 'guest']) {
    const settingsButton = $(`#${id} header .settings`);
    const find = el('button', { className: 'flat lobbyFind', onclick: findPacks }, icon('download'), 'Find packs');
    const tools = el('div', { className: 'lobbyTools' }, find);
    settingsButton.replaceWith(tools);
    tools.append(settingsButton);
  }
}

function findPacks() {
  if (state?.phase !== 'lobby') return;
  const from = place;
  place = 'browse';
  openBrowse({
    back() {
      place = from;
      paintLobby(); // the host may have chosen a pack while we were browsing
    },
    choose: isHost() ? selectPack : null,
  });
}

function selectPack(p) {
  if (p.friend) {
    place = 'waiting';
    send({ type: 'borrow', player: p.friend.id, id: p.id });
    toast('You can play a pack from your library while this one downloads.');
    return;
  }
  place = 'host';
  if (state.pack?.id !== p.id) send({ type: 'pack', id: p.id });
  else if (pack) paintLobby();
  else loadPack();
}

/** Opens the host's packs. Backing out returns to where they came from. */
function choosePack(from = 'room') {
  place = 'library';
  openLibrary({
    title: state.pack ? 'Change pack' : 'Choose a pack',
    backLabel: from === 'host' ? 'Casting' : 'Lobby',
    favourites: false,
    back() {
      place = from === 'host' && pack ? 'host' : 'room';
      paintLobby();
    },
    friends: friendPacks,
    choose: selectPack,
  });
}

// ---- Sharing packs with the host ----

const thumbs = new Map(); // pack id -> a small picture, drawn once

/** A small JPEG of a pack's picture, so the host can see it without reaching this computer. */
async function thumbOf(p) {
  if (thumbs.has(p.id)) return thumbs.get(p.id);
  const file = p.icon ?? p.lines.find((l) => l.image)?.image;
  let thumb = null;
  if (file) {
    try {
      const image = new Image();
      image.src = `/packs/${p.id}/files/${encodeURIComponent(file)}`;
      await image.decode();
      const canvas = el('canvas', { width: 256, height: 144 });
      const context = canvas.getContext('2d');
      const scale = Math.min(256 / image.width, 144 / image.height);
      context.fillStyle = '#101a26';
      context.fillRect(0, 0, 256, 144);
      context.drawImage(image, (256 - image.width * scale) / 2, (144 - image.height * scale) / 2, image.width * scale, image.height * scale);
      thumb = canvas.toDataURL('image/jpeg', 0.72);
    } catch {
      // No picture, then.
    }
  }
  thumbs.set(p.id, thumb);
  return thumb;
}

let shelfRevision = 0;

/** Tells the host which packs this player has, or that they've stopped sharing. */
async function offerPacks(packs) {
  const revision = ++shelfRevision;
  shelfSent = true;
  let list = [];
  if (settings.sharePacks) {
    try {
      const own = (packs ?? await getJson('/packs')).filter((p) => !p.problem);
      list = await Promise.all(
        own.map(async (p) => ({
          id: p.id,
          title: p.title,
          lines: p.lines.length,
          voices: new Set(p.lines.flatMap((l) => l.characters)).size,
          characters: [...new Set(p.lines.flatMap((l) => l.characters))],
          added: p.added,
          gamebanana: p.origin?.gamebanana,
          thumb: await thumbOf(p),
        })),
      );
    } catch {
      return;
    }
  }
  if (revision !== shelfRevision || !active || isHost()) return;
  // The host takes up to 4 MB of this, so pictures go first on a very big shelf.
  list = list.slice(0, 2000);
  const size = () => JSON.stringify({ packs: list }).length;
  for (let end = list.length; end > 0 && size() > 3_500_000; end -= 50) list.slice(end - 50, end).forEach((p) => (p.thumb = null));
  const body = JSON.stringify({ packs: list });
  postFile('/party/shelf', body, { 'x-redub-player': token, 'Content-Type': 'application/json' }).catch(() => (shelfSent = false));
}

$('#sharePacks').checked = settings.sharePacks;
$('#sharePacks').onchange = () => {
  saveSettings({ sharePacks: $('#sharePacks').checked });
  if (active && !isHost()) offerPacks();
};
$('#room .shareSwitch').hidden = visitor;
document.addEventListener('packsDownloaded', ({ detail }) => {
  if (active && me && !isHost() && !visitor && settings.sharePacks) offerPacks(detail);
});

/** The host chose one of this player's packs. */
async function lend({ id, key }) {
  if (!settings.sharePacks) return send({ type: 'lendFailed', key, message: `${settings.name} stopped sharing their packs.` });
  try {
    await postFile('/party/lend', JSON.stringify({ id, key }), { 'x-redub-player': token, 'Content-Type': 'application/json' });
  } catch (error) {
    send({ type: 'lendFailed', key, message: error.message });
  }
}

/** The host keeps an eye on friends' packs, and on one that's on its way. */
async function followBorrow() {
  setBorrowing(state.borrow);
  const b = state.borrow;
  if (b && ['done', 'failed'].includes(b.state) && borrowSeen !== b.key) {
    borrowSeen = b.key;
    // Leaving the picker or choosing another pack gives up auto-selection, even if
    // we return to the picker before the transfer finishes.
    const waiting = place === 'waiting' && state.phase === 'lobby' && screenNow() === 'library';
    if (place === 'waiting') place = 'library';
    if (b.state === 'done') {
      packsArrived();
      if (waiting) selectPack({ id: b.localId });
      else toast(`“${b.title}” is ready in your library.`);
    } else {
      toast(`Couldn’t get “${b.title}”. ${b.error}`);
    }
  }
  if (state.shelves === shelfSeen) return;
  shelfSeen = state.shelves;
  try {
    friendPacks = await getJson('/party/shelves');
    setFriendPacks(friendPacks);
  } catch {
    shelfSeen = -1;
  }
}

// ---- Casting ----

function fillWalls() {
  const mark = () => el('span', { className: 'owner', hidden: true });
  for (const title of $$('.packTitle')) title.textContent = pack.title;
  if (isHost()) fillTiles($('#hostList'), pack, { mark, pick: (role) => send({ type: 'assign', name: role.name, player: brush }) });
  else fillTiles($('#guestList'), pack, { mark });
  for (const tile of $$('#guestList .pick')) tile.onanimationend = () => tile.classList.remove('landed');
}

const linesFor = (id) => playerLines(pack.lines, cast, id).length;
const shareOf = (name, id) => pack.lines.filter((l) => l.characters.includes(name) && records(cast.get(name), l, id)).length;
const partsOf = (id) => [...cast.values()].filter((e) => (id === ALL ? e.all : voices(e, id))).length;

function paintTiles(list, focus) {
  [...list.children].forEach((tile, i) => {
    const role = pack.roles[i];
    const entry = cast.get(role.name);
    const who = entry && !entry.all ? state.players.filter((p) => entry.who.includes(p.id)) : [];
    const owner = tile.querySelector('.owner');
    owner.hidden = !entry;
    // While it fades out, it keeps showing who it was.
    if (entry) {
      const parts = entry.all ? [{ colour: ALL_COLOUR, label: 'Everyone' }] : who.map((p) => ({ colour: p.colour, label: nameOf(p.id), short: p.host ? '★' : p.name[0].toUpperCase() }));
      owner.replaceChildren(
        ...parts.map(({ colour, label, short }) => {
          const part = el('span', {}, el('b', { textContent: label }), short && el('em', { textContent: short }));
          part.style.background = colour;
          return part;
        }),
      );
    }
    const mine = focus === ALL ? Boolean(entry?.all) : voices(entry, focus);
    if (mine && !tile.classList.contains('mine') && !isHost()) tile.classList.add('landed');
    tile.classList.toggle('given', Boolean(entry));
    tile.classList.toggle('mine', mine);
    if (entry) tile.style.setProperty('--who', mine && focus !== ALL ? player(focus)?.colour : entry.all ? ALL_COLOUR : who.length > 1 ? SHARED_COLOUR : who[0]?.colour);
    const share = !isHost() && mine ? shareOf(role.name, focus) : role.count;
    tile.querySelector('small').textContent = share < role.count ? `${share} of ${plural(role.count, 'line')}` : plural(role.count, 'line');
    const detail = !entry
      ? 'original voice'
      : entry.all
        ? 'everyone records every line'
        : who.length > 1
          ? `shared: ${who.map((p) => `${nameOf(p.id)} ${shareOf(role.name, p.id)}`).join(', ')}`
          : `voiced by ${nameOf(who[0]?.id)}`;
    tile.title = `${role.name} – ${detail}`;
    if (tile.tagName === 'BUTTON') tile.setAttribute('aria-label', `${role.name}, ${plural(role.count, 'line')}, ${detail}`);
  });
}

const rosterDetail = (p) => gettingPack(p) ?? (p.id === ALL ? 'Takes combined' : partsOf(p.id) ? plural(partsOf(p.id), 'character') : 'No characters yet');
const rosterCount = (p) =>
  plural(p.id === ALL ? pack.lines.filter((l) => l.characters.some((name) => cast.get(name)?.all)).length : linesFor(p.id), 'line');

function paintWalls() {
  if (isHost()) paintHost();
  else paintGuest();
}

function paintHost() {
  if (brush !== ALL && !player(brush)) brush = me.id;
  roster($('#players'), { pick: setBrush, everyone: true, detail: rosterDetail, count: rosterCount });
  [...$('#players').children].forEach((row, i) => {
    const on = (state.players[i]?.id ?? ALL) === brush;
    row.classList.toggle('current', on);
    row.setAttribute('aria-pressed', on);
  });
  paintTiles($('#hostList'), brush);

  const left = pack.roles.length - cast.size;
  const singles = [...cast.values()].some((e) => !e.all && e.who.length === 1);
  $('#share').textContent = !cast.size ? 'Share out evenly' : left ? 'Share out the rest' : 'Deal again';
  $('#share').title = cast.size && !left ? 'Shared and Everyone characters stay as they are' : 'One player per character';
  $('#share').disabled = !left && !singles;
  $('#clearHost').disabled = !cast.size;
  $('#startGame').disabled = !state.canStart;
  const crowded = pack.roles.find((r) => cast.get(r.name)?.who?.length > r.count);
  const late = state.players.filter((p) => p.connected && !p.loaded);
  $('#hostStatus').textContent = state.video.error
    ? state.video.error
    : !cast.size
      ? 'Pick a player, then their characters'
      : crowded
        ? `${crowded.name} only has ${plural(crowded.count, 'line')} to share`
        : !state.video.ready
          ? `Getting the video ready: ${Math.round(state.video.progress * 100)}%`
          : late.length
            ? `Waiting for ${listNames(late.map(inSentence))} to get the pack`
            : left
              ? `${plural(left, 'character')}${left === 1 ? ' keeps its' : ' keep their'} original voice`
              : 'Everyone’s cast';
}

function setBrush(id) {
  brush = id;
  paintHost();
}
$('#share').onclick = () => send({ type: 'share' });
$('#clearHost').onclick = () => send({ type: 'clear' });
$('#startGame').onclick = () => send({ type: 'start' });

function paintGuest() {
  roster($('#lobby'), { detail: rosterDetail, count: rosterCount });
  [...$('#lobby').children].forEach((row, i) => row.classList.toggle('current', state.players[i]?.id === me.id));
  paintTiles($('#guestList'), me.id);
  const mine = pack.roles.filter((r) => voices(cast.get(r.name), me.id)).map((r) => r.name);
  $('#myParts').textContent = mine.length
    ? `You’re voicing ${mine.length > 3 || mine.join().length > 38 ? plural(mine.length, 'character') : listNames(mine)}`
    : cast.size === pack.roles.length
      ? 'No characters for you yet'
      : `${hostName()} is choosing the cast`;
  const lines = linesFor(me.id);
  $('#myLines').textContent = me.loaded ? (lines ? `${plural(lines, 'line')} to record` : '') : gettingPack(me);
  $('#guest .waiting span').textContent = `Waiting for ${hostName()} to start`;
}

// ---- Recording ----

let takes = new Map(); // this player's own
let session = null; // what the booth is showing
let sessionKey = '';
let outbox = Promise.resolve(); // everything is sent in order, so a line never overtakes the take before it
let finishedQueue = false;

function endGame() {
  takes = new Map();
  session = null;
  sessionKey = '';
  finishedQueue = false;
  making = false;
  premiering = false;
  seated = false;
  heardFilm = null;
  filmSaved = false;
}

const post = (message) => (outbox = outbox.then(() => send(message)));

function sendTake(line, take) {
  outbox = outbox.then(async () => {
    const body = toWav(take.buffer);
    for (let attempt = 0; attempt < 5 && active; attempt++) {
      if (takes.get(line.id) !== take) return; // already retaken
      try {
        await postFile(`/party/takes/${line.id}`, body, { 'x-redub-player': token });
        return;
      } catch (error) {
        console.warn(error);
        await wait(500 * 2 ** attempt);
      }
    }
    if (!active || !session || takes.get(line.id) !== take) return;
    takes.delete(line.id);
    const at = session.lines.indexOf(line);
    if (at >= 0 && screenNow() === 'booth') goTo(at);
    toast('That take didn’t reach the host. Record it again.');
  });
}

const speaker = (line) => line.characters.map((name) => (cast.get(name)?.all ? `${name} (everyone)` : name)).join(' & ');
const role = (id) => (id === ALL ? 'Everyone' : nameOf(id));

function showCard({ title, text, button, people = false }) {
  const card = $('#card');
  card.querySelector('h2').textContent = title;
  card.querySelector('p').textContent = text;
  card.querySelector('.roster').hidden = !people;
  const start = card.querySelector('.primary');
  start.hidden = !button;
  start.textContent = button ?? '';
  card.hidden = false;
  if (button) start.focus({ preventScroll: true });
}
$('#card .primary').onclick = () => {
  $('#card').hidden = true;
  $('#card .primary').blur();
};

function paintTurn() {
  const { turn } = state;
  const together = turn.player === ALL;
  const leads = together ? isHost() : turn.player === me.id;
  const key = `${turn.number} ${turn.player} ${turn.lines.length}`;
  if (key !== sessionKey) {
    sessionKey = key;
    if ($('#absent').open) $('#absent').close('wait');
    session = {
      pack,
      videoUrl,
      takes,
      lines: turn.lines.map((id) => pack.lines[id]),
      role: leads ? 'record' : together ? 'follow' : 'watch',
      ownTiming: true,
      speaker,
      progress: () => state?.linesDone,
      canMove: (line) => takesDone(line),
      onMove: (at) => post({ type: 'line', at }),
      onCue: leads ? (mode, lead) => post({ type: 'cue', mode, lead }) : null,
      onCut: leads ? (kept) => post({ type: 'cut', kept }) : null,
      onStarted: () => paintWatching(),
      onStopped: () => paintWatching(),
      onTake: sendTake,
      onSilent: () => together && post({ type: 'pass' }),
      onFinish: () => post({ type: 'turnDone' }),
      back: askToLeave,
    };
    $('#card').hidden = true;
    openBooth(session, turn.at);
    if (leads || together) sfx('turn');
  } else if (!leads && boothIndex() !== turn.at) {
    goTo(turn.at);
  }
  refreshBooth();
  paintWatching();
}

function takesDone(line) {
  if (state.sameTime || state.turn?.player !== ALL) return takes.has(line.id);
  return state.turn.lineDone && state.turn.lines[state.turn.at] === line.id;
}

/** The side panel for anyone who isn't in charge of the booth right now. */
function paintWatching() {
  const turn = state?.turn;
  const panel = $('#watching');
  panel.hidden = !turn || turn.player === me.id;
  $('#away').hidden = true;
  if (panel.hidden) return;
  const together = turn.player === ALL;
  const who = together ? null : player(turn.player);
  const name = who?.name;
  const recording = boothBusy() === 'record';
  const badge = panel.querySelector('i');
  badge.style.setProperty('--who', who?.colour ?? ALL_COLOUR);
  badge.classList.toggle('live', recording);
  if (badge.dataset.who !== turn.player) {
    badge.dataset.who = turn.player;
    badge.replaceChildren(together ? icon('people') : who?.host ? '★' : name[0].toUpperCase());
  }
  const missing = state.players.filter((p) => p.connected && !turn.have.includes(p.id));
  let title;
  let note = '';
  if (together) {
    title = recording ? 'Everyone’s recording' : 'Everyone together';
    if (!recording && turn.have.length && missing.length) note = `Waiting for ${listNames(missing.map(inSentence))}`;
    else if (session?.role === 'follow') note = `${hostName()} starts each take`;
  } else {
    title = !who.connected ? `${name} lost connection` : recording ? `${name} is recording` : boothBusy() === 'listen' ? 'The original line' : `${name}’s turn`;
    if (turn.next) note = `Next: ${role(turn.next.player)}, as ${turn.next.character}`;
    if (isHost()) {
      $('#away').hidden = false;
      $('#away').textContent = `${name} not there?`;
      if (who.connected) askedAbout = '';
      else if (askedAbout !== who.id) {
        askedAbout = who.id;
        askAbout(who);
      }
    }
  }
  panel.querySelector('strong').textContent = title;
  panel.querySelector('small').textContent = note;
}
$('#away').onclick = () => askAbout(player(state.turn.player));

/** Someone left or wandered off in the middle of a game. Only the host is asked. */
let askedAbout = ''; // asked automatically once per disconnection
async function askAbout(who) {
  const dialog = $('#absent');
  if (dialog.open || $('#confirm').open) return;
  const left = state.sameTime ? state.queues[who.id].length : state.turn.lines.length - state.turn.at;
  $('#absentTitle').textContent = who.connected ? `Waiting for ${who.name}?` : `${who.name} lost connection`;
  $('#absentText').textContent = `${who.connected ? '' : 'They can come back and carry on. '}You can give their last ${plural(left, 'line')} to someone else, or leave the original voices in.`;
  $('#absentGive').replaceChildren(
    ...state.players
      .filter((p) => p.connected && p.id !== who.id)
      .map((p) => {
        const row = el('button', { className: 'player', value: p.id }, el('i', { textContent: p.host ? '★' : p.name[0].toUpperCase() }), el('strong', { textContent: p.id === me.id ? 'Take them yourself' : `Give them to ${p.name}` }));
        row.style.setProperty('--who', p.colour);
        return row;
      }),
  );
  const answer = await openDialog(dialog);
  if (!state || !answer || answer === 'wait') return;
  if (answer === 'skip') send({ type: 'skip', player: who.id });
  else send({ type: 'give', player: who.id, to: answer });
}

/** Everyone records their own list at once. */
function paintQueue() {
  const left = state.queues[me.id].filter((id) => !takes.has(id));
  if (!session || (finishedQueue && left.length)) {
    const given = finishedQueue;
    finishedQueue = false;
    const lines = left.map((id) => pack.lines[id]);
    session = {
      pack,
      videoUrl,
      takes,
      lines,
      role: 'record',
      ownTiming: true,
      speaker,
      progress: () => state?.linesDone,
      canMove: (line) => takes.has(line.id),
      onTake: sendTake,
      async onFinish() {
        const gap = lines.findIndex((l) => !takes.has(l.id));
        if (gap >= 0) return goTo(gap);
        finishedQueue = true;
        post({ type: 'queueDone' });
        return paintQueue();
      },
      back: askToLeave,
    };
    $('#watching').hidden = true;
    $('#away').hidden = true;
    if (lines.length) {
      $('#card').hidden = true;
      openBooth(session);
      sfx('turn');
      if (given) toast(`${hostName()} gave you ${plural(lines.length, 'line')}`);
    } else {
      finishedQueue = true;
      session.lines = [pack.lines[0]];
      openBooth({ ...session, role: 'watch' });
      post({ type: 'queueDone' });
    }
  }
  refreshBooth();
  if (finishedQueue) {
    const waiting = state.players.filter((p) => !p.finished && p.id !== me.id);
    if ($('#card').hidden || !$('#card .roster').childElementCount) {
      showCard({ title: 'You’re done', text: '', people: true });
    }
    $('#card .roster').hidden = false;
    $('#card p').textContent = waiting.length ? `Waiting for ${listNames(waiting.map((p) => p.name))}` : 'Nearly there';
    roster($('#card .roster'), {
      detail: (p) => (p.finished ? 'Finished' : p.connected ? 'Recording' : 'Lost connection'),
      count: (p) => (p.todo ? `${p.done} of ${p.todo}` : ''),
      pick: isHost() && ((id) => player(id) && !player(id).finished && askAbout(player(id))),
    });
    for (const [i, p] of state.players.entries()) $('#card .roster').children[i].disabled = p.finished;
  }
}

// ---- Making and watching the video ----

let making = false;
let premiering = false;
let seated = false;
let heardFilm = null; // the last thing the host did with the player
let filmSaved = false;

function videoLength(url) {
  return new Promise((resolve, reject) => {
    const video = el('video', { preload: 'metadata', src: url });
    video.onloadedmetadata = () => resolve(video.duration);
    video.onerror = () => reject(new Error('The video couldn’t be opened.'));
  });
}

async function makeFilm() {
  making = true;
  session = null;
  const target = pack;
  const still = await portrait(pack, pack.roles[0].name);
  if (state?.phase !== 'making') return;
  openMaking({ title: pack.title, backLabel: 'Leave', back: askToLeave, still, guest: !isHost() });
  if (!isHost()) return;
  try {
    await loadBacking(pack);
    const keys = state.takes;
    const byLine = new Map();
    const byPlayer = new Map();
    for (const [i, key] of keys.entries()) {
      const [line, who] = key.split(' ');
      const buffer = await loadBuffer(`/party/takes/${line}/${who}`);
      // Score exactly the final takes the host mixes, even for disconnected players.
      // WAVs include a short lead-in before the cue where the reference wave starts.
      if (!byPlayer.has(who)) byPlayer.set(who, new Map());
      byPlayer.get(who).set(Number(line), { wave: peaks(buffer, WAVE_RATE).slice(LEAD * WAVE_RATE) });
      byLine.set(Number(line), [...(byLine.get(Number(line)) ?? []), { buffer, gain: matchGain(buffer, pack.lines[line].original) }]);
      makingProgress((0.6 * i) / keys.length, `Adding take ${i + 1} of ${keys.length}`);
      send({ type: 'making', progress: (0.6 * i) / keys.length });
    }
    const mix = buildMix({ lines: pack.lines.map((l) => ({ ...l, takes: byLine.get(l.id) ?? [] })), bed: pack.bed, bedHasVoices: pack.bedHasVoices });
    const step = (progress, note) => {
      makingProgress(progress, note);
      send({ type: 'making', progress });
    };
    step(0.65, 'Mixing the sound');
    const wav = await renderWav(mix, await videoLength(videoUrl), { voice: 1, backing: 1, sync: 0 });
    step(0.85, 'Putting it on the video');
    if (pack !== target || state?.phase !== 'making') return;
    const scores = Object.fromEntries([...byPlayer].map(([id, takes]) => [id, waveformMatch(pack.lines, takes)]));
    await postFile('/party/final', wav, { 'x-redub-scores': JSON.stringify(scores) });
  } catch (error) {
    if (pack !== target || state?.phase !== 'making') return;
    console.error(error);
    const again = await confirmLeave({
      title: 'The video couldn’t be made',
      text: `${error.message} Everyone’s takes are still here.`,
      stay: 'Try again',
      leave: 'Back to the lobby',
    });
    if (again) send({ type: 'again' });
    else makeFilm();
  }
}

async function openShow() {
  premiering = true;
  const target = pack;
  if (screenNow() !== 'premiere') openMaking({ title: pack.title, backLabel: 'Leave', back: askToLeave, guest: !isHost() });
  makingProgress(0.95, 'Getting the video');
  try {
    const sound = await loadBuffer('/party/sound');
    if (pack !== target || state?.phase !== 'ready') return;
    await openPremiere({
      title: pack.title,
      // Older hosts only support a local score.
      match: state.leaderboard ? teamMatch(state.leaderboard) : waveformMatch(pack.lines, takes),
      leaderboard: state.leaderboard,
      playerId: me.id,
      starring: `Starring ${listNames(state.players.map((p) => p.name))}`,
      videoUrl,
      sound,
      guest: !isHost(),
      back: askToLeave,
      done: backToLobby,
      async save() {
        if (await download('/party/film')) filmSaved = true;
      },
      onFilm: isHost() ? (playing, at) => send({ type: 'film', playing, at }) : null,
    });
  } catch (error) {
    if (pack !== target || state?.phase !== 'ready') return;
    toast(`The video couldn’t be loaded. ${error.message}`);
    await wait(2000);
    premiering = false;
    if (state) update(state);
    return;
  }
  seated = true;
  readyAt = performance.now();
  send({ type: 'seated' });
  $('.waitHost span').textContent = `Waiting for ${hostName()} to press play`;
  if (isHost()) return;
  if (heardFilm) followFilm(heardFilm.film, (performance.now() - heardFilm.time) / 1000 + lag);
  else if (state.film.started) followFilm(state.film, lag);
}

let readyAt = 0;
/** The host can start once everyone has the video. After a while, they can start anyway. */
function paintSeats() {
  if (!isHost() || !seated) return;
  const late = state.players.filter((p) => p.connected && !p.seated);
  const patient = performance.now() - readyAt < 15000;
  $('#playFilm').disabled = late.length > 0 && patient;
  if (!$('#premiere').matches('[data-state=ready]')) return;
  $('#starring').textContent = late.length
    ? `Waiting for ${listNames(late.map((p) => p.name))} to get the video`
    : `Starring ${listNames(state.players.map((p) => p.name))}`;
  if (late.length && patient) setTimeout(() => state?.phase === 'ready' && paintSeats(), 3000);
}

async function backToLobby() {
  if (!filmSaved) {
    const sure = await confirmLeave({
      title: 'Back to the lobby?',
      text: 'You haven’t saved the video. Nobody can save it after this.',
      stay: 'Keep watching',
      leave: 'Back to the lobby',
    });
    if (!sure) return;
  }
  send({ type: 'again' });
}

// ---- Screens ----

$('#playerName').value = settings.name;
$('#hostPanel').onsubmit = (event) => {
  event.preventDefault();
  enter($('#hostPanel .primary'), async () => {
    place = 'room';
    await postJson('/party/host', { sameTime: $('#sameTimeNew').checked });
  });
};
$('#joinPanel').onsubmit = (event) => {
  event.preventDefault();
  enter($('#joinPanel .primary'), async () => {
    if (visitor) return;
    if (!$('#invite').value.trim()) {
      $('#invite').focus();
      throw new Error('Paste the link or type the code from your host.');
    }
    await postJson('/party/join', { address: $('#invite').value });
  });
};
$('#multiplayer').onclick = () => {
  show('multi');
  if (!settings.name) $('#playerName').focus();
};

defineScreen('multi', { back: () => visitor || show('title') });
defineScreen('room', { back: askToLeave });
defineScreen('host', {
  back() {
    if (state.phase !== 'lobby') return askToLeave();
    place = 'room';
    return paintLobby();
  },
  keys: {
    a: () => setBrush(ALL),
    ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [n, () => state.players[n - 1] && setBrush(state.players[n - 1].id)])),
  },
});
defineScreen('guest', { back: askToLeave });

if (visitor) {
  // A friend who opened the link. There's one thing to do here: join.
  $('#multi .back').hidden = true;
  $('#hostPanel').hidden = true;
  $('#invite').hidden = true;
  $('#joinPanel p').textContent = 'Use headphones if you can, so the game’s sound doesn’t end up in your takes.';
  getJson('/party/hello')
    .then(({ host, playing }) => {
      $('#multiTitle').textContent = `Join ${host}’s lobby`;
      $('#joinPanel h3').textContent = playing ? 'They’re in the middle of a game' : 'Ready to play?';
    })
    .catch(() => ($('#multiTitle').textContent = 'That lobby has closed'));
}
