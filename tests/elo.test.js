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

test('heads-up equal-rating wins: +1000 normal, +1150 starting from provisional calibration', () => {
  // Equal-rating heads-up winner: calibration K = 200 -> +100; normal K = 100 -> +50.
  const calibrated = computeMatchDeltas({ a: 1000, b: 1000 }, ['a', 'b'], { a: 0, b: 0 });
  const normal = computeMatchDeltas({ a: 1000, b: 1000 }, ['a', 'b'], { a: 3, b: 3 });
  assert.equal(calibrated[0].delta, 100);
  assert.equal(normal[0].delta, 50);
  assert.equal(20 * normal[0].delta, 1000);
  const totalGain = PROVISIONAL_GAMES * calibrated[0].delta + (20 - PROVISIONAL_GAMES) * normal[0].delta;
  assert.equal(totalGain, 1150);
  assert.equal(1000 + totalGain, 2150);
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

test('largest remainder rounding produces integers summing to exactly 0', () => {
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

test('every tournament is strictly zero-sum for 2-9 players (randomised)', () => {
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

test('replay conserves total Elo after every match', () => {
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

test('replay sorts by date (not insertion order) and restores ratings symmetrically', () => {
  const ps = players('Alice', 'Bob', 'Carol');
  // Inserted newest-first on purpose.
  const matches = {
    jan2: { date: '2026-01-02', order: ['p1', 'p2', 'p3'], createdAt: 2 },
    jan1: { date: '2026-01-01', order: ['p3', 'p2', 'p1'], createdAt: 1 },
  };
  const result = replay(ps, matches);
  assert.deepEqual(result.matches.map((m) => m.id), ['jan1', 'jan2']);
  // Both matches use calibration K (everyone is provisional with < 3 games):
  // 3 players, base K = 100 * sqrt(1.5) ≈ 122.47 -> calibration K ≈ 244.95.
  // jan1: +122/0/-122; jan2 reverses +135/0/-135 because the ratings are no
  // longer equal.
  assert.deepEqual(result.ratings, { p1: 1013, p2: 1000, p3: 987 });
  const calibrationK = kFactor(3) * CALIBRATION_MULTIPLIER;
  assert.ok(result.matches.every((m) => m.calibration && m.k === calibrationK));

  const p1 = result.stats.p1;
  assert.equal(p1.played, 2);
  assert.equal(p1.wins, 1);
  assert.equal(p1.avgPlace, 2);
  assert.equal(p1.bestPlace, 1);
  assert.equal(p1.peakElo, 1013);
  assert.equal(p1.lowElo, 878);
  assert.equal(p1.biggestGain, 135);
  assert.equal(p1.biggestLoss, -122);
  assert.equal(p1.lastDelta, 135);
  assert.deepEqual(result.history.p1.map((h) => h.after), [878, 1013]);
  assert.deepEqual(result.history.p3.map((h) => h.after), [1122, 987]);
});

test('ranking sorts by Elo, then wins, then matches played', () => {
  const ps = players('Alice', 'Bob', 'Carol', 'Dave');
  const matches = {
    m1: { date: '2026-01-01', order: ['p1', 'p2'], createdAt: 1 }, // Alice 1100, Bob 900
    m2: { date: '2026-01-02', order: ['p2', 'p3', 'p1'], createdAt: 2 },
  };
  const result = replay(ps, matches);
  const order = result.ranking.map((r) => r.id);
  // m1 (2 players, calibration K=200): Alice 1100, Bob 900.
  // m2 [Bob, Carol, Alice] (3 players, calibration K≈244.95 since everyone has < 3 games):
  // Bob 1033, Carol 1000, Alice 967.
  assert.deepEqual(result.ratings, { p1: 967, p2: 1033, p3: 1000, p4: 1000 });
  assert.deepEqual(order, ['p2', 'p3', 'p4', 'p1']);
  assert.deepEqual(result.ranking.map((r) => r.rank), [1, 2, 3, 4]);
});

test('backdated match insertion recalculates later matches', () => {
  const ps = { a: { name: 'A', initialElo: 1000 }, b: { name: 'B', initialElo: 1000 } };
  // Only the February match: both are provisional (< 3 games), so calibration
  // K = 200. A wins -> 1100 / 900.
  const only = replay(ps, { m1: { date: '2026-02-01', order: ['a', 'b'], createdAt: 10 } });
  assert.deepEqual(only.ratings, { a: 1100, b: 900 });

  // Add an earlier January match with the same result: ratings before Feb change.
  const withEarlier = replay(ps, {
    m0: { date: '2026-01-01', order: ['a', 'b'], createdAt: 5 },
    m1: { date: '2026-02-01', order: ['a', 'b'], createdAt: 10 },
  });
  // Jan (K=200): 1100/900. Feb still calibration (both have 1 game, K=200):
  // E_a = 1/(1+10^(-200/2000)) = 0.55731 -> x = 200*(1-0.55731) = 88.54 -> delta 89.
  assert.deepEqual(withEarlier.ratings, { a: 1189, b: 811 });
  assert.deepEqual(withEarlier.matches.find((m) => m.id === 'm1').participants.map((r) => r.before), [1100, 900]);

  // And the reverse: deleting the January match brings ratings back.
  const afterDelete = replay(ps, { m1: { date: '2026-02-01', order: ['a', 'b'], createdAt: 10 } });
  assert.deepEqual(afterDelete.ratings, { a: 1100, b: 900 });
});

test('ratingsBefore / previewMatch place a new backdated match correctly', () => {
  const ps = { a: { name: 'A', initialElo: 1000 }, b: { name: 'B', initialElo: 1000 } };
  const matches = {
    m0: { date: '2026-01-01', order: ['a', 'b'], createdAt: 5 },
    m1: { date: '2026-02-01', order: ['a', 'b'], createdAt: 10 },
  };
  // A new match dated 2026-01-15: only m0 comes before it (calibration K=200 -> 1100/900).
  assert.deepEqual(ratingsBefore(ps, matches, { date: '2026-01-15' }), { a: 1100, b: 900 });

  const preview = previewMatch(ps, matches, '2026-01-15', ['a', 'b']);
  assert.equal(preview.error, undefined);
  assert.deepEqual(preview.rows.map((r) => r.before), [1100, 900]);
  assert.deepEqual(preview.rows.map((r) => r.after), [1189, 811]);
  assert.equal(preview.k, 200);
  assert.equal(preview.baseK, 100);
  assert.equal(preview.calibration, true);
  assert.equal(preview.laterCount, 1);

  // A new match on the same date as m0 sorts after it.
  assert.deepEqual(ratingsBefore(ps, matches, { date: '2026-01-01' }), { a: 1100, b: 900 });
  // A new match on the same date as m1 (the latest) sees both m0 and m1.
  assert.deepEqual(ratingsBefore(ps, matches, { date: '2026-02-01' }), { a: 1189, b: 811 });
});

test('previewMatch for an edited match excludes itself and uses its new date', () => {
  const ps = { a: { name: 'A', initialElo: 1000 }, b: { name: 'B', initialElo: 1000 } };
  const matches = {
    m0: { date: '2026-01-01', order: ['a', 'b'], createdAt: 5 },
    m1: { date: '2026-02-01', order: ['a', 'b'], createdAt: 10 },
  };

  // Moving m0 (originally January) to March: m1 now comes before it (1100/900).
  const moved = previewMatch(ps, matches, '2026-03-01', ['a', 'b'], { id: 'm0', createdAt: 5 });
  assert.deepEqual(moved.rows.map((r) => r.before), [1100, 900]);
  assert.equal(moved.laterCount, 0);

  // Keeping m0 in January: same numbers as when it was first created.
  const kept = previewMatch(ps, matches, '2026-01-01', ['a', 'b'], { id: 'm0', createdAt: 5 });
  assert.deepEqual(kept.rows.map((r) => r.before), [1000, 1000]);
  assert.equal(kept.laterCount, 1);

  // Editing m1 in place: m0 comes before it (a=1100, b=900).
  const edited = previewMatch(ps, matches, '2026-02-01', ['b', 'a'], { id: 'm1', createdAt: 10 });
  assert.deepEqual(edited.rows.map((r) => r.id), ['b', 'a']);
  assert.deepEqual(edited.rows.map((r) => r.before), [900, 1100]);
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

test('provisional status lasts until 3 completed games', () => {
  assert.equal(PROVISIONAL_GAMES, 3);
  assert.equal(CALIBRATION_MULTIPLIER, 2);
  const ps = players('Alice', 'Bob');
  const m1 = { date: '2026-01-01', order: ['p1', 'p2'], createdAt: 1 };
  const m2 = { date: '2026-01-02', order: ['p1', 'p2'], createdAt: 2 };
  const m3 = { date: '2026-01-03', order: ['p1', 'p2'], createdAt: 3 };

  const idle = replay(ps, {});
  assert.equal(idle.stats.p1.played, 0);
  assert.equal(idle.stats.p1.provisional, true);

  const afterTwo = replay(ps, { m1, m2 });
  assert.equal(afterTwo.stats.p1.played, 2);
  assert.equal(afterTwo.stats.p1.provisional, true);

  const afterThree = replay(ps, { m1, m2, m3 });
  assert.equal(afterThree.stats.p1.played, 3);
  assert.equal(afterThree.stats.p1.provisional, false);
  assert.equal(afterThree.stats.p2.provisional, false);
});

test('calibration doubles K for all participants when any provisional player is in the match', () => {
  const ratings = { a: 1000, b: 1000, c: 1000 };
  const baseK = kFactor(3);
  const normal = computeMatchDeltas(ratings, ['a', 'b', 'c']);
  assert.deepEqual(normal.map((r) => r.k), [baseK, baseK, baseK]);
  assert.deepEqual(normal.map((r) => r.delta), [61, 0, -61]);

  // One provisional player (b has 0 games) doubles K for EVERYONE in the match.
  const calibrated = computeMatchDeltas(ratings, ['a', 'b', 'c'], { a: 3, b: 0, c: 5 });
  assert.deepEqual(calibrated.map((r) => r.k), [baseK * 2, baseK * 2, baseK * 2]);
  assert.deepEqual(calibrated.map((r) => r.delta), [122, 0, -122]);
  assert.equal(calibrated.reduce((sum, row) => sum + row.delta, 0), 0);

  // Two games is still provisional -> calibration; three games -> normal K.
  assert.deepEqual(computeMatchDeltas(ratings, ['a', 'b', 'c'], { a: 3, b: 3, c: 2 }).map((r) => r.k), [baseK * 2, baseK * 2, baseK * 2]);
  assert.deepEqual(computeMatchDeltas(ratings, ['a', 'b', 'c'], { a: 3, b: 3, c: 3 }).map((r) => r.k), [baseK, baseK, baseK]);
});

test('replay turns calibration off once every participant has 3 prior games', () => {
  const ps = players('A', 'B', 'C');
  const pair = (date, hour) => ({ date, order: ['p1', 'p2'], createdAt: hour });
  const matches = {
    m1: pair('2026-01-01', 1),
    m2: pair('2026-01-02', 2),
    m3: pair('2026-01-03', 3),
    // A and B are ranked (3 games each), C is still provisional -> boosted for all.
    m4: { date: '2026-01-04', order: ['p1', 'p2', 'p3'], createdAt: 4 },
    // Only ranked players -> normal K again.
    m5: pair('2026-01-05', 5),
  };
  const result = replay(ps, matches);
  const m1 = result.matches.find((m) => m.id === 'm1');
  const m4 = result.matches.find((m) => m.id === 'm4');
  const m5 = result.matches.find((m) => m.id === 'm5');

  assert.equal(m1.k, 200);
  assert.equal(m1.baseK, 100);
  assert.equal(m1.calibration, true);

  assert.equal(m4.k, kFactor(3) * CALIBRATION_MULTIPLIER); // 3 players, ×2
  assert.equal(m4.baseK, kFactor(3));
  assert.equal(m4.calibration, true);
  assert.ok(m4.participants.every((row) => row.k === m4.k));
  assert.deepEqual(m4.participants.map((row) => row.delta), [95, 28, -123]);
  assert.equal(m4.participants.reduce((sum, row) => sum + row.delta, 0), 0);

  assert.equal(m5.k, 100);
  assert.equal(m5.baseK, 100);
  assert.equal(m5.calibration, false);
  assert.ok(m5.participants.every((row) => row.k === 100));
  assert.deepEqual(m5.participants.map((row) => row.delta), [33, -33]);
});

test('calibrated tournaments are still strictly zero-sum for 2-9 players (randomised)', () => {
  let seed = 0x12345678;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  for (let n = 2; n <= 9; n++) {
    for (let round = 0; round < 100; round++) {
      const order = Array.from({ length: n }, (_, i) => `p${i}`);
      const ratings = Object.fromEntries(order.map((id) => [id, 700 + Math.floor(rand() * 700)]));
      const gamesPlayed = Object.fromEntries(order.map((id) => [id, Math.floor(rand() * 6)]));
      // Make sure calibration is active in half the rounds, inactive in the other half.
      const wantCalibration = round % 2 === 0;
      if (wantCalibration) {
        gamesPlayed[order[0]] = Math.floor(rand() * PROVISIONAL_GAMES);
      } else {
        for (const id of order) gamesPlayed[id] = PROVISIONAL_GAMES + Math.floor(rand() * 10);
      }
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      const rows = computeMatchDeltas(ratings, order, gamesPlayed);
      const expectedK = kFactor(n) * (wantCalibration ? CALIBRATION_MULTIPLIER : 1);
      assert.ok(rows.every((row) => row.k === expectedK));
      const beforeSum = order.reduce((sum, id) => sum + ratings[id], 0);
      assert.equal(rows.reduce((sum, row) => sum + row.delta, 0), 0, `n=${n} round=${round}`);
      assert.equal(rows.reduce((sum, row) => sum + row.after, 0), beforeSum);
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

test('previewMatch reports effective K, base K and calibration flag', () => {
  const ps = players('A', 'B', 'C');
  const matches = {
    m1: { date: '2026-01-01', order: ['p1', 'p2'], createdAt: 1 },
    m2: { date: '2026-01-02', order: ['p1', 'p2'], createdAt: 2 },
    m3: { date: '2026-01-03', order: ['p1', 'p2'], createdAt: 3 },
  };

  // A and B have 3 games each -> normal K for a 2-player match.
  const normal = previewMatch(ps, matches, '2026-01-04', ['p1', 'p2']);
  assert.equal(normal.k, 100);
  assert.equal(normal.baseK, 100);
  assert.equal(normal.calibration, false);
  assert.ok(normal.rows.every((row) => row.k === 100));

  // Adding C (0 games, provisional) doubles K for all three participants.
  const boosted = previewMatch(ps, matches, '2026-01-04', ['p1', 'p2', 'p3']);
  assert.equal(boosted.k, kFactor(3) * CALIBRATION_MULTIPLIER);
  assert.equal(boosted.baseK, kFactor(3));
  assert.equal(boosted.calibration, true);
  assert.ok(boosted.rows.every((row) => row.k === boosted.k));
  assert.equal(boosted.rows.reduce((sum, row) => sum + row.delta, 0), 0);
});

test('backdated matches can flip a later match into or out of calibration', () => {
  const ps = {
    a: { name: 'A', initialElo: 1000 },
    b: { name: 'B', initialElo: 1000 },
    c: { name: 'C', initialElo: 1000 },
    d: { name: 'D', initialElo: 1000 },
  };
  const matches = {
    m1: { date: '2026-01-01', order: ['a', 'b'], createdAt: 1 },
    m2: { date: '2026-01-02', order: ['a', 'b'], createdAt: 2 },
    m3: { date: '2026-01-03', order: ['a', 'b'], createdAt: 3 },
    // A and B have 3 games, C has 0 -> calibration for everyone (k = 2 * baseK).
    m4: { date: '2026-02-01', order: ['a', 'b', 'c'], createdAt: 4 },
  };

  const before = replay(ps, matches);
  const m4Before = before.matches.find((m) => m.id === 'm4');
  assert.equal(m4Before.calibration, true);
  assert.equal(m4Before.k, kFactor(3) * CALIBRATION_MULTIPLIER);
  assert.deepEqual(m4Before.participants.map((row) => row.delta), [95, 28, -123]);
  assert.equal(before.stats.c.played, 1);
  assert.equal(before.stats.c.provisional, true);

  // Insert 3 earlier matches for C (against D) before February: C now has 3
  // prior games at m4, so m4 becomes a normal K match (base K for 3 players).
  const withEarlier = replay(ps, {
    ...matches,
    c1: { date: '2025-12-01', order: ['c', 'd'], createdAt: 0 },
    c2: { date: '2025-12-02', order: ['c', 'd'], createdAt: 0 },
    c3: { date: '2025-12-03', order: ['c', 'd'], createdAt: 0 },
  });
  const m4After = withEarlier.matches.find((m) => m.id === 'm4');
  assert.equal(m4After.calibration, false);
  assert.equal(m4After.k, kFactor(3));
  assert.equal(m4After.baseK, kFactor(3));
  assert.ok(m4After.participants.every((row) => row.k === kFactor(3)));
  assert.deepEqual(m4After.participants.map((row) => row.delta), [52, 18, -70]);
  assert.equal(m4After.participants.reduce((sum, row) => sum + row.delta, 0), 0);
  assert.equal(withEarlier.stats.c.provisional, false);
});
