// In-memory backend used by the `?demo` preview mode and for local UI testing.
// Nothing is persisted and Firebase is never contacted.

const clone = (value) => JSON.parse(JSON.stringify(value ?? {}));

export async function createDemoBackend() {
  const base = Date.now() - 1000 * 60 * 60 * 24 * 30;
  const data = {
    players: {
      p1: { name: 'Alice', initialElo: 1000, active: true, createdAt: base + 1 },
      p2: { name: 'Bob', initialElo: 1000, active: true, createdAt: base + 2 },
      p3: { name: 'Carol', initialElo: 1000, active: true, createdAt: base + 3 },
      p4: { name: 'Dave', initialElo: 1000, active: true, createdAt: base + 4 },
      p5: { name: 'Eve', initialElo: 1000, active: true, createdAt: base + 5 },
    },
    matches: {
      m1: { date: '2026-11-06', order: ['p1', 'p2', 'p3'], createdAt: base + 101 },
      m2: { date: '2026-11-13', order: ['p3', 'p1', 'p4', 'p2'], createdAt: base + 102 },
      m3: { date: '2026-11-20', order: ['p2', 'p4', 'p1', 'p3'], createdAt: base + 103 },
      m4: { date: '2026-11-27', order: ['p1', 'p3', 'p2'], createdAt: base + 104 },
      m5: { date: '2026-12-04', order: ['p1', 'p2', 'p3'], createdAt: base + 105 },
      // Mixed match: Alice/Bob are ranked (5 prior games), Dave is provisional.
      m6: { date: '2026-12-11', order: ['p1', 'p2', 'p4'], createdAt: base + 106 },
    },
  };

  const listeners = new Set();
  let seq = 0;
  const nextId = () => `d${Date.now().toString(36)}${(seq++).toString(36)}`;
  const emit = () => {
    const payload = clone(data);
    for (const fn of [...listeners]) fn(payload);
  };

  return {
    mode: 'demo',
    dataRoot: 'demo',
    projectId: 'demo',

    onAuthChange(callback) {
      callback({ uid: 'demo-user', email: 'demo@local' });
      return () => {};
    },

    async signIn() {},
    async signOut() {},

    subscribeData(onData) {
      listeners.add(onData);
      onData(clone(data));
      return () => listeners.delete(onData);
    },

    async addPlayer({ name, initialElo }) {
      const id = nextId();
      data.players[id] = { name, initialElo, active: true, createdAt: Date.now() };
      emit();
      return id;
    },

    async updatePlayer(id, patch) {
      if (!data.players[id]) return;
      for (const key of ['name', 'initialElo', 'active']) {
        if (key in patch) data.players[id][key] = patch[key];
      }
      emit();
    },

    async deletePlayer(id) {
      delete data.players[id];
      emit();
    },

    async addMatch({ date, order, places = null, tournament = null }) {
      const id = nextId();
      data.matches[id] = { date, order: [...order], createdAt: Date.now() };
      if (Array.isArray(places)) data.matches[id].places = [...places];
      if (tournament && typeof tournament === 'object') data.matches[id].tournament = clone(tournament);
      emit();
      return id;
    },

    async updateMatch(id, { date, order, places = null, tournament }) {
      if (!data.matches[id]) return;
      data.matches[id].date = date;
      data.matches[id].order = [...order];
      if (Array.isArray(places)) data.matches[id].places = [...places];
      else delete data.matches[id].places;
      if (tournament !== undefined) {
        if (tournament && typeof tournament === 'object') data.matches[id].tournament = clone(tournament);
        else delete data.matches[id].tournament;
      }
      emit();
    },

    async deleteMatch(id) {
      delete data.matches[id];
      emit();
    },
  };
}
