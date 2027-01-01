import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CALIBRATION_MULTIPLIER,
  K_COEFFICIENT,
  PROVISIONAL_GAMES,
  RATING_DIVIDER,
  STARTING_ELO,
  computeMatchDeltas,
  isValidDate,
  kFactor,
  largestRemainderRound,
  previewMatch,
  ratingsBefore,
  replay,
  validateOrder,
  validatePlaces,
} from '../js/elo.js';

const players = (...names) => {
  const out = {};
  names.forEach((name, i) => {
    out[`p${i + 1}`] = { name, initialElo: 1000, active: true, createdAt: i + 1 };
  });
  return out;
};

test('K factor follows the variance-stabilized formula for 2-9 players', () => {
  assert.equal(K_COEFFICIENT, 100);
  assert.equal(RATING_DIVIDER, 2000);
  assert.equal(kFactor(2), 100);
  for (let n = 2; n <= 9; n++) {
    assert.equal(kFactor(n), K_COEFFICIENT * Math.sqrt((3 * (n - 1)) / (n + 1)));
  }
  assert.ok(Math.abs(kFactor(3) - 122.4745) < 1e-3);
  assert.ok(Math.abs(kFactor(9) - 154.9193) < 1e-3);
  for (let n = 3; n <= 9; n++) assert.ok(kFactor(n) > kFactor(n - 1));
  assert.throws(() => kFactor(1));
  assert.throws(() => kFactor(10));
  assert.throws(() => kFactor(2.5));
});

test('heads-up equal-rating wins: +1000 normal, +1050 with first 5 ×1.2 newcomer matches', () => {
  // Equal-rating heads-up winner: boosted K = 120 -> +60; normal K = 100 -> +50.
  const boosted = computeMatchDeltas({ a: 1000, b: 1000 }, ['a', 'b'], { a: 0, b: 0 });
  const normal = computeMatchDeltas({ a: 1000, b: 1000 }, ['a', 'b'], { a: 5, b: 5 });
  assert.equal(boosted[0].delta, 60);
  assert.equal(normal[0].delta, 50);
  assert.equal(20 * normal[0].delta, 1000);
  const totalGain = PROVISIONAL_GAMES * boosted[0].delta + (20 - PROVISIONAL_GAMES) * normal[0].delta;
  assert.equal(totalGain, 1050);
  assert.equal(1000 + totalGain, 2050);
});

test('two equal players: winner +50, loser -50', () => {
  const rows = computeMatchDeltas({ a: 1000, b: 1000 }, ['a', 'b']);
  assert.deepEqual(rows.map((r) => r.delta), [50, -50]);
  assert.deepEqual(rows.map((r) => r.after), [1050, 950]);
});

test('expected score: favourite gains less for winning, underdog gains more', () => {
  const favouriteWins = computeMatchDeltas({ a: 1200, b: 1000 }, ['a', 'b']);
  assert.deepEqual(favouriteWins.map((r) => r.delta), [44, -44]);
  const upset = computeMatchDeltas({ a: 1200, b: 1000 }, ['b', 'a']);
  assert.deepEqual(upset.map((r) => r.delta), [56, -56]);
});

test('three equal players: +61, 0, -61', () => {
  const rows = computeMatchDeltas({ a: 1000, b: 1000, c: 1000 }, ['a', 'b', 'c']);
  assert.deepEqual(rows.map((r) => r.delta), [61, 0, -61]);
});

test('largest remainder rounding handles zero-sum and non-zero totals', () => {
  // [2.4, 2.4, -4.8]: floors [2, 2, -5] sum to -1; the 0.4/0.4 tie goes to the
  // better finisher (index 0) -> [3, 2, -5]. Independent rounding gave [2, 2, -5] (-1).
  const tied = largestRemainderRound([2.4, 2.4, -4.8]);
  assert.deepEqual(tied, [3, 2, -5]);
  assert.equal(tied.reduce((sum, value) => sum + value, 0), 0);

  // Remaining points go to the largest fractional remainders.
  assert.deepEqual(largestRemainderRound([0.6, -0.2, -0.4]), [1, 0, -1]);
  // Already-integer changes stay untouched.
  assert.deepEqual(largestRemainderRound([5, 0, -5]), [5, 0, -5]);
  // Negative remainders: floor(-0.2) = -1 with remainder 0.8, the largest here.
  assert.deepEqual(largestRemainderRound([-4.6, 2.2, 2.4]), [-4, 2, 2]);
  // Two players: matches ordinary rounding, ties going to 1st place.
  assert.deepEqual(largestRemainderRound([7.5975, -7.5975]), [8, -8]);
  // Non-zero exact total (mixed newcomer boost): rounded total is nearest integer.
  const drift = largestRemainderRound([60.4, -50.4]);
  assert.deepEqual(drift, [60, -50]);
  assert.equal(drift.reduce((sum, value) => sum + value, 0), 10);
});

test('zero-sum Elo: case where independent rounding would create a point', () => {
  // a=700, b=700, c=900 in finishing order [a, b, c], K = 100 * sqrt(1.5).
  // Exact changes: [+64.7469, +3.5096, -68.2565], sum 0.
  // Math.round() independently -> [65, 4, -68], sum +1 (creates a point).
  // Largest remainder: floors [64, 3, -69] (sum -2); remaining 2 go to the
  // two largest remainders, a (0.747) and c (0.744).
  const rows = computeMatchDeltas({ a: 700, b: 700, c: 900 }, ['a', 'b', 'c']);
  assert.deepEqual(rows.map((r) => r.delta), [65, 3, -68]);
  assert.equal(rows.reduce((sum, row) => sum + row.delta, 0), 0);
  assert.deepEqual(rows.map((r) => r.after), [765, 703, 832]);
  // No Elo points created or destroyed.
  assert.equal(rows.reduce((sum, row) => sum + row.after, 0), 700 + 700 + 900);
});

test('every tournament with shared K is strictly zero-sum for 2-9 players (randomised)', () => {
  let seed = 0x9e3779b9;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  for (let n = 2; n <= 9; n++) {
    const K = kFactor(n);
    for (let round = 0; round < 200; round++) {
      const order = Array.from({ length: n }, (_, i) => `p${i}`);
      const ratings = Object.fromEntries(order.map((id) => [id, 700 + Math.floor(rand() * 700)]));
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      const rows = computeMatchDeltas(ratings, order);
      const beforeSum = order.reduce((sum, id) => sum + ratings[id], 0);
      assert.equal(rows.reduce((sum, row) => sum + row.delta, 0), 0, `n=${n} round=${round}`);
      assert.equal(rows.reduce((sum, row) => sum + row.after, 0), beforeSum);
      for (const row of rows) {
        assert.ok(Number.isInteger(row.delta));
        assert.ok(Number.isInteger(row.after));
        // Every rounded change is either floor or ceil of the exact change.
        const exact = K * (row.score - row.expected);
        const floor = Math.floor(exact);
        assert.ok(row.delta === floor || row.delta === floor + 1, `delta ${row.delta} vs ${exact}`);
      }
    }
  }
});

test('replay conserves total Elo when all participants share the same K', () => {
  const ps = {
    a: { name: 'A', initialElo: 800 },
    b: { name: 'B', initialElo: 800 },
    c: { name: 'C', initialElo: 1000 },
    d: { name: 'D', initialElo: 1234 },
  };
  const matches = {
    m1: { date: '2026-01-01', order: ['c', 'a', 'b'], createdAt: 1 },
    // Backdated match inserted before m1: everything must still balance.
    m0: { date: '2025-12-31', order: ['a', 'b', 'c', 'd'], createdAt: 0 },
    m2: { date: '2026-01-02', order: ['d', 'a', 'b', 'c'], createdAt: 2 },
  };
  // All four players stay provisional (< 5 games), so every match uses the
  // same ×1.2 K for everyone and remains zero-sum.
  const result = replay(ps, matches);
  for (const match of result.matches) {
    assert.equal(match.participants.reduce((sum, row) => sum + row.delta, 0), 0);
    assert.equal(
      match.participants.reduce((sum, row) => sum + row.after, 0),
      match.participants.reduce((sum, row) => sum + row.before, 0),
    );
  }
  const ratings = Object.values(result.ratings);
  assert.equal(ratings.reduce((sum, value) => sum + value, 0), 800 + 800 + 1000 + 1234);
  assert.ok(ratings.every(Number.isInteger));
});

test('mixed newcomer/regular matches allow the accepted rating drift', () => {
  // Newcomer a (0 prior games) beats regular b (5 prior games):
  // a gets K 120 -> +60, b gets K 100 -> -50; +10 Elo is created.
  const win = computeMatchDeltas({ a: 1000, b: 1000 }, ['a', 'b'], { a: 0, b: 5 });
  assert.deepEqual(win.map((r) => r.k), [120, 100]);
  assert.deepEqual(win.map((r) => r.delta), [60, -50]);
  assert.equal(win.reduce((sum, row) => sum + row.delta, 0), 10);

  // Reverse result: regular b wins +50, newcomer a loses -60; -10 Elo destroyed.
  const loss = computeMatchDeltas({ a: 1000, b: 1000 }, ['b', 'a'], { a: 0, b: 5 });
  assert.deepEqual(loss.map((r) => r.k), [100, 120]);
  assert.deepEqual(loss.map((r) => r.delta), [50, -60]);
  assert.equal(loss.reduce((sum, row) => sum + row.delta, 0), -10);
});

test('date validation rejects impossible dates', () => {
  assert.equal(isValidDate('2026-12-28'), true);
  assert.equal(isValidDate('2024-02-29'), true);
  assert.equal(isValidDate('2026-02-29'), false);
  assert.equal(isValidDate('2026-13-01'), false);
  assert.equal(isValidDate('28-12-2026'), false);
  assert.equal(isValidDate(''), false);
});

test('order validation', () => {
  const known = new Set(['a', 'b', 'c']);
  assert.equal(validateOrder(['a', 'b'], known), null);
  assert.match(validateOrder(['a'], known), /between 2 and 9/);
  assert.match(validateOrder(['a', 'a'], known), /only appear once/);
  assert.match(validateOrder(['a', ''], known), /every place/);
  assert.match(validateOrder(['a', 'zzz'], known), /no longer exists/);
  assert.match(validateOrder(Array.from({ length: 10 }, (_, i) => `x${i}`)), /between 2 and 9/);
});

test('place validation accepts ties and rejects gaps, order errors and bad lengths', () => {
  assert.equal(validatePlaces([1, 2], 2), null);
  assert.equal(validatePlaces([1, 2, 2], 3), null);
  assert.equal(validatePlaces([1, 2, 2, 4, 5], 5), null);
  assert.equal(validatePlaces([1, 2, 2, 2, 5], 5), null);
  assert.equal(validatePlaces([1, 2, 3, 3], 4), null);

  assert.match(validatePlaces([1, 2], 3), /Every player needs a place/);
  assert.match(validatePlaces([1, 2, 3, 4], 3), /Every player needs a place/);
  assert.match(validatePlaces([1, 2.5, 3], 3), /whole numbers/);
  assert.match(validatePlaces([2, 2, 3], 3), /first player must be 1st/);
  assert.match(validatePlaces([1, 1], 2), /Only 2nd place and lower can be tied/);
  assert.match(validatePlaces([1, 1, 3], 3), /Only 2nd place and lower can be tied/);
  assert.match(validatePlaces([1, 1, 1, 4, 5], 5), /Only 2nd place and lower can be tied/);
  assert.match(validatePlaces([1, 3, 4], 3), /finishing order/);
  assert.match(validatePlaces([1, 2, 4, 4], 4), /finishing order/);
  assert.match(validatePlaces([1, 2, 2, 3], 4), /finishing order/);
  assert.match(validatePlaces([1, 1, 2], 3), /Only 2nd place and lower can be tied/);
});

test('5-player tie for 2nd averages occupied slot scores and stays zero-sum', () => {
  const ratings = { a: 1000, b: 1000, c: 1000, d: 1000, e: 1000 };
  const order = ['a', 'b', 'c', 'd', 'e'];
  const places = [1, 2, 2, 4, 5];
  const rows = computeMatchDeltas(ratings, order, null, places);

  assert.deepEqual(rows.map((r) => r.place), places);
  assert.deepEqual(rows.map((r) => r.tied), [false, true, true, false, false]);
  assert.deepEqual(rows.map((r) => r.score), [1, 0.625, 0.625, 0.25, 0]);
  assert.deepEqual(rows.map((r) => r.delta), [71, 18, 18, -36, -71]);
  assert.deepEqual(rows.map((r) => r.after), [1071, 1018, 1018, 964, 929]);
  assert.equal(rows.reduce((sum, row) => sum + row.delta, 0), 0);

  // Three players tied for 2nd share the average of 2nd/3rd/4th slots = 0.5.
  const triple = computeMatchDeltas(ratings, order, null, [1, 2, 2, 2, 5]);
  assert.deepEqual(triple.map((r) => r.score), [1, 0.5, 0.5, 0.5, 0]);
  assert.deepEqual(triple.map((r) => r.delta), [71, 0, 0, 0, -71]);
  assert.deepEqual(triple.map((r) => r.tied), [false, true, true, true, false]);

  // Tied 1st is rejected: poker tournaments always have a unique winner.
  assert.throws(() => computeMatchDeltas({ a: 1000, b: 1000 }, ['a', 'b'], null, [1, 1]), /Invalid finishing places/);
  assert.throws(() => computeMatchDeltas(ratings, order, null, [1, 1, 3, 4, 5]), /Invalid finishing places/);
  assert.throws(() => computeMatchDeltas(ratings, order, null, [1, 2, 2, 3, 5]), /Invalid finishing places/);
});

test('replay stores tied places in history and keeps old matches strict', () => {
  const ps = players('A', 'B', 'C', 'D', 'E');
  const matches = {
    m1: {
      date: '2026-01-01',
      order: ['p1', 'p2', 'p3', 'p4', 'p5'],
      places: [1, 2, 2, 4, 5],
      createdAt: 1,
    },
    m2: { date: '2026-01-02', order: ['p1', 'p2', 'p3'], createdAt: 2 },
  };
  const result = replay(ps, matches);
  const tied = result.matches.find((m) => m.id === 'm1');
  assert.deepEqual(tied.participants.map((r) => r.place), [1, 2, 2, 4, 5]);
  assert.deepEqual(tied.participants.map((r) => r.tied), [false, true, true, false, false]);
  assert.deepEqual(result.history.p2[0], {
    ...result.history.p2[0],
    place: 2,
    tied: true,
  });
  assert.equal(result.history.p1[0].tied, false);

  const strict = result.matches.find((m) => m.id === 'm2');
  assert.deepEqual(strict.participants.map((r) => r.place), [1, 2, 3]);
  assert.deepEqual(strict.participants.map((r) => r.tied), [false, false, false]);
});

test('matches with malformed stored places are skipped defensively', () => {
  const ps = { a: { name: 'A', initialElo: 1000 }, b: { name: 'B', initialElo: 1000 }, c: { name: 'C', initialElo: 1000 } };
  const result = replay(ps, {
    badLength: { date: '2026-01-01', order: ['a', 'b', 'c'], places: [1, 2], createdAt: 1 },
    badOrder: { date: '2026-01-02', order: ['a', 'b', 'c'], places: [1, 3, 3], createdAt: 2 },
    badFirst: { date: '2026-01-03', order: ['a', 'b', 'c'], places: [2, 2, 3], createdAt: 3 },
    tiedFirst: { date: '2026-01-04', order: ['a', 'b', 'c'], places: [1, 1, 3], createdAt: 4 },
  });
  assert.equal(result.matches.length, 0);
  assert.deepEqual(result.ratings, { a: 1000, b: 1000, c: 1000 });
  assert.equal(result.stats.a.played, 0);
});

test('previewMatch accepts tied places and reports invalid ties as errors', () => {
  const ps = players('A', 'B', 'C', 'D', 'E');
  const order = ['p1', 'p2', 'p3', 'p4', 'p5'];
  const preview = previewMatch(ps, {}, '2026-01-01', order, null, [1, 2, 2, 4, 5]);
  assert.equal(preview.error, undefined);
  assert.deepEqual(preview.rows.map((r) => r.place), [1, 2, 2, 4, 5]);
  assert.deepEqual(preview.rows.map((r) => r.tied), [false, true, true, false, false]);
  assert.deepEqual(preview.rows.map((r) => r.score), [1, 0.625, 0.625, 0.25, 0]);
  // All five players are newcomers in the preview (0 prior games) -> K ×1.2.
  assert.deepEqual(preview.rows.map((r) => r.k), Array(5).fill(kFactor(5) * CALIBRATION_MULTIPLIER));
  assert.deepEqual(preview.rows.map((r) => r.delta), [85, 21, 21, -42, -85]);

  assert.match(previewMatch(ps, {}, '2026-01-01', order, null, [1, 2, 2, 3, 5]).error, /finishing order/);
  assert.match(previewMatch(ps, {}, '2026-01-01', order, null, [1, 1, 3, 4, 5]).error, /Only 2nd place and lower/);
  assert.match(previewMatch(ps, {}, '2026-01-01', order, null, [1, 2, 2]).error, /Every player needs a place/);
});

test('replay sorts by date (not insertion order) and restores ratings symmetrically', () => {
  const ps = players('Alice', 'Bob', 'Carol');
  // Inserted newest-first on purpose.
  const matches = {
    jan2: { date: '2026-01-02', order: ['p1', 'p2', 'p3'], createdAt: 2 },
    jan1: { date: '2026-01-01', order: ['p3', 'p2', 'p1'], createdAt: 1 },
  };
  const result = replay(ps, matches);
  assert.deepEqual(result.matches.map((m) => m.id), ['jan1', 'jan2']);
  // Both matches use the newcomer boost for all participants (< 5 games):
  // 3 players, base K = 100 * sqrt(1.5) ≈ 122.47 -> boosted K ≈ 146.97.
  // jan1: +73/0/-73; jan2 reverses +78/0/-78 because the ratings are no
  // longer equal.
  assert.deepEqual(result.ratings, { p1: 1005, p2: 1000, p3: 995 });
  const baseK = kFactor(3);
  const boostedK = baseK * CALIBRATION_MULTIPLIER;
  assert.ok(result.matches.every((m) => m.calibration && m.k === baseK && m.baseK === baseK));
  assert.ok(result.matches.every((m) => m.participants.every((row) => row.k === boostedK)));

  const p1 = result.stats.p1;
  assert.equal(p1.played, 2);
  assert.equal(p1.wins, 1);
  assert.equal(p1.avgPlace, 2);
  assert.equal(p1.bestPlace, 1);
  assert.equal(p1.peakElo, 1005);
  assert.equal(p1.lowElo, 927);
  assert.equal(p1.biggestGain, 78);
  assert.equal(p1.biggestLoss, -73);
  assert.equal(p1.lastDelta, 78);
  assert.deepEqual(result.history.p1.map((h) => h.after), [927, 1005]);
  assert.deepEqual(result.history.p3.map((h) => h.after), [1073, 995]);
});

test('ranking sorts by Elo, then wins, then matches played', () => {
  const ps = players('Alice', 'Bob', 'Carol', 'Dave');
  const matches = {
    m1: { date: '2026-01-01', order: ['p1', 'p2'], createdAt: 1 }, // Alice 1060, Bob 940
    m2: { date: '2026-01-02', order: ['p2', 'p3', 'p1'], createdAt: 2 },
  };
  const result = replay(ps, matches);
  const order = result.ranking.map((r) => r.id);
  // m1 (2 players, boosted K = 100 × 1.2 = 120): Alice 1060, Bob 940.
  // m2 [Bob, Carol, Alice] (3 players, boosted K ≈ 146.97 since everyone has < 5 games):
  // Bob 1017, Carol 1000, Alice 983.
  assert.deepEqual(result.ratings, { p1: 983, p2: 1017, p3: 1000, p4: 1000 });
  assert.deepEqual(order, ['p2', 'p3', 'p4', 'p1']);
  assert.deepEqual(result.ranking.map((r) => r.rank), [1, 2, 3, 4]);
});

test('backdated match insertion recalculates later matches', () => {
  const ps = { a: { name: 'A', initialElo: 1000 }, b: { name: 'B', initialElo: 1000 } };
  // Only the February match: both are provisional (< 5 games), so boosted
  // K = 100 × 1.2 = 120. A wins -> 1060 / 940.
  const only = replay(ps, { m1: { date: '2026-02-01', order: ['a', 'b'], createdAt: 10 } });
  assert.deepEqual(only.ratings, { a: 1060, b: 940 });

  // Add an earlier January match with the same result: ratings before Feb change.
  const withEarlier = replay(ps, {
    m0: { date: '2026-01-01', order: ['a', 'b'], createdAt: 5 },
    m1: { date: '2026-02-01', order: ['a', 'b'], createdAt: 10 },
  });
  // Jan (K=120): 1060/940. Feb still boosted (both have 1 game, K=120):
  // E_a = 1/(1+10^(-120/2000)) = 0.53448 -> x = 120*(1-0.53448) = 55.86 -> delta 56.
  assert.deepEqual(withEarlier.ratings, { a: 1116, b: 884 });
  assert.deepEqual(withEarlier.matches.find((m) => m.id === 'm1').participants.map((r) => r.before), [1060, 940]);

  // And the reverse: deleting the January match brings ratings back.
  const afterDelete = replay(ps, { m1: { date: '2026-02-01', order: ['a', 'b'], createdAt: 10 } });
  assert.deepEqual(afterDelete.ratings, { a: 1060, b: 940 });
});

test('ratingsBefore / previewMatch place a new backdated match correctly', () => {
  const ps = { a: { name: 'A', initialElo: 1000 }, b: { name: 'B', initialElo: 1000 } };
  const matches = {
    m0: { date: '2026-01-01', order: ['a', 'b'], createdAt: 5 },
    m1: { date: '2026-02-01', order: ['a', 'b'], createdAt: 10 },
  };
  // A new match dated 2026-01-15: only m0 comes before it (boosted K=120 -> 1060/940).
  assert.deepEqual(ratingsBefore(ps, matches, { date: '2026-01-15' }), { a: 1060, b: 940 });

  const preview = previewMatch(ps, matches, '2026-01-15', ['a', 'b']);
  assert.equal(preview.error, undefined);
  assert.deepEqual(preview.rows.map((r) => r.before), [1060, 940]);
  assert.deepEqual(preview.rows.map((r) => r.k), [120, 120]);
  assert.deepEqual(preview.rows.map((r) => r.after), [1116, 884]);
  assert.equal(preview.k, 100);
  assert.equal(preview.baseK, 100);
  assert.equal(preview.calibration, true);
  assert.equal(preview.laterCount, 1);

  // A new match on the same date as m0 sorts after it.
  assert.deepEqual(ratingsBefore(ps, matches, { date: '2026-01-01' }), { a: 1060, b: 940 });
  // A new match on the same date as m1 (the latest) sees both m0 and m1.
  assert.deepEqual(ratingsBefore(ps, matches, { date: '2026-02-01' }), { a: 1116, b: 884 });
});

test('previewMatch for an edited match excludes itself and uses its new date', () => {
  const ps = { a: { name: 'A', initialElo: 1000 }, b: { name: 'B', initialElo: 1000 } };
  const matches = {
    m0: { date: '2026-01-01', order: ['a', 'b'], createdAt: 5 },
    m1: { date: '2026-02-01', order: ['a', 'b'], createdAt: 10 },
  };

  // Moving m0 (originally January) to March: m1 now comes before it (1060/940).
  const moved = previewMatch(ps, matches, '2026-03-01', ['a', 'b'], { id: 'm0', createdAt: 5 });
  assert.deepEqual(moved.rows.map((r) => r.before), [1060, 940]);
  assert.equal(moved.laterCount, 0);

  // Keeping m0 in January: same numbers as when it was first created.
  const kept = previewMatch(ps, matches, '2026-01-01', ['a', 'b'], { id: 'm0', createdAt: 5 });
  assert.deepEqual(kept.rows.map((r) => r.before), [1000, 1000]);
  assert.equal(kept.laterCount, 1);

  // Editing m1 in place: m0 comes before it (a=1060, b=940).
  const edited = previewMatch(ps, matches, '2026-02-01', ['b', 'a'], { id: 'm1', createdAt: 10 });
  assert.deepEqual(edited.rows.map((r) => r.id), ['b', 'a']);
  assert.deepEqual(edited.rows.map((r) => r.before), [940, 1060]);
  assert.deepEqual(edited.rows.map((r) => r.k), [120, 120]);
  assert.equal(edited.laterCount, 0);
});

test('previewMatch reports validation errors instead of throwing', () => {
  const ps = { a: { name: 'A', initialElo: 1000 }, b: { name: 'B', initialElo: 1000 } };
  assert.match(previewMatch(ps, {}, '', ['a', 'b']).error, /valid date/);
  assert.match(previewMatch(ps, {}, '2026-01-01', ['a']).error, /between 2 and 9/);
  assert.match(previewMatch(ps, {}, '2026-01-01', ['a', 'a']).error, /only appear once/);
  assert.match(previewMatch(ps, {}, '2026-01-01', ['a', 'ghost']).error, /no longer exists/);
});

test('players without matches get default rating and empty stats', () => {
  const result = replay({ x: { name: 'New', initialElo: 1000, active: true } }, {});
  assert.equal(result.stats.x.elo, 1000);
  assert.equal(result.stats.x.played, 0);
  assert.equal(result.stats.x.avgPlace, null);
  assert.equal(result.stats.x.bestPlace, null);
  assert.equal(result.stats.x.lastDelta, null);
  assert.equal(result.stats.x.peakElo, 1000);
  assert.deepEqual(result.ranking, [{ rank: 1, id: 'x' }]);
});

test('matches referencing a missing player are skipped instead of crashing', () => {
  const ps = { a: { name: 'A', initialElo: 1000 }, b: { name: 'B', initialElo: 1000 } };
  const result = replay(ps, { bad: { date: '2026-01-01', order: ['a', 'ghost'], createdAt: 1 } });
  assert.equal(result.matches.length, 0);
  assert.equal(result.ratings.a, 1000);
  assert.equal(result.stats.a.played, 0);
});

test('custom starting Elo is respected', () => {
  const ps = { a: { name: 'A', initialElo: 1200 }, b: { name: 'B', initialElo: 1000 } };
  const result = replay(ps, {});
  assert.equal(result.stats.a.elo, 1200);
  assert.equal(result.stats.b.initialElo, 1000);
});

test('STARTING_ELO default', () => {
  assert.equal(STARTING_ELO, 1000);
});

test('provisional status lasts until 5 completed games', () => {
  assert.equal(PROVISIONAL_GAMES, 5);
  assert.equal(CALIBRATION_MULTIPLIER, 1.2);
  const ps = players('Alice', 'Bob');
  const matches = {};
  for (let i = 1; i <= 5; i++) {
    matches[`m${i}`] = {
      date: `2026-01-0${i}`,
      order: ['p1', 'p2'],
      createdAt: i,
    };
  }

  const idle = replay(ps, {});
  assert.equal(idle.stats.p1.played, 0);
  assert.equal(idle.stats.p1.provisional, true);

  const afterFour = replay(ps, { m1: matches.m1, m2: matches.m2, m3: matches.m3, m4: matches.m4 });
  assert.equal(afterFour.stats.p1.played, 4);
  assert.equal(afterFour.stats.p1.provisional, true);

  const afterFive = replay(ps, matches);
  assert.equal(afterFive.stats.p1.played, 5);
  assert.equal(afterFive.stats.p1.provisional, false);
  assert.equal(afterFive.stats.p2.provisional, false);
});

test('newcomer boost scales only provisional participants own K (×1.2)', () => {
  const ratings = { a: 1000, b: 1000, c: 1000 };
  const baseK = kFactor(3);
  const normal = computeMatchDeltas(ratings, ['a', 'b', 'c']);
  assert.deepEqual(normal.map((r) => r.k), [baseK, baseK, baseK]);
  assert.deepEqual(normal.map((r) => r.delta), [61, 0, -61]);

  // b has 0 games (boosted K); a (5 games) and c (7 games) are regular.
  // b wins: +73; c loses: -61; +12 Elo created (accepted drift).
  const mixed = computeMatchDeltas(ratings, ['b', 'a', 'c'], { a: 5, b: 0, c: 7 });
  assert.deepEqual(mixed.map((r) => r.id), ['b', 'a', 'c']);
  assert.deepEqual(mixed.map((r) => r.k), [baseK * CALIBRATION_MULTIPLIER, baseK, baseK]);
  assert.deepEqual(mixed.map((r) => r.delta), [73, 0, -61]);
  assert.equal(mixed.reduce((sum, row) => sum + row.delta, 0), 12);

  // Four prior games is still provisional -> boosted; five games -> normal K.
  assert.deepEqual(
    computeMatchDeltas(ratings, ['a', 'b', 'c'], { a: 5, b: 5, c: 4 }).map((r) => r.k),
    [baseK, baseK, baseK * CALIBRATION_MULTIPLIER],
  );
  assert.deepEqual(
    computeMatchDeltas(ratings, ['a', 'b', 'c'], { a: 5, b: 5, c: 5 }).map((r) => r.k),
    [baseK, baseK, baseK],
  );
});

test('replay boosts only provisional participants until everyone has 5 prior games', () => {
  const ps = players('A', 'B', 'C');
  const pair = (date, hour) => ({ date, order: ['p1', 'p2'], createdAt: hour });
  const matches = {
    m1: pair('2026-01-01', 1),
    m2: pair('2026-01-02', 2),
    m3: pair('2026-01-03', 3),
    m4: pair('2026-01-04', 4),
    m5: pair('2026-01-05', 5),
    // A and B are ranked (5 games each), C is still provisional (0 games):
    // only C uses the ×1.2 K.
    m6: { date: '2026-01-06', order: ['p1', 'p2', 'p3'], createdAt: 6 },
    // Only ranked players -> normal K again.
    m7: pair('2026-01-07', 7),
  };
  const result = replay(ps, matches);
  const m1 = result.matches.find((m) => m.id === 'm1');
  const m6 = result.matches.find((m) => m.id === 'm6');
  const m7 = result.matches.find((m) => m.id === 'm7');
  const baseK = kFactor(3);

  assert.equal(m1.k, 100);
  assert.equal(m1.baseK, 100);
  assert.equal(m1.calibration, true);
  assert.deepEqual(m1.participants.map((row) => row.k), [120, 120]);
  assert.deepEqual(m1.participants.map((row) => row.delta), [60, -60]);

  assert.equal(m6.k, baseK);
  assert.equal(m6.baseK, baseK);
  assert.equal(m6.calibration, true);
  assert.deepEqual(m6.participants.map((row) => row.k), [baseK, baseK, baseK * CALIBRATION_MULTIPLIER]);
  assert.deepEqual(m6.participants.map((row) => row.delta), [48, 14, -74]);
  assert.deepEqual(m6.participants.map((row) => row.before), [1262, 738, 1000]);
  assert.deepEqual(m6.participants.map((row) => row.after), [1310, 752, 926]);
  assert.equal(m6.participants.reduce((sum, row) => sum + row.delta, 0), -12);

  assert.equal(m7.k, 100);
  assert.equal(m7.baseK, 100);
  assert.equal(m7.calibration, false);
  assert.deepEqual(m7.participants.map((row) => row.k), [100, 100]);
  assert.deepEqual(m7.participants.map((row) => row.delta), [34, -34]);
  assert.deepEqual(m7.participants.map((row) => row.before), [1310, 752]);
  assert.deepEqual(m7.participants.map((row) => row.after), [1344, 718]);
});

test('newcomer-boosted tournaments use per-player K and round to nearest total (randomised)', () => {
  let seed = 0x12345678;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  for (let n = 2; n <= 9; n++) {
    const baseK = kFactor(n);
    for (let round = 0; round < 100; round++) {
      const order = Array.from({ length: n }, (_, i) => `p${i}`);
      const ratings = Object.fromEntries(order.map((id) => [id, 700 + Math.floor(rand() * 700)]));
      const gamesPlayed = Object.fromEntries(order.map((id) => [id, Math.floor(rand() * 8)]));
      // Make sure the first round has a newcomer, the second is all regulars,
      // and later rounds mix them freely.
      if (round === 0) gamesPlayed[order[0]] = Math.floor(rand() * PROVISIONAL_GAMES);
      if (round === 1) {
        for (const id of order) gamesPlayed[id] = PROVISIONAL_GAMES + Math.floor(rand() * 10);
      }
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      const rows = computeMatchDeltas(ratings, order, gamesPlayed);
      for (const row of rows) {
        const multiplier = gamesPlayed[row.id] < PROVISIONAL_GAMES ? CALIBRATION_MULTIPLIER : 1;
        assert.equal(row.k, baseK * multiplier);
      }
      const exacts = rows.map((row) => row.k * (row.score - row.expected));
      const roundedTotal = Math.round(exacts.reduce((sum, value) => sum + value, 0)) || 0;
      assert.equal(
        rows.reduce((sum, row) => sum + row.delta, 0),
        roundedTotal,
        `n=${n} round=${round}`,
      );
      const beforeSum = order.reduce((sum, id) => sum + ratings[id], 0);
      assert.equal(rows.reduce((sum, row) => sum + row.after, 0), beforeSum + roundedTotal);
      for (const row of rows) {
        assert.ok(Number.isInteger(row.delta));
        assert.ok(Number.isInteger(row.after));
        const exact = row.k * (row.score - row.expected);
        const floor = Math.floor(exact);
        assert.ok(row.delta === floor || row.delta === floor + 1, `delta ${row.delta} vs ${exact}`);
      }
    }
  }
});

test('previewMatch reports base K, newcomer boost flag and per-row K', () => {
  const ps = players('A', 'B', 'C');
  const pair = (date, hour) => ({ date, order: ['p1', 'p2'], createdAt: hour });
  const matches = {
    m1: pair('2026-01-01', 1),
    m2: pair('2026-01-02', 2),
    m3: pair('2026-01-03', 3),
    m4: pair('2026-01-04', 4),
    m5: pair('2026-01-05', 5),
  };
  const baseK = kFactor(3);

  // A and B have 5 games each -> normal K for a 2-player match.
  const normal = previewMatch(ps, matches, '2026-01-06', ['p1', 'p2']);
  assert.equal(normal.k, 100);
  assert.equal(normal.baseK, 100);
  assert.equal(normal.calibration, false);
  assert.deepEqual(normal.rows.map((r) => r.k), [100, 100]);
  assert.deepEqual(normal.rows.map((r) => r.before), [1262, 738]);
  assert.deepEqual(normal.rows.map((r) => r.delta), [35, -35]);
  assert.deepEqual(normal.rows.map((r) => r.after), [1297, 703]);

  // Adding C (0 games, provisional): only C gets boosted K ×1.2.
  const boosted = previewMatch(ps, matches, '2026-01-06', ['p1', 'p2', 'p3']);
  assert.equal(boosted.k, baseK);
  assert.equal(boosted.baseK, baseK);
  assert.equal(boosted.calibration, true);
  assert.deepEqual(boosted.rows.map((r) => r.k), [baseK, baseK, baseK * CALIBRATION_MULTIPLIER]);
  assert.deepEqual(boosted.rows.map((r) => r.delta), [48, 14, -74]);
  assert.deepEqual(boosted.rows.map((r) => r.before), [1262, 738, 1000]);
  assert.deepEqual(boosted.rows.map((r) => r.after), [1310, 752, 926]);
  assert.equal(boosted.rows.reduce((sum, row) => sum + row.delta, 0), -12);
});

test('backdated matches can flip a later match into or out of newcomer boost', () => {
  const ps = {
    a: { name: 'A', initialElo: 1000 },
    b: { name: 'B', initialElo: 1000 },
    c: { name: 'C', initialElo: 1000 },
    d: { name: 'D', initialElo: 1000 },
  };
  const ab = (date, hour) => ({ date, order: ['a', 'b'], createdAt: hour });
  const matches = {
    m1: ab('2026-01-01', 1),
    m2: ab('2026-01-02', 2),
    m3: ab('2026-01-03', 3),
    m4: ab('2026-01-04', 4),
    m5: ab('2026-01-05', 5),
    // A and B have 5 games; C has 0 -> only C uses the boosted K.
    m6: { date: '2026-02-01', order: ['a', 'b', 'c'], createdAt: 6 },
  };
  const baseK = kFactor(3);

  const before = replay(ps, matches);
  const m6Before = before.matches.find((m) => m.id === 'm6');
  assert.equal(m6Before.k, baseK);
  assert.equal(m6Before.baseK, baseK);
  assert.equal(m6Before.calibration, true);
  assert.deepEqual(m6Before.participants.map((row) => row.k), [baseK, baseK, baseK * CALIBRATION_MULTIPLIER]);
  assert.deepEqual(m6Before.participants.map((row) => row.delta), [48, 14, -74]);
  assert.equal(before.stats.c.played, 1);
  assert.equal(before.stats.c.provisional, true);

  // Insert 5 earlier matches for C (against D) before February: C now has 5
  // prior games at m6, so m6 has no newcomers and uses base K for everyone.
  const earlier = {};
  for (let i = 1; i <= 5; i++) {
    earlier[`c${i}`] = { date: `2025-12-0${i}`, order: ['c', 'd'], createdAt: 0 };
  }
  const withEarlier = replay(ps, { ...matches, ...earlier });
  const m6After = withEarlier.matches.find((m) => m.id === 'm6');
  assert.equal(m6After.calibration, false);
  assert.equal(m6After.k, baseK);
  assert.equal(m6After.baseK, baseK);
  assert.ok(m6After.participants.every((row) => row.k === baseK));
  assert.deepEqual(m6After.participants.map((row) => row.delta), [52, 18, -70]);
  assert.equal(m6After.participants.reduce((sum, row) => sum + row.delta, 0), 0);
  assert.equal(withEarlier.stats.c.provisional, false);
  assert.equal(withEarlier.stats.c.played, 6);
});
