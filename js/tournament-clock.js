// Pure tournament runner/clock state. No DOM, audio or storage dependencies.
//
// The clock is timestamp-based: a running level stores an absolute `endsAt`
// timestamp, so reloading the page or closing the app does not pause time.
// When a level expires, the runner advances immediately to the next level (the
// UI plays the 3-beep alert). After the final level expires, the run becomes
// `finished`: stopped and paused at 00:00 on the last level.

export const TOURNAMENT_RUN_VERSION = 1;
export const LEVEL_ALERT_BEEPS = 5;

const STATUSES = ['running', 'paused', 'finished'];

export function levelDurationMs(snapshot) {
  return snapshot.minutesPerLevel * 60 * 1000;
}

export function isRunnableTournamentSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return false;
  if (!Array.isArray(snapshot.levels) || snapshot.levels.length === 0) return false;
  if (!Number.isInteger(snapshot.minutesPerLevel) || snapshot.minutesPerLevel <= 0) return false;
  if (
    !snapshot.levels.every(
      (level) =>
        level &&
        Number.isInteger(level.level) &&
        Number.isInteger(level.sb) &&
        Number.isInteger(level.bb),
    )
  ) {
    return false;
  }
  if (
    !snapshot.starting ||
    !Number.isFinite(snapshot.starting.sb) ||
    !Number.isFinite(snapshot.starting.bb) ||
    !Number.isFinite(snapshot.deal?.stackValue)
  ) {
    return false;
  }
  if (
    !snapshot.deal ||
    !Array.isArray(snapshot.deal.perPlayer) ||
    !Array.isArray(snapshot.deal.setAside)
  ) {
    return false;
  }
  return true;
}

export function sanitizeTournamentRun(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.version !== TOURNAMENT_RUN_VERSION) return null;
  if (!isRunnableTournamentSnapshot(raw.snapshot)) return null;
  if (!STATUSES.includes(raw.status)) return null;
  if (
    !Number.isInteger(raw.levelIndex) ||
    raw.levelIndex < 0 ||
    raw.levelIndex >= raw.snapshot.levels.length
  ) {
    return null;
  }
  const duration = levelDurationMs(raw.snapshot);
  let endsAt = null;
  let remainingMs;
  if (raw.status === 'running') {
    if (!Number.isFinite(raw.endsAt)) return null;
    endsAt = raw.endsAt;
    remainingMs = Number.isFinite(raw.remainingMs)
      ? Math.max(0, Math.min(duration, raw.remainingMs))
      : Math.max(0, endsAt - Date.now());
  } else {
    if (!Number.isFinite(raw.remainingMs)) return null;
    remainingMs = Math.max(0, Math.min(duration, raw.remainingMs));
    if (raw.status === 'finished') remainingMs = 0;
  }
  const playerCount = Number.isInteger(raw.snapshot.playerCount)
    ? raw.snapshot.playerCount
    : raw.snapshot.levels.length;
  const playerIds = Array.isArray(raw.playerIds)
    ? Array.from({ length: playerCount }, (_, index) =>
        typeof raw.playerIds[index] === 'string' ? raw.playerIds[index] : '',
      )
    : [];
  return {
    version: TOURNAMENT_RUN_VERSION,
    snapshot: raw.snapshot,
    playerIds,
    levelIndex: raw.levelIndex,
    status: raw.status,
    endsAt,
    remainingMs,
    startedAt: Number.isFinite(raw.startedAt) ? raw.startedAt : null,
  };
}

export function createTournamentRun(snapshot, now, options = {}) {
  if (!isRunnableTournamentSnapshot(snapshot)) {
    throw new Error('Cannot start a tournament runner without a valid tournament snapshot.');
  }
  if (!Number.isFinite(now)) throw new Error('A valid start time is required.');
  const duration = levelDurationMs(snapshot);
  const playerCount = Number.isInteger(snapshot.playerCount)
    ? snapshot.playerCount
    : snapshot.levels.length;
  const playerIds = Array.isArray(options.playerIds)
    ? Array.from({ length: playerCount }, (_, index) =>
        typeof options.playerIds[index] === 'string' ? options.playerIds[index] : '',
      )
    : [];
  return {
    version: TOURNAMENT_RUN_VERSION,
    snapshot,
    playerIds,
    levelIndex: 0,
    status: 'running',
    endsAt: now + duration,
    remainingMs: duration,
    startedAt: now,
  };
}

// Remaining time for the current level at a given timestamp.
export function getRunRemainingMs(run, now = Date.now()) {
  if (!run) return 0;
  if (run.status === 'running') return Math.max(0, run.endsAt - now);
  return Math.max(0, run.remainingMs || 0);
}

// Advances a running clock through any elapsed levels. Returns the same run
// reference when nothing changed, plus a list of transition events:
// { type: 'level-advanced', fromIndex, toIndex, at }
// { type: 'finished', levelIndex, at }
export function syncTournamentRun(run, now = Date.now()) {
  if (!run || run.status !== 'running' || !Number.isFinite(now)) {
    return { run, events: [] };
  }
  if (now < run.endsAt) return { run, events: [] };

  const levels = run.snapshot.levels;
  const duration = levelDurationMs(run.snapshot);
  const events = [];
  let levelIndex = run.levelIndex;
  let endsAt = run.endsAt;
  let status = 'running';

  while (status === 'running' && now >= endsAt) {
    const boundaryAt = endsAt;
    if (levelIndex >= levels.length - 1) {
      events.push({ type: 'finished', levelIndex, at: boundaryAt });
      status = 'finished';
      endsAt = null;
      break;
    }
    const fromIndex = levelIndex;
    levelIndex += 1;
    endsAt = boundaryAt + duration;
    events.push({ type: 'level-advanced', fromIndex, toIndex: levelIndex, at: boundaryAt });
  }

  const remainingMs =
    status === 'running' ? Math.max(0, endsAt - now) : 0;

  return {
    run: {
      ...run,
      levelIndex,
      status,
      endsAt,
      remainingMs,
    },
    events,
  };
}

// Pauses the current level, first syncing any boundary that was crossed.
export function pauseTournamentRun(run, now = Date.now()) {
  const synced = syncTournamentRun(run, now);
  let current = synced.run;
  if (current.status === 'running') {
    current = {
      ...current,
      status: 'paused',
      endsAt: null,
      remainingMs: Math.max(0, current.endsAt - now),
    };
  }
  return { run: current, events: synced.events };
}

// Resumes a paused level from its stored remaining time. Finished runs stay
// paused; the schedule has ended and the user may still keep playing live.
export function resumeTournamentRun(run, now = Date.now()) {
  if (!run || run.status !== 'paused') return run;
  const remaining = Math.max(0, run.remainingMs || 0);
  if (remaining <= 0 || !Number.isFinite(now)) return run;
  return {
    ...run,
    status: 'running',
    endsAt: now + remaining,
    remainingMs: remaining,
  };
}
