import test from 'node:test';
import assert from 'node:assert/strict';
import {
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

test('K factor matches the original script for 2-9 players', () => {
  const expected = { 2: 10, 3: 12, 4: 15, 5: 18, 6: 20, 7: 22, 8: 24, 9: 25 };
  for (const [n, k] of Object.entries(expected)) assert.equal(kFactor(Number(n)), k);
  assert.throws(() => kFactor(1));
  assert.throws(() => kFactor(10));
});

test('two equal players: winner +5, loser -5', () => {
  const rows = computeMatchDeltas({ a: 1000, b: 1000 }, ['a', 'b']);
  assert.deepEqual(rows.map((r) => r.delta), [5, -5]);
  assert.deepEqual(rows.map((r) => r.after), [1005, 995]);
});

test('expected score: favourite gains less for winning, underdog gains more', () => {
  const favouriteWins = computeMatchDeltas({ a: 1200, b: 1000 }, ['a', 'b']);
  assert.deepEqual(favouriteWins.map((r) => r.delta), [2, -2]);
  const upset = computeMatchDeltas({ a: 1200, b: 1000 }, ['b', 'a']);
  assert.deepEqual(upset.map((r) => r.delta), [8, -8]);
});

test('three equal players: +6, 0, -6', () => {
  const rows = computeMatchDeltas({ a: 1000, b: 1000, c: 1000 }, ['a', 'b', 'c']);
  assert.deepEqual(rows.map((r) => r.delta), [6, 0, -6]);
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
  // a=800, b=800, c=1000 in finishing order [a, b, c], K = 12.
  // Exact changes: [+7.5585, +1.5585, -9.1170], sum 0.
  // Math.round() independently -> [8, 2, -9], sum +1 (creates a point).
  // Largest remainder: floors [7, 1, -10] (sum -2); remaining 2 goes to c
  // (0.883) and, among the tied 0.558 remainders, to the better finisher a.
  const rows = computeMatchDeltas({ a: 800, b: 800, c: 1000 }, ['a', 'b', 'c']);
  assert.deepEqual(rows.map((r) => r.delta), [8, 1, -9]);
  assert.equal(rows.reduce((sum, row) => sum + row.delta, 0), 0);
  assert.deepEqual(rows.map((r) => r.after), [808, 801, 991]);
  // No Elo points created or destroyed.
  assert.equal(rows.reduce((sum, row) => sum + row.after, 0), 800 + 800 + 1000);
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
  assert.deepEqual(result.ratings, { p1: 1000, p2: 1000, p3: 1000 });

  const p1 = result.stats.p1;
  assert.equal(p1.played, 2);
  assert.equal(p1.wins, 1);
  assert.equal(p1.avgPlace, 2);
  assert.equal(p1.bestPlace, 1);
  assert.equal(p1.peakElo, 1000);
  assert.equal(p1.lowElo, 994);
  assert.equal(p1.biggestGain, 6);
  assert.equal(p1.biggestLoss, -6);
  assert.equal(p1.lastDelta, 6);
  assert.deepEqual(result.history.p1.map((h) => h.after), [994, 1000]);
  assert.deepEqual(result.history.p3.map((h) => h.after), [1006, 1000]);
});

test('ranking sorts by Elo, then wins, then matches played', () => {
  const ps = players('Alice', 'Bob', 'Carol', 'Dave');
  const matches = {
    m1: { date: '2026-01-01', order: ['p1', 'p2'], createdAt: 1 }, // Alice 1005, Bob 995
    m2: { date: '2026-01-02', order: ['p2', 'p3', 'p1'], createdAt: 2 },
  };
  const result = replay(ps, matches);
  const order = result.ranking.map((r) => r.id);
  // m1: Alice 1005, Bob 995. m2 [Bob, Carol, Alice]: Bob 1001, Carol 1000, Alice 999.
  assert.deepEqual(result.ratings, { p1: 999, p2: 1001, p3: 1000, p4: 1000 });
  assert.deepEqual(order, ['p2', 'p3', 'p4', 'p1']);
  assert.deepEqual(result.ranking.map((r) => r.rank), [1, 2, 3, 4]);
});

test('backdated match insertion recalculates later matches', () => {
  const ps = { a: { name: 'A', initialElo: 1000 }, b: { name: 'B', initialElo: 1000 } };
  // Only the February match: A wins -> 1005 / 995.
  const only = replay(ps, { m1: { date: '2026-02-01', order: ['a', 'b'], createdAt: 10 } });
  assert.deepEqual(only.ratings, { a: 1005, b: 995 });

  // Add an earlier January match with the same result: ratings before Feb change.
  const withEarlier = replay(ps, {
    m0: { date: '2026-01-01', order: ['a', 'b'], createdAt: 5 },
    m1: { date: '2026-02-01', order: ['a', 'b'], createdAt: 10 },
  });
  // Jan: 1005/995. Feb: E_a = 1/(1+10^(-10/400)) = 0.51439 -> x = 10*(1-0.51439) = 4.856 -> delta 5.
  assert.deepEqual(withEarlier.ratings, { a: 1010, b: 990 });
  assert.deepEqual(withEarlier.matches.find((m) => m.id === 'm1').participants.map((r) => r.before), [1005, 995]);

  // And the reverse: deleting the January match brings ratings back.
  const afterDelete = replay(ps, { m1: { date: '2026-02-01', order: ['a', 'b'], createdAt: 10 } });
  assert.deepEqual(afterDelete.ratings, { a: 1005, b: 995 });
});

test('ratingsBefore / previewMatch place a new backdated match correctly', () => {
  const ps = { a: { name: 'A', initialElo: 1000 }, b: { name: 'B', initialElo: 1000 } };
  const matches = {
    m0: { date: '2026-01-01', order: ['a', 'b'], createdAt: 5 },
    m1: { date: '2026-02-01', order: ['a', 'b'], createdAt: 10 },
  };
  // A new match dated 2026-01-15: only m0 comes before it.
  assert.deepEqual(ratingsBefore(ps, matches, { date: '2026-01-15' }), { a: 1005, b: 995 });

  const preview = previewMatch(ps, matches, '2026-01-15', ['a', 'b']);
  assert.equal(preview.error, undefined);
  assert.deepEqual(preview.rows.map((r) => r.before), [1005, 995]);
  assert.deepEqual(preview.rows.map((r) => r.after), [1010, 990]);
  assert.equal(preview.laterCount, 1);

  // A new match on the same date as m0 sorts after it.
  assert.deepEqual(ratingsBefore(ps, matches, { date: '2026-01-01' }), { a: 1005, b: 995 });
  // A new match on the same date as m1 (the latest) sees both m0 and m1.
  assert.deepEqual(ratingsBefore(ps, matches, { date: '2026-02-01' }), { a: 1010, b: 990 });
});

test('previewMatch for an edited match excludes itself and uses its new date', () => {
  const ps = { a: { name: 'A', initialElo: 1000 }, b: { name: 'B', initialElo: 1000 } };
  const matches = {
    m0: { date: '2026-01-01', order: ['a', 'b'], createdAt: 5 },
    m1: { date: '2026-02-01', order: ['a', 'b'], createdAt: 10 },
  };

  // Moving m0 (originally January) to March: m1 now comes before it.
  const moved = previewMatch(ps, matches, '2026-03-01', ['a', 'b'], { id: 'm0', createdAt: 5 });
  assert.deepEqual(moved.rows.map((r) => r.before), [1005, 995]);
  assert.equal(moved.laterCount, 0);

  // Keeping m0 in January: same numbers as when it was first created.
  const kept = previewMatch(ps, matches, '2026-01-01', ['a', 'b'], { id: 'm0', createdAt: 5 });
  assert.deepEqual(kept.rows.map((r) => r.before), [1000, 1000]);
  assert.equal(kept.laterCount, 1);

  // Editing m1 in place: m0 comes before it.
  const edited = previewMatch(ps, matches, '2026-02-01', ['b', 'a'], { id: 'm1', createdAt: 10 });
  assert.deepEqual(edited.rows.map((r) => r.id), ['b', 'a']);
  assert.deepEqual(edited.rows.map((r) => r.before), [995, 1005]);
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
