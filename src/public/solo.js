// Playing alone: library, cast, booth, premiere.
import { buildMix, renderWav } from './audio.js';
import { boothIndex, openBooth } from './booth.js';
import { openCast, soloLines, soloRoles } from './cast.js';
import { openLibrary } from './library.js';
import { loadBacking, makePack, portrait } from './pack.js';
import { makingProgress, openMaking, openPremiere } from './premiere.js';
import { settings } from './settings.js';
import { waveformMatch } from './similarity.js';
import { $, confirmLeave, desktop, el, listNames, plural, postFile, show, toast, wait } from './util.js';

let pack = null;
let takes = new Map();
let unsaved = false;

export const soloUnsaved = () => unsaved;

export function openSolo({ favourites = false } = {}) {
  openLibrary({ choose: openPack, back: () => show('title'), favourites });
}

function openPack(source) {
  pack = makePack(source, `/packs/${source.id}`);
  takes = new Map(); // kept while this pack is open, even when the cast changes
  unsaved = false;
  openCast(pack, { enter, back: leaveDub });
}

async function leaveDub() {
  if (unsaved) {
    const n = takes.size;
    const sure = await confirmLeave({
      title: 'Leave this dub?',
      text: `${n === 1 ? 'Your take' : `Your ${n} takes`} will be lost because the video isn’t saved.`,
      stay: 'Keep dubbing',
      leave: 'Leave',
    });
    if (!sure) return;
  }
  unsaved = false;
  takes = new Map();
  openSolo({ favourites: undefined });
}

function enter(at) {
  const lines = soloLines();
  const firstOpen = lines.findIndex((l) => !takes.has(l.id));
  openBooth(
    {
      pack,
      lines,
      takes,
      role: 'record',
      videoUrl: pack.videoUrl,
      speaker: (line) => line.characters.join(' & '),
      canMove: (line) => takes.has(line.id),
      onTake: () => (unsaved = true),
      onFinish() {
        // Changing the cast can leave a gap behind you. Go and fill it first.
        const gap = lines.findIndex((l) => !takes.has(l.id));
        if (gap < 0) finish();
        else enter(gap);
      },
      back: () => show('cast'),
    },
    at ?? Math.max(0, firstOpen),
  );
}

async function finish() {
  const target = pack;
  const at = boothIndex();
  let cancelled = false;
  const back = () => {
    cancelled = true;
    enter(at);
  };
  const roles = soloRoles();
  openMaking({ title: pack.title, backLabel: 'Booth', back, still: await portrait(pack, roles[0]) });
  try {
    makingProgress(0.15, 'Getting the background sound');
    await loadBacking(pack);
    const recorded = soloLines();
    const inCast = new Set(recorded.map((l) => l.id));
    const mix = buildMix({
      lines: pack.lines.map((l) => ({ ...l, takes: inCast.has(l.id) ? [takes.get(l.id)].filter(Boolean) : [] })),
      bed: pack.bed,
      bedHasVoices: pack.bedHasVoices,
    });
    // The mixing is quick. This is long enough to read, so the bar doesn't just flash past.
    const steps = Math.min(recorded.length, 12);
    for (let i = 1; i <= steps && !cancelled; i++) {
      makingProgress(0.15 + (0.8 * i) / steps, `Adding line ${Math.ceil((i / steps) * recorded.length)} of ${recorded.length}`);
      await wait(1400 / steps);
    }
    makingProgress(1, 'Nearly there');
    await wait(300);
    if (cancelled || pack !== target) return;
    await openPremiere({
      title: pack.title,
      match: waveformMatch(recorded, takes),
      starring: `With you as ${roles.length > 3 ? plural(roles.length, 'character') : listNames(roles)}`,
      videoUrl: pack.videoUrl,
      mix,
      back,
      done: leaveDub,
      save: (duration) => save(mix, duration),
    });
  } catch (error) {
    if (cancelled || pack !== target) return;
    console.error(error);
    toast(`The video couldn’t be made. Your takes are safe. ${error.message}`);
    enter(at);
  }
}

async function save(mix, duration) {
  const wav = await renderWav(mix, duration, { voice: settings.voice, backing: settings.backing, sync: settings.sync });
  const { url } = await postFile(`/packs/${pack.id}/export`, wav);
  if (await download(url)) unsaved = false;
}

/** Resolves with whether the file was really saved. A browser never says, so assume it was. */
export function download(url) {
  const saved = desktop ? desktop.nextDownload() : Promise.resolve('');
  el('a', { href: url, download: '' }).click();
  return saved.then((file) => {
    if (file) toast(`Saved to ${file}`);
    return file !== null;
  });
}

$('#start').onclick = () => openSolo();
$('#allPacks').onclick = () => openSolo();
