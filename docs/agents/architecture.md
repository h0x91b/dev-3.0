# Architecture guide

Read before changing processes, RPC, state, board views, process spawning, tmux or project scripts. Always-on rules are in `AGENTS.md`; vocabulary is in `docs/glossary.md`. Read the glossary entry before touching a feature it names: several terms look like a status or a column and deliberately are not. Windows is the youngest platform (native terminal backend only, unsigned builds): expect rough edges there.

## Two processes

- **Main** (`src/bun/index.ts`) runs in Bun through the Electrobun APIs (`BrowserWindow`, `Updater`, `Utils`): creates the window, owns the lifecycle.
- **Renderer** (`src/mainview/`) is a React app bundled by Vite: entry `src/mainview/main.tsx`, root component `src/mainview/App.tsx`.

## RPC

Renderer and main talk over Electrobun's RPC bridge on the desktop and over a browser transport in remote mode. The schema is `AppRPCSchema` in `src/shared/types/rpc-schema.ts` (channels `bun` and `webview`); callers import it through `src/shared/types.ts`.

- **Request/response:** `api.request.<method>(params)` returns a Promise. Its timeout is `RPC_TIMEOUT_MS` in `src/mainview/rpc.ts`.
- **Handlers:** `src/bun/rpc-handlers/`, one file per domain. List the directory; do not trust an inventory. `src/bun/rpc-handlers/shared.ts` and `src/bun/rpc-handlers/shared-pure.ts` are cross-domain helpers, not domains. `src/bun/rpc-handlers.ts` is a barrel that merges the domains into one `handlers` object. A new handler goes into the domain that already owns its data; a new domain gets a new file plus a line in the barrel.
- **Push:** main calls `pushMessage?.("eventName", payload)`; `src/mainview/rpc.ts` dispatches it as a `CustomEvent` (`rpc:taskUpdated`), consumed with `window.addEventListener()`.

## State

React `useReducer`, no external state library. `useAppState()` in `src/mainview/state.ts` owns routing, project and task lists and UI flags. Components fetch or mutate through `api.request.*`, then `dispatch()`; push listeners dispatch too.

## Board views and extensions

**Cordis** (npm `cordis`) is the plugin runtime: a plugin gets a context `ctx`, registers what it contributes and uses host services such as `ctx.board`; unloading it removes everything it registered. React still renders.

`BoardHost` (`src/mainview/board-views/`) owns the board's data, filter and actions, and renders the selected view. Every view (`builtin:kanban`, Table, Tree, Attention, third-party extensions) registers the same `BoardViewDef` into the `BoardViewRegistry` and reads the board only through `ctx.board` (`BoardService`).

- **Kanban is the fallback view**: always on, cannot be disabled, shown when another view fails. How cards behave is changed through `BoardCardBindings` (`src/mainview/board-views/BoardTaskCard.tsx`) and the filter through `useBoardFilter`, never through props threaded into `KanbanColumn`.
- **`ctx.board` is a public API.** A breaking change to `BoardService` or `BoardViewDef` bumps `EXTENSION_API_VERSION` (`src/shared/extensions.ts`) and updates `docs/extensions.md` plus `examples/board-view-extension/` in the same commit.
- Extensions load through `getExtensionSource` → blob module → the import map in `src/mainview/index.html` (`src/mainview/plugins/runtime.ts`). Install and trust are desktop-only. Update `docs/extensions-platform.md` when a phase of the platform effort moves.

## Renderer assets and build

- Vite builds `src/mainview/` into `dist/`; Electrobun copies that into `views/mainview/` (`electrobun.config.ts`).
- On the `dev` channel the main process probes for a Vite server **only on the task's `$DEV3_PORT1`** (`src/shared/vite-dev-server.ts`, `src/bun/main-view-url.ts`). Without a task port there is no probe and the window loads the bundled `views://` assets. Never hardcode a port: a fixed one is shared by every app on the machine (`decisions/2026/11/05/vite-dev-port-from-task-pool.md`). The mechanism existing in code does not permit running a Vite watch or HMR loop.

## Dropped files

WKWebView does not expose host paths on drag-and-drop. Dropped files are uploaded into the task worktree (up to 100 MB each) and pasted as worktree-relative paths (`decisions/2026/04/16/worktree-uploaded-dnd-files.md`).

## Spawning processes

Import `spawn` / `spawnSync` from `src/bun/spawn.ts`; never call `Bun.spawn` or `Bun.spawnSync`. A macOS `.app` inherits a minimal PATH. We patch `process.env.PATH` at startup, but `Bun.spawn` without an explicit `env` ignores the patch; the wrapper always passes `{ ...process.env, ...opts.env }`.

## tmux

Only the `tmux` singleton from `src/bun/tmux/` may run tmux. The module owns binary and shim selection (`src/bun/tmux/binary.ts`), the socket, every `-F` format declaration (`src/bun/tmux/formats.ts`: TAB-separated, one parser) and `dev3-*` session naming (`src/bun/tmux/session-names.ts`; never recompute a name inline). A bare PATH `tmux` may differ in version from the server, which breaks every command.

- A missing subcommand means a typed method **plus its unit test** in `src/bun/tmux/client.ts`, not a raw spawn at the call site.
- Handler tests mock the singleton, the way they mock `rpc.ts`; the client's own tests inject a fake spawn.
- No automated guard exists, on purpose: review enforces it (`decisions/2026/07/19/deep-tmux-client.md`).

## Project scripts

Free-form shell, set in Project Settings (`src/mainview/components/project-settings/ConfigForm.tsx`), stored on `Project` in `projects.json`, saved by `updateProjectSettings` (`src/bun/rpc-handlers/settings-config.ts`).

| Field | Runs |
|---|---|
| `setupScript` | after a new worktree is created for a task |
| `devScript` | on dev-server start, from the CLI or the UI (`src/bun/rpc-handlers/tmux-pty/dev-servers.ts`; tmux or native, by the task's backend) |
| `cleanupScript` | before worktree removal, after `completed` or `cancelled` |

## Key files

- `electrobun.config.ts`: app name, identifier, build copy rules
- `vite.config.ts`: root `src/mainview`, output `dist/`
- `tailwind.config.js`, `src/mainview/index.css`: design tokens and their mapping
- `tsconfig.json`: strict, ES2020, bundler resolution
- `src/shared/types.ts`: the barrel over `src/shared/types/`; `Task` and `Project` are in `src/shared/types/task.ts` and `src/shared/types/project.ts`, `STATUS_COLORS` in `src/shared/types/task-status.ts`
- `src/mainview/keymap.ts`: every app-level shortcut
- `src/shared/agent-skill-content.ts`: the protocol shipped to agents
- `src/shared/cli-exit-codes.ts`: the CLI exit-code contract
- `.github/workflows/`: what CI really runs, the sharded test job included

## Dependency docs

`vendor-docs/electrobun/` and `vendor-docs/ghostty-web/` are local markdown. For Bun fetch `https://bun.com/docs/llms-full.txt` (see `vendor-docs/bun/README.md`). Check them before writing code against a dependency; do not guess APIs from memory.

## Landing page

`docs/` is served by GitHub Pages at `https://dev3.h0x91b.com/` (`docs/CNAME`; the old `h0x91b.github.io/dev-3.0/` redirects). Source: `docs/index.html`, screenshots in `docs/screenshots/`.
