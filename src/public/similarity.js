// The booth's waveforms both start at the cue and contain 100 peaks per second.
// Smooth over 50 ms, then scale each voice independently of microphone volume.
function envelope(wave) {
  const levels = new Float64Array(wave.length + 4);
  let sum = 0;
  let peak = 0;
  for (let i = 0; i < levels.length; i++) {
    sum += (wave[i] ?? 0) - (wave[i - 5] ?? 0);
    levels[i] = sum;
    peak = Math.max(peak, sum);
  }
  if (!peak) return null;
  for (let i = 0; i < levels.length; i++) {
    // Ignore quiet room noise during pauses.
    levels[i] = Math.max(0, levels[i] / peak - 0.03);
  }
  return levels;
}

// Fraction of the two envelopes that overlaps. Shared silence earns no points,
// and stopping early or speaking beyond the line counts against the match.
function overlap(original, take) {
  const a = envelope(original);
  if (!a) return null;
  const b = envelope(take);
  if (!b) return 0;
  let shared = 0;
  let total = 0;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    shared += Math.min(x, y);
    total += x + y;
  }
  return (2 * shared) / total;
}

/** Average the displayed scores equally, even when players had different numbers of lines. */
export function teamMatch(leaderboard) {
  const scored = leaderboard.filter((player) => player.match != null);
  if (!scored.length) return null;
  return Math.round(scored.reduce((sum, player) => sum + player.match, 0) / scored.length);
}

/** One vote per recorded line, using only this player's final take for it. */
export function waveformMatch(lines, takes) {
  let sum = 0;
  let count = 0;
  for (const line of lines) {
    const take = takes.get(line.id);
    if (!take?.wave || !line.wave) continue;
    const score = overlap(line.wave, take.wave);
    if (score === null) continue;
    sum += score;
    count++;
  }
  return count ? Math.round((100 * sum) / count) : null;
}
