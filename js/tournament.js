// Pure tournament blind-schedule calculator. No DOM or Firebase dependencies.

export const SPEED_OPTIONS = [
  { id: 'very-slow', label: 'Very slow', coefficient: 1.3 },
  { id: 'slow', label: 'Slow', coefficient: 1.4 },
  { id: 'normal', label: 'Normal', coefficient: 1.5 },
  { id: 'fast', label: 'Fast', coefficient: 1.6 },
  { id: 'very-fast', label: 'Very fast', coefficient: 1.7 },
];

export const DEFAULT_SPEED = 'normal';
export const DEFAULT_MIN_STACK_BB = 100;
export const CHIP_PATTERN_SLOTS = 3;

const NICE_SB_BASES = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 7.5];

export function validateChipRows(chips) {
  if (!Array.isArray(chips) || chips.length === 0) {
    return 'Add at least one chip denomination.';
  }
  const seen = new Set();
  for (const row of chips) {
    if (!Number.isInteger(row?.denomination) || row.denomination <= 0) {
      return 'Chip denominations must be positive whole numbers.';
    }
    if (!Number.isInteger(row?.quantity) || row.quantity <= 0) {
      return 'Chip quantities must be positive whole numbers.';
    }
    if (seen.has(row.denomination)) {
      return 'Chip denominations must be unique.';
    }
    seen.add(row.denomination);
  }
  return null;
}

export function sanitizeChipPatterns(raw) {
  const slots = Array.from({ length: CHIP_PATTERN_SLOTS }, () => null);
  if (!Array.isArray(raw)) return slots;
  for (let index = 0; index < CHIP_PATTERN_SLOTS; index++) {
    const rows = raw[index];
    if (!Array.isArray(rows) || validateChipRows(rows)) continue;
    slots[index] = rows.map((row) => ({
      denomination: row.denomination,
      quantity: row.quantity,
    }));
  }
  return slots;
}

// Generates integer nice small-blind values: each base multiplied by powers of
// 10, keeping only whole-number results (1, 2, 3, 4, 5, 6, 10, 15, 20, ...).
export function niceSbValues(max) {
  if (!Number.isFinite(max) || max < 1) return [];
  const limit = Math.floor(max);
  const values = new Set();
  for (let scale = 1; scale <= limit; scale *= 10) {
    for (const base of NICE_SB_BASES) {
      const value = base * scale;
      if (Number.isInteger(value) && value <= limit) values.add(value);
    }
    if (scale > Number.MAX_SAFE_INTEGER / 10) break;
  }
  return [...values].sort((a, b) => a - b);
}

// Bounded subset sum: can `amount` be built from the limited chips available?
// `chips` is an array of { value, count } entries.
export function canMake(amount, chips) {
  if (!Number.isInteger(amount) || amount < 0) return false;
  if (amount === 0) return true;
  const usable = (Array.isArray(chips) ? chips : []).filter(
    ({ value, count }) => Number.isInteger(value) && value > 0 && Number.isInteger(count) && count > 0,
  );
  const totalValue = usable.reduce((sum, chip) => sum + chip.value * chip.count, 0);
  if (totalValue < amount) return false;

  const reachable = new Uint8Array(amount + 1);
  reachable[0] = 1;
  for (const chip of usable) {
    let remaining = chip.count;
    let group = 1;
    while (remaining > 0) {
      const take = Math.min(group, remaining);
      const add = chip.value * take;
      if (add <= amount) {
        for (let sum = amount; sum >= add; sum--) {
          if (reachable[sum - add]) reachable[sum] = 1;
        }
      }
      remaining -= take;
      group *= 2;
    }
  }
  return reachable[amount] === 1;
}

function pairBuildable(sb, chips) {
  return canMake(sb, chips) && canMake(sb * 2, chips);
}

// Splits each denomination evenly between players; the remainder is set aside.
export function dealChips(chipRows, playerCount) {
  const perPlayer = [];
  const setAside = [];
  let stackValue = 0;
  let setAsideValue = 0;
  for (const row of chipRows) {
    const count = Math.floor(row.quantity / playerCount);
    const remainder = row.quantity % playerCount;
    perPlayer.push({ value: row.denomination, count });
    setAside.push({ value: row.denomination, count: remainder });
    stackValue += row.denomination * count;
    setAsideValue += row.denomination * remainder;
  }
  return { perPlayer, setAside, stackValue, setAsideValue };
}

function validateInputs({ chips, playerCount, minutesPerLevel, speed, minStackBb }) {
  const chipError = validateChipRows(chips);
  if (chipError) return chipError;
  if (!Number.isInteger(playerCount) || playerCount < 2) {
    return 'Number of players must be a whole number of at least 2.';
  }
  if (!Number.isInteger(minutesPerLevel) || minutesPerLevel <= 0) {
    return 'Minutes per blind level must be a whole number greater than 0.';
  }
  if (!Number.isInteger(minStackBb) || minStackBb <= 0) {
    return 'Minimum starting stack must be a whole number greater than 0.';
  }
  if (!SPEED_OPTIONS.some((option) => option.coefficient === speed)) {
    return 'Choose a valid blind growth speed.';
  }
  return null;
}

// Returns { error } / { deal, error } on invalid input or no starting blind,
// otherwise { deal, starting, levels, totalMinutes, warning, ... }.
export function calculateTournament({
  chips,
  playerCount,
  minutesPerLevel,
  speed,
  minStackBb = DEFAULT_MIN_STACK_BB,
}) {
  const inputError = validateInputs({ chips, playerCount, minutesPerLevel, speed, minStackBb });
  if (inputError) return { error: inputError };

  const deal = dealChips(chips, playerCount);
  const stackValue = deal.stackValue;
  const perPlayerChips = deal.perPlayer.filter((chip) => chip.count > 0);

  // Starting blinds: largest nice SB with BB * minStackBb <= S, buildable from
  // one player's stack. If no nice blind works, fall back to any buildable pair.
  let usedFallback = false;
  const maxStartingSb = Math.floor(stackValue / (2 * minStackBb));
  let starting = null;
  for (const sb of niceSbValues(maxStartingSb).reverse()) {
    if (pairBuildable(sb, perPlayerChips)) {
      starting = { sb, bb: sb * 2, stackBb: stackValue / (sb * 2) };
      break;
    }
  }
  if (!starting) {
    for (let sb = maxStartingSb; sb >= 1; sb--) {
      if (pairBuildable(sb, perPlayerChips)) {
        starting = { sb, bb: sb * 2, stackBb: stackValue / (sb * 2) };
        usedFallback = true;
        break;
      }
    }
  }
  if (!starting) {
    return {
      deal,
      error: `No starting blind found — the starting stack must be at least ${minStackBb} BB and both blinds must be buildable from one player’s chips.`,
    };
  }

  // Later levels check both blinds against all dealt chips across the table.
  const allDealtChips = deal.perPlayer.map((chip) => ({
    value: chip.value,
    count: chip.count * playerCount,
  }));
  const allDealtValue = allDealtChips.reduce((sum, chip) => sum + chip.value * chip.count, 0);
  const niceValues = niceSbValues(Math.floor(allDealtValue / 2));
  const maxNextSb = Math.floor(allDealtValue / 2);
  const finalThreshold = (stackValue * playerCount) / 20;
  const levels = [
    {
      level: 1,
      sb: starting.sb,
      bb: starting.bb,
      startMinutes: 0,
      endMinutes: minutesPerLevel,
    },
  ];

  let previousSb = starting.sb;
  while (levels[levels.length - 1].bb < finalThreshold) {
    const target = previousSb * speed;
    let nextSb = niceValues.find(
      (value) =>
        value + 1e-9 >= target &&
        pairBuildable(value, allDealtChips),
    );
    if (nextSb == null) {
      const first = Math.ceil(target - 1e-9);
      for (let value = first; value <= maxNextSb; value++) {
        if (pairBuildable(value, allDealtChips)) {
          nextSb = value;
          usedFallback = true;
          break;
        }
      }
    }
    if (nextSb == null) break;
    const endMinutes = (levels.length + 1) * minutesPerLevel;
    levels.push({
      level: levels.length + 1,
      sb: nextSb,
      bb: nextSb * 2,
      startMinutes: endMinutes - minutesPerLevel,
      endMinutes,
    });
    previousSb = nextSb;
  }

  return {
    deal,
    starting,
    levels,
    totalMinutes: levels.length * minutesPerLevel,
    playerCount,
    minutesPerLevel,
    speed,
    minStackBb,
    warning: usedFallback
      ? 'The chip set cannot make the nice blind ladder — alternative buildable blinds are used, so the ladder may be uneven.'
      : null,
  };
}
