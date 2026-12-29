// Pure Elo engine for the poker tracker. No DOM or Firebase dependencies.
//
// Core formula:
//   K = K_COEFFICIENT * sqrt(3 * (n - 1) / (n + 1))   // variance-stabilized by field size
//   S = (n - 1 - i) / (n - 1)
//   E = average over opponents of 1 / (1 + 10 ** ((op - me) / RATING_DIVIDER))
//   x = K * (S - E)                         // exact, unrounded change
//   d = Largest Remainder rounding of x     // integer changes summing to exactly 0
//
// K scaling: for equal players the normalized rank score S has variance
// (n + 1) / (12 * (n - 1)). Setting K proportional to 1 / sd(S) keeps the
// typical rating swing statistically comparable across table sizes:
//   K(n) = c * sqrt(3 * (n - 1) / (n + 1))
// Rating scale: K_COEFFICIENT = 100 with RATING_DIVIDER = 2000 preserves the
// classic Elo K/divider balance (20 / 400 = 100 / 2000, a 5x-rescaled classic
// rating scale). For equal-rating normal heads-up matches K = 100 adds +50 to
// the winner, so 20 normal wins gain exactly +1000. Newcomers (first
// PROVISIONAL_GAMES matches, judged by prior games in the replay) use
// K * CALIBRATION_MULTIPLIER (x1.2) for their own rating change; regular
// players use the normal K unchanged.
//
// Largest Remainder rounding: floor every exact change, then hand out the
// remaining points needed to reach the nearest integer total to the largest
// fractional remainders. When every participant shares the same K (all regular
// or all boosted), exact changes sum to zero and the rounded deltas sum to
// exactly 0. When a boosted newcomer plays regulars, the exact changes do not
// sum to zero: the newcomer's extra gain/loss creates or destroys rating points
// (accepted rating drift). Rounding still keeps the total nearest to the exact
// total.
//
// Provisional players & newcomer boost:
// A player is provisional until they have completed PROVISIONAL_GAMES matches.
// Whenever a participant is still provisional before a match, only that
// participant's K is multiplied by CALIBRATION_MULTIPLIER; regular participants
// keep the base K.
//
// Matches are the single source of truth. Current ratings and statistics are
// always derived by replaying matches in chronological order, so adding,
// editing or deleting any match (even a backdated one) keeps everything in sync.

export const STARTING_ELO = 1000;
export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 9;
export const PROVISIONAL_GAMES = 5;
export const CALIBRATION_MULTIPLIER = 1.2;
export const K_COEFFICIENT = 100;
export const RATING_DIVIDER = 2000;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function kFactor(playerCount) {
  if (!Number.isInteger(playerCount) || playerCount < MIN_PLAYERS || playerCount > MAX_PLAYERS) {
    throw new Error(`Player count must be between ${MIN_PLAYERS} and ${MAX_PLAYERS}.`);
  }
  return K_COEFFICIENT * Math.sqrt((3 * (playerCount - 1)) / (playerCount + 1));
}

export function isValidDate(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function normElo(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : STARTING_ELO;
}

// Largest Remainder (Hamilton) rounding for Elo changes.
//
// `values` are the exact, unrounded changes K * (S - E). Floors them all, then
// distributes the remaining points needed to reach the nearest integer total
// (+1 each) to the players with the largest fractional remainders. Ties in the
// fractional remainder go to the better finisher (earlier index), so the result
// is deterministic. For zero-sum inputs the returned integers sum to exactly 0;
// for mixed newcomer/regular matches the rounded total matches the exact total
// as closely as possible.
export function largestRemainderRound(values) {
  if (!values.length) return [];
  const floors = values.map((value) => Math.floor(value));
  // Scale fractions to integers so floating-point noise cannot break a true tie
  // (two equal remainders must fall back to finishing order, not to 1e-16).
  const fractions = values.map((value, index) => ({
    index,
    fraction: Math.round((value - floors[index]) * 1e9),
  }));
  const deltas = [...floors];
  const exactTotal = values.reduce((sum, value) => sum + value, 0);
  const roundedTotal = Math.round(exactTotal);
  const remaining = roundedTotal - floors.reduce((sum, value) => sum + value, 0);
  if (remaining > 0) {
    fractions.sort((a, b) => b.fraction - a.fraction || a.index - b.index);
    for (let k = 0; k < remaining; k++) {
      deltas[fractions[k % fractions.length].index] += 1;
    }
  }
  return deltas;
}

// Returns one row per player in finishing order (index 0 = 1st place).
// `gamesPlayed` is an optional map of prior completed games per player. When
// provided, each participant with fewer than PROVISIONAL_GAMES games uses
// K * CALIBRATION_MULTIPLIER for their own change; regular participants use the
// normal K. Omitting the map keeps the plain (non-boosted) K for everyone.
export function computeMatchDeltas(ratings, order, gamesPlayed = null) {
  const n = order.length;
  const baseK = kFactor(n);

  // 1. Compute every player's exact change from the same pre-match ratings.
  const exact = order.map((id, i) => {
    const before = normElo(ratings[id]);
    const provisional =
      Boolean(gamesPlayed) && Number(gamesPlayed[id] || 0) < PROVISIONAL_GAMES;
    const k = baseK * (provisional ? CALIBRATION_MULTIPLIER : 1);
    let sum = 0;
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const opponent = normElo(ratings[order[j]]);
      sum += 1 / (1 + 10 ** ((opponent - before) / RATING_DIVIDER));
    }
    const expected = sum / (n - 1);
    const score = (n - 1 - i) / (n - 1);
    return { id, place: i + 1, before, expected, score, k, exact: k * (score - expected) };
  });

  // 2. Round all changes together (Largest Remainder).
  const deltas = largestRemainderRound(exact.map((row) => row.exact));

  // 3. Build all rows before anything is applied to any player.
  return exact.map(({ exact: _exact, ...row }, index) => {
    const delta = deltas[index];
    return { ...row, delta, after: row.before + delta };
  });
}

export function validateOrder(order, knownIds = null) {
  if (!Array.isArray(order) || order.length < MIN_PLAYERS || order.length > MAX_PLAYERS) {
    return `A match needs between ${MIN_PLAYERS} and ${MAX_PLAYERS} players.`;
  }
  if (order.some((id) => typeof id !== 'string' || id === '')) {
    return 'Pick a player for every place.';
  }
  if (new Set(order).size !== order.length) {
    return 'Each player can only appear once in a match.';
  }
  if (knownIds && order.some((id) => !knownIds.has(id))) {
    return 'One of the selected players no longer exists.';
  }
  return null;
}

function toMatchList(matches) {
  const list = [];
  for (const [id, raw] of Object.entries(matches || {})) {
    if (!raw || typeof raw !== 'object') continue;
    list.push({
      id,
      date: typeof raw.date === 'string' ? raw.date : '',
      createdAt: Number(raw.createdAt) || 0,
      order: Array.isArray(raw.order) ? raw.order.filter((x) => typeof x === 'string') : [],
    });
  }
  return list;
}

// Chronological order: date first, then creation time, then id as a stable tie-break.
export function compareMatches(a, b) {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  return String(a.id).localeCompare(String(b.id));
}

function initialRatings(players) {
  const ratings = {};
  for (const [id, p] of Object.entries(players || {})) {
    ratings[id] = normElo(p?.initialElo);
  }
  return ratings;
}

// Mutates `ratings` and `gamesPlayed` and returns participant rows, or null if
// the match is unusable (e.g. references a player that no longer exists).
function applyMatch(ratings, gamesPlayed, match) {
  const order = match.order.filter((id) => Object.hasOwn(ratings, id));
  if (order.length !== match.order.length || order.length < MIN_PLAYERS || order.length > MAX_PLAYERS) {
    return null;
  }
  // Atomic apply: computeMatchDeltas() reads the pre-match ratings and game
  // counts to calculate every player's new rating first; only then are ratings
  // and completed-game counts written in one pass.
  const rows = computeMatchDeltas(ratings, order, gamesPlayed);
  for (const row of rows) {
    ratings[row.id] = row.after;
    gamesPlayed[row.id] = (gamesPlayed[row.id] || 0) + 1;
  }
  return rows;
}

// Replays every match chronologically and derives ratings, histories and stats.
export function replay(players = {}, matches = {}) {
  const initials = initialRatings(players);
  const ratings = { ...initials };
  const gamesPlayed = {};
  const history = {};
  for (const id of Object.keys(initials)) {
    gamesPlayed[id] = 0;
    history[id] = [];
  }

  const results = [];
  const sorted = toMatchList(matches).sort(compareMatches);
  for (const match of sorted) {
    const rows = applyMatch(ratings, gamesPlayed, match);
    if (!rows) continue;
    for (const row of rows) {
      history[row.id].push({
        matchId: match.id,
        date: match.date,
        place: row.place,
        playerCount: rows.length,
        k: row.k,
        before: row.before,
        delta: row.delta,
        after: row.after,
      });
    }
    const baseK = kFactor(rows.length);
    results.push({
      id: match.id,
      date: match.date,
      createdAt: match.createdAt,
      playerCount: rows.length,
      k: baseK,
      baseK,
      calibration: rows.some((row) => row.k > baseK),
      participants: rows,
    });
  }

  const stats = {};
  for (const id of Object.keys(initials)) {
    const h = history[id];
    const played = h.length;
    const eloSeries = [initials[id], ...h.map((x) => x.after)];
    const deltas = h.map((x) => x.delta);
    const last = played ? h[played - 1] : null;
    const wins = h.filter((x) => x.place === 1).length;
    stats[id] = {
      initialElo: initials[id],
      elo: ratings[id],
      played,
      provisional: played < PROVISIONAL_GAMES,
      wins,
      winRate: played ? wins / played : 0,
      avgPlace: played ? h.reduce((sum, x) => sum + x.place, 0) / played : null,
      bestPlace: played ? Math.min(...h.map((x) => x.place)) : null,
      peakElo: Math.max(...eloSeries),
      lowElo: Math.min(...eloSeries),
      biggestGain: Math.max(0, ...deltas),
      biggestLoss: Math.min(0, ...deltas),
      lastDelta: last ? last.delta : null,
      lastMatchId: last ? last.matchId : null,
    };
  }

  const nameOf = (id) => String(players?.[id]?.name || '');
  const ranking = Object.keys(initials)
    .sort(
      (a, b) =>
        ratings[b] - ratings[a] ||
        stats[b].wins - stats[a].wins ||
        stats[b].played - stats[a].played ||
        nameOf(a).localeCompare(nameOf(b)) ||
        a.localeCompare(b),
    )
    .map((id, index) => ({ rank: index + 1, id }));

  return { ratings, history, matches: results, stats, ranking };
}

// Ratings and completed-game counts immediately before a match at the given
// chronological position.
// - New match: pass { date } — it sorts after existing matches on that date.
// - Existing match being edited: pass its { date, createdAt, id } (the new date,
//   original createdAt) so it is excluded and placed correctly among same-day matches.
function stateBefore(players, matches, position) {
  const ratings = initialRatings(players);
  const gamesPlayed = {};
  for (const id of Object.keys(ratings)) gamesPlayed[id] = 0;
  const target = {
    date: position.date,
    createdAt: position.createdAt ?? Number.POSITIVE_INFINITY,
    id: position.id ?? '',
  };
  const before = toMatchList(matches)
    .filter((m) => m.id !== target.id && compareMatches(m, target) < 0)
    .sort(compareMatches);
  for (const match of before) applyMatch(ratings, gamesPlayed, match);
  return { ratings, gamesPlayed };
}

export function ratingsBefore(players, matches, position) {
  return stateBefore(players, matches, position).ratings;
}

// Live preview of a match without saving it. Returns { error } or
// { rows, laterCount, k, baseK, calibration }.
export function previewMatch(players, matches, date, order, editMatch = null) {
  if (!isValidDate(date)) return { error: 'Pick a valid date.' };
  const knownIds = new Set(Object.keys(players || {}));
  const orderError = validateOrder(order, knownIds);
  if (orderError) return { error: orderError };

  const target = editMatch
    ? { date, createdAt: Number(editMatch.createdAt) || 0, id: editMatch.id }
    : { date, createdAt: Number.POSITIVE_INFINITY, id: '' };

  const { ratings, gamesPlayed } = stateBefore(players, matches, target);
  const rows = computeMatchDeltas(ratings, order, gamesPlayed);
  const baseK = kFactor(order.length);
  const laterCount = toMatchList(matches).filter(
    (m) => m.id !== (editMatch ? editMatch.id : null) && compareMatches(m, target) > 0,
  ).length;
  return {
    rows,
    laterCount,
    k: baseK,
    baseK,
    calibration: rows.some((row) => row.k > baseK),
  };
}
