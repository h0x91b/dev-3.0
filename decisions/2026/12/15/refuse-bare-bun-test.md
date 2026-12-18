# Refuse a bare `bun test` instead of sandboxing it

## Context
An agent ran `bun test src/cli` in a worktree. Bun's own runner reads none of the three Vitest configs, so `configureTestIsolation` never ran and `HOME` stayed the developer's real one. Within three seconds the live `~/.dev3.0/projects.json` and `virtual-projects.json` were gone and `settings.json` was deleted; the app showed an empty board and later rewrote settings with defaults. The hourly `projects-last-known-good.json` copy from #1620 is what restored the board.

#1620 closed the other way past the sandbox, an inherited `DEV3_HOME` (`decisions/2026/08/31/default-deny-dev3-env-in-test-isolation.md`). Both fixes live in the Vitest configs, so neither covers a runner that skips them.

## Investigation
Each of the 95 `src/cli` test files was run alone under `bun test` with a throwaway `HOME` seeded with the three store files. Two files touched them: `import-current-session.test.ts` deletes `projects.json` and `virtual-projects.json` in `beforeEach`/`afterEach`, and `context.test.ts` deletes `settings.json` (`rmSync(SETTINGS_FILE, { force: true })`). Both are correct under Vitest, where `HOME` is the run sandbox.

Bun reads `bunfig.toml` only from the working directory, not from a parent. A preload in the root `bunfig.toml` aborted a run started from the repo root, but a run from `src/cli` loaded every suite.

## Decision
- `test-bun-runner-guard.ts` prints which command to use and exits 1. Five `bunfig.toml` files preload it: the repo root, `src/`, and the three Vitest roots (`src/bun`, `src/cli`, `src/mainview`).
- `requireTestSandbox()` in `test-isolation.ts` throws unless `DEV3_TEST_ROOT` is a `dev3-tests` run root and both `HOME` and the dev3 data root resolve inside it. Checking both matters: `context.test.ts` builds its paths from `HOME`, and `resolveDev3Home` reads `DEV3_HOME` first, so a redirected `DEV3_HOME` alone would pass with a real `HOME`. The two suites above call it at module load, and so does `context-virtual.test.ts`, which overwrote the live `virtual-projects.json` when every suite ran in one Bun process. A `bun test` started from a deeper directory (`src/cli/__tests__`) then leaves the three stores as they were.
- `src/cli/__tests__/bare-bun-test-guard.test.ts` spawns `bun test` from each of the five directories with a seeded fixture `HOME` and asserts the refusal and untouched stores. One more case starts from `src/cli/__tests__`, which has no `bunfig.toml`, and asserts a non-zero exit with the stores untouched, so the `requireTestSandbox()` backstop stays covered.

## Risks
A bare `bun test` started from a directory with no `bunfig.toml` (`src/cli/__tests__`, `src/bun/__tests__`, any deeper folder; `src/` itself is covered) still loads suites; only the three guarded suites refuse there. The `src/bun` suites were not audited under Bun's runner: they depend on `test-setup.ts`, which Bun does not load either. A new suite that deletes a store file unconditionally should call `requireTestSandbox()`.

## Alternatives considered
- Sandbox in the preload (call `configureTestIsolation`) and let the run go on: the suites are written for Vitest (`vi.hoisted`, module mocks, `setupFiles`, `globalSetup`), so a sandboxed Bun run still gives results nobody should trust. No suite in the repo uses `bun:test` any more, so refusing breaks nothing.
- A `bunfig.toml` in every `__tests__` directory: dozens of files to keep in step for a rare working directory.
- `requireTestSandbox()` in every suite that deletes under the data root: about a hundred files, most of which save and restore what they touch.
