# Poker Elo

A small, private poker Elo tracker. Static HTML/CSS/JS, no build step, backed by Firebase
(Authentication + Realtime Database).

- **Full statistics** – leaderboard, selectable player detail (Elo chart, win rate, average finish, peak/lowest Elo, biggest gain/loss, match log) and the match history with edit/delete (showing the latest 5 matches, with **Show more** to reveal 5 more at a time).
- **Players** – add, rename, change starting Elo, deactivate/reactivate, delete (only if the player has no matches).
- **Add match** – pick a date and 2–9 players in finishing order, optionally ticking **Tie with previous place** when players share a finish (e.g. two players eliminated together for 2nd), and see the projected Elo change live before saving. Editing or deleting a match, or adding a backdated one, automatically replays history and recalculates every affected rating.
- **Tournament** – bonus chip deal and blind-schedule calculator: split chip denominations between players (keeping remainders aside), generate buildable starting blinds and blind levels using the chosen growth speed and configurable minimum stack (default 100 BB), fall back to non-standard buildable blinds with a yellow warning when the nice ladder cannot be formed, show a fullscreen table view, optionally save the tournament setup with a match via the finishing-order player chooser (including the same **Tie with previous place** controls as the Add match tab) and **Add this match** (shown later in match history with the starting blinds), edit the saved chips/settings later from **Edit**, and save/load up to 3 chip patterns in the browser via the **Save** / **Load** buttons (both in the calculator and while editing a tournament match). The blind schedule is shown before the chip deal in the calculator, fullscreen table view and runner. Start the tournament runner from a valid calculator setup only after every tournament player has been selected; it opens a fullscreen overlay with the full tournament data and a seconds-accurate current-level/blind countdown. Level ends play five audible beeps (plus vibration on supported Android devices) before automatically starting the next level; the runner supports pause/resume, stops and stays paused after the final level, keeps running on an absolute timestamp while the app is closed, stores the active run in `localStorage`, and automatically reopens fullscreen when the app is reopened. The phone layout keeps the timer view fixed without horizontal page scrolling; its **Details** button opens the independently scrollable schedule, summary and chip-deal view, and **Back to timer** returns to the locked clock. A compact runner bar stays pinned below the top navigation on every tab, showing the level, blinds, countdown and status with Pause/Resume, Details and End controls. Ending a run clears the timer and scrolls to the tournament **Add match** player-order section so the winner and finishing places can be saved.
- **About** – short description of how ratings work (including tied places) and the house rules: only No-Limit Texas Hold’em tournaments with 2–9 players, ties only when both eliminated players had the exact same stack amount (otherwise the bigger stack takes the higher place even if both were eliminated together), confirmed by the Dictator.

The Elo formula uses a variance-stabilized K factor, a ×1.2 boost for provisional newcomers' own
rating changes, and Largest Remainder rounding:

```
K_COEFFICIENT = 100
RATING_DIVIDER = 2000
K(n) = K_COEFFICIENT * sqrt(3 * (n - 1) / (n + 1))   // n = playerCount, 2..9
K_player = K(n) * 1.2 for provisional players, else K(n)
S = (n - 1 - i) / (n - 1)                 // strict score at finishing index i, 0 = 1st place
S_tied = average of S over the slots occupied by the tied group
E = average over opponents of 1 / (1 + 10 ** ((opponentElo - myElo) / RATING_DIVIDER))
x = K_player * (S_tied - E)               // exact, unrounded change
delta = Largest Remainder rounding of x
```

For equal players the normalized rank score `S` has variance `(n + 1) / (12 * (n - 1))`.
Scaling `K` by `1 / sd(S)` keeps the typical rating swing statistically comparable across table
sizes: `K(n) = c * sqrt(3 * (n - 1) / (n + 1))`. It grows sublinearly with field size and
saturates: 2 players = 100, 3 ≈ 122.47, 4 ≈ 134.16, 5 ≈ 141.42, 6 ≈ 146.39, 7 = 150,
8 ≈ 152.75, 9 ≈ 154.92.

`K_COEFFICIENT = 100` together with `RATING_DIVIDER = 2000` preserves the classic Elo K/divider
ratio (`20 / 400 = 100 / 2000`): it is a 5× rescaling of the classic rating scale. Rating gaps and
deltas are 5× larger while expected scores relative to the rating scale stay classic (e.g. a
400-point gap gives `E ≈ 0.613`, a 2000-point gap gives `E ≈ 0.909`). For equal-rating normal
heads-up matches `K = 100` adds +50 to the winner, so 20 normal wins gain exactly +1000
(1000 → 2000 Elo). With the ×1.2 newcomer boost the first 5 wins use `K = 120` and add +60 each,
so a new player winning 20 straight gains `5 × 60 + 15 × 50 = +1050` (~2050 Elo).

Changes are never rounded independently (`Math.round`). Each exact change is floored, then the
points still missing to reach the nearest integer total are handed out (+1 each) to the players
with the largest fractional remainders; ties in the fractional remainder go to the better finisher.
When every participant shares the same K (all regular or all boosted), the exact total is zero and
the integer deltas sum to exactly `0`: no Elo points are created or destroyed. All players' new
ratings are calculated from the same pre-match ratings before any of them are applied.

Matches are the single source of truth: only players and matches are stored, and ratings/stats are
derived by replaying matches in chronological order (`date`, then creation time, then id).

### Tied finishing places

A match may store an optional `places` array aligned with `order` using standard competition
ranking (the first player is 1st and always unique; each later player either ties the previous
place from 2nd downward or takes the next position, skipping places consumed by a tie). Tied 1st
place is rejected. House rules only allow a tie when both eliminated players had the **exact same
stack amount**; if their stacks differ, the player with the bigger stack takes the higher place
even when they were eliminated together, so no tie should be recorded. For example, in a 5-player
game where two players with equal stacks are eliminated together for 2nd:

```text
order  = [Alice, Bob, Carol, Dave, Eve]
places = [1,     2,   2,     4,    5]
```

Tied players share the average of the strict placement scores for the slots they occupy
(2nd and 3rd for the example above):

| Player | Place | Strict slot scores | Score used |
| --- | --- | --- | ---: |
| Alice | 1st | 1.00 | 1.000 |
| Bob | 2nd (tied) | 0.75 + 0.50 | 0.625 |
| Carol | 2nd (tied) | 0.75 + 0.50 | 0.625 |
| Dave | 4th | 0.25 | 0.250 |
| Eve | 5th | 0.00 | 0.000 |

The scores still sum to `n / 2 = 2.5`, so shared-K matches remain zero-sum. With equal ratings
this example gives `+71, +18, +18, −36, −71`. Matches saved without `places` (all pre-existing
data) default to strict places `[1, 2, …, n]`, so no migration is needed. The UI derives `places`
from the **Tie with previous place** checkboxes (shown from the 3rd-place row down, so the 2nd
row cannot tie with 1st), displays tied rows as `2nd (tied)` in the preview and player match log
and as `T2` in match history, and persists the optional `places` array on add/edit.

### Provisional players and newcomer boost

- A player is **provisional** until they have completed `PROVISIONAL_GAMES = 5` matches. In the UI,
  provisional players are shown as **Newcomers** (no official rank, `X of 5` games) and are excluded
  from the Leader card until they qualify. A player with 0 games is provisional too.
- While a participant is provisional before a match (based on the number of games they had *before*
  that match in the chronological replay), **only that participant's own K** is multiplied by
  `CALIBRATION_MULTIPLIER = 1.2`: `K_player = baseK × 1.2`. Regular participants in the same match
  keep the normal `baseK` (×1).
- Only each participant's K is scaled: `S`, expected score `E` and the variance-stabilized base K
  formula are unchanged.
- **Accepted rating drift:** when newcomers and regulars play together, the match is no longer
  zero-sum. E.g. in equal-rating heads-up, a newcomer (0 games) beating a regular (5+ games) gains
  `K = 120 → +60` while the regular loses `K = 100 → −50`, creating +10 Elo; the reverse result
  destroys 10. Matches where everyone shares the same K remain strictly zero-sum. Rounding targets
  the nearest integer to the exact sum, so the rounded total stays as close as possible to the
  exact drift.
- `PROVISIONAL_GAMES`, `CALIBRATION_MULTIPLIER`, `K_COEFFICIENT` and `RATING_DIVIDER` live at the
  top of `js/elo.js`. Because provisional status is evaluated during replay, adding, editing or
  deleting matches (including backdated ones) recalculates which participants were boosted. The
  match history marks matches with any boosted participant with a `Newcomer ×1.2` badge and tags
  only the boosted participant rows with `×1.2`; the add-match preview shows the base K, the boosted
  K and the same per-row tags (values formatted to at most 2 decimal places; the engine keeps exact
  values).

---

## Quick start

Requires Node.js 18+ (no npm install needed — there are no dependencies).

```bash
npm start
```

Then open:

- Real app (Firebase): <http://localhost:5173>
- Demo mode (in-memory sample data, no Firebase access): <http://localhost:5173/?demo=1>

`server.js` is a tiny zero-dependency static server. It reads `.env` from this folder and serves a
generated `/js/config.js` module with the Firebase web config, so credentials are not stored in
the HTML/JS source. `.env`, `server.js`, `package.json` and dotfiles are never served.

`npm start` is for local development only. For Netlify, `npm run build` creates a `dist/` folder
with the static files and a generated `dist/js/config.js`; see [Deploying to Netlify](#deploying-to-netlify).

### Demo mode

`/?demo=1` runs the same UI against an in-memory backend seeded with five players and six
matches. Alice, Bob and Carol reach the ranked list (5+ games), while Dave (3 games) and Eve (0
games) remain newcomers. Matches 1–5 are played entirely by newcomers, so every participant uses
the ×1.2 boost; match 6 (Alice, Bob, Dave) is a mixed match where only Dave is boosted (`×1.2`)
and Alice/Bob use normal K. Nothing is saved and Firebase is never contacted, so it is a safe way
to try the UI.

---

## Configuration (`.env`)

`.env` is gitignored. Copy `.env.example` to `.env` and fill it in (it is already populated for the
shared `react-notes` project, `db-todo-40986`):

| Key | Purpose |
| --- | --- |
| `FIREBASE_API_KEY` | Firebase web config: `apiKey` |
| `FIREBASE_AUTH_DOMAIN` | Firebase web config: `authDomain` |
| `FIREBASE_DATABASE_URL` | Firebase web config: `databaseURL` |
| `FIREBASE_PROJECT_ID` | Firebase web config: `projectId` |
| `FIREBASE_STORAGE_BUCKET` | Firebase web config: `storageBucket` (optional for this app) |
| `FIREBASE_MESSAGING_SENDER_ID` | Firebase web config: `messagingSenderId` |
| `FIREBASE_APP_ID` | Firebase web config: `appId` |
| `POKER_ELO_DATA_ROOT` | Database node used by this app. Default `pokerElo` — do not change it to an existing node. |
| `PORT` | Local server port. Default `5173` |
| `HOST` | Optional bind address. Default `127.0.0.1` |

Real environment variables (`FIREBASE_API_KEY=... npm start`) override values from `.env`.

Firebase web config values are not secrets in the traditional sense (they ship to every browser),
but the `.env` file is still kept out of git. Access is controlled by Authentication and Database
rules.

## Signing in

- Email/password sign-in only. There is **no sign-up form** — use the owner account that already
  exists in the Firebase project (the same one used for `react-notes`).
- Sessions persist in the browser until you press **Log out**.
- On the production domain, add the domain under **Firebase Console → Authentication → Settings →
  Authorized domains** (localhost works for local development).
- Your UID is shown in the footer of the app (with a Copy button). If the database denies access,
  the app shows a setup screen with your UID and the exact rule block to paste.

---

## Sharing the Firebase project with `react-notes`

This app reuses the existing Firebase project `db-todo-40986` and its Realtime Database. To avoid
touching anything that belongs to `react-notes`, **all reads and writes go through one dedicated
node**:

```
pokerElo/                     <- POKER_ELO_DATA_ROOT (default)
  players/
    <playerId>/
      name        string
      initialElo  number (default 1000)
      active      boolean
      createdAt   number (ms timestamp)
  matches/
    <matchId>/
      date        "YYYY-MM-DD"
      order       [playerId, ...]   // 1st place first, 2..9 entries
      places      [number, ...]     // optional, aligned with order; omitted = strict 1..n
      createdAt   number (ms timestamp)
```

Nothing else in the database is read or written — not `users`, not `server-status-data`, not the
root. The code paths in `js/firebase-backend.js` are hard-wired under `POKER_ELO_DATA_ROOT`.

Existing nodes seen in the database: `users` (used by `react-notes`: profile at `users/{uid}` with
notes under `users/{uid}/notes`) and `server-status-data`. `pokerElo` was confirmed unused before
this app was created.

### Database rules — important

Firebase Realtime Database rules cascade: **a `.read`/`.write` grant at the database root cannot be
revoked by rules on a child node.** The current database root is publicly readable (an
unauthenticated `GET .../.json?shallow=true` returns `{"server-status-data":true,"users":true}`),
which strongly suggests the rules currently contain an open root rule such as
`".read": true` (and possibly `".write": true`).

That means:

- The app works against Firebase right now, **but anyone who knows the database URL can read
  `pokerElo`** (and possibly write it) while the root stays open.
- Adding the `pokerElo` block below **without removing the root-level `.read`/`.write`** will not
  protect anything, because the root grant wins.

#### Step 1 — add the owner-only block

Your owner UID is shown in the app footer (once signed in) and on the setup screen if access is
denied. In **Firebase Console → Realtime Database → Rules**, add this block **inside `"rules"`**,
next to the existing keys:

```json
"pokerElo": {
  ".read": "auth != null && auth.uid === 'YOUR_OWNER_UID'",
  ".write": "auth != null && auth.uid === 'YOUR_OWNER_UID'"
}
```

Replace `YOUR_OWNER_UID` with your UID (the app's copy button gives you the block already filled
in). Make sure there is **no** `".read": true` or `".write": true` at the root of `"rules"` (or at
`"pokerElo"`), otherwise this block is overridden.

#### Step 2 — full rules example that keeps `react-notes` working

Before changing anything, **copy your current rules into a text file as a backup**. Then, if the
current rules are the open default (root `.read`/`.write` = true), the following replacement
protects `pokerElo` while preserving how `react-notes` and `server-status-data` work today:

```json
{
  "rules": {
    "users": {
      ".read": "auth != null",
      ".write": "auth != null"
    },
    "server-status-data": {
      ".read": true,
      ".write": true
    },
    "pokerElo": {
      ".read": "auth != null && auth.uid === 'YOUR_OWNER_UID'",
      ".write": "auth != null && auth.uid === 'YOUR_OWNER_UID'"
    }
  }
}
```

Why each block looks like this:

- `users` — `react-notes` reads the **whole** `users` node when saving a user
  (`addUserToDB` in `react-notes/src/firebase.ts` does `get(ref(db, "users"))` and then
  `set(ref(db, "users"), {...prev, [uid]: ...})`), and stores notes under `users/{uid}/notes`.
  Locking `users/{uid}` to its own UID would break that whole-node read/write, so this example
  keeps the existing "any signed-in user" access to `users`. (Tightening that would require
  changing `react-notes` itself — out of scope here.)

  If `react-notes` only ever needs writes to `users/{uid}` with a merge-style update (it does not
  today), you could replace the `users` block with:

  ```json
  "users": {
    ".read": "auth != null",
    "$uid": {
      ".write": "auth != null && auth.uid === $uid"
    }
  }
  ```

  Use this **only** if you have updated `react-notes` so `addUserToDB` writes `users/{uid}`
  directly instead of rewriting the whole `users` node; otherwise saving a profile will fail with
  permission denied.

- `server-status-data` — kept as open as it is now so whatever already reads/writes it keeps
  working. If you know it does not need public write, drop `".write": true` here (or scope it);
  it is unrelated to this app.

- `pokerElo` — only the owner account (by UID) can read or write. Everyone else is denied.

If your existing rules are more elaborate than the open default, do **not** overwrite them with
the example above: just lift any root-level `.read`/`.write` and replicate it on the existing
child nodes, keeping those child rules as they were, and add the `pokerElo` block.

After publishing, reload the app (or press **Retry** on the setup screen), sign in, and check in
the browser console that reads succeed. A quick sanity check that the rest of the database still
behaves: sign in to `react-notes` with your account and confirm your username/notes load.

> If you would rather not touch the root rules right now, the only fully safe alternative is to
> use a separate Firebase project (or a separate Realtime Database instance) for the poker tracker.
> Until the root is closed, treat the `pokerElo` data as public.

### Is there enough space for full match history?

Yes — you do not need to clear or archive history.

- Firebase Spark (free) includes **1 GB** of Realtime Database storage and 10 GB/month download.
- One match node is roughly **300 bytes** (a date, a timestamp, and an ordered list of 2–9
  player ids; typical games are well under that, a 9-player game maybe ~400 bytes).
- 1 GB ÷ 300 bytes ≈ **3 million matches** — decades of weekly games.
- Even 500 matches is only ~150 KB, which the app downloads once per page load and on each change.

---

## How ratings stay correct

- Only `players` and `matches` are persisted. Ratings, histories and statistics are computed from
  scratch by `replay()` in `js/elo.js` every time data arrives.
- Replay order is chronological: `date` ascending, then `createdAt`, then `id` as a stable
  tie-break. A match added later on the same date therefore goes after existing matches that day.
- Editing a match's date or finishing order, deleting a match, adding a backdated match, or
  changing a player's **Starting Elo** all trigger a full replay, so every later match and every
  statistic is recalculated automatically.
- Provisional status and the ×1.2 newcomer boost are also derived during replay from the order of
  matches, so backdated inserts, edits and deletes automatically update who was provisional and
  which participants used the boosted K.
- A player's starting Elo is the Elo they had before their first match in the replay; changing it
  after the fact is allowed (the edit form warns that the player's matches will be recalculated).
- Deleting a player is blocked while any match references them — delete those matches first.
  Deactivating hides them from new match forms while keeping their history and leaderboard row.
- Matches referencing a player that no longer exists, or having malformed `places`, are skipped
  by the replay instead of crashing the app.

---

## Tests

```bash
npm test
```

Runs the Node built-in test runner against `js/elo.js`, `js/tournament.js` and
`js/tournament-clock.js` (53 tests). The
Elo suite covers the variance-stabilized K formula, coefficient and rating divider (including
normal 20-win and boosted 20-win heads-up scenarios), expected score, Largest Remainder rounding
for zero-sum and non-zero totals across 2–9 players, provisional status (5 games),
per-participant ×1.2 newcomer boost and accepted mixed-match drift, tied-place
scoring/validation/preview/history/defensive handling, backdated boost flips,
ordering/tie-breaks, backdated insertion, edits, validation, custom starting Elo and defensive
handling of corrupted matches. The tournament suite covers chip dealing/remainders, bounded
`canMake` chip checks, generated nice blind values, starting blinds, configurable minimum stack,
growth-speed schedules, non-nice fallback schedules with warnings, buildable blinds with limited
chips, chip-pattern validation/sanitizing for the 3 browser-saved slots and validation/error cases.
The tournament-clock suite covers starting a runner, automatic level advance, multi-level catch-up
after the app was closed, final-level stop/pause behavior, pause/resume timing, boundary pausing,
run sanitization and invalid snapshot rejection.

---

## Project structure

```
index.html              App shell, favicon, toast container
styles.css              Theme (light/dark via prefers-color-scheme), layout, responsive rules
server.js               Local zero-dependency server: static files + /js/config.js from .env
scripts/build.js        Build script for static hosting: copies app to dist/, generates dist/js/config.js
netlify.toml            Netlify config: build command, publish dir, no-store for config.js
js/
  elo.js                Pure Elo engine: computeMatchDeltas, kFactor, largestRemainderRound, replay, ratingsBefore, previewMatch, K/provisional/newcomer-boost constants
  tournament.js         Pure tournament calculator: canMake, dealChips, niceSbValues, calculateTournament, chip-pattern helpers, speed options, min-stack default
  tournament-clock.js   Pure tournament runner clock: absolute-timestamp countdown, level advance, pause/resume, finished state, run sanitizer
  app.js                State, rendering, auth gate, forms, live preview, event handling
  firebase-backend.js   Firebase Auth + Realtime Database adapter (10.14.1 modular SDK from CDN)
  demo-backend.js       In-memory backend for ?demo=1
tests/elo.test.js       Unit tests for the Elo engine
tests/tournament.test.js Unit tests for the tournament calculator
tests/tournament-clock.test.js Unit tests for the tournament runner clock
.env.example            Template for .env
```

Locally, `/js/config.js` is generated in memory by `server.js` and is never written to disk. The
build writes the deployable copy to `dist/js/config.js`. Both `dist/` and `/js/config.js` are
gitignored.

---

## Deploying to Netlify

The app needs no Firebase console changes — Netlify plus environment variables is enough.

1. **GitHub**: create an empty repository (e.g. `custom-poker-elo`), then push this folder to it.
   `.env` and `dist/` are gitignored and stay local.
2. **Netlify**: **Add new site → Import an existing project** → pick the GitHub repo. Netlify reads
   `netlify.toml`, so build command (`npm run build`) and publish directory (`dist`) are already
   set — just confirm them if the UI asks.
3. **Environment variables**: before the first deploy (or under **Site configuration → Environment
   variables**), add the values from your local `.env`:

   | Variable | Value |
   | --- | --- |
   | `FIREBASE_API_KEY` | from `.env` |
   | `FIREBASE_AUTH_DOMAIN` | from `.env` |
   | `FIREBASE_DATABASE_URL` | from `.env` |
   | `FIREBASE_PROJECT_ID` | from `.env` |
   | `FIREBASE_STORAGE_BUCKET` | from `.env` |
   | `FIREBASE_MESSAGING_SENDER_ID` | from `.env` |
   | `FIREBASE_APP_ID` | from `.env` |

   `POKER_ELO_DATA_ROOT` is optional (defaults to `pokerElo`). The build fails with a clear message
   listing any missing required variables.
4. **Deploy**: Netlify runs `npm run build`, generates `dist/js/config.js` from those variables,
   and publishes `dist/`. Open the Netlify URL, sign in with your existing account, and the app
   reads/writes the same `pokerElo` data as localhost. `/?demo=1` also works on the deployed site.

`netlify.toml` also tells Netlify's secrets scanner to ignore the public `FIREBASE_*` config
variables and the generated `dist/js/config.js` (`SECRETS_SCAN_OMIT_KEYS` /
`SECRETS_SCAN_OMIT_PATHS`), because those values are meant to be in the browser and would
otherwise fail the build when the env vars are marked as secrets.

Every push to the connected branch redeploys automatically. The Netlify free tier has no built-in
password protection; access control comes from Firebase Auth. (Email/password sign-in does not
require adding the Netlify domain to Firebase's authorized domains — that list is only needed for
OAuth popup/redirect providers, phone auth, email-link actions and passkeys.)
