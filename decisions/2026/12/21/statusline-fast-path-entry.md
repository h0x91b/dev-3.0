# The compiled CLI starts at a fast-path entry, built with `--splitting`

## Context

Claude Code runs its statusLine command on every conversation update, and every dev3-launched Claude routes it through `dev3 statusline`. With ~20 live agents these spawns run continuously. Measured 2026-12-20 on the maintainer's machine: 0.21 s CPU and ~347 MB max RSS per call for dev3's own part, before the user's own statusLine even runs.

## Investigation

Two costs, both unrelated to the statusline work itself (~10 ms, ~37 MB):
1. `main.ts` called `detectContext()` (and `resolveSocketPath()`, which calls it again) before dispatching. From a task worktree that parses the project's whole `tasks.json` (28 MB on that machine): ~0.1 s and ~260 MB.
2. Module load: a `bun build --compile` binary without `--splitting` inlines dynamic imports, so the whole ~1000-module bundle (headless server included) is parsed on every run: ~0.1 s and ~90 MB versus a ~28 MB empty-binary floor. A lean entry alone only reached 0.07 s / 79 MB.

## Decision

- `src/cli/entry.ts` is the compiled entry. For exactly `statusline`, `statusline --account` and `statusline --capture-only` (`statusline-argv.ts`, the three commands `rate-limit-monitor.ts` writes) it imports only the epipe guard and `commands/statusline.ts`; everything else does `await import("./main")`, which is unchanged and still the source entry for `bun src/cli/main.ts`.
- `scripts/build-cli.ts` `cliCompileArgs()` compiles it with `--splitting`, so dynamically imported modules become chunks loaded on demand. The packaged e2e scripts use the same function.
- `main.ts` dispatches `statusline` before context detection too, for the non-fast-path spellings.
Result: 0.01 s / 38 MB for dev3's part; every other command 0.1 s / 87 MB → 0.06 s / 62 MB.

## Risks

`--compile --splitting` changes how every packaged command loads its code. Verified on macOS with the packaged loopback and `dev3 remote` e2e scripts; Windows is covered by `windows-conpty-package.yml` (`src/cli/entry.ts` and `scripts/build-cli.ts` are in its scope). A command reachable only through `entry.ts` that forgets to go through the router would skip its guards; `cli-startup-graph.test.ts` pins the entry's static graph to the argv check.

## Alternatives considered

- Precomputed file written by the app: the payload comes from Claude per call and the user's own statusLine must still run, so it saves nothing at startup and breaks the app-not-running case.
- Rate-limiting or caching the refresh: the visible line must reflect every payload; skipping calls changes behaviour.
- A separate tiny statusline binary: another ~60 MB executable to ship and sign, and the settings file the app writes would change for every running agent.
- `--bytecode`: rejected by the build today (top-level await in the CLI graph).
