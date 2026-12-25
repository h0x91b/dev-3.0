---
name: verify-changes
description: How to test and verify work in the dev-3.0 repo — which vitest config covers what, how to write a test that fits the house style, mocking Electrobun RPC and i18n providers, what coverage is actually expected, and the browser QA hand-off. Use when writing or fixing tests, deciding what a change needs covered, hitting a failing or flaky suite, or preparing a change for review. Triggers — "write tests for this", "which config runs this", "how do I mock the RPC", "is this covered enough", "the suite is failing".
---

# verify-changes — testing and verification in dev-3.0

The verification gates live in `AGENTS.md` and apply whether or not you read this file:
locally, lint once plus `bun run test:quick`, repeated after a rebase only where new `main`
commits overlap your change (command and exceptions: `docs/agents/delivery.md`, "Opening a PR"),
with one lint at a time per worktree; on GitHub Actions,
the full suite green on the PR's head before it merges (auto-merge on an authorized PR is armed
while it runs). No gate asks for a blanket local run. Everything here is the detail behind them: which runner covers what, how to write a test that fits, and what "enough"
means.

## Which config runs what

**Vitest** with `happy-dom` and React Testing Library. Three configs, three independent
processes:

| Config | Covers | Whole config (manual only) |
|---|---|---|
| `vitest.config.ts` | renderer (`src/mainview/`) | `bunx vitest run` |
| `vitest.config.bun.ts` | backend (`src/bun/`) | `bun run test:bun` |
| `vitest.config.cli.ts` | CLI (`src/cli/`) | `bun run test:cli` |

## The type check

`bun run lint` uses the native TypeScript compiler with a cache in `node_modules/.cache/dev3-lint`:
seconds, not minutes. CI keeps the classic compiler as the final judge; `CI=1 bun run lint` repeats
its check, for the rare case where the two disagree. A second lint in the same worktree is safe: it
shares the running one's result, or replaces it when files changed (the older one exits 1 and says so).

## What to run locally

```bash
bun run test:quick                      # the change against origin/main, uncommitted files included
bun run test:quick src/bun/duration.ts  # as if only these files had changed
```

It runs the tests you changed and the tests named after each changed file (`TaskCard.tsx`:
`TaskCard.test.tsx`, `TaskCardSeq.test.tsx`) in the closest `__tests__/`, with 2 workers. After 60 s
it stops its own processes. It names what it left out.

| Exit | Meaning | Do |
|---|---|---|
| 0 | all of it passed | push |
| 1 | a test failed, or vitest ended without a full report | fix, or rerun |
| 2 | out of time, nothing failed | push; CI runs the rest |

Do not add contract, CI-only or wide suites by hand: agents share one Mac, and CI runs every test in
a few minutes. While you write a test, running that one file by path is fine. When you change a file
some test reads as data (a doc, a workflow, a fixture), run that test by path.

**Red CI:** reproduce only the failed test, `bunx vitest run [--config <config>] <file> -t "<name>"`.

The whole-suite commands stay available for a deliberate manual run:

```bash
bun run test          # fast tier: mainview + bun + cli in parallel, CI-only files skipped
bun run test:full     # everything incl. the CI-only tier — CI/PR only
bun run test:watch    # watch mode
```

## How the runs behave

**The renderer and backend configs run on vm pools** (`vmThreads` / `vmForks`): one global
context and one process per worker, shared by every file that worker runs. `test-realm-guard.ts`
(repo root) restores prototypes, globals, `console`, `process.env`, `cwd` and storage after each
file, so patching `HTMLElement.prototype` or `process.env` in a test is still fine. What it cannot undo is a host-realm object handed to the page (a Node `Response`, a Node
`Buffer` where an `ArrayBuffer` is expected) — return plain objects from stubs instead.

Running vitest directly (outside `bun run`): `bunx vitest run`, never `npx`.

Narrowing while iterating: `bunx vitest run <path>`, `-t "<test name>"`, `--repeat <n>` for
suspected flakes. Because the three configs are separate processes, a failure in one says
nothing about the others — read which prefix (`[mainview]` / `[bun]` / `[cli]`) failed.

**Fast tier vs CI-only tier.** `test-tiers.ts` (`CI_ONLY_TESTS`) lists every file `bun run test`
skips: each costs ≥ 1 s and averages ≥ 100 ms per test, on CI or (if it spawns real git or
processes) on macOS, and records that basis. CI runs them all. Writing a test that
spawns real git, a real process or waits on real time? It will land over that budget — make it
cheaper first (mocked spawn, a `beforeAll` fixture copied per test, fake timers), and only if it
stays slow add it to the list with the measured cost. CI's step summary and PR annotations name
fast-tier files 1.25x over budget and `ci`-basis entries well under it; `DEV3_TEST_TIER_AUDIT=1` prints
the same audit locally, but a loaded box reads 1.4-1.7x slow, so trust CI's numbers. Changed
code covered by a CI-only file? Run that file by path — naming it bypasses the tier.

**The transform cache.** Local runs keep transformed modules in `node_modules/.cache/dev3-vitest`, so the
second run of a file is two to three times cheaper. CI does not use it. If you suspect it, compare with
`CI=1 bunx vitest run <path>`.

**Many agents, one machine.** Runs never wait for each other. A local run by path takes at most 4
workers (`test-workers.ts`); more buys almost no wall time.

**The harness contract suite.** `harness-contract.test.ts` runs its scenarios as separate bun
processes with real workers, so runs from several agents stack. Locally the runs alive share the machine: one alone takes up to 1.5 scenarios per core,
three take a third of that each, re-read every second (`fixtures/adaptive-pool.ts`); a swamped
machine leaves a quarter of the cores. CI runs a fixed two per core. `resolveContractScenarios()` in
`test-workers.ts` holds the numbers and `DEV3_TEST_CONTRACT_SCENARIOS=<n>` fixes one, but raising it
only makes every run fail sooner. The file takes 1 to 4 minutes, over 10 on a swamped machine, and
prints nothing meanwhile: run it in the background.

**Contract scenarios in memory.** `harness/__tests__/in-memory/*.test.ts` run scenarios of the same
driver inside vitest: the real pi, turn, worker code and conversations, with a worker and a provider
that are objects (`fixtures/in-memory.ts`). Put a new scenario there unless its claim needs Bun, the
built chunk, a real socket, or a thread or process that hangs or dies: those stay in
`harness-contract.test.ts`. Several scenarios in one file load pi once (`scenariosInMemory`). They run on Node, so a Bun quirk passes there unseen. Wait for a state,
never for a fixed time: a dev3 goes on in the background after a turn or an opened chat.

**Code that really waits** (a pause before Enter, a poll for a pane): call `useAutoClock()` from
`test-auto-clock.ts` in the `describe`. Fake timers then jump to the next due one by themselves, in
production order, so the test costs no wall time. `startAutoClock()` does it for the rest of one
test. Time stands still while a file call is pending, so file IO is fine; processes and sockets are
not. Those, and checks halfway through a wait, take `startManualClock()` and step it with
`vi.advanceTimersByTimeAsync`.
When you move a "not yet" check to a fake clock, set the delay in the source to 0 once and make
sure the test fails. `user-event` does not pause between actions here (`test-user-event.ts`).

**Locales in renderer tests.** Renderer tests load only the English dictionary; reading `ru`, `es`
or `pt-BR` throws `This test reads the "ru" dictionary…`. A test that renders or checks another
locale starts with `// dev3-test: real-locales`. It saves ~100 ms per file, so do not add it
where English is enough.

**Local E2E policy:** do not run the full E2E suite locally — `bun run test:full` and any
equivalent unfiltered command are CI's job, not a step before a PR. Investigating a specific
behavior means running that one E2E file or test case.

## What to test

- **Unit (mandatory)** — state reducer actions and their edge cases, all pure
  functions/utils/parsers, every RPC handler (happy path plus 2-3 error cases), CLI commands
  (parsing, validation, output), data-layer CRUD plus corrupt-data handling, git operations
  with mocked spawn, i18n interpolation and pluralization for every locale.
- **Component (mandatory)** — every major interactive component: board views, task cards,
  modals, settings panels.
- **E2E (CLI-based)** — full lifecycle through the CLI plus Unix socket against a real app
  process in a tmpdir: task lifecycle (create → move statuses → complete), project CRUD,
  worktree creation and cleanup, notes CRUD, CLI context auto-detection, concurrent writes
  with no data corruption.

## House style

- One logical assertion per test; no dependencies between tests.
- Always `userEvent`, never `fireEvent`. Test behavior, not implementation.
- Mock only external boundaries — git, tmux, fs, Electrobun. Never mock internal modules.
- No `sleep` and no timer juggling; use proper `async`/`await`.
- Tests live in `__tests__/` next to their module, e.g.
  `src/mainview/components/__tests__/Dashboard.test.tsx`.
- Avoid the patterns that make a suite flake under CI load: index-based queries
  (`getAllBy…[0]`), structural traversal (`.parentElement`, `.closest(…)`), and assertions
  wedged between two `userEvent` interactions without an intervening `waitFor`.

### Mocking Electrobun RPC and providers

Components importing `api` from `rpc.ts` need the Electrobun native module mocked:

```ts
vi.mock("../../rpc", () => ({
	api: { request: { listDirectory: vi.fn(), addProject: vi.fn() /* … */ } },
}));
```

Components calling `useT()` must render inside `<I18nProvider>` (import from `../../i18n`).

Handler tests mock the `tmux` singleton the same way they mock `rpc.ts`; the tmux client's
own tests inject a fake spawn instead.

### A test that reads a file as data is an untyped interface

Some tests consume something as **data** rather than importing it as code: workflow YAML parsed
line by line, a fixture matched by a regex, a log line asserted on, a JSON shape read by string
matching. Nothing type-checks that link, so reshaping the source breaks the test with the
compiler silent.

The failure is worse than silent — it is misleading. When the test finally fails it describes the
**invariant** ("every Bun-pinning workflow would ship an unproven pin"), not the missing source,
so it reads as a real regression and someone spends an hour proving it is not.

Two rules:

- **Before deleting or reshaping anything, grep who reads it** — not just who imports it. A YAML
  key, a fixture line shape, a log string.
- **If you write one of these, make its failure message name the cause and the fix** — "the
  pinned string moved; update it in this test" — never just restate the invariant.

## Bug fixing — reproduce first

Write the failing test that reproduces the bug (red), then fix until it passes (green), and
commit test and fix together. The rare exception is a bug that genuinely cannot be
reproduced in a test (OS-specific timing, hardware, unmockable third-party behavior) —
default to writing the test.

For a suspected flake, reproduce **under load** before theorising: `--repeat`, several
concurrent vitest processes, and the file run together with its neighbours rather than
alone (cross-test leakage vanishes in isolation). Never "fix" a flake with `retry`, `skip`,
or a bumped timeout on its own.

## Coverage — expectations, not a gate

Two numbers, no per-metric split: **~70% for normal code, ~85% for critical modules.**

- **Critical modules** (a silent regression here is expensive): `state.ts`,
  `src/shared/types.ts` helpers, `src/mainview/i18n/`, `src/cli/`, `src/bun/data.ts`,
  `src/bun/git.ts`, `src/bun/tmux/`, `src/mainview/utils/`.
- **Not expected to be covered** (bootstrap/wrappers that only make sense in e2e):
  `src/bun/index.ts`, `updater.ts`, `shell-env.ts`, `spawn.ts`, `src/mainview/rpc.ts`,
  `main.tsx`.

**No coverage provider is wired up** — no `coverage` block in any vitest config, nothing
installed, no CI gate. These are review-time expectations, so never cite a percentage as if
a tool measured it. What gets rejected in review is a change that leaves its area, or a
critical module, visibly less tested than before.

## Visual surfaces

A change to anything the user sees is not verified by a green suite. Drive the running UI in
a browser, screenshot it, read the console — the recipe (isolated browser session per task,
streamer mode, serving the app) is the **`/debug-ui`** skill.
