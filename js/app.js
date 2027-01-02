import {
  CALIBRATION_MULTIPLIER,
  MAX_PLAYERS,
  MIN_PLAYERS,
  PROVISIONAL_GAMES,
  STARTING_ELO,
  isValidDate,
  previewMatch,
  replay,
  validatePlaces,
} from './elo.js';
import {
  CHIP_PATTERN_SLOTS,
  DEFAULT_MIN_STACK_BB,
  DEFAULT_SPEED,
  SPEED_OPTIONS,
  calculateTournament,
  sanitizeChipPatterns,
  validateChipRows,
} from './tournament.js';
import {
  LEVEL_ALERT_BEEPS,
  createTournamentRun,
  getRunRemainingMs,
  levelDurationMs,
  pauseTournamentRun,
  resumeTournamentRun,
  sanitizeTournamentRun,
  syncTournamentRun,
} from './tournament-clock.js';

const appEl = document.getElementById('app');
const toastEl = document.getElementById('toast');

const EMPTY_DATA = () => ({ players: {}, matches: {} });
const CHIP_PATTERN_STORAGE_KEY = 'poker-elo.chip-patterns.v1';
const TOURNAMENT_RUN_STORAGE_KEY = 'poker-elo.tournament-run.v1';
const MATCH_HISTORY_PAGE_SIZE = 5;

function loadChipPatterns() {
  try {
    const raw = localStorage.getItem(CHIP_PATTERN_STORAGE_KEY);
    return sanitizeChipPatterns(raw ? JSON.parse(raw) : []);
  } catch {
    return sanitizeChipPatterns([]);
  }
}

function persistTournamentRun(run) {
  try {
    if (run) localStorage.setItem(TOURNAMENT_RUN_STORAGE_KEY, JSON.stringify(run));
    else localStorage.removeItem(TOURNAMENT_RUN_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

function loadTournamentRun() {
  try {
    const raw = localStorage.getItem(TOURNAMENT_RUN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = sanitizeTournamentRun(JSON.parse(raw));
    if (!parsed) {
      localStorage.removeItem(TOURNAMENT_RUN_STORAGE_KEY);
      return null;
    }
    const synced = syncTournamentRun(parsed, Date.now());
    if (synced.events.length) persistTournamentRun(synced.run);
    return synced.run;
  } catch {
    try {
      localStorage.removeItem(TOURNAMENT_RUN_STORAGE_KEY);
    } catch {
      // Ignore unavailable storage.
    }
    return null;
  }
}

const initialTournamentRun = loadTournamentRun();

const state = {
  backend: null,
  demo: false,
  authReady: false,
  fatalError: null,
  user: null,
  tab: tabFromHash(),
  loading: true,
  dbError: null,
  data: EMPTY_DATA(),
  computed: replay({}, {}),
  selectedPlayerId: null,
  editingPlayerId: null,
  editMatchId: null,
  matchForm: null, // { date: 'YYYY-MM-DD', order: [playerId, ...], ties: [boolean, ...] }
  tournamentForm: initialTournamentRun ? tournamentFormFromRun(initialTournamentRun) : null, // { chips, playerCount, minutesPerLevel, minStackBb, speed, matchDate, players }
  tournamentFullscreen: false,
  tournamentResult: null,
  chipPatterns: loadChipPatterns(), // up to CHIP_PATTERN_SLOTS chip row arrays, persisted in localStorage
  chipPatternMode: null, // null | 'save' | 'load' for the Tournament tab
  editChipPatternMode: null, // null | 'save' | 'load' for Edit match
  matchHistoryLimit: MATCH_HISTORY_PAGE_SIZE,
  tournamentRun: initialTournamentRun,
  tournamentRunnerOpen: false,
  tournamentRunnerView: 'clock',
  tournamentRunnerAutoOpen: Boolean(initialTournamentRun),
  pendingTournamentMatchScroll: false,
  dataUnsub: null,
};

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ESC_MAP[ch]);
const field = (form, name) => form.elements.namedItem(name);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function pad2(n) {
  return String(n).padStart(2, '0');
}

function todayLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function formatDate(iso) {
  if (!isValidDate(iso)) return iso || '—';
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

function ordinal(n) {
  const rem100 = n % 100;
  if (rem100 >= 11 && rem100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

function placeText(place, tied) {
  return tied ? `${ordinal(place)} (tied)` : ordinal(place);
}

function placeShort(place, tied) {
  return tied ? `T${place}` : String(place);
}

function signed(n) {
  if (n > 0) return `+${n}`;
  if (n < 0) return `−${Math.abs(n)}`;
  return '0';
}

function deltaClass(n) {
  if (n > 0) return 'delta-pos';
  if (n < 0) return 'delta-neg';
  return 'delta-zero';
}

function formatDecimal(value) {
  const rounded = Math.round(value * 100) / 100;
  return String(rounded);
}

function formatClock(totalMinutes) {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}:${pad2(minutes)}`;
}

function formatDuration(totalMinutes) {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes} min`;
  return minutes === 0 ? `${hours} h` : `${hours} h ${minutes} min`;
}

function parsePositiveInteger(raw) {
  const text = String(raw ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function tabFromHash() {
  const tab = location.hash.replace(/^#\/?/, '');
  return ['stats', 'players', 'add', 'tournament', 'about'].includes(tab) ? tab : 'stats';
}

function playerName(id) {
  return state.data.players[id]?.name ?? 'Unknown player';
}

function activePlayerCount() {
  return Object.values(state.data.players).filter((p) => p.active !== false).length;
}

const AUTH_MESSAGES = {
  'auth/invalid-credential': 'Wrong email or password.',
  'auth/invalid-email': 'That email address looks invalid.',
  'auth/user-not-found': 'Wrong email or password.',
  'auth/wrong-password': 'Wrong email or password.',
  'auth/user-disabled': 'This account has been disabled.',
  'auth/too-many-requests': 'Too many attempts. Try again in a few minutes.',
  'auth/network-request-failed': 'Network error. Check your connection and try again.',
  'auth/unauthorized-domain':
    'This domain is not authorized in Firebase Authentication. Add it under Authentication → Settings → Authorized domains.',
  'auth/operation-not-allowed': 'Email/password sign-in is not enabled in the Firebase project.',
};

function friendlyError(error) {
  const code = error?.code || '';
  if (AUTH_MESSAGES[code]) return AUTH_MESSAGES[code];
  if (/permission[_\s]?denied/i.test(`${code} ${error?.message || ''}`)) {
    return 'Permission denied by the database rules.';
  }
  const message = error?.message || 'Something went wrong.';
  return code ? `${message} (${code})` : message;
}

let toastTimer = null;

function showToast(message, type = 'info') {
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.className = `toast toast-${type} show`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(
    () => {
      toastEl.className = 'toast';
    },
    type === 'error' ? 4200 : 2600,
  );
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    showToast('Copied to clipboard', 'success');
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    showToast(ok ? 'Copied to clipboard' : 'Could not copy — select and copy manually', ok ? 'success' : 'error');
  }
}

/* ------------------------------------------------------------------ */
/* Auth + data subscription                                            */
/* ------------------------------------------------------------------ */

function handleAuthChange(user) {
  state.authReady = true;
  state.user = user;
  if (state.dataUnsub) {
    state.dataUnsub();
    state.dataUnsub = null;
  }
  if (!user) {
    state.data = EMPTY_DATA();
    state.computed = replay({}, {});
    state.loading = false;
    state.dbError = null;
    state.selectedPlayerId = null;
    state.editingPlayerId = null;
    state.matchHistoryLimit = MATCH_HISTORY_PAGE_SIZE;
    if (state.tournamentRunnerOpen) closeTournamentRunner();
    state.tournamentRunnerAutoOpen = false;
    resetMatchForm();
    state.tab = tabFromHash();
    render();
    return;
  }
  subscribeData();
}

function subscribeData() {
  if (state.dataUnsub) {
    state.dataUnsub();
    state.dataUnsub = null;
  }
  state.loading = true;
  state.dbError = null;
  render();
  state.dataUnsub = state.backend.subscribeData(
    (data) => {
      state.data = { players: data.players || {}, matches: data.matches || {} };
      state.computed = replay(state.data.players, state.data.matches);
      state.loading = false;
      state.dbError = null;
      if (state.selectedPlayerId && !state.data.players[state.selectedPlayerId]) {
        state.selectedPlayerId = null;
      }
      if (state.editingPlayerId && !state.data.players[state.editingPlayerId]) {
        state.editingPlayerId = null;
      }
      if (state.editMatchId && !state.data.matches[state.editMatchId]) {
        resetMatchForm();
      }
      render();
      if (state.tournamentRunnerOpen) updateTournamentRunner();
    },
    (error) => {
      state.loading = false;
      state.dbError = error || { code: 'unknown', message: 'Could not load data.' };
      render();
    },
  );
}

async function doLogout() {
  try {
    await state.backend.signOut();
  } catch (error) {
    showToast(friendlyError(error), 'error');
  }
}

/* ------------------------------------------------------------------ */
/* Match form state                                                    */
/* ------------------------------------------------------------------ */

function resetMatchForm() {
  state.matchForm = null;
  state.editMatchId = null;
  state.editChipPatternMode = null;
}

function ensureMatchForm() {
  if (state.matchForm) return;
  state.matchForm = { date: todayLocal(), order: ['', ''], ties: [false, false], tournamentForm: null };
}

// Convert per-row tie flags (row i tied with the previous row) into competition
// places: [false, true, false, false, false] for 5 players -> [1, 2, 2, 4, 5].
function placesFromTies(ties, count) {
  const places = [];
  for (let i = 0; i < count; i++) {
    places.push(i > 0 && ties?.[i] ? places[i - 1] : i + 1);
  }
  return places;
}

function tiesFromPlaces(places, count) {
  const ties = new Array(count).fill(false);
  if (Array.isArray(places)) {
    for (let i = 1; i < count; i++) ties[i] = places[i] === places[i - 1];
  }
  return ties;
}

function isTiedPlaceByArray(places, index) {
  return (index > 0 && places[index] === places[index - 1]) ||
    (index < places.length - 1 && places[index] === places[index + 1]);
}

function syncMatchFormFromDom() {
  if (!state.matchForm) return;
  const formEl = document.getElementById('match-form');
  if (!formEl) return;
  const dateEl = formEl.querySelector('#match-date');
  if (dateEl) state.matchForm.date = dateEl.value;
  formEl.querySelectorAll('.place-select').forEach((select, index) => {
    state.matchForm.order[index] = select.value;
  });
  if (!Array.isArray(state.matchForm.ties)) state.matchForm.ties = [];
  formEl.querySelectorAll('.tie-checkbox').forEach((checkbox) => {
    state.matchForm.ties[Number(checkbox.dataset.index)] = checkbox.checked;
  });
  // 1st place is always unique; ties are only allowed from 2nd place downward.
  state.matchForm.ties[0] = false;
  if (state.matchForm.ties.length > 1) state.matchForm.ties[1] = false;
}

function ensureTournamentForm() {
  if (!state.tournamentForm) {
    state.tournamentForm = {
      chips: [{ denomination: '', quantity: '' }],
      playerCount: '',
      minutesPerLevel: '',
      minStackBb: String(DEFAULT_MIN_STACK_BB),
      speed: DEFAULT_SPEED,
      matchDate: todayLocal(),
      players: [],
      ties: [],
    };
  }
  if (!Array.isArray(state.tournamentForm.ties)) state.tournamentForm.ties = [];
  return state.tournamentForm;
}

function syncTournamentFormFromDom() {
  if (!state.tournamentForm) return;
  const formEl = document.getElementById('tournament-form');
  if (!formEl) return;
  state.tournamentForm.chips = [...formEl.querySelectorAll('.chip-row')].map((rowEl) => ({
    denomination: rowEl.querySelector('.chip-denomination')?.value ?? '',
    quantity: rowEl.querySelector('.chip-quantity')?.value ?? '',
  }));
  const playersEl = formEl.querySelector('#tournament-players');
  const minutesEl = formEl.querySelector('#tournament-minutes');
  const minStackEl = formEl.querySelector('#tournament-min-stack');
  const speedEl = formEl.querySelector('#tournament-speed');
  if (playersEl) state.tournamentForm.playerCount = playersEl.value;
  if (minutesEl) state.tournamentForm.minutesPerLevel = minutesEl.value;
  if (minStackEl) state.tournamentForm.minStackBb = minStackEl.value;
  if (speedEl) state.tournamentForm.speed = speedEl.value;
}

function syncTournamentMatchFromDom() {
  if (!state.tournamentForm) return;
  const matchEl = document.getElementById('tournament-match');
  if (!matchEl) return;
  const dateEl = matchEl.querySelector('#tournament-match-date');
  if (dateEl) state.tournamentForm.matchDate = dateEl.value;
  if (!Array.isArray(state.tournamentForm.players)) state.tournamentForm.players = [];
  matchEl.querySelectorAll('.tournament-player-select').forEach((select) => {
    const index = Number(select.dataset.index);
    state.tournamentForm.players[index] = select.value;
  });
  if (!Array.isArray(state.tournamentForm.ties)) state.tournamentForm.ties = [];
  matchEl.querySelectorAll('.tie-checkbox').forEach((checkbox) => {
    state.tournamentForm.ties[Number(checkbox.dataset.index)] = checkbox.checked;
  });
  state.tournamentForm.ties[0] = false;
  if (state.tournamentForm.ties.length > 1) state.tournamentForm.ties[1] = false;
}

function goStats() {
  if (location.hash === '#stats') {
    state.tab = 'stats';
    render();
  } else {
    location.hash = '#stats';
  }
}

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

async function handleLoginSubmit(form) {
  const email = field(form, 'email').value.trim();
  const password = field(form, 'password').value;
  const errorSlot = form.querySelector('.form-error-slot');
  const button = form.querySelector('button[type="submit"]');
  if (!email || !password) {
    errorSlot.innerHTML = '<p class="form-error" role="alert">Enter your email and password.</p>';
    return;
  }
  errorSlot.innerHTML = '';
  button.disabled = true;
  button.textContent = 'Signing in…';
  try {
    await state.backend.signIn(email, password);
    // Success is handled by onAuthChange → handleAuthChange().
  } catch (error) {
    errorSlot.innerHTML = `<p class="form-error" role="alert">${esc(friendlyError(error))}</p>`;
    button.disabled = false;
    button.textContent = 'Sign in';
    field(form, 'password').focus();
    field(form, 'password').select();
  }
}

function validatePlayerInput(name, initialElo, excludeId = null) {
  if (!name) return 'Player name is required.';
  if (name.length > 30) return 'Name must be 30 characters or fewer.';
  const lower = name.toLowerCase();
  for (const [id, player] of Object.entries(state.data.players)) {
    if (id !== excludeId && String(player.name || '').trim().toLowerCase() === lower) {
      return `There is already a player named ${player.name}.`;
    }
  }
  if (!Number.isInteger(initialElo) || initialElo < 0 || initialElo > 10000) {
    return 'Starting Elo must be a whole number between 0 and 10000.';
  }
  return null;
}

async function handleAddPlayer(form) {
  const nameInput = field(form, 'name');
  const eloInput = field(form, 'initialElo');
  const name = nameInput.value.trim().replace(/\s+/g, ' ');
  const eloRaw = eloInput.value.trim();
  const initialElo = eloRaw === '' ? STARTING_ELO : Number(eloRaw);
  const error = validatePlayerInput(name, initialElo, null);
  if (error) {
    showToast(error, 'error');
    (error.includes('Elo') ? eloInput : nameInput).focus();
    return;
  }
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  button.textContent = 'Adding…';
  try {
    await state.backend.addPlayer({ name, initialElo });
    showToast(`${name} added`, 'success');
    if (form.isConnected) {
      form.reset();
      button.disabled = false;
      button.textContent = 'Add player';
      nameInput.focus();
    }
  } catch (err) {
    showToast(friendlyError(err), 'error');
    button.disabled = false;
    button.textContent = 'Add player';
  }
}

async function handleSavePlayer(form) {
  const id = form.dataset.id;
  if (!state.data.players[id]) return;
  const name = field(form, 'name').value.trim().replace(/\s+/g, ' ');
  const elo = Number(field(form, 'initialElo').value.trim());
  const error = validatePlayerInput(name, elo, id);
  if (error) {
    showToast(error, 'error');
    return;
  }
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await state.backend.updatePlayer(id, { name, initialElo: elo });
    state.editingPlayerId = null;
    showToast('Player updated', 'success');
    render();
  } catch (err) {
    showToast(friendlyError(err), 'error');
    button.disabled = false;
  }
}

async function handleTogglePlayer(id) {
  const player = state.data.players[id];
  if (!player) return;
  const active = player.active === false;
  try {
    await state.backend.updatePlayer(id, { active });
    showToast(active ? `${player.name} activated` : `${player.name} deactivated`, 'success');
  } catch (err) {
    showToast(friendlyError(err), 'error');
  }
}

async function handleDeletePlayer(id) {
  const player = state.data.players[id];
  if (!player) return;
  if ((state.computed.stats[id]?.played || 0) > 0) {
    showToast('This player has matches. Delete those matches first.', 'error');
    return;
  }
  if (!confirm(`Delete player "${player.name}"?`)) return;
  try {
    await state.backend.deletePlayer(id);
    if (state.selectedPlayerId === id) state.selectedPlayerId = null;
    if (state.editingPlayerId === id) state.editingPlayerId = null;
    showToast('Player deleted', 'success');
  } catch (err) {
    showToast(friendlyError(err), 'error');
  }
}

function toggleSelectPlayer(id) {
  if (!state.data.players[id]) return;
  const wasSelected = state.selectedPlayerId === id;
  state.selectedPlayerId = wasSelected ? null : id;
  render();
  if (!wasSelected) {
    document.querySelector('.detail-card')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

function startEditMatch(id) {
  const match = state.data.matches[id];
  if (!match) return;
  const order = Array.isArray(match.order) ? match.order.filter((x) => typeof x === 'string') : [];
  if (order.length < MIN_PLAYERS) {
    showToast('This match is corrupted and cannot be edited.', 'error');
    return;
  }
  const storedPlaces = match.places == null ? null : match.places;
  if (storedPlaces && validatePlaces(storedPlaces, order.length)) {
    showToast('This match is corrupted and cannot be edited.', 'error');
    return;
  }
  state.editingPlayerId = null;
  state.editMatchId = id;
  state.editChipPatternMode = null;
  state.matchForm = {
    date: typeof match.date === 'string' ? match.date : todayLocal(),
    order: [...order],
    ties: tiesFromPlaces(storedPlaces, order.length),
    tournamentForm: isValidTournamentSnapshot(match.tournament)
      ? tournamentFormFromSnapshot(match.tournament)
      : null,
  };
  if (location.hash === '#add') {
    state.tab = 'add';
    render();
  } else {
    location.hash = '#add';
  }
}

function isValidTournamentSnapshot(tournament) {
  return Boolean(
    tournament &&
      typeof tournament === 'object' &&
      tournament.deal &&
      Array.isArray(tournament.deal.perPlayer) &&
      Array.isArray(tournament.levels) &&
      tournament.starting &&
      typeof tournament.minutesPerLevel === 'number',
  );
}

function chipsFromTournamentSnapshot(tournament) {
  if (Array.isArray(tournament.chips) && tournament.chips.length) {
    return tournament.chips.map((row) => ({
      denomination: row?.denomination == null ? '' : String(row.denomination),
      quantity: row?.quantity == null ? '' : String(row.quantity),
    }));
  }
  const deal = tournament.deal || {};
  const perPlayer = Array.isArray(deal.perPlayer) ? deal.perPlayer : [];
  const setAside = Array.isArray(deal.setAside) ? deal.setAside : [];
  const playerCount = Number(tournament.playerCount) || 0;
  const rows = perPlayer.map((chip) => {
    const value = Number(chip?.value);
    const perPlayerCount = Number(chip?.count) || 0;
    const aside = setAside.find((entry) => Number(entry?.value) === value);
    const total = perPlayerCount * playerCount + (Number(aside?.count) || 0);
    return {
      denomination: value > 0 ? String(value) : '',
      quantity: total > 0 ? String(total) : '',
    };
  });
  return rows.length ? rows : [{ denomination: '', quantity: '' }];
}

function tournamentFormFromSnapshot(tournament) {
  const speed =
    SPEED_OPTIONS.find((option) => option.id === tournament.speed)?.id ||
    SPEED_OPTIONS.find((option) => option.coefficient === tournament.speedCoefficient)?.id ||
    DEFAULT_SPEED;
  return {
    chips: chipsFromTournamentSnapshot(tournament),
    minutesPerLevel: tournament.minutesPerLevel == null ? '' : String(tournament.minutesPerLevel),
    minStackBb:
      tournament.minStackBb == null ? String(DEFAULT_MIN_STACK_BB) : String(tournament.minStackBb),
    speed,
  };
}

function tournamentFormFromRun(run) {
  const snapshot = run?.snapshot;
  if (!snapshot) return null;
  const playerCount =
    Number.isInteger(snapshot.playerCount) && snapshot.playerCount > 0
      ? snapshot.playerCount
      : Array.isArray(run.playerIds)
        ? run.playerIds.length
        : snapshot.levels?.length || 0;
  return {
    ...tournamentFormFromSnapshot(snapshot),
    playerCount: playerCount ? String(playerCount) : '',
    matchDate: todayLocal(),
    players: Array.from({ length: playerCount }, (_, index) => {
      const id = run.playerIds?.[index];
      return typeof id === 'string' ? id : '';
    }),
    ties: new Array(playerCount).fill(false),
  };
}

function editMatchFromState() {
  const id = state.editMatchId;
  if (!id) return null;
  const match = state.data.matches[id];
  if (!match) return null;
  return { id, createdAt: Number(match.createdAt) || 0 };
}

function updatePlaceRowLabels(formEl, places) {
  formEl.querySelectorAll('.place-row').forEach((rowEl, index) => {
    const place = places[index];
    const tied = isTiedPlaceByArray(places, index);
    const label = rowEl.querySelector('.place-label');
    if (label) {
      label.textContent = tied ? `T${place}` : ordinal(place);
      label.title = tied ? `${ordinal(place)} (tied)` : ordinal(place);
      label.classList.toggle('tied', tied);
    }
    rowEl.classList.toggle('is-tied', tied);
  });
}

function syncEditTournamentFromDom() {
  const formState = state.matchForm;
  const tournamentForm = formState?.tournamentForm;
  if (!tournamentForm) return;
  const section = document.getElementById('edit-tournament-section');
  if (!section) return;
  const chipRows = [...section.querySelectorAll('.chip-row')];
  if (chipRows.length) {
    tournamentForm.chips = chipRows.map((rowEl) => ({
      denomination: rowEl.querySelector('.chip-denomination')?.value ?? '',
      quantity: rowEl.querySelector('.chip-quantity')?.value ?? '',
    }));
  }
  const minutesEl = section.querySelector('#edit-tournament-minutes');
  const minStackEl = section.querySelector('#edit-tournament-min-stack');
  const speedEl = section.querySelector('#edit-tournament-speed');
  if (minutesEl) tournamentForm.minutesPerLevel = minutesEl.value;
  if (minStackEl) tournamentForm.minStackBb = minStackEl.value;
  if (speedEl) tournamentForm.speed = speedEl.value;
}

function calculateEditTournamentResult() {
  const formState = state.matchForm;
  const tournamentForm = formState?.tournamentForm;
  if (!tournamentForm) return null;
  const speedOption = SPEED_OPTIONS.find((option) => option.id === tournamentForm.speed);
  return calculateTournament({
    chips: tournamentForm.chips.map((row) => ({
      denomination: parsePositiveInteger(row.denomination),
      quantity: parsePositiveInteger(row.quantity),
    })),
    playerCount: formState.order.length,
    minutesPerLevel: parsePositiveInteger(tournamentForm.minutesPerLevel),
    minStackBb: parsePositiveInteger(tournamentForm.minStackBb),
    speed: speedOption?.coefficient,
  });
}

function updateEditTournamentPreview(result) {
  const outputEl = document.getElementById('edit-tournament-preview');
  if (!outputEl || !state.matchForm?.tournamentForm) return;
  outputEl.innerHTML = renderEditTournamentPreview(result, state.matchForm.order.length);
}

function updateMatchPreview() {
  const previewEl = document.getElementById('match-preview');
  const formEl = document.getElementById('match-form');
  if (!previewEl || !formEl || !state.matchForm) return;
  const formState = state.matchForm;
  const saveBtn = document.getElementById('save-match');
  const editTournamentResult = formState.tournamentForm ? calculateEditTournamentResult() : null;
  if (formState.tournamentForm) updateEditTournamentPreview(editTournamentResult);

  const selects = [...formEl.querySelectorAll('.place-select')];
  const counts = {};
  for (const value of formState.order) {
    if (value) counts[value] = (counts[value] || 0) + 1;
  }
  selects.forEach((select, index) => {
    const value = formState.order[index];
    select.classList.toggle('invalid', Boolean(value) && counts[value] > 1);
  });

  const n = formState.order.length;
  const places = placesFromTies(formState.ties, n);
  updatePlaceRowLabels(formEl, places);

  const result = previewMatch(
    state.data.players,
    state.data.matches,
    formState.date,
    formState.order,
    editMatchFromState(),
    places,
  );
  if (result.error) {
    previewEl.innerHTML = `<p class="preview-empty">${esc(result.error)}</p>`;
    if (saveBtn) saveBtn.disabled = true;
    return;
  }
  if (saveBtn) saveBtn.disabled = Boolean(editTournamentResult?.error);

  const formatK = (value) => String(Number(value.toFixed(2)));
  const boostedK = result.baseK * CALIBRATION_MULTIPLIER;
  const kLabel = result.calibration
    ? `K = ${formatK(result.baseK)} for ${n} players · newcomer ×${CALIBRATION_MULTIPLIER} (${formatK(boostedK)})`
    : `K = ${formatK(result.baseK)} for ${n} players`;
  previewEl.innerHTML = `
    <div class="preview-head">
      <span class="preview-title">Projected result</span>
      <span class="hint">${kLabel}</span>
    </div>
    <div class="table-wrap">
      <table class="preview-table">
        <thead>
          <tr>
            <th class="num">Place</th>
            <th>Player</th>
            <th class="num">Elo before</th>
            <th class="num">Change</th>
            <th class="num">Elo after</th>
          </tr>
        </thead>
        <tbody>
          ${result.rows
            .map(
              (row) => `<tr>
                <td class="num${row.tied ? ' tied-place' : ''}">${esc(placeText(row.place, row.tied))}</td>
                <td class="player-cell">${esc(playerName(row.id))}${
                  row.k > result.baseK
                    ? ` <span class="tag tag-accent" title="Newcomer boost: K ×${CALIBRATION_MULTIPLIER}">×${CALIBRATION_MULTIPLIER}</span>`
                    : ''
                }</td>
                <td class="num">${row.before}</td>
                <td class="num ${deltaClass(row.delta)}">${signed(row.delta)}</td>
                <td class="num"><strong>${row.after}</strong></td>
              </tr>`,
            )
            .join('')}
        </tbody>
      </table>
    </div>
    ${
      result.calibration
        ? `<p class="hint preview-note">Newcomer boost: players with fewer than ${PROVISIONAL_GAMES} completed games use K ×${CALIBRATION_MULTIPLIER} (${formatK(boostedK)}) for their own change; regular players use K ${formatK(result.baseK)}.</p>`
        : ''
    }
    ${
      result.laterCount
        ? `<p class="hint preview-note">This match is dated before ${result.laterCount} existing match${
            result.laterCount === 1 ? '' : 'es'
          }. Saving will recalculate ${result.laterCount === 1 ? 'it' : 'them'} automatically.</p>`
        : ''
    }`;
}

function handleAddPlace() {
  syncMatchFormFromDom();
  syncEditTournamentFromDom();
  if (!state.matchForm || state.matchForm.order.length >= MAX_PLAYERS) return;
  state.matchForm.order.push('');
  state.matchForm.ties.push(false);
  render();
  document.getElementById(`place-${state.matchForm.order.length - 1}`)?.focus();
}

function handleRemovePlace(index) {
  syncMatchFormFromDom();
  syncEditTournamentFromDom();
  if (!state.matchForm || state.matchForm.order.length <= MIN_PLAYERS) return;
  const count = state.matchForm.order.length;
  const places = placesFromTies(state.matchForm.ties, count);
  state.matchForm.order.splice(index, 1);
  const remainingPlaces = places.filter((_, i) => i !== index);
  state.matchForm.ties = remainingPlaces.map((place, i) => i > 0 && place === remainingPlaces[i - 1]);
  state.matchForm.ties[0] = false;
  if (state.matchForm.ties.length > 1) state.matchForm.ties[1] = false;
  render();
  const nextIndex = Math.min(index, state.matchForm.order.length - 1);
  document.getElementById(`place-${nextIndex}`)?.focus();
}

function handleAddEditChip() {
  syncMatchFormFromDom();
  syncEditTournamentFromDom();
  const tournamentForm = state.matchForm?.tournamentForm;
  if (!tournamentForm) return;
  tournamentForm.chips.push({ denomination: '', quantity: '' });
  render();
  const inputs = document.querySelectorAll('#edit-chip-rows .chip-denomination');
  inputs[inputs.length - 1]?.focus();
}

function handleRemoveEditChip(index) {
  syncMatchFormFromDom();
  syncEditTournamentFromDom();
  const tournamentForm = state.matchForm?.tournamentForm;
  if (!tournamentForm || tournamentForm.chips.length <= 1) return;
  tournamentForm.chips.splice(index, 1);
  render();
  const rows = document.querySelectorAll('#edit-chip-rows .chip-row');
  rows[Math.min(index, rows.length - 1)]?.querySelector('.chip-denomination')?.focus();
}

function handleToggleEditChipPatterns(mode) {
  if (mode !== 'save' && mode !== 'load') return;
  syncMatchFormFromDom();
  syncEditTournamentFromDom();
  state.editChipPatternMode = state.editChipPatternMode === mode ? null : mode;
  render();
  if (state.editChipPatternMode) {
    document.querySelector('#edit-tournament-section .chip-pattern-slot:not(:disabled)')?.focus();
  }
}

function handleSaveEditChipPattern(slot) {
  if (!Number.isInteger(slot) || slot < 0 || slot >= CHIP_PATTERN_SLOTS) return;
  syncMatchFormFromDom();
  syncEditTournamentFromDom();
  const tournamentForm = state.matchForm?.tournamentForm;
  if (!tournamentForm) return;
  const rows = tournamentForm.chips.map((row) => ({
    denomination: parsePositiveInteger(row.denomination),
    quantity: parsePositiveInteger(row.quantity),
  }));
  const error = validateChipRows(rows);
  if (error) {
    showToast(error, 'error');
    return;
  }
  const existed = Boolean(state.chipPatterns[slot]);
  state.chipPatterns[slot] = rows;
  state.editChipPatternMode = null;
  const persisted = persistChipPatterns();
  render();
  showToast(
    persisted
      ? `Pattern ${slot + 1} ${existed ? 'updated' : 'saved'}`
      : `Pattern ${slot + 1} saved for this session only — browser storage is unavailable`,
    persisted ? 'success' : 'error',
  );
}

function handleLoadEditChipPattern(slot) {
  if (!Number.isInteger(slot) || slot < 0 || slot >= CHIP_PATTERN_SLOTS) return;
  const pattern = state.chipPatterns[slot];
  if (!pattern) {
    showToast(`Pattern ${slot + 1} is empty.`, 'error');
    return;
  }
  syncMatchFormFromDom();
  syncEditTournamentFromDom();
  const tournamentForm = state.matchForm?.tournamentForm;
  if (!tournamentForm) return;
  tournamentForm.chips = pattern.map((row) => ({
    denomination: String(row.denomination),
    quantity: String(row.quantity),
  }));
  state.editChipPatternMode = null;
  render();
  showToast(`Pattern ${slot + 1} loaded`, 'success');
}

async function handleMatchSubmit(form) {
  syncMatchFormFromDom();
  syncEditTournamentFromDom();
  const formState = state.matchForm;
  if (!formState) return;
  const editId = state.editMatchId;
  const places = placesFromTies(formState.ties, formState.order.length);
  const hasTies = places.some((place, i) => i > 0 && place === places[i - 1]);
  const result = previewMatch(
    state.data.players,
    state.data.matches,
    formState.date,
    formState.order,
    editMatchFromState(),
    places,
  );
  if (result.error) {
    showToast(result.error, 'error');
    return;
  }
  let tournamentSnapshot = null;
  if (formState.tournamentForm) {
    const tournamentResult = calculateEditTournamentResult();
    if (!tournamentResult || tournamentResult.error) {
      showToast(tournamentResult?.error || 'Complete the tournament inputs first.', 'error');
      updateMatchPreview();
      return;
    }
    tournamentSnapshot = buildTournamentSnapshot(formState.tournamentForm, tournamentResult);
  }
  const saveBtn = document.getElementById('save-match');
  const originalLabel = saveBtn ? saveBtn.textContent : '';
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving…';
  }
  try {
    const savedPlaces = hasTies ? places : null;
    if (editId) {
      const patch = {
        date: formState.date,
        order: [...formState.order],
        places: savedPlaces,
      };
      if (tournamentSnapshot) patch.tournament = tournamentSnapshot;
      await state.backend.updateMatch(editId, patch);
    } else {
      await state.backend.addMatch({
        date: formState.date,
        order: [...formState.order],
        places: savedPlaces,
      });
    }
    resetMatchForm();
    showToast(editId ? 'Match updated — ratings recalculated' : 'Match saved', 'success');
    goStats();
  } catch (err) {
    showToast(friendlyError(err), 'error');
    if (saveBtn && saveBtn.isConnected) {
      saveBtn.disabled = false;
      saveBtn.textContent = originalLabel;
    }
  }
}

function handleAddChip() {
  syncTournamentFormFromDom();
  const formState = ensureTournamentForm();
  formState.chips.push({ denomination: '', quantity: '' });
  render();
  const inputs = document.querySelectorAll('.chip-denomination');
  inputs[inputs.length - 1]?.focus();
}

function handleRemoveChip(index) {
  syncTournamentFormFromDom();
  const formState = state.tournamentForm;
  if (!formState || formState.chips.length <= 1) return;
  formState.chips.splice(index, 1);
  render();
  const rows = document.querySelectorAll('.chip-row');
  rows[Math.min(index, rows.length - 1)]?.querySelector('.chip-denomination')?.focus();
}

function persistChipPatterns() {
  try {
    localStorage.setItem(CHIP_PATTERN_STORAGE_KEY, JSON.stringify(state.chipPatterns));
    return true;
  } catch {
    return false;
  }
}

function handleToggleChipPatterns(mode) {
  if (mode !== 'save' && mode !== 'load') return;
  syncTournamentFormFromDom();
  state.chipPatternMode = state.chipPatternMode === mode ? null : mode;
  render();
  if (state.chipPatternMode) {
    document.querySelector('.chip-pattern-slot:not(:disabled)')?.focus();
  }
}

function handleSaveChipPattern(slot) {
  if (!Number.isInteger(slot) || slot < 0 || slot >= CHIP_PATTERN_SLOTS) return;
  syncTournamentFormFromDom();
  const rows = state.tournamentForm.chips.map((row) => ({
    denomination: parsePositiveInteger(row.denomination),
    quantity: parsePositiveInteger(row.quantity),
  }));
  const error = validateChipRows(rows);
  if (error) {
    showToast(error, 'error');
    return;
  }
  const existed = Boolean(state.chipPatterns[slot]);
  state.chipPatterns[slot] = rows;
  state.chipPatternMode = null;
  const persisted = persistChipPatterns();
  render();
  showToast(
    persisted
      ? `Pattern ${slot + 1} ${existed ? 'updated' : 'saved'}`
      : `Pattern ${slot + 1} saved for this session only — browser storage is unavailable`,
    persisted ? 'success' : 'error',
  );
}

function handleLoadChipPattern(slot) {
  if (!Number.isInteger(slot) || slot < 0 || slot >= CHIP_PATTERN_SLOTS) return;
  const pattern = state.chipPatterns[slot];
  if (!pattern) {
    showToast(`Pattern ${slot + 1} is empty.`, 'error');
    return;
  }
  syncTournamentFormFromDom();
  const formState = ensureTournamentForm();
  formState.chips = pattern.map((row) => ({
    denomination: String(row.denomination),
    quantity: String(row.quantity),
  }));
  state.chipPatternMode = null;
  render();
  showToast(`Pattern ${slot + 1} loaded`, 'success');
}

async function handleDeleteMatch(id) {
  const match = state.data.matches[id];
  if (!match) return;
  if (!confirm(`Delete the match from ${formatDate(match.date)}? All ratings will be recalculated.`)) return;
  try {
    await state.backend.deleteMatch(id);
    showToast('Match deleted — ratings recalculated', 'success');
  } catch (err) {
    showToast(friendlyError(err), 'error');
  }
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

function sparkline(values) {
  const W = 480;
  const H = 120;
  const padX = 14;
  const padY = 16;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const x = (i) => (values.length === 1 ? W / 2 : padX + (i / (values.length - 1)) * (W - padX * 2));
  const y = (v) => (span === 0 ? H / 2 : padY + (1 - (v - min) / span) * (H - padY * 2));
  const last = values.length - 1;
  const segmentDir = (from, to) => (to > from ? 'up' : to < from ? 'down' : 'flat');
  const lineColors = { up: 'var(--pos)', down: 'var(--neg)', flat: 'var(--muted)' };
  const points = values.map((value, i) => `${x(i).toFixed(1)},${y(value).toFixed(1)}`);
  let areas = '';
  let guides = '';
  let lineStops = '';
  for (let i = 1; i < values.length; i++) {
    const dir = segmentDir(values[i - 1], values[i]);
    const x0 = x(i - 1).toFixed(1);
    const y0 = y(values[i - 1]).toFixed(1);
    const x1 = x(i).toFixed(1);
    const y1 = y(values[i]).toFixed(1);
    areas += `<polygon points="${x0},${H} ${x0},${y0} ${x1},${y1} ${x1},${H}" fill="url(#spark-fill-${dir})" />`;
    guides += `<line class="spark-guide" x1="${x1}" y1="${y1}" x2="${x1}" y2="${H}" stroke="currentColor" stroke-width="1.3" stroke-dasharray="2 5" stroke-linecap="round" />`;
    lineStops += `<stop offset="${(Number(x0) / W).toFixed(5)}" stop-color="${lineColors[dir]}" /><stop offset="${(Number(x1) / W).toFixed(5)}" stop-color="${lineColors[dir]}" />`;
  }
  const lastDir = values.length > 1 ? segmentDir(values[last - 1], values[last]) : 'flat';
  const line =
    values.length > 1
      ? `<polyline class="spark-line" points="${points.join(' ')}" fill="none" stroke="url(#spark-line)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />`
      : '';
  return `<svg class="sparkline" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Elo history from ${values[0]} to ${values[last]} (green segments up, red segments down)">
    <defs>
      <linearGradient id="spark-line" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="${W}" y2="0">${lineStops}</linearGradient>
      <linearGradient id="spark-fill-up" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="${H}"><stop offset="0%" stop-color="var(--pos)" stop-opacity="0.26"/><stop offset="100%" stop-color="var(--pos)" stop-opacity="0"/></linearGradient>
      <linearGradient id="spark-fill-down" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="${H}"><stop offset="0%" stop-color="var(--neg)" stop-opacity="0.26"/><stop offset="100%" stop-color="var(--neg)" stop-opacity="0"/></linearGradient>
      <linearGradient id="spark-fill-flat" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="${H}"><stop offset="0%" stop-color="var(--muted)" stop-opacity="0.18"/><stop offset="100%" stop-color="var(--muted)" stop-opacity="0"/></linearGradient>
    </defs>
    ${areas}${guides}${line}
    <circle class="spark-dot spark-${lastDir}" cx="${x(last).toFixed(1)}" cy="${y(values[last]).toFixed(1)}" r="5" fill="currentColor" stroke="var(--surface)" stroke-width="2.5" />
  </svg>`;
}

function renderFatal() {
  return `<main class="auth-page">
    <section class="auth-card card">
      <div class="auth-brand"><span class="brand-mark brand-mark-lg">♠</span></div>
      <h1>Poker Elo</h1>
      <p class="form-error" role="alert">${esc(state.fatalError)}</p>
      <p class="muted small">Start the app with <code>npm start</code> from the project folder. The local server reads <code>.env</code> and serves the Firebase config from it.</p>
    </section>
  </main>`;
}

function renderLogin() {
  return `<main class="auth-page">
    <section class="auth-card card">
      <div class="auth-brand"><span class="brand-mark brand-mark-lg">♠</span></div>
      <h1>Poker Elo</h1>
      <p class="muted">Private tracker for your poker nights. Sign in to continue.</p>
      <form id="login-form" class="stack" novalidate>
        <div class="field">
          <label for="login-email">Email</label>
          <input id="login-email" name="email" type="email" autocomplete="username" required />
        </div>
        <div class="field">
          <label for="login-password">Password</label>
          <input id="login-password" name="password" type="password" autocomplete="current-password" required />
        </div>
        <div class="form-error-slot"></div>
        <button type="submit" class="btn btn-primary btn-block">Sign in</button>
      </form>
    </section>
    <p class="auth-foot">Owner access only · Ratings are recalculated from match history</p>
  </main>`;
}

function renderSetupError() {
  const user = state.user;
  const root = state.backend?.dataRoot || 'pokerElo';
  const project = state.backend?.projectId || 'your Firebase project';
  const denied = /permission[_\s]?denied/i.test(`${state.dbError?.code || ''} ${state.dbError?.message || ''}`);

  if (!denied) {
    return `<main class="auth-page">
      <section class="auth-card card setup-card">
        <div class="auth-brand"><span class="brand-mark brand-mark-lg">♠</span></div>
        <h1>Couldn’t load your data</h1>
        <p class="form-error" role="alert">${esc(friendlyError(state.dbError))}</p>
        <div class="setup-actions">
          <button type="button" class="btn btn-primary" data-action="retry-data">Retry</button>
          <button type="button" class="btn btn-secondary" data-action="logout">Log out</button>
        </div>
      </section>
    </main>`;
  }

  const rulesBlock =
    `"${root}": {\n` +
    `  ".read": "auth != null && auth.uid === '${user.uid}'",\n` +
    `  ".write": "auth != null && auth.uid === '${user.uid}'"\n` +
    `}`;

  return `<main class="auth-page">
    <section class="auth-card card setup-card">
      <div class="auth-brand"><span class="brand-mark brand-mark-lg">♠</span></div>
      <h1>Database rules need your account</h1>
      <p class="muted">You’re signed in as <strong>${esc(user.email)}</strong>, but Firebase denied access to <code>${esc(root)}</code> in <code>${esc(project)}</code>.</p>
      <ol class="setup-steps">
        <li>Open <strong>Firebase Console → Realtime Database → Rules</strong> for <code>${esc(project)}</code>.</li>
        <li>Add the block below <strong>inside <code>"rules"</code></strong>, next to your existing rules (for example <code>"users"</code>). Don’t remove or change anything that is already there, then press <strong>Publish</strong>.</li>
        <li>Come back and press <strong>Retry</strong>.</li>
      </ol>
      <div class="code-head">
        <span class="stat-label">Your owner UID</span>
        <button type="button" class="btn btn-secondary btn-sm" data-action="copy" data-copy="${esc(user.uid)}">Copy UID</button>
      </div>
      <code class="uid-box">${esc(user.uid)}</code>
      <div class="code-head">
        <span class="stat-label">Rule block to add</span>
        <button type="button" class="btn btn-secondary btn-sm" data-action="copy" data-copy="${esc(rulesBlock)}">Copy block</button>
      </div>
      <pre class="code-block"><code>${esc(rulesBlock)}</code></pre>
      <p class="hint">Heads-up: if your database has <code>".read": true</code> or <code>".write": true</code> directly under <code>"rules"</code>, that overrides this block and leaves <code>${esc(root)}</code> public. See README.md for a full rules example that keeps react-notes working.</p>
      <div class="setup-actions">
        <button type="button" class="btn btn-primary" data-action="retry-data">Retry</button>
        <button type="button" class="btn btn-secondary" data-action="logout">Log out</button>
      </div>
    </section>
  </main>`;
}

function tabLink(tab, label) {
  const active = state.tab === tab;
  return `<a href="#${tab}" class="tab${active ? ' active' : ''}"${active ? ' aria-current="page"' : ''}>${label}</a>`;
}

function renderShell(content) {
  const user = state.user;
  return `<header class="topbar">
      <div class="topbar-inner">
        <a class="brand" href="#stats"><span class="brand-mark">♠</span><span>Poker Elo</span></a>
        <nav class="tabs" aria-label="Sections">
          ${tabLink('stats', 'Full statistics')}
          ${tabLink('players', 'Players')}
          ${tabLink('add', 'Add match')}
          ${tabLink('tournament', 'Tournament')}
          ${tabLink('about', 'About')}
        </nav>
        <div class="account">
          ${
            state.demo
              ? '<span class="tag tag-accent">demo</span>'
              : `<span class="account-email" title="${esc(user.email)}">${esc(user.email)}</span>
                 <button type="button" class="btn btn-ghost btn-sm" data-action="logout">Log out</button>`
          }
        </div>
      </div>
      ${state.tournamentRun ? renderRunnerDock(state.tournamentRun) : ''}
    </header>
    <main class="page">
      ${
        state.demo
          ? '<div class="demo-banner">Demo mode — sample data lives only in this browser tab and is not saved to Firebase. <a href="./">Open the real app</a></div>'
          : ''
      }
      ${content}
      ${
        state.demo
          ? ''
          : `<footer class="foot"><span>Signed in as ${esc(user.email)}</span><span class="foot-uid">UID <code>${esc(user.uid)}</code><button type="button" class="btn btn-ghost btn-sm" data-action="copy" data-copy="${esc(user.uid)}">Copy</button></span></footer>`
      }
    </main>`;
}

function renderLoading() {
  return '<div class="card empty-card"><p class="muted">Loading your games…</p></div>';
}

// Players shown in the UI: everyone active, plus inactive players who still have
// matches in the history.
function visiblePlayers() {
  return state.computed.ranking.filter(
    ({ id }) => state.computed.stats[id].played > 0 || state.data.players[id]?.active !== false,
  );
}

// Official leaderboard: only players with at least PROVISIONAL_GAMES games.
// Ranks are renumbered among ranked players so provisional players leave no gaps.
function visibleRanking() {
  return visiblePlayers()
    .filter(({ id }) => state.computed.stats[id].played >= PROVISIONAL_GAMES)
    .map(({ id }, index) => ({ id, rank: index + 1 }));
}

// Provisional players: fewer than PROVISIONAL_GAMES completed games. Ordered by
// games played (closest to finishing provisional games first), then Elo, then name.
function provisionalPlayers() {
  return visiblePlayers()
    .filter(({ id }) => state.computed.stats[id].played < PROVISIONAL_GAMES)
    .sort((a, b) => {
      const sa = state.computed.stats[a.id];
      const sb = state.computed.stats[b.id];
      return (
        sb.played - sa.played ||
        sb.elo - sa.elo ||
        String(state.data.players[a.id]?.name || '').localeCompare(String(state.data.players[b.id]?.name || '')) ||
        a.id.localeCompare(b.id)
      );
    });
}

function statBox(label, value, cls = '') {
  return `<div class="stat-box"><span class="stat-label">${esc(label)}</span><strong class="stat-box-value ${cls}">${esc(String(value))}</strong></div>`;
}

function renderPlayerDetail(id) {
  const player = state.data.players[id];
  if (!player) return '';
  const stats = state.computed.stats[id];
  const rankEntry = stats.provisional ? null : visibleRanking().find((r) => r.id === id);
  const statusLabel = rankEntry
    ? `Rank #${rankEntry.rank} · `
    : `Newcomer · ${stats.played} of ${PROVISIONAL_GAMES} games · `;
  const history = state.computed.history[id] || [];
  const series = [stats.initialElo, ...history.map((h) => h.after)];
  const recent = [...history].reverse();
  return `<section class="card detail-card" id="player-detail">
    <div class="card-head">
      <div>
        <h2>${esc(player.name)}</h2>
        <p class="muted small">${statusLabel}${stats.elo} Elo${player.active === false ? ' · inactive' : ''}</p>
      </div>
      <button type="button" class="btn btn-ghost btn-sm" data-action="close-player">Close</button>
    </div>
    ${
      history.length
        ? sparkline(series)
        : '<p class="muted small">No matches played yet — the Elo chart appears after their first game.</p>'
    }
    <div class="detail-grid">
      ${statBox('Win rate', stats.played ? `${Math.round(stats.winRate * 100)}%` : '—')}
      ${statBox('Avg finish', stats.avgPlace === null ? '—' : stats.avgPlace.toFixed(2))}
      ${statBox('Peak Elo', stats.peakElo)}
      ${statBox('Lowest Elo', stats.lowElo)}
      ${statBox('Biggest gain', stats.biggestGain ? signed(stats.biggestGain) : '—', stats.biggestGain ? 'delta-pos' : '')}
      ${statBox('Biggest loss', stats.biggestLoss ? signed(stats.biggestLoss) : '—', stats.biggestLoss ? 'delta-neg' : '')}
    </div>
    ${
      recent.length
        ? `<h3 class="subhead">Match log</h3>
           <ul class="player-log">
             ${recent
               .map(
                 (h) => `<li class="log-item">
                   <span class="log-date">${formatDate(h.date)}</span>
                   <span class="log-place muted">${esc(placeText(h.place, h.tied))} of ${h.playerCount}</span>
                   <span class="log-change ${deltaClass(h.delta)}">${signed(h.delta)}</span>
                   <span class="log-after">→ ${h.after}</span>
                 </li>`,
               )
               .join('')}
           </ul>`
        : ''
    }
  </section>`;
}

function renderHistory() {
  const matches = [...state.computed.matches].reverse();
  if (!matches.length) {
    return `<section class="card empty-card">
      <h2>Match history</h2>
      <p class="muted">No matches yet. Record your first game and the ratings will appear here.</p>
      <a class="btn btn-primary" href="#add">+ Add match</a>
    </section>`;
  }
  const visibleCount = Math.min(state.matchHistoryLimit, matches.length);
  const visibleMatches = matches.slice(0, visibleCount);
  const remainingCount = matches.length - visibleCount;
  return `<section class="card">
    <div class="card-head">
      <h2>Match history</h2>
      <span class="muted small">${matches.length} ${matches.length === 1 ? 'match' : 'matches'} · newest first</span>
    </div>
    <ol class="match-list">
      ${visibleMatches
        .map(
          (match) => `<li class="match-item">
            <div class="match-head">
              <div><strong>${formatDate(match.date)}</strong><span class="muted small"> · ${match.playerCount} players</span>${
                match.calibration
                  ? ` <span class="tag tag-accent" title="Newcomer boost: newcomers used K ×${CALIBRATION_MULTIPLIER} for their own change">Newcomer ×${CALIBRATION_MULTIPLIER}</span>`
                  : ''
              }</div>
              <div class="match-actions">
                <button type="button" class="btn btn-secondary btn-sm" data-action="edit-match" data-id="${esc(match.id)}">Edit</button>
                <button type="button" class="btn btn-danger btn-sm" data-action="delete-match" data-id="${esc(match.id)}">Delete</button>
              </div>
            </div>
            <div class="table-wrap">
              <table class="match-table">
                <tbody>
                  ${match.participants
                    .map(
                      (row) => `<tr>
                        <td class="num place-col${row.tied ? ' tied-place' : ''}" title="${esc(placeText(row.place, row.tied))}">${esc(placeShort(row.place, row.tied))}</td>
                        <td class="player-cell">${esc(playerName(row.id))}${
                          row.k > match.baseK
                            ? ` <span class="tag tag-accent" title="Newcomer boost: K ×${CALIBRATION_MULTIPLIER}">×${CALIBRATION_MULTIPLIER}</span>`
                            : ''
                        }</td>
                        <td class="num delta-col ${deltaClass(row.delta)}">${signed(row.delta)}</td>
                        <td class="num elo-col muted">${row.before} → <strong>${row.after}</strong></td>
                      </tr>`,
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
            ${renderMatchTournament(match.tournament, match.participants)}
          </li>`,
        )
        .join('')}
    </ol>
    ${
      remainingCount > 0
        ? `<div class="match-history-more">
      <p class="hint">Showing ${visibleCount} of ${matches.length} matches</p>
      <button type="button" class="btn btn-secondary" id="load-more-matches" data-action="load-more-matches">Show more</button>
    </div>`
        : ''
    }
  </section>`;
}

function renderStats() {
  const players = state.data.players;
  const { stats } = state.computed;
  const playerCount = Object.keys(players).length;
  if (!playerCount) {
    return `<section class="card empty-card">
      <div class="empty-icon">♠</div>
      <h2>Welcome to your poker Elo tracker</h2>
      <p class="muted">Add your friends in the Players tab, then record each game’s finishing order in Add match. Ratings and statistics are calculated automatically.</p>
      <a class="btn btn-primary" href="#players">Add your first player</a>
    </section>`;
  }

  const ranking = visibleRanking();
  const provisional = provisionalPlayers();
  const top = ranking[0];
  const matchCount = state.computed.matches.length;
  const lastMatch = matchCount ? state.computed.matches[matchCount - 1] : null;
  const visibleIds = new Set(visiblePlayers().map((p) => p.id));
  const selectedId = state.selectedPlayerId && visibleIds.has(state.selectedPlayerId) ? state.selectedPlayerId : null;

  return `<section class="summary-grid">
      <div class="card stat-card">
        <span class="stat-label">Leader</span>
        <strong class="stat-value">${top ? esc(players[top.id].name) : '—'}</strong>
        <span class="stat-sub">${top ? `${stats[top.id].elo} Elo` : 'No ranked players yet'}</span>
      </div>
      <div class="card stat-card">
        <span class="stat-label">Matches recorded</span>
        <strong class="stat-value">${matchCount}</strong>
        <span class="stat-sub">${lastMatch ? `Latest: ${formatDate(lastMatch.date)}` : 'No matches yet'}</span>
      </div>
      <div class="card stat-card">
        <span class="stat-label">Players</span>
        <strong class="stat-value">${visibleIds.size}</strong>
        <span class="stat-sub">${activePlayerCount()} active${provisional.length ? ` · ${provisional.length} newcomer${provisional.length === 1 ? '' : 's'}` : ''}</span>
      </div>
    </section>

    <section class="card">
      <div class="card-head">
        <h2>Leaderboard</h2>
        <a class="btn btn-secondary btn-sm" href="#add">+ Add match</a>
      </div>
      ${
        ranking.length
          ? `<div class="table-wrap">
        <table class="data-table leaderboard">
          <thead>
            <tr>
              <th class="num">#</th>
              <th>Player</th>
              <th class="num">Elo</th>
              <th class="num">Played</th>
              <th class="num col-wins">Wins</th>
              <th class="num col-avg">Avg finish</th>
              <th class="num col-best">Best</th>
              <th class="num">Last</th>
            </tr>
          </thead>
          <tbody>
            ${ranking
              .map(({ id, rank }) => {
                const s = stats[id];
                const p = players[id];
                const selected = selectedId === id;
                return `<tr class="clickable${selected ? ' selected' : ''}" data-action="select-player" data-id="${esc(id)}">
                  <td class="num rank">${rank}</td>
                  <td class="player-cell"><button type="button" class="player-link" data-action="select-player" data-id="${esc(id)}" aria-expanded="${selected}" aria-controls="player-detail">${esc(p.name)}</button>${p.active === false ? ' <span class="tag">inactive</span>' : ''}</td>
                  <td class="num"><strong>${s.elo}</strong></td>
                  <td class="num">${s.played}</td>
                  <td class="num col-wins">${s.wins}</td>
                  <td class="num col-avg">${s.avgPlace === null ? '—' : s.avgPlace.toFixed(2)}</td>
                  <td class="num col-best">${s.bestPlace === null ? '—' : ordinal(s.bestPlace)}</td>
                  <td class="num ${s.lastDelta === null ? '' : deltaClass(s.lastDelta)}">${s.lastDelta === null ? '—' : signed(s.lastDelta)}</td>
                </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>`
          : `<p class="muted">No ranked players yet. A player becomes ranked after ${PROVISIONAL_GAMES} completed games.</p>`
      }
      <p class="hint table-hint">Select a player to see their Elo history and match log.</p>
    </section>

    ${
      provisional.length
        ? `<section class="card">
      <div class="card-head">
        <h2>Newcomers</h2>
        <span class="muted small">${provisional.length} · fewer than ${PROVISIONAL_GAMES} games</span>
      </div>
      <div class="table-wrap">
        <table class="data-table leaderboard provisional-table">
          <thead>
            <tr>
              <th>Player</th>
              <th class="num">Elo</th>
              <th class="num">Games</th>
              <th class="num">Last</th>
            </tr>
          </thead>
          <tbody>
            ${provisional
              .map(({ id }) => {
                const s = stats[id];
                const p = players[id];
                const selected = selectedId === id;
                return `<tr class="clickable${selected ? ' selected' : ''}" data-action="select-player" data-id="${esc(id)}">
                  <td class="player-cell"><button type="button" class="player-link" data-action="select-player" data-id="${esc(id)}" aria-expanded="${selected}" aria-controls="player-detail">${esc(p.name)}</button>${p.active === false ? ' <span class="tag">inactive</span>' : ''} <span class="tag tag-accent">newcomer</span></td>
                  <td class="num"><strong>${s.elo}</strong></td>
                  <td class="num">${s.played} of ${PROVISIONAL_GAMES}</td>
                  <td class="num ${s.lastDelta === null ? '' : deltaClass(s.lastDelta)}">${s.lastDelta === null ? '—' : signed(s.lastDelta)}</td>
                </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>
      <p class="hint table-hint">Newcomers are unranked until ${PROVISIONAL_GAMES} completed games. While a newcomer, a player's own rating change uses ×${CALIBRATION_MULTIPLIER} K; regular players use normal K.</p>
    </section>`
        : ''
    }

    ${selectedId ? renderPlayerDetail(selectedId) : ''}
    ${renderHistory()}`;
}

function renderPlayers() {
  const players = state.data.players;
  const stats = state.computed.stats;
  const entries = Object.entries(players).sort(
    ([ia, a], [ib, b]) => String(a.name).localeCompare(String(b.name)) || ia.localeCompare(ib),
  );

  const rows = entries
    .map(([id, player]) => {
      const s = stats[id];
      const active = player.active !== false;
      const isEditing = state.editingPlayerId === id;
      const deleteTitle = s.played > 0 ? ' title="This player has matches. Delete those matches first."' : '';
      return `<tr>
          <td class="player-cell"><span class="player-name">${esc(player.name)}</span></td>
          <td class="num"><strong>${s.elo}</strong></td>
          <td class="num">${s.played}</td>
          <td>${active ? '<span class="status status-on">Active</span>' : '<span class="status status-off">Inactive</span>'}</td>
          <td class="actions-cell">
            <div class="row-actions">
              <button type="button" class="btn btn-secondary btn-sm" data-action="edit-player" data-id="${esc(id)}">Edit</button>
              <button type="button" class="btn btn-secondary btn-sm" data-action="toggle-player" data-id="${esc(id)}">${active ? 'Deactivate' : 'Activate'}</button>
              <button type="button" class="btn btn-danger btn-sm" data-action="delete-player" data-id="${esc(id)}" ${s.played > 0 ? 'disabled' : ''}${deleteTitle}>Delete</button>
            </div>
          </td>
        </tr>
        ${
          isEditing
            ? `<tr class="edit-row">
                <td colspan="5">
                  <form class="player-edit-form inline-form" data-id="${esc(id)}" novalidate>
                    <div class="field grow">
                      <label for="edit-name-${esc(id)}">Name</label>
                      <input id="edit-name-${esc(id)}" name="name" type="text" maxlength="30" value="${esc(player.name)}" autocomplete="off" required autofocus />
                    </div>
                    <div class="field field-narrow">
                      <label for="edit-elo-${esc(id)}">Starting Elo</label>
                      <input id="edit-elo-${esc(id)}" name="initialElo" type="number" step="1" min="0" max="10000" value="${s.initialElo}" required />
                    </div>
                    <div class="edit-actions">
                      <button type="submit" class="btn btn-primary btn-sm">Save</button>
                      <button type="button" class="btn btn-ghost btn-sm" data-action="cancel-edit-player">Cancel</button>
                    </div>
                  </form>
                  ${
                    s.played > 0
                      ? `<p class="hint">Changing the starting Elo recalculates all ${s.played} of ${esc(player.name)}’s match${s.played === 1 ? '' : 'es'}.</p>`
                      : ''
                  }
                </td>
              </tr>`
            : ''
        }`;
    })
    .join('');

  return `<section class="card">
      <div class="card-head">
        <h2>Add player</h2>
      </div>
      <form id="add-player-form" class="inline-form" novalidate>
        <div class="field grow">
          <label for="new-player-name">Name</label>
          <input id="new-player-name" name="name" type="text" maxlength="30" placeholder="e.g. Alice" autocomplete="off" required />
        </div>
        <div class="field field-narrow">
          <label for="new-player-elo">Starting Elo</label>
          <input id="new-player-elo" name="initialElo" type="number" step="1" min="0" max="10000" value="${STARTING_ELO}" required />
        </div>
        <button type="submit" class="btn btn-primary">Add player</button>
      </form>
      <p class="hint">New players start at ${STARTING_ELO} Elo unless you change it. Players can be renamed, deactivated or deleted later.</p>
    </section>

    <section class="card">
      <div class="card-head">
        <h2>Players</h2>
        <span class="muted small">${entries.length} total · ${activePlayerCount()} active</span>
      </div>
      ${
        entries.length
          ? `<div class="table-wrap">
              <table class="data-table players-table">
                <thead>
                  <tr>
                    <th>Player</th>
                    <th class="num">Elo</th>
                    <th class="num">Played</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>${rows}</tbody>
              </table>
            </div>`
          : '<p class="muted">No players yet. Add the first one above.</p>'
      }
    </section>`;
}

function renderPlaceRow(index, selectedId, count, available, place, tied, tieChecked, config = {}) {
  const {
    idPrefix = 'place',
    selectClass = 'place-select',
    showTie = true,
    showRemove = true,
  } = config;
  const options = available
    .map(
      ([id, player]) =>
        `<option value="${esc(id)}"${id === selectedId ? ' selected' : ''}>${esc(player.name)}${player.active === false ? ' (inactive)' : ''}</option>`,
    )
    .join('');
  const removeDisabled = count <= MIN_PLAYERS ? ' disabled' : '';
  const placeTitle = tied ? `${ordinal(place)} (tied)` : ordinal(place);
  const tieToggle =
    showTie && index > 1
      ? `<label class="tie-toggle"><input type="checkbox" class="tie-checkbox" data-index="${index}"${
          tieChecked ? ' checked' : ''
        } /><span>Tie with previous place</span></label>`
      : '';
  const removeButton = showRemove
    ? `<button type="button" class="icon-btn" data-action="remove-place" data-index="${index}" aria-label="Remove ${ordinal(place)} place" title="Remove place"${removeDisabled}>×</button>`
    : '';
  return `<div class="place-row${tied ? ' is-tied' : ''}${showRemove ? '' : ' place-row-static'}">
      <label class="place-label${tied ? ' tied' : ''}" for="${idPrefix}-${index}" title="${esc(placeTitle)}">${
        tied ? `T${place}` : ordinal(place)
      }</label>
      <div class="place-main">
        <select id="${idPrefix}-${index}" class="${selectClass}" data-index="${index}">
          <option value="">Select player…</option>
          ${options}
        </select>
        ${tieToggle}
      </div>
      ${removeButton}
    </div>`;
}

function renderAddMatch() {
  ensureMatchForm();
  const formState = state.matchForm;
  const editMatch = state.editMatchId ? state.data.matches[state.editMatchId] : null;
  const editing = Boolean(editMatch);
  const available = Object.entries(state.data.players)
    .filter(([id, p]) => p.active !== false || formState.order.includes(id))
    .sort(([, a], [, b]) => String(a.name).localeCompare(String(b.name)));

  if (!editing && available.length < MIN_PLAYERS) {
    return `<section class="card empty-card">
      <h2>Not enough players yet</h2>
      <p class="muted">You need at least ${MIN_PLAYERS} active players before you can record a match.</p>
      <a class="btn btn-primary" href="#players">Go to Players</a>
    </section>`;
  }

  return `<section class="card">
    <div class="card-head">
      <div>
        <h2>${editing ? 'Edit match' : 'Add new match'}</h2>
        <p class="muted small">${
          editing
            ? `Change the date, finishing order${
                formState.tournamentForm ? ' or tournament setup' : ''
              }. Every affected match is recalculated automatically.`
            : 'Pick the date, then choose players in finishing order — 1st place first.'
        }</p>
      </div>
    </div>
    <form id="match-form" class="match-form" novalidate>
      <div class="field field-date">
        <label for="match-date">Date</label>
        <input id="match-date" name="date" type="date" value="${esc(formState.date)}" required />
      </div>
      <div class="places" id="place-rows">
        ${(() => {
          const places = placesFromTies(formState.ties, formState.order.length);
          return formState.order
            .map((pid, idx) =>
              renderPlaceRow(
                idx,
                pid,
                formState.order.length,
                available,
                places[idx],
                isTiedPlaceByArray(places, idx),
                Boolean(formState.ties?.[idx]),
              ),
            )
            .join('');
        })()}
      </div>
      <div class="places-actions">
        <button type="button" class="btn btn-secondary btn-sm" data-action="add-place" ${formState.order.length >= MAX_PLAYERS ? 'disabled' : ''}>+ Add player</button>
        <span class="hint">${MIN_PLAYERS}–${MAX_PLAYERS} players. Add one place per participant; tick “Tie with previous place” only when the eliminated players had the exact same stack amount.</span>
      </div>
      <div id="match-preview" class="preview" aria-live="polite"></div>
      <div class="form-actions">
        <button type="submit" class="btn btn-primary" id="save-match" disabled>${editing ? 'Save changes' : 'Save match'}</button>
        ${editing ? '<button type="button" class="btn btn-secondary" data-action="cancel-edit-match">Cancel</button>' : ''}
      </div>
    </form>
  </section>${editing ? renderEditTournamentSection(formState) : ''}`;
}

function renderChipRow(index, row, count, options = {}) {
  const { idPrefix = 'chip', removeAction = 'remove-chip' } = options;
  const removeDisabled = count <= 1 ? ' disabled' : '';
  return `<div class="chip-row">
      <input id="${esc(idPrefix)}-denom-${index}" class="chip-denomination" data-index="${index}" type="number" min="1" step="1" inputmode="numeric" placeholder="Denomination" aria-label="Chip denomination ${index + 1}" value="${esc(row.denomination)}" />
      <input id="${esc(idPrefix)}-qty-${index}" class="chip-quantity" data-index="${index}" type="number" min="1" step="1" inputmode="numeric" placeholder="Quantity" aria-label="Chip quantity ${index + 1}" value="${esc(row.quantity)}" />
      <button type="button" class="icon-btn" data-action="${esc(removeAction)}" data-index="${index}" aria-label="Remove chip row ${index + 1}" title="Remove chip row"${removeDisabled}>×</button>
    </div>`;
}

function renderEditTournamentPreview(result, playerCount) {
  if (!result) return '';
  if (result.error) {
    return `<p class="form-error" role="alert">${esc(result.error)}</p>`;
  }
  const speedLabel = SPEED_OPTIONS.find((option) => option.coefficient === result.speed)?.label || '';
  return `${renderTournamentWarning(result.warning)}
    ${renderTournamentSummary(result.starting, result.deal, result.levels, result.totalMinutes, result.minutesPerLevel)}
    <p class="hint">${esc(playerCount)} players from this match · ${esc(speedLabel)} blind growth · min. ${esc(
      String(result.minStackBb),
    )} BB. The full chip deal and blind schedule update in match history when saved.</p>`;
}

function renderEditTournamentSection(formState) {
  const tournamentForm = formState.tournamentForm;
  if (!tournamentForm) return '';
  const speedOptions = SPEED_OPTIONS.map(
    (option) =>
      `<option value="${esc(option.id)}"${option.id === tournamentForm.speed ? ' selected' : ''}>${esc(option.label)} (×${option.coefficient})</option>`,
  ).join('');
  const result = calculateEditTournamentResult();
  return `<section class="card edit-tournament-card" id="edit-tournament-section">
      <div class="card-head">
        <div>
          <h2>Tournament setup</h2>
          <p class="muted small">Edit the saved chips and blind settings. Player count follows the match places (${formState.order.length}); starting blinds and schedule are recalculated automatically.</p>
        </div>
      </div>
      <div class="tournament-form">
        <div class="field" role="group" aria-label="Chips">
          <label>Chips</label>
          <div class="chip-rows" id="edit-chip-rows">
            ${tournamentForm.chips
              .map((row, idx) =>
                renderChipRow(idx, row, tournamentForm.chips.length, {
                  idPrefix: 'edit-chip',
                  removeAction: 'remove-edit-chip',
                }),
              )
              .join('')}
          </div>
          <div class="places-actions chip-actions">
            <div class="chip-action-buttons">
              <button type="button" class="btn btn-secondary btn-sm" data-action="add-edit-chip">+ Add chip</button>
              <button type="button" class="btn btn-secondary btn-sm" data-action="toggle-edit-chip-patterns" data-mode="save" aria-expanded="${state.editChipPatternMode === 'save'}">Save</button>
              <button type="button" class="btn btn-secondary btn-sm" data-action="toggle-edit-chip-patterns" data-mode="load" aria-expanded="${state.editChipPatternMode === 'load'}">Load</button>
            </div>
            <span class="hint">Positive whole numbers; each denomination can appear once.</span>
          </div>
          ${renderChipPatternChooser('edit')}
        </div>
        <div class="tournament-settings edit-tournament-settings">
          <div class="field">
            <label for="edit-tournament-minutes">Minutes per blind level</label>
            <input id="edit-tournament-minutes" type="number" min="1" step="1" inputmode="numeric" placeholder="e.g. 20" value="${esc(tournamentForm.minutesPerLevel)}" />
          </div>
          <div class="field">
            <label for="edit-tournament-min-stack">Min. stack (BB)</label>
            <input id="edit-tournament-min-stack" type="number" min="1" step="1" inputmode="numeric" placeholder="100" value="${esc(tournamentForm.minStackBb)}" />
          </div>
          <div class="field">
            <label for="edit-tournament-speed">Blind growth speed</label>
            <select id="edit-tournament-speed">${speedOptions}</select>
          </div>
        </div>
        <div id="edit-tournament-preview" class="tournament-output" aria-live="polite">${renderEditTournamentPreview(result, formState.order.length)}</div>
      </div>
    </section>`;
}

function formatChipPattern(rows) {
  return rows.map((row) => `${row.quantity} × ${row.denomination}`).join(', ');
}

function renderChipPatternChooser(context = 'tournament') {
  const isEdit = context === 'edit';
  const mode = isEdit ? state.editChipPatternMode : state.chipPatternMode;
  if (!mode) return '';
  const isSave = mode === 'save';
  const action = isSave
    ? isEdit ? 'save-edit-chip-pattern' : 'save-chip-pattern'
    : isEdit ? 'load-edit-chip-pattern' : 'load-chip-pattern';
  const closeAction = isEdit ? 'close-edit-chip-patterns' : 'close-chip-patterns';
  const slots = Array.from({ length: CHIP_PATTERN_SLOTS }, (_, index) => {
    const pattern = state.chipPatterns[index];
    const disabled = !isSave && !pattern;
    const summary = pattern ? formatChipPattern(pattern) : isSave ? 'Empty slot' : 'No saved pattern';
    return `<button type="button" class="chip-pattern-slot" data-action="${action}" data-slot="${index}"${disabled ? ' disabled' : ''}>
        <span class="chip-pattern-slot-title">Pattern ${index + 1}</span>
        <span class="chip-pattern-slot-summary">${esc(summary)}</span>
      </button>`;
  }).join('');
  return `<div class="chip-pattern-chooser" role="group" aria-label="${isSave ? 'Save chip pattern' : 'Load chip pattern'}">
      <div class="chip-pattern-head">
        <span class="chip-pattern-title">${isSave ? 'Save current chips to' : 'Load saved chips'}</span>
        <button type="button" class="btn btn-secondary btn-sm" data-action="${closeAction}">Cancel</button>
      </div>
      <div class="chip-pattern-slots">${slots}</div>
      <p class="hint">${isSave ? 'Choose a slot. An existing pattern will be replaced.' : 'Choose a slot to replace the chip rows.'}</p>
    </div>`;
}

function renderTournament() {
  const formState = ensureTournamentForm();
  const speedOptions = SPEED_OPTIONS.map(
    (option) =>
      `<option value="${esc(option.id)}"${option.id === formState.speed ? ' selected' : ''}>${esc(option.label)} (×${option.coefficient})</option>`,
  ).join('');
  return `<section class="card">
      <div class="card-head">
        <div>
          <h2>Tournament calculator</h2>
          <p class="muted small">Enter your chips, players and level time to build a suggested blind schedule.</p>
        </div>
      </div>
      <form id="tournament-form" class="tournament-form" novalidate>
        <div class="field" role="group" aria-label="Chips">
          <label>Chips</label>
          <div class="chip-rows" id="chip-rows">
            ${formState.chips.map((row, idx) => renderChipRow(idx, row, formState.chips.length)).join('')}
          </div>
          <div class="places-actions chip-actions">
            <div class="chip-action-buttons">
              <button type="button" class="btn btn-secondary btn-sm" data-action="add-chip">+ Add chip</button>
              <button type="button" class="btn btn-secondary btn-sm" data-action="toggle-chip-patterns" data-mode="save" aria-expanded="${state.chipPatternMode === 'save'}">Save</button>
              <button type="button" class="btn btn-secondary btn-sm" data-action="toggle-chip-patterns" data-mode="load" aria-expanded="${state.chipPatternMode === 'load'}">Load</button>
            </div>
            <span class="hint">Positive whole numbers; each denomination can appear once.</span>
          </div>
          ${renderChipPatternChooser()}
        </div>
        <div class="tournament-settings">
          <div class="field">
            <label for="tournament-players">Number of players</label>
            <input id="tournament-players" type="number" min="2" step="1" inputmode="numeric" placeholder="e.g. 6" value="${esc(formState.playerCount)}" />
          </div>
          <div class="field">
            <label for="tournament-minutes">Minutes per blind level</label>
            <input id="tournament-minutes" type="number" min="1" step="1" inputmode="numeric" placeholder="e.g. 20" value="${esc(formState.minutesPerLevel)}" />
          </div>
          <div class="field">
            <label for="tournament-min-stack">Min. stack (BB)</label>
            <input id="tournament-min-stack" type="number" min="1" step="1" inputmode="numeric" placeholder="100" value="${esc(formState.minStackBb)}" />
          </div>
          <div class="field">
            <label for="tournament-speed">Blind growth speed</label>
            <select id="tournament-speed">${speedOptions}</select>
          </div>
        </div>
      </form>
    </section>
    <div id="tournament-output" class="tournament-output" aria-live="polite"></div>
    <div id="tournament-match"></div>`;
}

function tournamentSlotName(index, playerIds) {
  const id = playerIds?.[index];
  return id && state.data.players[id] ? playerName(id) : `Player ${index + 1}`;
}

function formatChipList(chips) {
  const parts = [...(chips || [])]
    .filter((chip) => chip.count > 0)
    .sort((a, b) => b.value - a.value)
    .map((chip) => `${chip.count} × ${formatDecimal(chip.value)}`);
  return parts.length ? parts.join(', ') : '—';
}

function renderChipDeal(deal, playerIds, playerCount = 0) {
  const count = playerCount || playerIds?.length || 0;
  const perPlayerChips = formatChipList(deal.perPlayer);
  const setAsideText = formatChipList(deal.setAside);
  const rows = Array.from({ length: count }, (_, index) => `<tr>
      <td class="player-cell">${esc(tournamentSlotName(index, playerIds))}</td>
      <td class="chips-cell">${esc(perPlayerChips)}</td>
      <td class="num"><strong>${esc(formatDecimal(deal.stackValue))}</strong></td>
    </tr>`).join('');
  return `<section class="card">
      <div class="card-head">
        <h2>Chip deal</h2>
        <span class="muted small">${esc(count)} players · S = ${esc(formatDecimal(deal.stackValue))}</span>
      </div>
      <p class="hint">${
        deal.setAsideValue > 0
          ? `Leftover chips set aside: ${esc(setAsideText)} (${esc(formatDecimal(deal.setAsideValue))}).`
          : 'All chips dealt evenly.'
      }</p>
      <div class="table-wrap">
        <table class="data-table tournament-table">
          <thead>
            <tr>
              <th>Player</th>
              <th>Chips</th>
              <th class="num">Stack</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </section>`;
}

function renderBlindSchedule(levels, minutesPerLevel, totalMinutes, activeLevel = null) {
  const count = levels?.length || 0;
  return `<section class="card">
      <div class="card-head">
        <h2>Blind schedule</h2>
        <span class="muted small">${count} ${count === 1 ? 'level' : 'levels'}</span>
      </div>
      <div class="table-wrap">
        <table class="data-table tournament-table">
          <thead>
            <tr>
              <th class="num">Level</th>
              <th class="num">SB / BB</th>
              <th>Time</th>
            </tr>
          </thead>
          <tbody>
            ${(levels || [])
              .map(
                (level) => `<tr${activeLevel === level.level ? ' class="active-level"' : ''}>
                  <td class="num">${level.level}</td>
                  <td class="num"><strong>${level.sb} / ${level.bb}</strong></td>
                  <td>${formatClock(level.startMinutes)} – ${formatClock(level.endMinutes)}</td>
                </tr>`,
              )
              .join('')}
          </tbody>
        </table>
      </div>
      <p class="hint table-hint">Time is shown from the start to the end of each level. Approximate total duration: ${esc(formatDuration(totalMinutes ?? count * minutesPerLevel))} (${count} × ${minutesPerLevel} min).</p>
    </section>`;
}

function renderTournamentSummary(starting, deal, levels, totalMinutes, minutesPerLevel) {
  return `<section class="summary-grid">
      <div class="card stat-card">
        <span class="stat-label">Starting blinds</span>
        <strong class="stat-value">${starting.sb} / ${starting.bb}</strong>
        <span class="stat-sub">small blind / big blind</span>
      </div>
      <div class="card stat-card">
        <span class="stat-label">Starting stack</span>
        <strong class="stat-value">${esc(formatDecimal(starting.stackBb))} BB</strong>
        <span class="stat-sub">${esc(formatDecimal(deal.stackValue))} chips per player</span>
      </div>
      <div class="card stat-card">
        <span class="stat-label">Approx. duration</span>
        <strong class="stat-value">${esc(formatDuration(totalMinutes))}</strong>
        <span class="stat-sub">${levels.length} levels × ${minutesPerLevel} min</span>
      </div>
    </section>`;
}

function renderTournamentWarning(warning) {
  return warning ? `<p class="tournament-warning" role="status">${esc(warning)}</p>` : '';
}

function renderTournamentResult(result, playerIds) {
  if (!result.deal) {
    return `<section class="card"><p class="preview-empty">${esc(result.error)}</p></section>`;
  }
  const { deal } = result;
  if (result.error) {
    return `<section class="card"><p class="preview-empty">${esc(result.error)}</p></section>${renderChipDeal(deal, playerIds, result.playerCount)}`;
  }
  const { starting, levels, totalMinutes, minutesPerLevel } = result;
  const runnerButton = state.tournamentRun
    ? `<button type="button" class="btn btn-primary btn-sm" data-action="open-tournament-runner">Open runner</button>`
    : `<button type="button" class="btn btn-primary btn-sm" data-action="start-tournament-run">Start tournament</button>`;
  return `<div class="tournament-toolbar">
      <span class="hint">${esc(SPEED_OPTIONS.find((option) => option.coefficient === result.speed)?.label || '')} blind growth · min. ${result.minStackBb} BB</span>
      <div class="tournament-toolbar-actions">
        <button type="button" class="btn btn-secondary btn-sm" data-action="open-tournament-fullscreen">Fullscreen</button>
        ${runnerButton}
      </div>
    </div>
    ${renderTournamentWarning(result.warning)}
    ${renderTournamentSummary(starting, deal, levels, totalMinutes, minutesPerLevel)}
    ${renderBlindSchedule(levels, minutesPerLevel, totalMinutes)}
    ${renderChipDeal(deal, playerIds, result.playerCount)}`;
}

function tournamentPlayerIds() {
  const formState = state.tournamentForm;
  const count = parsePositiveInteger(formState?.playerCount);
  if (!formState || !count) return [];
  if (!Array.isArray(formState.players)) formState.players = [];
  while (formState.players.length < count) formState.players.push('');
  if (formState.players.length > count) formState.players.length = count;
  return formState.players;
}

function tournamentTieFlags(count) {
  const formState = state.tournamentForm;
  if (!formState) return [];
  if (!Array.isArray(formState.ties)) formState.ties = [];
  while (formState.ties.length < count) formState.ties.push(false);
  if (formState.ties.length > count) formState.ties.length = count;
  formState.ties[0] = false;
  if (count > 1) formState.ties[1] = false;
  return formState.ties;
}

function renderTournamentMatchSection(result) {
  const formState = state.tournamentForm;
  if (!formState) return '';
  const count = parsePositiveInteger(formState.playerCount);
  if (!count || count < MIN_PLAYERS || count > MAX_PLAYERS) {
    return `<section class="card">
      <div class="card-head"><h2>Add match</h2></div>
      <p class="hint">Set a player count between ${MIN_PLAYERS} and ${MAX_PLAYERS} and choose players to add this tournament as a match.</p>
    </section>`;
  }
  const players = tournamentPlayerIds();
  const ties = tournamentTieFlags(players.length);
  const places = placesFromTies(ties, players.length);
  const available = Object.entries(state.data.players)
    .filter(([id, p]) => p.active !== false || players.includes(id))
    .sort(([, a], [, b]) => String(a.name).localeCompare(String(b.name)));
  const rows = players
    .map((selectedId, index) =>
      renderPlaceRow(
        index,
        selectedId,
        players.length,
        available,
        places[index],
        isTiedPlaceByArray(places, index),
        Boolean(ties[index]),
        {
          idPrefix: 'tournament-player',
          selectClass: 'tournament-player-select',
          showRemove: false,
        },
      ),
    )
    .join('');
  const canSubmit = Boolean(result && !result.error);
  return `<section class="card">
      <div class="card-head">
        <div>
          <h2>Add match</h2>
          <p class="muted small">Choose players in finishing order and tick ties exactly like the Add match tab to save this tournament with the match.</p>
        </div>
      </div>
      <div class="field field-date">
        <label for="tournament-match-date">Date</label>
        <input id="tournament-match-date" type="date" value="${esc(formState.matchDate || todayLocal())}" />
      </div>
      <div class="places tournament-player-rows">${rows}</div>
      <p class="hint table-hint">Tick “Tie with previous place” only when eliminated players had the exact same stack amount. The tournament inputs and table details are stored with the match only when you add it here.</p>
      <div class="form-actions">
        <button type="button" class="btn btn-primary" data-action="add-tournament-match"${canSubmit ? '' : ' disabled'}>Add this match</button>
      </div>
    </section>`;
}

function buildTournamentSnapshot(formState, result) {
  const speedOption = SPEED_OPTIONS.find((option) => option.id === formState.speed);
  const deal = result.deal;
  return {
    chips: formState.chips.map((row) => ({
      denomination: parsePositiveInteger(row.denomination),
      quantity: parsePositiveInteger(row.quantity),
    })),
    playerCount: result.playerCount,
    minutesPerLevel: result.minutesPerLevel,
    minStackBb: result.minStackBb,
    speed: speedOption?.id || formState.speed,
    speedCoefficient: result.speed,
    starting: { ...result.starting },
    levels: result.levels.map((level) => ({ ...level })),
    totalMinutes: result.totalMinutes,
    warning: result.warning || null,
    deal: {
      stackValue: deal.stackValue,
      setAsideValue: deal.setAsideValue,
      setAside: deal.setAside.map((chip) => ({ ...chip })),
      perPlayer: deal.perPlayer.map((chip) => ({ ...chip })),
    },
  };
}

function updateTournamentOutput({ rebuildMatch = true } = {}) {
  const outputEl = document.getElementById('tournament-output');
  if (!outputEl || !state.tournamentForm) return;
  const formState = state.tournamentForm;
  const speedOption = SPEED_OPTIONS.find((option) => option.id === formState.speed);
  const result = calculateTournament({
    chips: formState.chips.map((row) => ({
      denomination: parsePositiveInteger(row.denomination),
      quantity: parsePositiveInteger(row.quantity),
    })),
    playerCount: parsePositiveInteger(formState.playerCount),
    minutesPerLevel: parsePositiveInteger(formState.minutesPerLevel),
    minStackBb: parsePositiveInteger(formState.minStackBb),
    speed: speedOption?.coefficient,
  });
  state.tournamentResult = result;
  const playerIds = tournamentPlayerIds();
  outputEl.innerHTML = renderTournamentResult(result, playerIds);
  if (rebuildMatch) {
    const matchEl = document.getElementById('tournament-match');
    if (matchEl) {
      matchEl.innerHTML = renderTournamentMatchSection(result);
      const dateEl = matchEl.querySelector('#tournament-match-date');
      if (dateEl) dateEl.value = formState.matchDate || todayLocal();
    }
  }
  if (state.tournamentFullscreen) updateTournamentFullscreen();
}

function renderTournamentFullscreenContent(result) {
  if (!result || result.error || !result.deal) {
    return `<p class="preview-empty">${esc(result?.error || 'Complete the tournament inputs first.')}</p>`;
  }
  const playerIds = tournamentPlayerIds();
  const { starting, levels, totalMinutes, minutesPerLevel, deal } = result;
  const speedLabel = SPEED_OPTIONS.find((option) => option.coefficient === result.speed)?.label || '';
  return `<div class="tournament-fullscreen-inner">
      <div class="tournament-fullscreen-head">
        <div>
          <span class="stat-label">Tournament</span>
          <h2>Table setup</h2>
        </div>
        <button type="button" class="btn btn-secondary btn-sm" data-action="close-tournament-fullscreen">Close</button>
      </div>
      <p class="hint">${esc(result.playerCount)} players · ${esc(speedLabel)} (×${result.speed}) · ${result.minutesPerLevel} min levels · min. ${result.minStackBb} BB</p>
      ${renderTournamentWarning(result.warning)}
      ${renderTournamentSummary(starting, deal, levels, totalMinutes, minutesPerLevel)}
      <div class="tournament-fullscreen-grid">
        ${renderBlindSchedule(levels, minutesPerLevel, totalMinutes)}
        ${renderChipDeal(deal, playerIds, result.playerCount)}
      </div>
    </div>`;
}

function updateTournamentFullscreen() {
  if (!state.tournamentFullscreen) return;
  let overlay = document.getElementById('tournament-fullscreen');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'tournament-fullscreen';
    overlay.className = 'tournament-fullscreen';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Tournament details');
    overlay.addEventListener('click', (event) => {
      if (event.target.closest('[data-action="close-tournament-fullscreen"]')) {
        closeTournamentFullscreen();
      }
    });
    document.body.appendChild(overlay);
  }
  overlay.innerHTML = renderTournamentFullscreenContent(state.tournamentResult);
}

function openTournamentFullscreen() {
  syncTournamentFormFromDom();
  syncTournamentMatchFromDom();
  state.tournamentFullscreen = true;
  document.body.classList.add('tournament-fullscreen-open');
  updateTournamentFullscreen();
  const overlay = document.getElementById('tournament-fullscreen');
  if (overlay?.requestFullscreen) {
    overlay.requestFullscreen().catch(() => {});
  }
  overlay?.querySelector('[data-action="close-tournament-fullscreen"]')?.focus();
}

function closeTournamentFullscreen(exitFullscreen = true) {
  if (!state.tournamentFullscreen) return;
  state.tournamentFullscreen = false;
  if (!state.tournamentRunnerOpen) document.body.classList.remove('tournament-fullscreen-open');
  const overlay = document.getElementById('tournament-fullscreen');
  overlay?.remove();
  if (exitFullscreen && document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  }
}

/* ------------------------------------------------------------------ */
/* Tournament runner / clock                                           */
/* ------------------------------------------------------------------ */

let tournamentAudioContext = null;

function ensureTournamentAudio() {
  const AudioCtor = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtor) return null;
  try {
    if (tournamentAudioContext?.state === 'closed') tournamentAudioContext = null;
    if (!tournamentAudioContext) tournamentAudioContext = new AudioCtor();
    if (tournamentAudioContext.state === 'suspended') {
      tournamentAudioContext.resume().catch(() => {});
    }
    return tournamentAudioContext;
  } catch {
    return null;
  }
}

// Mobile browsers require audio playback to be unlocked from a user gesture.
// A silent buffer source is the most reliable unlock for Android Chrome.
function unlockTournamentAudio() {
  const context = ensureTournamentAudio();
  if (!context) return;
  try {
    if (context.state === 'suspended') context.resume().catch(() => {});
    const length = Math.max(1, Math.min(22050, Math.floor(context.sampleRate || 22050)));
    const buffer = context.createBuffer(1, 1, length);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.start(0);
  } catch {
    // Audio remains best-effort if the platform rejects the unlock.
  }
}

async function playTournamentBeeps() {
  const context = ensureTournamentAudio();
  if (!context || context.state === 'closed') return;
  try {
    if (context.state === 'suspended') await context.resume().catch(() => {});
    if (context.state === 'closed') return;
    const startTime = context.currentTime + 0.04;
    const beepGap = 0.27;
    for (let index = 0; index < LEVEL_ALERT_BEEPS; index++) {
      const start = startTime + index * beepGap;
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = 'triangle';
      oscillator.frequency.value = 880;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.32, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.2);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(start);
      oscillator.stop(start + 0.22);
    }
    // Android haptics make the level boundary noticeable even when media
    // volume is low. This is ignored by platforms without vibration support.
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      navigator.vibrate([170, 100, 170, 100, 170, 100, 170, 100, 240]);
    }
  } catch {
    // Audio is best-effort (for example, browser autoplay restrictions).
  }
}

function formatRunnerClock(ms) {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return hours > 0
    ? `${hours}:${pad2(minutes)}:${pad2(seconds)}`
    : `${pad2(minutes)}:${pad2(seconds)}`;
}

function tournamentRunStatusLabel(run) {
  if (run.status === 'running') return 'Running';
  if (run.status === 'paused') return 'Paused';
  return 'Final finished';
}

function renderRunnerDock(run, now = Date.now()) {
  if (!run) return '';
  const levels = run.snapshot.levels;
  const level = levels[run.levelIndex] || levels[0];
  const remaining = getRunRemainingMs(run, now);
  const status = tournamentRunStatusLabel(run);
  const pauseLabel = run.status === 'paused' ? 'Resume' : 'Pause';
  const pauseDisabled = run.status === 'finished' ? ' disabled' : '';
  return `<div class="runner-dock" data-runner-dock data-run-status="${esc(run.status)}">
      <div class="runner-dock-inner">
        <div class="runner-dock-summary" title="Tournament runner">
          <span class="runner-dock-dot" aria-hidden="true"></span>
          <span class="runner-dock-level" data-runner-dock-level>Level ${esc(String(level.level))}/${levels.length}</span>
          <span class="runner-dock-blinds" data-runner-dock-blinds>${esc(String(level.sb))} / ${esc(String(level.bb))}</span>
          <span class="runner-dock-time" data-runner-dock-time aria-label="Time remaining">${formatRunnerClock(remaining)}</span>
          <span class="runner-dock-status" data-runner-dock-status>${esc(status)}</span>
        </div>
        <div class="runner-dock-actions">
          <button type="button" class="btn btn-primary btn-sm" data-action="toggle-tournament-pause" data-runner-dock-pause${pauseDisabled}>${pauseLabel}</button>
          <button type="button" class="btn btn-secondary btn-sm" data-action="open-tournament-runner">Details</button>
          <button type="button" class="btn btn-danger btn-sm" data-action="end-tournament-run">End</button>
        </div>
      </div>
    </div>`;
}

function updateTournamentRunnerDock(run = state.tournamentRun, now = Date.now()) {
  const dock = document.querySelector('[data-runner-dock]');
  if (!dock || !run) return;
  const levels = run.snapshot.levels;
  const level = levels[run.levelIndex] || levels[0];
  const remaining = getRunRemainingMs(run, now);
  dock.dataset.runStatus = run.status;
  const levelEl = dock.querySelector('[data-runner-dock-level]');
  const blindsEl = dock.querySelector('[data-runner-dock-blinds]');
  const timeEl = dock.querySelector('[data-runner-dock-time]');
  const statusEl = dock.querySelector('[data-runner-dock-status]');
  const pauseEl = dock.querySelector('[data-runner-dock-pause]');
  if (levelEl) levelEl.textContent = `Level ${level.level}/${levels.length}`;
  if (blindsEl) blindsEl.textContent = `${level.sb} / ${level.bb}`;
  if (timeEl) timeEl.textContent = formatRunnerClock(remaining);
  if (statusEl) statusEl.textContent = tournamentRunStatusLabel(run);
  if (pauseEl) {
    pauseEl.textContent = run.status === 'paused' ? 'Resume' : 'Pause';
    pauseEl.disabled = run.status === 'finished';
  }
}

function renderTournamentRunnerContent(run, now = Date.now()) {
  const snapshot = run.snapshot;
  const levels = snapshot.levels;
  const level = levels[run.levelIndex] || levels[0];
  const nextLevel = levels[run.levelIndex + 1];
  const duration = levelDurationMs(snapshot);
  const remaining = getRunRemainingMs(run, now);
  const percent = duration > 0 ? Math.max(0, Math.min(100, (remaining / duration) * 100)) : 0;
  const speedLabel =
    SPEED_OPTIONS.find((option) => option.id === snapshot.speed)?.label ||
    SPEED_OPTIONS.find((option) => option.coefficient === snapshot.speedCoefficient)?.label ||
    '';
  const statusLabel =
    run.status === 'running'
      ? 'Running'
      : run.status === 'paused'
        ? 'Paused'
        : 'Paused · final level finished';
  const pauseLabel = run.status === 'paused' ? 'Resume' : 'Pause';
  const pauseDisabled = run.status === 'finished' ? ' disabled' : '';
  const totalMinutes = snapshot.totalMinutes ?? snapshot.minutesPerLevel * levels.length;
  const playerIds = Array.isArray(run.playerIds) ? run.playerIds : [];
  const metaParts = [
    `${snapshot.playerCount} players`,
    `${snapshot.minutesPerLevel} min levels`,
    speedLabel ? `${speedLabel} blind growth` : null,
    snapshot.minStackBb != null ? `min. ${snapshot.minStackBb} BB` : null,
  ].filter(Boolean);

  const detailsOpen = state.tournamentRunnerView === 'details';
  const detailsLabel = detailsOpen ? 'Back to timer' : 'Details';
  return `<div class="tournament-fullscreen-inner tournament-runner-inner" data-runner-view="${detailsOpen ? 'details' : 'clock'}">
      <div class="tournament-fullscreen-head runner-head">
        <div class="runner-title">
          <span class="stat-label">Tournament runner</span>
          <h2>Level ${esc(String(level.level))} of ${levels.length}</h2>
        </div>
        <button type="button" class="btn btn-secondary btn-sm runner-close" data-action="close-tournament-runner" aria-label="Close runner">Close</button>
      </div>
      <div class="runner-clock-view"${detailsOpen ? ' hidden' : ''}>
        <section class="card runner-clock-card${run.status !== 'running' ? ' is-paused' : ''}">
          <span class="runner-status">${esc(statusLabel)}</span>
          <div class="runner-time" id="runner-time" role="timer" aria-label="Time remaining">${formatRunnerClock(remaining)}</div>
          <div class="runner-progress" role="progressbar" aria-label="Level time remaining" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(percent)}">
            <span class="runner-progress-fill" id="runner-progress-fill" style="width: ${percent}%"></span>
          </div>
          <div class="runner-blinds">Current blinds <strong>${esc(String(level.sb))} / ${esc(String(level.bb))}</strong></div>
          <div class="runner-next">${
            nextLevel
              ? `Next: ${esc(String(nextLevel.sb))} / ${esc(String(nextLevel.bb))}`
              : 'Final schedule level'
          }</div>
          <div class="runner-meta">${esc(metaParts.join(' · '))}</div>
        </section>
      </div>
      <div class="runner-details-view"${detailsOpen ? '' : ' hidden'}>
        ${renderTournamentWarning(snapshot.warning)}
        ${renderTournamentSummary(snapshot.starting, snapshot.deal, levels, totalMinutes, snapshot.minutesPerLevel)}
        <div class="tournament-fullscreen-grid runner-details-grid">
          ${renderBlindSchedule(levels, snapshot.minutesPerLevel, totalMinutes, level.level)}
          ${renderChipDeal(snapshot.deal, playerIds, snapshot.playerCount)}
        </div>
      </div>
      <div class="runner-footer">
        <button type="button" class="btn btn-primary btn-sm" id="runner-pause" data-action="toggle-tournament-pause"${pauseDisabled}>${pauseLabel}</button>
        <button type="button" class="btn btn-secondary btn-sm runner-details-button" data-action="toggle-runner-details" aria-pressed="${detailsOpen}">${detailsLabel}</button>
        <button type="button" class="btn btn-danger btn-sm" data-action="end-tournament-run">End</button>
      </div>
    </div>`;
}

function updateTournamentRunnerClock(run = state.tournamentRun, now = Date.now()) {
  if (!run) return;
  const timeEl = document.getElementById('runner-time');
  if (!timeEl) return;
  const remaining = getRunRemainingMs(run, now);
  timeEl.textContent = formatRunnerClock(remaining);
  const duration = levelDurationMs(run.snapshot);
  const percent = duration > 0 ? Math.max(0, Math.min(100, (remaining / duration) * 100)) : 0;
  const fill = document.getElementById('runner-progress-fill');
  if (fill) fill.style.width = `${percent}%`;
  const progress = fill?.parentElement;
  if (progress) progress.setAttribute('aria-valuenow', String(Math.round(percent)));
}

function updateTournamentRunner() {
  if (!state.tournamentRunnerOpen || !state.tournamentRun) return;
  let overlay = document.getElementById('tournament-runner');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'tournament-runner';
    overlay.className = 'tournament-fullscreen tournament-runner';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Tournament runner');
    overlay.addEventListener('click', (event) => {
      const target = event.target.closest('[data-action]');
      if (!target || target.disabled) return;
      if (target.dataset.action === 'close-tournament-runner') handleCloseTournamentRunner();
      else if (target.dataset.action === 'end-tournament-run') handleEndTournamentRunner();
      else if (target.dataset.action === 'toggle-tournament-pause') handleToggleTournamentPause();
      else if (target.dataset.action === 'toggle-runner-details') handleToggleRunnerDetails();
    });
    document.body.appendChild(overlay);
  }
  overlay.innerHTML = renderTournamentRunnerContent(state.tournamentRun, Date.now());
}

function handleToggleRunnerDetails() {
  state.tournamentRunnerView = state.tournamentRunnerView === 'details' ? 'clock' : 'details';
  updateTournamentRunner();
  const overlay = document.getElementById('tournament-runner');
  const button = overlay?.querySelector('[data-action="toggle-runner-details"]');
  button?.focus({ preventScroll: true });
  if (state.tournamentRunnerView === 'details') {
    overlay?.querySelector('.runner-details-view')?.scrollTo({ top: 0 });
  }
}

function openTournamentRunner() {
  if (!state.tournamentRun) return;
  if (state.tournamentFullscreen) closeTournamentFullscreen(false);
  state.tournamentRunnerOpen = true;
  state.tournamentRunnerView = 'clock';
  state.tournamentRunnerAutoOpen = false;
  document.body.classList.add('tournament-fullscreen-open');
  updateTournamentRunner();
  const overlay = document.getElementById('tournament-runner');
  if (overlay?.requestFullscreen) overlay.requestFullscreen().catch(() => {});
  overlay?.querySelector('#runner-pause')?.focus({ preventScroll: true });
}

function closeTournamentRunner(exitFullscreen = true) {
  if (!state.tournamentRunnerOpen) return;
  state.tournamentRunnerOpen = false;
  state.tournamentRunnerAutoOpen = false;
  if (!state.tournamentFullscreen) document.body.classList.remove('tournament-fullscreen-open');
  document.getElementById('tournament-runner')?.remove();
  if (exitFullscreen && document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  }
}

function handleCloseTournamentRunner() {
  closeTournamentRunner();
  if (state.user) render();
}

function handleStartTournamentRun() {
  syncTournamentFormFromDom();
  syncTournamentMatchFromDom();
  const formState = state.tournamentForm;
  const result = state.tournamentResult;
  if (!formState || !result || result.error) {
    showToast(result?.error || 'Complete the tournament inputs first.', 'error');
    return;
  }
  const count = parsePositiveInteger(formState.playerCount);
  if (!count || count < MIN_PLAYERS || count > MAX_PLAYERS) {
    showToast(`Choose between ${MIN_PLAYERS} and ${MAX_PLAYERS} players to start the runner.`, 'error');
    return;
  }
  const playerIds = Array.from({ length: count }, (_, index) => {
    const id = formState.players?.[index];
    return typeof id === 'string' ? id : '';
  });
  const validation = previewMatch(
    state.data.players,
    state.data.matches,
    formState.matchDate || todayLocal(),
    playerIds,
    null,
    null,
  );
  if (validation.error) {
    showToast(validation.error, 'error');
    return;
  }
  const snapshot = buildTournamentSnapshot(formState, result);
  let run;
  try {
    run = createTournamentRun(snapshot, Date.now(), { playerIds });
  } catch (error) {
    showToast(error?.message || 'Could not start the tournament runner.', 'error');
    return;
  }
  unlockTournamentAudio();
  state.tournamentRun = run;
  state.tournamentRunnerAutoOpen = false;
  persistTournamentRun(run);
  updateTournamentOutput({ rebuildMatch: false });
  openTournamentRunner();
}

function handleToggleTournamentPause() {
  const run = state.tournamentRun;
  if (!run) return;
  unlockTournamentAudio();
  const now = Date.now();
  let next = run;
  if (run.status === 'running') {
    const paused = pauseTournamentRun(run, now);
    next = paused.run;
    if (paused.events.length) playTournamentBeeps();
  } else if (run.status === 'paused') {
    next = resumeTournamentRun(run, now);
  } else {
    return;
  }
  state.tournamentRun = next;
  persistTournamentRun(next);
  if (state.tournamentRunnerOpen) updateTournamentRunner();
  updateTournamentRunnerDock(next, Date.now());
  document.getElementById('runner-pause')?.focus();
}

function pulseTournamentSaveButton() {
  const button = document.querySelector('[data-action="add-tournament-match"]');
  if (!button || button.disabled) return;
  try {
    button.animate(
      [
        { borderColor: 'rgba(242, 201, 76, 0)', boxShadow: '0 0 0 0 rgba(242, 201, 76, 0)' },
        {
          borderColor: 'rgba(242, 201, 76, 1)',
          boxShadow: '0 0 0 4px rgba(242, 201, 76, 0.32)',
          offset: 0.5,
        },
        { borderColor: 'rgba(242, 201, 76, 0)', boxShadow: '0 0 0 0 rgba(242, 201, 76, 0)' },
      ],
      { duration: 520, iterations: 5, easing: 'ease-in-out' },
    );
  } catch {
    // Web Animations are widely supported; the scroll still reveals the button.
  }
}

function scrollToTournamentMatchSection() {
  const target = document.getElementById('tournament-match');
  if (!target) return;
  const saveButton = target.querySelector('[data-action="add-tournament-match"]');
  const topbar = document.querySelector('.topbar');
  const stickyOffset = (topbar?.getBoundingClientRect().height || 72) + 12;
  const sectionTop = window.scrollY + target.getBoundingClientRect().top - stickyOffset;
  let top = sectionTop;
  if (saveButton) {
    const buttonBottom = window.scrollY + saveButton.getBoundingClientRect().bottom;
    const revealButton = buttonBottom - window.innerHeight + 20;
    top = Math.max(top, revealButton);
  }
  window.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  window.setTimeout(pulseTournamentSaveButton, 520);
}

function goToTournamentMatchForFinish() {
  state.pendingTournamentMatchScroll = true;
  if (state.tab === 'tournament' && location.hash === '#tournament') render();
  else location.hash = '#tournament';
}

function handleEndTournamentRunner() {
  const endedRun = state.tournamentRun;
  if (!endedRun) return;
  if (!confirm('End this tournament runner? The timer will be discarded.')) return;
  state.tournamentRun = null;
  state.tournamentRunnerAutoOpen = false;
  if (!state.tournamentForm?.playerCount) {
    state.tournamentForm = tournamentFormFromRun(endedRun);
    state.tournamentResult = null;
  }
  persistTournamentRun(null);
  closeTournamentRunner();
  document.body.classList.remove('tournament-fullscreen-open');
  if (state.user) goToTournamentMatchForFinish();
}

function handleTournamentTick(now = Date.now()) {
  const run = state.tournamentRun;
  if (!run || run.status !== 'running') return;
  const { run: next, events } = syncTournamentRun(run, now);
  if (!events.length) {
    if (state.tournamentRunnerOpen) updateTournamentRunnerClock(run, now);
    updateTournamentRunnerDock(run, now);
    return;
  }
  state.tournamentRun = next;
  persistTournamentRun(next);
  playTournamentBeeps();
  if (state.tournamentRunnerOpen) updateTournamentRunner();
  updateTournamentRunnerDock(next, now);
}

function renderMatchTournament(tournament, participants) {
  if (!isValidTournamentSnapshot(tournament)) return '';
  const deal = tournament.deal;
  const levels = tournament.levels;
  const starting = tournament.starting;
  const playerIds = (participants || []).map((row) => row.id);
  const speedLabel =
    tournament.speedCoefficient != null
      ? `${SPEED_OPTIONS.find((option) => option.coefficient === tournament.speedCoefficient)?.label || 'Custom'} (×${tournament.speedCoefficient})`
      : '';
  const stackInfo =
    typeof starting.stackBb === 'number' && typeof deal.stackValue === 'number'
      ? ` · Starting stack: <strong>${esc(formatDecimal(starting.stackBb))} BB</strong> (${esc(formatDecimal(deal.stackValue))} chips per player)`
      : '';
  return `<details class="match-tournament">
      <summary>Tournament table · Starting blinds ${starting.sb} / ${starting.bb} · ${levels.length} ${levels.length === 1 ? 'level' : 'levels'} · ${esc(formatDuration(tournament.totalMinutes ?? levels.length * tournament.minutesPerLevel))}</summary>
      <div class="match-tournament-body">
        <p class="hint"><strong>Starting blinds: ${starting.sb} / ${starting.bb}</strong> (SB / BB)${stackInfo} · ${esc(tournament.minutesPerLevel)} min levels${speedLabel ? ` · ${esc(speedLabel)}` : ''}${tournament.minStackBb ? ` · min. ${esc(tournament.minStackBb)} BB` : ''} · approx. duration ${esc(formatDuration(tournament.totalMinutes ?? levels.length * tournament.minutesPerLevel))}</p>
        ${renderTournamentWarning(tournament.warning)}
        ${renderChipDeal(deal, playerIds, tournament.playerCount || playerIds.length)}
        ${renderBlindSchedule(levels, tournament.minutesPerLevel, tournament.totalMinutes)}
      </div>
    </details>`;
}

function renderAbout() {
  return `<section class="card">
      <div class="card-head">
        <div>
          <h2>About Poker Elo</h2>
          <p class="muted small">A private Elo tracker for our home poker games.</p>
        </div>
      </div>
      <p class="about-lead">Every game is recorded in finishing order. Ratings, history and statistics are recalculated automatically from the full match log, so editing, deleting or backdating a match keeps everything in sync.</p>
      <div class="about-grid">
        <div class="about-box">
          <h3 class="subhead">How it works</h3>
          <ul class="about-list">
            <li>Each match has <strong>2–9 players</strong>; finishing order determines each player’s score.</li>
            <li>Ratings use an Elo formula tuned for table size, from K = 100 heads-up up to K ≈ 154.92 for 9 players.</li>
            <li>Newcomers use K ×1.2 for their own rating change during their first ${PROVISIONAL_GAMES} games; regular players use normal K.</li>
            <li>After ${PROVISIONAL_GAMES} completed games, a newcomer joins the official leaderboard.</li>
            <li>New players start at ${STARTING_ELO} Elo unless a different starting Elo is set.</li>
          </ul>
        </div>
        <div class="about-box">
          <h3 class="subhead">House rules</h3>
          <ul class="about-list">
            <li>Only <strong>No-Limit Texas Hold’em</strong> tournaments count.</li>
            <li>Every counted tournament has <strong>2–9 players</strong>.</li>
            <li>Players can tie only when both eliminated players had the <strong>exact same stack amount</strong>; otherwise the player with the bigger stack takes the higher place even if both were eliminated together.</li>
            <li>Results are official only when confirmed by the <strong>Dictator</strong>.</li>
          </ul>
        </div>
      </div>
    </section>`;
}

function renderApp() {
  let content;
  if (state.loading) content = renderLoading();
  else if (state.tab === 'players') content = renderPlayers();
  else if (state.tab === 'add') content = renderAddMatch();
  else if (state.tab === 'tournament') content = renderTournament();
  else if (state.tab === 'about') content = renderAbout();
  else content = renderStats();
  return renderShell(content);
}

function render() {
  if (state.fatalError) {
    appEl.innerHTML = renderFatal();
    return;
  }
  if (!state.authReady) {
    appEl.innerHTML = '<div class="boot">Loading…</div>';
    return;
  }
  if (!state.user) {
    appEl.innerHTML = renderLogin();
    return;
  }
  if (state.dbError) {
    appEl.innerHTML = renderSetupError();
    return;
  }
  appEl.innerHTML = renderApp();
  if (state.tab === 'add' && !state.loading) updateMatchPreview();
  if (state.tab === 'tournament' && !state.loading) updateTournamentOutput();
  if (state.pendingTournamentMatchScroll && state.tab === 'tournament' && !state.loading) {
    state.pendingTournamentMatchScroll = false;
    window.setTimeout(() => scrollToTournamentMatchSection(), 60);
  }
  if (
    state.user &&
    !state.loading &&
    !state.dbError &&
    state.tournamentRunnerAutoOpen &&
    state.tournamentRun
  ) {
    openTournamentRunner();
  }
}

/* ------------------------------------------------------------------ */
/* Routing + events                                                    */
/* ------------------------------------------------------------------ */

function handleRoute() {
  const next = tabFromHash();
  closeTournamentFullscreen();
  state.chipPatternMode = null;
  state.editChipPatternMode = null;
  if (state.tab === 'add' && next !== 'add') resetMatchForm();
  state.tab = next;
  if (state.user && !state.dbError && next === 'add') ensureMatchForm();
  render();
}

function handleMatchFieldEvent(event) {
  const target = event.target;
  if (!state.matchForm || !target?.classList || !target.closest('#match-form')) return;
  if (target.id === 'match-date') {
    state.matchForm.date = target.value;
    updateMatchPreview();
  } else if (target.classList.contains('place-select')) {
    state.matchForm.order[Number(target.dataset.index)] = target.value;
    updateMatchPreview();
  } else if (target.classList.contains('tie-checkbox')) {
    if (!Array.isArray(state.matchForm.ties)) state.matchForm.ties = [];
    state.matchForm.ties[Number(target.dataset.index)] = target.checked;
    state.matchForm.ties[0] = false;
    if (state.matchForm.ties.length > 1) state.matchForm.ties[1] = false;
    updateMatchPreview();
  }
}

function handleEditTournamentFieldEvent(event) {
  const target = event.target;
  if (!state.matchForm?.tournamentForm || !target?.closest) return;
  if (!target.closest('#edit-tournament-section')) return;
  if (
    target.classList.contains('chip-denomination') ||
    target.classList.contains('chip-quantity') ||
    target.id === 'edit-tournament-minutes' ||
    target.id === 'edit-tournament-min-stack' ||
    target.id === 'edit-tournament-speed'
  ) {
    syncEditTournamentFromDom();
    updateMatchPreview();
  }
}

async function handleAddTournamentMatch() {
  syncTournamentFormFromDom();
  syncTournamentMatchFromDom();
  const formState = state.tournamentForm;
  const result = state.tournamentResult;
  if (!formState) return;
  if (!result || result.error) {
    showToast(result?.error || 'Complete the tournament inputs first.', 'error');
    return;
  }
  const count = parsePositiveInteger(formState.playerCount);
  if (!count || count < MIN_PLAYERS || count > MAX_PLAYERS) {
    showToast(`Choose between ${MIN_PLAYERS} and ${MAX_PLAYERS} players to add a match.`, 'error');
    return;
  }
  const order = Array.from({ length: count }, (_, index) => formState.players?.[index] || '');
  const ties = tournamentTieFlags(count);
  const places = placesFromTies(ties, count);
  const hasTies = places.some((place, index) => index > 0 && place === places[index - 1]);
  const date = formState.matchDate || todayLocal();
  const preview = previewMatch(state.data.players, state.data.matches, date, order, null, places);
  if (preview.error) {
    showToast(preview.error, 'error');
    return;
  }
  const button = document.querySelector('[data-action="add-tournament-match"]');
  if (button) {
    button.disabled = true;
    button.textContent = 'Saving…';
  }
  try {
    await state.backend.addMatch({
      date,
      order: [...order],
      places: hasTies ? places : null,
      tournament: buildTournamentSnapshot(formState, result),
    });
    closeTournamentFullscreen();
    state.tournamentForm = null;
    state.tournamentResult = null;
    showToast('Match saved — ratings recalculated', 'success');
    goStats();
  } catch (err) {
    showToast(friendlyError(err), 'error');
    if (button?.isConnected) {
      button.disabled = false;
      button.textContent = 'Add this match';
    }
  }
}

function handleTournamentFieldEvent(event) {
  const target = event.target;
  if (!state.tournamentForm || !target?.classList) return;
  if (target.id === 'tournament-match-date') {
    state.tournamentForm.matchDate = target.value;
    return;
  }
  if (target.classList.contains('tournament-player-select')) {
    if (!Array.isArray(state.tournamentForm.players)) state.tournamentForm.players = [];
    state.tournamentForm.players[Number(target.dataset.index)] = target.value;
    const matchEl = document.getElementById('tournament-match');
    matchEl?.querySelectorAll('.tournament-player-select').forEach((select) => {
      const selected = state.tournamentForm.players[Number(select.dataset.index)] || '';
      const duplicate = Boolean(selected) && state.tournamentForm.players.filter((id) => id === selected).length > 1;
      select.classList.toggle('invalid', duplicate);
    });
    updateTournamentOutput({ rebuildMatch: false });
    return;
  }
  if (target.classList.contains('tie-checkbox')) {
    if (!Array.isArray(state.tournamentForm.ties)) state.tournamentForm.ties = [];
    const index = Number(target.dataset.index);
    state.tournamentForm.ties[index] = target.checked;
    state.tournamentForm.ties[0] = false;
    if (state.tournamentForm.ties.length > 1) state.tournamentForm.ties[1] = false;
    const count = tournamentPlayerIds().length;
    const places = placesFromTies(tournamentTieFlags(count), count);
    const matchEl = document.getElementById('tournament-match');
    if (matchEl) updatePlaceRowLabels(matchEl, places);
    return;
  }
  if (
    target.classList.contains('chip-denomination') ||
    target.classList.contains('chip-quantity') ||
    target.id === 'tournament-players' ||
    target.id === 'tournament-minutes' ||
    target.id === 'tournament-min-stack' ||
    target.id === 'tournament-speed'
  ) {
    syncTournamentFormFromDom();
    updateTournamentOutput();
  }
}

appEl.addEventListener('click', (event) => {
  const target = event.target.closest('[data-action]');
  if (!target || !appEl.contains(target) || target.disabled) return;
  const action = target.dataset.action;
  const id = target.dataset.id;
  switch (action) {
    case 'logout':
      doLogout();
      break;
    case 'retry-data':
      subscribeData();
      break;
    case 'copy':
      copyText(target.dataset.copy || '');
      break;
    case 'select-player':
      toggleSelectPlayer(id);
      break;
    case 'close-player':
      state.selectedPlayerId = null;
      render();
      break;
    case 'edit-match':
      startEditMatch(id);
      break;
    case 'delete-match':
      handleDeleteMatch(id);
      break;
    case 'load-more-matches':
      state.matchHistoryLimit += MATCH_HISTORY_PAGE_SIZE;
      render();
      document.getElementById('load-more-matches')?.focus();
      break;
    case 'cancel-edit-match':
      resetMatchForm();
      goStats();
      break;
    case 'add-place':
      handleAddPlace();
      break;
    case 'remove-place':
      handleRemovePlace(Number(target.dataset.index));
      break;
    case 'add-chip':
      handleAddChip();
      break;
    case 'remove-chip':
      handleRemoveChip(Number(target.dataset.index));
      break;
    case 'add-edit-chip':
      handleAddEditChip();
      break;
    case 'remove-edit-chip':
      handleRemoveEditChip(Number(target.dataset.index));
      break;
    case 'toggle-edit-chip-patterns':
      handleToggleEditChipPatterns(target.dataset.mode);
      break;
    case 'save-edit-chip-pattern':
      handleSaveEditChipPattern(Number(target.dataset.slot));
      break;
    case 'load-edit-chip-pattern':
      handleLoadEditChipPattern(Number(target.dataset.slot));
      break;
    case 'close-edit-chip-patterns':
      state.editChipPatternMode = null;
      render();
      break;
    case 'toggle-chip-patterns':
      handleToggleChipPatterns(target.dataset.mode);
      break;
    case 'save-chip-pattern':
      handleSaveChipPattern(Number(target.dataset.slot));
      break;
    case 'load-chip-pattern':
      handleLoadChipPattern(Number(target.dataset.slot));
      break;
    case 'close-chip-patterns':
      state.chipPatternMode = null;
      render();
      break;
    case 'open-tournament-fullscreen':
      openTournamentFullscreen();
      break;
    case 'close-tournament-fullscreen':
      closeTournamentFullscreen();
      break;
    case 'start-tournament-run':
      handleStartTournamentRun();
      break;
    case 'open-tournament-runner':
      openTournamentRunner();
      break;
    case 'close-tournament-runner':
      handleCloseTournamentRunner();
      break;
    case 'toggle-tournament-pause':
      handleToggleTournamentPause();
      break;
    case 'end-tournament-run':
      handleEndTournamentRunner();
      break;
    case 'add-tournament-match':
      handleAddTournamentMatch();
      break;
    case 'edit-player':
      state.editingPlayerId = id;
      render();
      document.getElementById(`edit-name-${id}`)?.focus();
      break;
    case 'cancel-edit-player':
      state.editingPlayerId = null;
      render();
      break;
    case 'toggle-player':
      handleTogglePlayer(id);
      break;
    case 'delete-player':
      handleDeletePlayer(id);
      break;
    default:
      break;
  }
});

appEl.addEventListener('submit', (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  if (form.id === 'login-form') {
    event.preventDefault();
    handleLoginSubmit(form);
  } else if (form.id === 'add-player-form') {
    event.preventDefault();
    handleAddPlayer(form);
  } else if (form.classList.contains('player-edit-form')) {
    event.preventDefault();
    handleSavePlayer(form);
  } else if (form.id === 'match-form') {
    event.preventDefault();
    handleMatchSubmit(form);
  } else if (form.id === 'tournament-form') {
    event.preventDefault();
    syncTournamentFormFromDom();
    updateTournamentOutput();
  }
});

appEl.addEventListener('input', handleMatchFieldEvent);
appEl.addEventListener('change', handleMatchFieldEvent);
appEl.addEventListener('input', handleEditTournamentFieldEvent);
appEl.addEventListener('change', handleEditTournamentFieldEvent);
appEl.addEventListener('input', handleTournamentFieldEvent);
appEl.addEventListener('change', handleTournamentFieldEvent);
appEl.addEventListener(
  'wheel',
  (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.type === 'number') {
      event.preventDefault();
    }
  },
  { passive: false },
);
appEl.addEventListener('keydown', (event) => {
  const target = event.target;
  if (
    (event.key === 'ArrowUp' || event.key === 'ArrowDown') &&
    target instanceof HTMLInputElement &&
    target.type === 'number'
  ) {
    event.preventDefault();
  }
});
window.addEventListener('hashchange', handleRoute);
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && state.tournamentFullscreen) closeTournamentFullscreen();
  else if (event.key === 'Escape' && state.tournamentRunnerOpen) handleCloseTournamentRunner();
  else if (event.key === 'Escape' && state.chipPatternMode) {
    state.chipPatternMode = null;
    render();
  } else if (event.key === 'Escape' && state.editChipPatternMode) {
    state.editChipPatternMode = null;
    render();
  }
});
document.addEventListener('fullscreenchange', () => {
  if (document.fullscreenElement) return;
  if (state.tournamentFullscreen) closeTournamentFullscreen(false);
  if (state.tournamentRunnerOpen) handleCloseTournamentRunner();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) handleTournamentTick(Date.now());
});
document.addEventListener(
  'pointerdown',
  () => {
    if (state.tournamentRun) unlockTournamentAudio();
  },
  { passive: true },
);

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

async function init() {
  const demo = new URLSearchParams(location.search).has('demo');
  state.demo = demo;
  try {
    if (demo) {
      const { createDemoBackend } = await import('./demo-backend.js');
      state.backend = await createDemoBackend();
    } else {
      const [{ createFirebaseBackend }, { firebaseConfig, DATA_ROOT }] = await Promise.all([
        import('./firebase-backend.js'),
        import('./config.js'),
      ]);
      state.backend = await createFirebaseBackend(firebaseConfig, DATA_ROOT || 'pokerElo');
    }
  } catch (error) {
    state.authReady = true;
    state.fatalError =
      error?.message ||
      'Could not load the app configuration. Make sure the app is served by `npm start` (server.js generates /js/config.js from .env).';
    render();
    return;
  }
  window.setInterval(() => handleTournamentTick(Date.now()), 250);
  state.backend.onAuthChange(handleAuthChange);
}

init();
