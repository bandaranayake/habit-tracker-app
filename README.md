# Habit Tracker

A local-first desktop app for tracking daily habits and building consistency.
Built with Tauri, React, and TypeScript. All data is stored in a single
password-encrypted SQLite database on your machine — there is no account, no
server, and no network sync.

## Features

- Add habits and mark each day **completed**, **missed**, or **skipped**
- Daily habits or a weekly goal (1–7 completions per week)
- Monthly calendar with per-day progress indicators
- Current streak, longest streak, and completion rate per habit
- Adjustable per-habit **weight** feeding a two-part habit score: lifetime
  **points** and 30-day **form** (see [The score](#the-score))
- Whole database encrypted with SQLCipher; unlocked with a password you choose
  on first launch

## The score

Two numbers come out of one replay of your logs: **Ledger**, unbounded lifetime
points, and **Form**, a bounded 0–100 reading of the last 30 days. Both are
recomputed from the logs on every load, so they are a pure function of
`(habits, logs, weights, today)` — nothing is stored.

Every habit is `(w, t)`: weight `w` (0.1–5.0, a free input) and target `t`,
the number of days per week it must be completed. **A daily habit is `t = 7`** —
one rule, no second code path.

```
r = t / 7                        required rate
period = 1 day   if t = 7
         1 week  if t < 7        (weeks follow the first-day-of-week setting)
```

### Parameters

```
B    = 0.5     points an earning completed day is worth at weight 1
p0   = 1       baseline miss penalty, in completed-days-worth of points
α    = 0.5     share of streak equity forfeited when a streak breaks
Ecap = 15·w    equity cap (= 30 completed days at weight w)
G    = 2 days  grace before an unlogged day counts as missed
W    = 30 days the Form window
```

### Resolving a day

```
state(h, d) = the log                if logged
              Open    (neutral)      if unlogged and d ≥ today − G
              Missed                 if unlogged and d < today − G
```

A habit enters the score on its **first log** (not its creation date) and leaves
it on its **archive date** — its points freeze there rather than being erased.
The grace period leaves room to backfill; past it, not logging costs the same as
missing, so walking away from the app lowers the score instead of pausing it.

### Earning

Each habit carries a ledger `L`, and `A`, the points its current streak has
accumulated.

```
on Completed:   earning this week < t  →  gain = B · w ;  L += gain ;  A += gain
                otherwise              →  nothing
on Skipped:     nothing (an intentional pause)
on Open:        nothing
```

**A habit earns on at most `t` days a week** — the days it actually committed to.
Doing more is fine, it just does not pay. That is what keeps targets honest: a
`3×/week` habit completed all seven days earns `3 × 0.5w` for the week, so
declaring a target below what you really do earns less, never more, and
committing to daily pays 2.3× the same behaviour declared as `3×/week`. A week
the habit is only tracked for part of uses the same prorated target as the
failure test below, so a mid-week start is not cut short.

### Failing

A **daily** habit fails on any missed day. A **weekly** habit fails when the week
becomes unwinnable — completions plus days that could still become completions
fall short of the target. That fires the moment the week is mathematically lost,
not only at week close. Skipped days consume the week's capacity. A week the habit
is only tracked for part of (it started or was archived mid-week) has its target
prorated: `t_eff = max(1, round(t · trackedDays / 7))`.

```
P = B · w · p0  +  α · min(A, Ecap)

on failure:    L = max(0, L − P) ;  A = 0
on satisfied:  (weekly) the week's streak continues
```

The first term is streak-independent, so the first miss and each repeat miss both
cost something. It does not scale with the target and does not need to: because a
habit only earns on `t` days a week, a low target already has proportionally less
at stake and fewer failure events, so risk and reward move together on their own.

The second term is what makes **a longer streak more expensive to break** — it
forfeits half the points that streak had banked — and the cap means the risk stops
growing after 30 completed days, so a long streak never becomes something to be
afraid of. The ledger floors at zero, so a penalty can never cost more than the
points that exist.

Net points from a streak of length `S` are `A(S)·(1−α) − B·w·p0`, which is
strictly increasing in `S`: a longer streak is always worth more than a shorter
one, even counting the break.

### The two outputs

```
Ledger_d  = Σ_h L_h(d)                                     unbounded, 2 dp

Form_d    = clamp(0, 100, 100 · Net_W / Avail_W)            0–100, 1 dp
  Net_W   = Σ_h (gains − penalties) over the last W days
  Avail_W = Σ_h B · w_h · r_h · n_h    (n_h = days of h tracked in the window)
```

`Form = 100` means every commitment in the window was met exactly — every day for
a daily habit, three days a week for a `3×/week` one. Since earning is capped at
the target, exceeding it leaves Form at 100 rather than above it. Form is what the
chart plots; Ledger is the lifetime total beside it.

### Worked example — `w = 1`, daily

| day   | state     | gain | P                    | L    | A    |
| ----- | --------- | ---- | -------------------- | ---- | ---- |
| 1–20  | Completed | +0.5 | —                    | 10.0 | 10.0 |
| 21    | Missed    | —    | `0.5 + 0.5·10 = 5.5` | 4.5  | 0    |
| 22    | Missed    | —    | `0.5 + 0 = 0.5`      | 4.0  | 0    |
| 23–25 | Completed | +0.5 | —                    | 5.5  | 1.5  |

The 20-day streak earned `10.0` and its break cost `5.5`, so it still netted
`+4.5` — and a 30-day streak would have netted more.

### Weights are effective-dated

Changing a habit's weight applies **from that day forward**. Past points keep the
weight they were earned at, so editing a weight never rewrites history. The steps
live in the `habit_weights` table; `habits.weight` caches the current one.

## Requirements

- Node.js 22.13+ (required by the pinned pnpm version)
- [pnpm](https://pnpm.io) (the repo pins a version via `packageManager`; run
  `corepack enable` and it is fetched automatically)
- [Rust](https://rustup.rs) (stable)
- The [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/) for
  your OS (WebView2 and the MSVC build tools on Windows; webkit2gtk and friends
  on Linux). These include the C compiler that builds the bundled SQLite engine.

## Development

```bash
pnpm install   # install deps
pnpm dev       # start the Tauri window with hot reload and DevTools
```

## Quality checks

```bash
pnpm typecheck   # tsc for the Vite config and renderer projects
pnpm lint        # eslint --fix
pnpm format      # prettier --write .

# Rust checks need dist/ to exist, so run `pnpm exec vite build` first
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml
```

## Building

```bash
pnpm build          # typecheck + all bundles for the current OS
pnpm build:win      # Windows NSIS installer
pnpm build:mac      # macOS app + dmg
pnpm build:linux    # AppImage + deb
pnpm build:unpack   # release binary only, no installer
```

Output goes under `src-tauri/target/release/bundle/` (the unpacked binary is in
`src-tauri/target/release/`).

## Data location

|             | Path                                                                                                                                         |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Production  | `%APPDATA%/habit-tracker-app/` (Windows), `~/Library/Application Support/habit-tracker-app/` (macOS), `~/.config/habit-tracker-app/` (Linux) |
| Development | same, with a `-dev` suffix on the folder name                                                                                                |

The folder holds `.salt` (the KDF salt) and `database.sqlite` (the encrypted
database). **If you forget your password the data cannot be recovered.**
