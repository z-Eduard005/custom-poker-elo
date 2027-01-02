import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LEVEL_ALERT_BEEPS,
  TOURNAMENT_RUN_VERSION,
  createTournamentRun,
  getRunRemainingMs,
  levelDurationMs,
  pauseTournamentRun,
  resumeTournamentRun,
  sanitizeTournamentRun,
  syncTournamentRun,
} from '../js/tournament-clock.js';

function snapshot(overrides = {}) {
  return {
    chips: [{ denomination: 25, quantity: 100 }],
    playerCount: 2,
    minutesPerLevel: 20,
    minStackBb: 100,
    speed: 'normal',
    speedCoefficient: 1.5,
    starting: { sb: 3, bb: 6, stackBb: 100 },
    levels: [
      { level: 1, sb: 3, bb: 6, startMinutes: 0, endMinutes: 20 },
      { level: 2, sb: 5, bb: 10, startMinutes: 20, endMinutes: 40 },
      { level: 3, sb: 10, bb: 20, startMinutes: 40, endMinutes: 60 },
    ],
    totalMinutes: 60,
    warning: null,
    deal: {
      stackValue: 1200,
      setAsideValue: 0,
      setAside: [{ value: 25, count: 0 }],
      perPlayer: [{ value: 25, count: 48 }],
    },
    ...overrides,
  };
}

const MINUTE = 60 * 1000;
const LEVEL_MS = 20 * MINUTE;

test('runner starts on level 1 with a full countdown and timestamp end', () => {
  const now = 1_000_000;
  const run = createTournamentRun(snapshot(), now, { playerIds: ['p1', 'p2'] });
  assert.equal(run.version, TOURNAMENT_RUN_VERSION);
  assert.equal(LEVEL_ALERT_BEEPS, 5);
  assert.equal(run.levelIndex, 0);
  assert.equal(run.status, 'running');
  assert.equal(run.endsAt, now + LEVEL_MS);
  assert.equal(getRunRemainingMs(run, now), LEVEL_MS);
  assert.equal(getRunRemainingMs(run, now + 5000), LEVEL_MS - 5000);
  assert.deepEqual(run.playerIds, ['p1', 'p2']);
  assert.equal(levelDurationMs(run.snapshot), LEVEL_MS);
});

test('level advance happens automatically at expiry with one transition event', () => {
  const now = 0;
  const run = createTournamentRun(snapshot(), now);
  const before = syncTournamentRun(run, LEVEL_MS - 1);
  assert.equal(before.run, run);
  assert.deepEqual(before.events, []);

  const atBoundary = syncTournamentRun(run, LEVEL_MS);
  assert.equal(atBoundary.run.levelIndex, 1);
  assert.equal(atBoundary.run.status, 'running');
  assert.equal(atBoundary.run.endsAt, LEVEL_MS * 2);
  assert.equal(getRunRemainingMs(atBoundary.run, LEVEL_MS), LEVEL_MS);
  assert.deepEqual(atBoundary.events, [
    { type: 'level-advanced', fromIndex: 0, toIndex: 1, at: LEVEL_MS },
  ]);
});

test('clock catches up through multiple levels after the app was closed', () => {
  const run = createTournamentRun(snapshot(), 0);
  const caughtUp = syncTournamentRun(run, LEVEL_MS * 2 + 5 * MINUTE);
  assert.equal(caughtUp.run.levelIndex, 2);
  assert.equal(caughtUp.run.status, 'running');
  assert.equal(caughtUp.run.endsAt, LEVEL_MS * 3);
  assert.equal(getRunRemainingMs(caughtUp.run, LEVEL_MS * 2 + 5 * MINUTE), 15 * MINUTE);
  assert.deepEqual(
    caughtUp.events.map((event) => [event.type, event.fromIndex, event.toIndex]),
    [
      ['level-advanced', 0, 1],
      ['level-advanced', 1, 2],
    ],
  );
});

test('final level stops and stays paused at zero', () => {
  const run = createTournamentRun(snapshot(), 0);
  const finished = syncTournamentRun(run, LEVEL_MS * 4);
  assert.equal(finished.run.levelIndex, 2);
  assert.equal(finished.run.status, 'finished');
  assert.equal(finished.run.endsAt, null);
  assert.equal(finished.run.remainingMs, 0);
  assert.equal(getRunRemainingMs(finished.run, LEVEL_MS * 9), 0);
  assert.equal(finished.events.at(-1).type, 'finished');
  assert.equal(finished.events.at(-1).levelIndex, 2);
  assert.equal(finished.events.length, 3);

  // Finished stays finished even if resume is requested, and ticks do nothing.
  assert.equal(resumeTournamentRun(finished.run, LEVEL_MS * 9), finished.run);
  const later = syncTournamentRun(finished.run, LEVEL_MS * 9);
  assert.equal(later.run, finished.run);
  assert.deepEqual(later.events, []);
});

test('pause stores remaining time and resume continues from it', () => {
  const run = createTournamentRun(snapshot(), 0);
  const paused = pauseTournamentRun(run, 7 * MINUTE + 30 * 1000);
  assert.equal(paused.run.status, 'paused');
  assert.equal(paused.run.endsAt, null);
  assert.equal(getRunRemainingMs(paused.run, 500 * MINUTE), 12 * MINUTE + 30 * 1000);

  // Time passing while paused must not change anything.
  const stillPaused = syncTournamentRun(paused.run, 500 * MINUTE);
  assert.equal(stillPaused.run, paused.run);
  assert.deepEqual(stillPaused.events, []);

  const resumedAt = 600 * MINUTE;
  const resumed = resumeTournamentRun(paused.run, resumedAt);
  assert.equal(resumed.status, 'running');
  assert.equal(resumed.endsAt, resumedAt + 12 * MINUTE + 30 * 1000);
  assert.equal(getRunRemainingMs(resumed, resumedAt), 12 * MINUTE + 30 * 1000);
});

test('pausing exactly at a boundary advances to the next level first', () => {
  const run = createTournamentRun(snapshot(), 0);
  const paused = pauseTournamentRun(run, LEVEL_MS);
  assert.equal(paused.run.levelIndex, 1);
  assert.equal(paused.run.status, 'paused');
  assert.equal(getRunRemainingMs(paused.run, LEVEL_MS), LEVEL_MS);
  assert.equal(paused.events.length, 1);
  assert.equal(paused.events[0].type, 'level-advanced');
});

test('run sanitizer accepts valid saved state and rejects malformed state', () => {
  const now = 5_000_000;
  const run = createTournamentRun(snapshot(), now, { playerIds: ['p1', 123, 'p2'] });
  const sanitized = sanitizeTournamentRun(JSON.parse(JSON.stringify(run)));
  assert.deepEqual(sanitized, { ...run, playerIds: ['p1', ''] });

  const paused = pauseTournamentRun(run, now + 5000).run;
  assert.equal(sanitizeTournamentRun(paused).remainingMs, LEVEL_MS - 5000);

  assert.equal(sanitizeTournamentRun(null), null);
  assert.equal(sanitizeTournamentRun({ ...run, version: 99 }), null);
  assert.equal(sanitizeTournamentRun({ ...run, status: 'weird' }), null);
  assert.equal(sanitizeTournamentRun({ ...run, levelIndex: 9 }), null);
  assert.equal(sanitizeTournamentRun({ ...run, endsAt: null }), null);
  assert.equal(sanitizeTournamentRun({ ...run, snapshot: snapshot({ levels: [] }) }), null);
  assert.equal(
    sanitizeTournamentRun({ ...run, snapshot: snapshot({ minutesPerLevel: 0 }) }),
    null,
  );
  assert.equal(
    sanitizeTournamentRun({
      ...run,
      snapshot: snapshot({ deal: { perPlayer: 'bad', setAside: [] } }),
    }),
    null,
  );
});

test('starting requires a runnable tournament snapshot', () => {
  assert.throws(() => createTournamentRun({ levels: [] }, 0), /valid tournament snapshot/);
  assert.throws(
    () => createTournamentRun(snapshot({ minutesPerLevel: -1 }), 0),
    /valid tournament snapshot/,
  );
  assert.throws(() => createTournamentRun(snapshot(), NaN), /start time/);
});
