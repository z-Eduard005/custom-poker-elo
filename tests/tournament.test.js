import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHIP_PATTERN_SLOTS,
  DEFAULT_SPEED,
  SPEED_OPTIONS,
  calculateTournament,
  canMake,
  dealChips,
  niceSbValues,
  sanitizeChipPatterns,
  validateChipRows,
} from '../js/tournament.js';

const chips = (entries) =>
  entries.map(([denomination, quantity]) => ({ denomination, quantity }));

test('speed options and default', () => {
  assert.deepEqual(
    SPEED_OPTIONS.map((option) => option.coefficient),
    [1.3, 1.4, 1.5, 1.6, 1.7],
  );
  assert.equal(DEFAULT_SPEED, 'normal');
  assert.equal(SPEED_OPTIONS.find((option) => option.id === DEFAULT_SPEED).coefficient, 1.5);
});

test('nice SB values are generated as integers from scaled decimal bases', () => {
  assert.deepEqual(niceSbValues(100), [1, 2, 3, 4, 5, 6, 10, 15, 20, 25, 30, 40, 50, 60, 75, 100]);
  const upTo1000 = niceSbValues(1000);
  assert.ok(upTo1000.includes(150));
  assert.ok(upTo1000.includes(250));
  assert.ok(upTo1000.includes(750));
  assert.ok(upTo1000.every(Number.isInteger));
  assert.ok(upTo1000.every((value, i) => i === 0 || value > upTo1000[i - 1]));
});

test('canMake solves bounded subset sum with limited chips', () => {
  const chips25And100 = [
    { value: 25, count: 4 },
    { value: 100, count: 1 },
  ];
  assert.equal(canMake(25, chips25And100), true);
  assert.equal(canMake(50, chips25And100), true);
  assert.equal(canMake(75, chips25And100), true);
  assert.equal(canMake(125, chips25And100), true);
  assert.equal(canMake(200, chips25And100), true);
  assert.equal(canMake(225, chips25And100), false);
  assert.equal(canMake(30, chips25And100), false);
  assert.equal(canMake(0, chips25And100), true);
  assert.equal(canMake(20, [{ value: 10, count: 1 }]), false);
  assert.equal(canMake(10, [{ value: 10, count: 1 }]), true);
});

test('deal splits chips evenly and sets aside remainders', () => {
  const deal = dealChips(chips([[100, 100]]), 6);
  assert.deepEqual(deal.perPlayer, [{ value: 100, count: 16 }]);
  assert.deepEqual(deal.setAside, [{ value: 100, count: 4 }]);
  assert.equal(deal.stackValue, 1600);
  assert.equal(deal.setAsideValue, 400);
});

test('S=600 with speed 1.5 produces the expected 6-level schedule', () => {
  const rows = chips([
    [1, 200],
    [5, 40],
    [10, 20],
    [25, 16],
    [50, 4],
  ]);
  const result = calculateTournament({
    chips: rows,
    playerCount: 2,
    minutesPerLevel: 20,
    speed: 1.5,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.deal.stackValue, 600);
  assert.equal(result.starting.sb, 3);
  assert.equal(result.starting.bb, 6);
  assert.equal(result.starting.stackBb, 100);
  assert.deepEqual(result.levels.map((level) => level.sb), [3, 5, 10, 15, 25, 40]);
  assert.deepEqual(result.levels.map((level) => level.bb), [6, 10, 20, 30, 50, 80]);
  assert.equal(result.totalMinutes, 120);
});

test('S=599 starts at 2/4 and S=1000 starts at 5/10', () => {
  const rows599 = chips([
    [1, 198],
    [5, 40],
    [10, 20],
    [25, 16],
    [50, 4],
  ]);
  const start599 = calculateTournament({
    chips: rows599,
    playerCount: 2,
    minutesPerLevel: 15,
    speed: 1.5,
  });
  assert.equal(start599.deal.stackValue, 599);
  assert.equal(start599.starting.sb, 2);
  assert.equal(start599.starting.bb, 4);

  const rows1000 = chips([
    [1, 200],
    [5, 40],
    [10, 20],
    [25, 16],
    [50, 20],
  ]);
  const start1000 = calculateTournament({
    chips: rows1000,
    playerCount: 2,
    minutesPerLevel: 15,
    speed: 1.5,
  });
  assert.equal(start1000.deal.stackValue, 1000);
  assert.equal(start1000.starting.sb, 5);
  assert.equal(start1000.starting.bb, 10);
  assert.ok(start1000.starting.stackBb >= 100);
});

test('only 25 and 100 chips: every generated blind is buildable from them', () => {
  const rows = chips([
    [25, 200],
    [100, 50],
  ]);
  const result = calculateTournament({
    chips: rows,
    playerCount: 2,
    minutesPerLevel: 15,
    speed: 1.5,
  });
  assert.equal(result.error, undefined);
  const allDealt = [
    { value: 25, count: 200 },
    { value: 100, count: 50 },
  ];
  assert.ok(result.levels.length > 1);
  for (const level of result.levels) {
    assert.equal(canMake(level.sb, allDealt), true, `SB ${level.sb}`);
    assert.equal(canMake(level.bb, allDealt), true, `BB ${level.bb}`);
  }
});

test('tournament validation and starting-blind errors', () => {
  assert.match(
    calculateTournament({ chips: [], playerCount: 2, minutesPerLevel: 20, speed: 1.5 }).error,
    /at least one chip/,
  );
  assert.match(
    calculateTournament({
      chips: chips([
        [5, 10],
        [5, 20],
      ]),
      playerCount: 2,
      minutesPerLevel: 20,
      speed: 1.5,
    }).error,
    /unique/,
  );
  assert.match(
    calculateTournament({ chips: chips([[100, 4]]), playerCount: 1, minutesPerLevel: 20, speed: 1.5 })
      .error,
    /at least 2/,
  );
  assert.match(
    calculateTournament({ chips: chips([[100, 4]]), playerCount: 2, minutesPerLevel: 0, speed: 1.5 })
      .error,
    /greater than 0/,
  );
  assert.match(
    calculateTournament({ chips: chips([[100, 4]]), playerCount: 2, minutesPerLevel: 20, speed: 2 })
      .error,
    /growth speed/,
  );

  // One 100 chip per player: S=100, below the 100 BB minimum for any nice blind.
  const small = calculateTournament({
    chips: chips([[100, 2]]),
    playerCount: 2,
    minutesPerLevel: 20,
    speed: 1.5,
  });
  assert.match(small.error, /No starting blind/);
  assert.equal(small.deal.stackValue, 100);
});

test('non-nice buildable blinds are used with a warning instead of an error', () => {
  const rows = chips([
    [7, 1000],
    [14, 500],
  ]);
  const result = calculateTournament({
    chips: rows,
    playerCount: 2,
    minutesPerLevel: 20,
    speed: 1.5,
  });
  assert.equal(result.error, undefined);
  assert.match(result.warning, /uneven|ladder/i);
  assert.equal(result.starting.sb, 35);
  assert.equal(result.starting.bb, 70);
  assert.equal(result.starting.stackBb, 100);
  assert.ok(result.levels.length > 1);
  for (const level of result.levels) {
    assert.equal(level.bb, level.sb * 2);
    assert.equal(Number.isInteger(level.sb), true);
  }
});

test('chip rows are validated for saving patterns', () => {
  assert.equal(CHIP_PATTERN_SLOTS, 3);
  assert.equal(validateChipRows(chips([[25, 100]])), null);
  assert.match(validateChipRows([]), /at least one chip/);
  assert.match(validateChipRows(chips([[0, 10]])), /denominations.*positive whole/);
  assert.match(validateChipRows(chips([[25, 0]])), /quantities.*positive whole/);
  assert.match(validateChipRows(chips([[25, 1.5]])), /quantities.*positive whole/);
  assert.match(
    validateChipRows(chips([
      [25, 10],
      [25, 20],
    ])),
    /unique/,
  );
});

test('saved chip patterns are sanitized into three valid slots', () => {
  const empty = sanitizeChipPatterns(null);
  assert.deepEqual(empty, [null, null, null]);

  const patterns = sanitizeChipPatterns([
    chips([[100, 50], [25, 100]]),
    chips([[10, 0]]),
    'bad',
    chips([[5, 20]]),
  ]);
  assert.deepEqual(patterns, [
    [
      { denomination: 100, quantity: 50 },
      { denomination: 25, quantity: 100 },
    ],
    null,
    null,
  ]);
  // Extra entries beyond the three slots are ignored.
  const four = sanitizeChipPatterns([
    chips([[1, 1]]),
    chips([[2, 2]]),
    chips([[3, 3]]),
    chips([[4, 4]]),
  ]);
  assert.equal(four.length, 3);
  assert.deepEqual(four[2], [{ denomination: 3, quantity: 3 }]);
});

test('minimum starting stack is configurable and defaults to 100 BB', () => {
  const rows = chips([
    [1, 200],
    [5, 40],
    [10, 20],
    [25, 16],
    [50, 4],
  ]);
  const custom = calculateTournament({
    chips: rows,
    playerCount: 2,
    minutesPerLevel: 20,
    speed: 1.5,
    minStackBb: 250,
  });
  assert.equal(custom.error, undefined);
  assert.equal(custom.minStackBb, 250);
  assert.equal(custom.starting.sb, 1);
  assert.equal(custom.starting.bb, 2);
  assert.equal(custom.starting.stackBb, 300);

  const invalid = calculateTournament({
    chips: rows,
    playerCount: 2,
    minutesPerLevel: 20,
    speed: 1.5,
    minStackBb: 0,
  });
  assert.match(invalid.error, /Minimum starting stack/);
});
