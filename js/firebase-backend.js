// Firebase backend (Auth + Realtime Database), loaded from CDN — no build step.
//
// IMPORTANT: this project shares its Firebase database with react-notes, so the
// app only ever reads/writes inside a single dedicated node (default: "pokerElo").
// It never writes to the database root or to any existing node such as "users".

import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  browserLocalPersistence,
  getAuth,
  onAuthStateChanged,
  setPersistence,
  signInWithEmailAndPassword,
  signOut,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  getDatabase,
  onValue,
  push,
  ref,
  remove,
  set,
  update,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js';

const REQUIRED_KEYS = ['apiKey', 'authDomain', 'databaseURL', 'projectId', 'appId'];

export async function createFirebaseBackend(config, dataRoot = 'pokerElo') {
  const missing = REQUIRED_KEYS.filter((key) => !config?.[key]);
  if (missing.length) {
    throw new Error(
      `Firebase config is missing ${missing.join(', ')}. Check your .env file and restart the server.`,
    );
  }
  if (!/^[A-Za-z0-9_-]+$/.test(dataRoot)) {
    throw new Error('POKER_ELO_DATA_ROOT may only contain letters, numbers, "_" and "-".');
  }

  const app = initializeApp(config);
  const auth = getAuth(app);
  const db = getDatabase(app);
  await setPersistence(auth, browserLocalPersistence);

  // Every path below is strictly inside `${dataRoot}/...`.
  const rootRef = ref(db, dataRoot);
  const playersRef = ref(db, `${dataRoot}/players`);
  const playerRef = (id) => ref(db, `${dataRoot}/players/${id}`);
  const matchesRef = ref(db, `${dataRoot}/matches`);
  const matchRef = (id) => ref(db, `${dataRoot}/matches/${id}`);

  return {
    mode: 'firebase',
    dataRoot,
    projectId: config.projectId,

    onAuthChange(callback) {
      return onAuthStateChanged(auth, (user) => {
        callback(user ? { uid: user.uid, email: user.email || '' } : null);
      });
    },

    async signIn(email, password) {
      await signInWithEmailAndPassword(auth, email, password);
    },

    async signOut() {
      await signOut(auth);
    },

    subscribeData(onData, onError) {
      return onValue(
        rootRef,
        (snapshot) => {
          const value = snapshot.val() || {};
          onData({
            players: value.players && typeof value.players === 'object' ? value.players : {},
            matches: value.matches && typeof value.matches === 'object' ? value.matches : {},
          });
        },
        (error) => onError(error),
      );
    },

    async addPlayer({ name, initialElo }) {
      const newRef = push(playersRef);
      await set(newRef, { name, initialElo, active: true, createdAt: Date.now() });
      return newRef.key;
    },

    async updatePlayer(id, patch) {
      const allowed = {};
      for (const key of ['name', 'initialElo', 'active']) {
        if (key in patch) allowed[key] = patch[key];
      }
      if (Object.keys(allowed).length) await update(playerRef(id), allowed);
    },

    async deletePlayer(id) {
      await remove(playerRef(id));
    },

    async addMatch({ date, order, places = null, tournament = null }) {
      const newRef = push(matchesRef);
      const record = { date, order: [...order], createdAt: Date.now() };
      if (Array.isArray(places)) record.places = [...places];
      if (tournament && typeof tournament === 'object') record.tournament = tournament;
      await set(newRef, record);
      return newRef.key;
    },

    async updateMatch(id, { date, order, places = null, tournament }) {
      const patch = {
        date,
        order: [...order],
        places: Array.isArray(places) ? [...places] : null,
      };
      if (tournament !== undefined) {
        patch.tournament = tournament && typeof tournament === 'object' ? tournament : null;
      }
      await update(matchRef(id), patch);
    },

    async deleteMatch(id) {
      await remove(matchRef(id));
    },
  };
}
