// Who records what. Shared by the page and the lobby server, so nothing here touches either.
// A cast maps a character's name to { all: true } (everyone records every line)
// or { who: [player ids], split: { line id: player id } } (split is only used when shared).

export const ALL = 'all';
export const MAX_PLAYERS = 8;

/** Character names in the order they first speak. */
export const characters = (lines) => [...new Set(lines.flatMap((l) => l.characters))];
export const linesOf = (lines, name) => lines.filter((l) => l.characters.includes(name));
export const voices = (entry, player) => Boolean(entry && (entry.all || entry.who.includes(player)));
export const records = (entry, line, player) =>
  Boolean(entry && (entry.all || (entry.who.length > 1 ? entry.split[line.id] === player : entry.who[0] === player)));
export const playerLines = (lines, cast, player) =>
  lines.filter((l) => l.characters.some((name) => records(cast.get(name), l, player)));

/** Puts each character's lines together, in the order the characters first speak. */
export function characterOrder(lines, chosen, isMine = () => true) {
  const order = characters(lines);
  const turn = (line) => Math.min(...line.characters.filter((name) => isMine(name, line)).map((name) => order.indexOf(name)));
  return [...chosen].sort((a, b) => turn(a) - turn(b));
}

function shuffled(items) {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Deals a character's lines out at random, in amounts as even as possible. */
export function setPlayers(lines, cast, name, who) {
  cast.delete(name);
  if (!who.length) return;
  const split = {};
  if (who.length > 1) {
    // Any odd lines go to whoever has the fewest overall.
    const load = new Map(who.map((p) => [p, playerLines(lines, cast, p).length]));
    const order = shuffled(who).sort((a, b) => load.get(a) - load.get(b));
    shuffled(linesOf(lines, name)).forEach((line, i) => (split[line.id] = order[i % order.length]));
  }
  cast.set(name, { who, split });
}

/** Adds a player to a character, or takes them off it if they were already there. */
export function assign(lines, cast, name, player) {
  const entry = cast.get(name);
  if (player === ALL) {
    if (entry?.all) cast.delete(name);
    else cast.set(name, { all: true });
  } else if (!entry || entry.all) setPlayers(lines, cast, name, [player]);
  else if (entry.who.includes(player)) setPlayers(lines, cast, name, entry.who.filter((p) => p !== player));
  else setPlayers(lines, cast, name, [...entry.who, player]);
}

/**
 * One player per character. Biggest parts go first, each to whoever has the fewest lines.
 * Once everyone's cast, this deals again, but leaves shared characters as the host set them.
 */
export function shareOut(lines, cast, players) {
  const names = characters(lines);
  if (cast.size === names.length) {
    for (const [name, e] of cast) if (!e.all && e.who.length === 1) cast.delete(name);
  }
  const load = players.map((id) => ({
    id,
    lines: playerLines(lines, cast, id).length,
    parts: [...cast.values()].filter((e) => voices(e, id)).length,
    luck: Math.random(),
  }));
  const open = names.filter((name) => !cast.has(name)).map((name) => ({ name, count: linesOf(lines, name).length }));
  for (const { name, count } of open.sort((a, b) => b.count - a.count)) {
    const [next] = load.sort((a, b) => a.lines - b.lines || a.parts - b.parts || a.luck - b.luck);
    setPlayers(lines, cast, name, [next.id]);
    next.lines += count;
    next.parts++;
  }
}

/** Takes someone out of the cast. Characters they shared are dealt again to whoever is left. */
export function removePlayer(lines, cast, player) {
  for (const [name, e] of [...cast]) {
    if (!e.all && e.who.includes(player)) setPlayers(lines, cast, name, e.who.filter((p) => p !== player));
  }
}

/** One character at a time. Players sharing a character go one after another. */
export function buildTurns(lines, cast) {
  const turns = [];
  const done = new Set(); // a player with both halves of a two-person line records it once
  for (const name of characters(lines)) {
    const entry = cast.get(name);
    if (!entry) continue;
    const add = (player, mine) => mine.length && turns.push({ character: name, player, lines: mine.map((l) => l.id) });
    if (entry.all) {
      add(ALL, linesOf(lines, name));
      continue;
    }
    for (const player of entry.who) {
      const mine = linesOf(lines, name).filter((l) => records(entry, l, player) && !done.has(`${l.id} ${player}`));
      for (const line of mine) done.add(`${line.id} ${player}`);
      add(player, mine);
    }
  }
  return turns;
}
