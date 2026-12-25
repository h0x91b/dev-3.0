# dev3's own agent harness: Pi backend, Cordis frontend (H0 design)

> D1's placement superseded on 2026-12-24 by `decisions/2026/12/24/harness-worker-pool.md`: an account's chats run in several workers from one pool, not in one long-lived worker.

> n4 partly superseded on 2026-12-24 by `decisions/2026/12/24/harness-worker-silence-limit.md`: a silent worker is ended at 60 s, not at the second missed check, and its chats say so from 10 s.

> D5 partly superseded on 2026-12-22 by `decisions/2026/12/22/canary-dev3-agent-default.md`: the setting stays off by default except in Canary builds, and an explicit opt-out has its own file.

> Partly superseded on 2026-12-21 by `decisions/2026/12/21/chat-permissions.md`. Changing mode leaves pending approvals intact.

> Partly superseded on 2026-12-21 by `decisions/2026/12/21/harness-turn-recovery.md`. A missed heartbeat alone no longer evicts a live lock owner. Recovery now checks the newest turn and its progress.

> Partly superseded on 2026-12-12 by `decisions/2026/12/12/dev3-harness-is-a-launch-variant.md`: a dev3 task is now `agentId: "builtin-dev3"` in `tasks.json` (no `Task.agentHost`, no parallel `harness-tasks.json`, no seq aliases, no `harness-worktrees/` root for new tasks); D5's "off means hidden" stays, keyed on the agent id. D4's composer-owned account/model pick, H4b-0's Save & Start and the New Task "Runs in" control are superseded too.

Status: **Accepted (decided by the user on 2026-12-11).**
- **The user's own choices (2026-12-10):**
  - D1: the runner is the pi SDK inside dev3's bun process, against H0's recommendation;
  - D3: the approval policy;
  - D4: the output format, Markdown rendered by dev3 with no agent HTML;
  - D5: harness tasks are hidden while the setting is off.
- **Approved by the user on 2026-12-11:**
  - D1's placement: **one long-lived Worker per account**;
  - D1's packaging: **pi bundled as a lazily imported chunk**;
  - the design overall, including D5's storage: harness tasks in a parallel `harness-tasks.json` with their own
    worktree root.
- **Proposed by H0** and reviewed in <seq:2770>: the rest. Where a choice lists options, the recommended one is marked
  **(rec)**.

The packaging spike (D6, S0) comes first; if it fails, D1 is reopened. Track H lives in `docs/extensions-platform.md` (Phase 5).

## Context

Every Claude Code or Codex task keeps a process resident while idle, and hibernating is the only lever; that caps how
many agents a machine runs. Terminal UIs are poor at large text. The user's requirements for dev3's own harness:

- **One harness turn per user message**, then nothing task-specific stays resident. Memory is the main win.
- **tmux is optional.** The task UI shows with no agent running; a user may still open their own terminal.
- **The conversation is rendered by dev3 on Cordis**, extendable by plugins.
- **It ships behind a default-off setting** in Settings → Advanced Experience (not a feature flag) until complete.

Driving Claude Code or Codex per turn (`-p`) was rejected earlier: it loses their interactive features.

## Investigation

Verified against **pi 1.3.0** (`@earendil-works/pi-coding-agent`, brew), its bundled `docs/` and `dist/`, and live
runs on 2026-12-09 (RPC) and 2026-12-10 (SDK under **Bun 1.3.14**). Every run used an isolated agent dir and a local fake
OpenAI-compatible endpoint on 127.0.0.1, so there were no credentials and no network. The bash tool ran for real under a
dev3-style gate extension. Nothing was installed and no global config was touched.

### 1. One turn, resume, approvals, cancel

- **Modes** (`docs/cli-integration.md`, `docs/sdk.md`): print, json, rpc, and the SDK. The SDK doc names Bun as a
  supported host. `createAgentSession()` → `session.prompt()` resolves when the run is finished, retries included →
  `session.dispose()`.
- **Settle, not end:** `agent_end` can be followed by retries, compaction or queued work; `agent_settled` is final
  (`docs/rpc.md`). A prompt that an extension command or input handler consumes (`disposition: "handled"`) starts no
  run and emits no `agent_settled`. **Measured (SDK):** `/hello` handled by an extension command: `prompt()` resolved,
  0 events, 0 model requests. So the runner awaits `prompt()`, never `agent_settled` alone.
- **Resume:** with a session dir, the file is `<dir>/<timestamp>_<id>.jsonl`, and lookup is by the header's `id`
  (`SessionManager.findById`). **Measured:** three separate RPC processes on one id sent the model 2 → 6 → 10 messages.
  SDK turns resumed the same way.
- **Approvals:** plain pi never asks (`docs/security.md`). A `tool_call` handler can await `ctx.ui.confirm()`, and the
  host supplies the UI through `session.bindExtensions({ uiContext })`. Deny persists `toolResult.isError: true`.
- **Park:** a `tool_call` result `{ block: true, terminate: true }` ends the run only if **every** finalized result in
  the batch terminates (`dist/core/extensions/types.d.ts:1094`, `pi-agent-core/dist/agent-loop.js:466`). **Measured:**
  one gated call parks in 1 model request. A `read` and a gated `bash` in one batch made a second model request: the run
  went on.
- **Re-verified on pi 1.7.0 (2026-12-12)** through the built chunk and the account worker: every behaviour in this
  section and in the Appendix's containment table is a contract test in `src/bun/harness/__tests__/`, the hung
  `abort()` included.
- **Cancel:** `session.abort()`. In RPC, abort at 800 ms into a 3 s call persisted `stopReason: "aborted"`.
  **Measured (SDK): `abort()` never returns while an extension handler's promise never settles.** It was still pending
  after a 5 s grace period, with the turn stuck at `tool_execution_start`.
  *H2a:* a cancel can also land before any session exists: a fresh worker spends 0.2–0.5 s (seconds on a slow CI box)
  importing the chunk. The worker keeps an abort for a turn still loading pi and ends that turn `aborted` before it
  starts, so no model request and no tool runs (contract scenario `abort-cold`).
- A cancel can also be lost inside pi's own setup. `session.abort()` stops only a run that already exists, and pi
  clears an earlier request when the run starts. Extensions' `session_start` and `input` handlers run before that.
  The fix is structural rather than one patch per window: every turn loads dev3's cancel guard first
  (`cancelGuard` in `turn.ts`). Once the turn is cancelled, the guard:
  - blocks every `tool_call`;
  - aborts the run at `agent_start`, before its first model request.

  The turn also stops before `prompt()` if the cancel landed during `session_start`. Contract scenario
  `abort-setup` holds `session_start`, `input` and `before_agent_start` open and cancels inside each: 0 model
  requests and no tool.
- A handler there that never settles would hold the turn forever, because `session.abort()` returns at once before a
  run exists. So a cancel, and a wall or idle deadline (which cancels), now waits for the turn itself to stop, not
  for `abort()`. Past the grace period the turn is `interrupted` and its worker is recycled. Contract scenario
  `abort-hung-setup` covers a cancel, the idle deadline and the wall deadline against a `session_start` or `input`
  handler that never settles. Before this fix, all four were still unresolved after 30 s.

### 2. Transcript on disk

Pi's session is JSONL: a `session` header (`version: 3`), then a tree of entries (`docs/session-format.md`).
Compaction keeps every original entry. **Pi rewrites the file in place** when it migrates an older header version
(`dist/core/session-manager.js:722`).

### 3. dev3 today

- Every text a task's agent receives goes through `deliverAgentPrompt` (`src/bun/agent-prompt-delivery.ts`), which has
  tmux and native arms. Status comes from hooks; for pi that is `src/shared/pi-status-extension.ts` → `dev3 hook pi`.
- pi reads dev3's skills from `~/.agents/skills/`. That includes the full `dev3` skill, which has the tmux, pane, peek
  and hibernate sections.
- dev3's main process installs `uncaughtException` and `unhandledRejection` handlers that log and keep running
  (`src/bun/index.ts`).
- Markdown already renders through Streamdown 2.5.0 in `MarkdownContent` (`src/mainview/components/pr-review/markdown.tsx`):
  - URLs are hardened, with a scheme allowlist in `safeLinkHref`;
  - `remarkHtmlAsText` keeps raw HTML literal;
  - relative URLs are nonce tokens;
  - disk images go through `readFilePreview`;
  - Mermaid is supported.

  See `decisions/2026/08/13/streamdown-markdown-mermaid.md` and `decisions/2026/08/17/relative-markdown-urls-are-nonce-tokens.md`.
- `experimentalAgentTraffic` is the precedent for a setting that "leaves no trace" while off.
- "Runtime" is already a glossary term (the lifecycle phase) and a persisted field, `Task.runtimeState.runtime`.

### 4. Memory (tables in the Appendix)

- Claude Code idles at a median footprint of about 340 MB per task; 24 tasks sum to 20.9 GB RSS.
- In-process, the pi SDK adds:
  - about 114 MB of footprint to a bun process after the first turn;
  - 161 MB after 600 sequential turns;
  - 298 MB with 24 tasks running concurrently.
- The **JS heap stays flat** (27–30 MB over 1 400 turns), so `dispose()` releases each session. The RSS growth is
  native high water that bun keeps. Recycling a Worker releases it (239 → 74 MB).
  *H2a re-measured this on 1.7.0, through the worker, with a new session every turn:*
  - after a full GC that also lets finalizers run, every turn's session is collected;
  - the live object count stays within 0.3 % over 200 turns, while the heap goes from 28 to 36 MB;
  - a single GC without that pause shows 29 → 78 MB, which is JIT code and garbage not yet collected, not retention.

  The memory regression check therefore asserts two things: that sessions are collected, and that the object count
  stays flat. It never asserts heap MB. A deliberate leak trips the check: 150 live sessions and 5× the objects.
  The object threshold is 10 %: without a leak a loaded CI box drifts up to ~4 %, and the leak control in the
  contract suite (`memory-leak`) grows ~50 % in 20 turns.
- An in-process turn costs 32–37 ms of overhead, against 230–320 ms of startup for an RPC child.
- A 39 MB session peaked at about 470 MB during its run. In-process, that peak lands in dev3's process.

### 5. In-process containment (table in the Appendix)

- Throws are survivable.
- **`abort()` hangs forever** behind a never-settling extension promise.
- A synchronous spin freezes the host event loop, unless it runs in a Worker, where `terminate()` ends it.
- `createBashTool(cwd, { spawnHook })` sets bash's env per task.
- `new Worker(url, { env })` gives each account its own `process.env`.
- pi still reads `process.env.PI_CODING_AGENT_DIR` (`getAgentDir()`) in places the SDK option does not reach: MCP
  config and OAuth tokens, the MCP log, auth and model store defaults, and the crash log.
- **The SDK trusts the project by default:**
  - `SettingsManager.fromStorageWithPaths` uses `projectTrusted ?? true` and reads the project's `.pi/settings.json`
    in its constructor (`dist/core/settings-manager.js:238-240`);
  - `resolveProjectTrust` acts only on a `reload()` that receives it (`dist/core/resource-loader.js:362-365`);
  - the CLI modes skip unresolved project resources instead.

### 6. Packaging (measured 2026-12-10)

- `@earendil-works/pi-coding-agent@1.3.0` is on the Artifactory mirror (tarball 200); the mirror's latest is 1.6.1.
- The installed tree is about 148 MB, or 25 MB as a tar.gz.
- `bun build dist/index.js --target=bun` produces **one 11.9 MB file (2.1 MB gzipped)**. *Superseded on 2026-12-11 by the S0
  spike (<seq:2786>, caveat 1): `bun build` cannot build the chunk. Bun 1.3.14 emits an undeclared `Type2` for pi-ai's
  `Type` re-export in 5 of 6 builds, so extensions importing `Type` fail to load; the chunk is built with esbuild, with
  the adjustments recorded in `decisions/2026/12/12/pi-harness-chunk-build.md`.* It ran a full turn from a
  directory with no `node_modules`.
- File extensions in that bundle fail **silently**: jiti cannot find `typebox`, and the error lands in
  `getExtensions().errors`. With `--define PI_BUNDLED_NODE=true`, pi switches to its own embedded virtual modules, and
  a TypeScript extension loaded and ran.
- Not yet tried from the bundle: the WASM paths (photon image resize, `quickjs-wasi` for codemode), and Electrobun's
  own build.
- For scale, dev3's installed `.app` is 351 MB.

### 7. FreeHand lessons that apply

From <seq:2734>:
- Describe the environment instead of prescribing workflow.
- Give the model a meter (turn, context, cost).
- Boundaries belong to the environment, not to per-action prompts.
- History is a file in the provider's format.

## Decision

### D1. Runner: the pi SDK inside dev3's bun process (decided by the user)

**Where in the process.**
- A. The main thread: lowest footprint, measured at 161 MB after 600 turns. One stuck extension freezes dev3's whole
  event loop, and a hung `abort()` leaves no recovery.
- **B. One long-lived harness Worker per account (rec).** Still in-process. The main thread never imports pi. A hang is
  ended by `terminate()`. The memory high water is released by recycling the worker (239 → 74 MB). The `env` option
  gives each account its own `PI_CODING_AGENT_DIR`, which closes review I1 without mutating `process.env`. The cost is
  higher than A (239 MB) and terminating kills every live turn in that worker.
- C. A Worker per turn: 246 ms per turn, and RSS kept rising (416 MB after 50 turns).

**A turn**, all inside the account's worker:
1. Take the task lock (below).
2. `SessionManager.findById` then `open`, or `create(cwd, dir, { id })` (D2).
3. Build every service explicitly from the account dir:
   - `ModelRuntime.create({ authPath, modelsPath })`;
   - `SettingsManager.create(cwd, agentDir, { projectTrusted: false })`. *Found in H2a: every `reload()`, an
     extension's `ctx.reload()` included, rebuilds settings from disk and drops `applyOverrides`, so the runner re-applies
     its overrides after each reload (`pinSettingsOverrides` in `src/bun/harness/turn.ts`).*
   - `DefaultResourceLoader({ cwd, agentDir, settingsManager, appendSystemPrompt, skillsOverride,
     additionalExtensionPaths, extensionFactories })`.

   The `extensionFactories` are dev3's own extension plus `createMcpExtension()`, `createCodemodeExtension()` and
   `createToolSearchExtension()`, because the SDK, unlike the CLI, does not add them (`docs/sdk.md`). MCP servers
   therefore connect on every turn's `session_start`. Then `reload({ resolveProjectTrust })` (Trust, below). Any
   `getExtensions().errors` fails the turn visibly.
4. `createAgentSession({ cwd, agentDir, … })` with a `createBashTool(cwd, { spawnHook })` that sets the task's whole
   env: `DEV3_TASK_ID`, the account's variables and dev3's patched `PATH`.
5. `bindExtensions({ uiContext })`, with dev3's host UI for confirm and select. *H2a binds `{}`: headless, extensions
   get pi's no-UI defaults until H4b supplies the host UI.*
6. `subscribe` → stream to the renderer.
7. Await `prompt()` under the deadline.
8. Emit `session_shutdown` (bounded: 5 s, `SHUTDOWN_GRACE_MS`), then `dispose()`, then release the lock. pi's own
   teardown does the same; without the event the MCP extension, which connects on every turn's `session_start`, would
   leave its connections and stdio servers alive in the long-lived worker. *H2a: an interrupted turn closes its session
   in the background instead of waiting.*

Nothing task-specific outlives the turn: the model runtime, loader, session and listeners are all per turn. Only module
code stays: pi itself, and extension factories, which pi caches per cwd and clears when the cwd changes.

**Containment.**
- **Deadlines:**
  - **Wall deadline:** every turn has one, measured in hours.
  - **Idle deadline (DW5):** it counts only while **no tool is running** and no model event arrives. A running tool is
    activity, so `dev3 task move --status completed` and other blocking CLI calls (up to 10 min) never trip it; a
    tool's own limit is its timeout.
  - **On expiry:** `abort()` with a grace period. If `abort()` does not return (measured), the runner disposes without
    awaiting, marks the turn `interrupted`, and recycles the worker once it has no other live turn.
- **Heartbeat (n4):** the worker stamps its own clock every second and reports it. The host judges silence by those
  stamps after it has drained its queue, and acts only after two consecutive misses (≥ 10 s). That way a freeze of
  dev3's own main thread cannot convict a healthy worker. *H2a:* the host counts the messages that arrive between two
  checks (any message counts) rather than reading the stamps. A frozen host drains its queue before the next check,
  which comes to the same thing. While the worker loads code (the chunk, a turn's extensions), silence ends it only
  after `loadWindowMs` (Risks, "Loading code blocks the worker"). A confirmed hang terminates the worker, and every live turn
  in it becomes `interrupted` with a "Continue" action.
- **Errors:** per-turn `try/finally`, the worker's `onerror`, and dev3's existing process handlers keep the app alive.
- **Memory (n2):**
  - **Idle timeout:** a worker with no live turn is terminated after a few minutes, so between bursts the cost
    returns to the floor. Measured: 74 MB footprint for the process after a recycle, against 239 MB.
  - **Busy worker:** it is recycled after M turns, at its next idle moment.
  - **Thresholds:** footprint is per process and cannot be attributed to one worker. Any threshold therefore reads the
    whole process and triggers recycling of idle workers first.
  - *H2a's numbers* (`DEFAULT_WORKER_POLICY`, `DEFAULT_TURN_DEADLINES`):

    | Setting | Value |
    |---|---|
    | idle timeout | 5 min |
    | turns before recycling | 200 |
    | heartbeat check | every 5 s; two silent checks in a row convict the worker |
    | load window | 120 s of silence while the worker loads code |
    | wall deadline | 4 h |
    | idle deadline | 10 min |
    | abort grace | 10 s |

    H2a sets no footprint threshold. Footprint cannot be attributed to one worker, and RSS never drops in place, so
    H2a recycles only by turn count and idleness. H6 measures whether a threshold is needed. An account whose agent
    dir or env changes gets a new worker; the old one finishes its live turns first.

**Trust (W3, DW1).** The SDK defaults to *trusted* (Investigation §5), so the safe default is explicit in two places.
- **The settings manager** is constructed with `projectTrusted: false`, so the project's `.pi/settings.json` is not
  read at construction.
- **`resolveProjectTrust` goes to every `reload()`:**
  - `false` for a `foreignCode` task, so the branch's `.pi/extensions`, `.pi/mcp.json` and `.pi/settings.json` never
    load;
  - otherwise the account's saved pi decision, defaulting to `false`, because nobody can answer a prompt.
- **No other path builds a session.** The runner never calls `createAgentSession` without its own loader and settings
  manager.
- **What a turn takes from the account dir (fixed 2026-12-12, review 2591).** Project trust gates only `<cwd>/.pi`;
  pi also reads the agent dir, `~/.dev3.0/harness-accounts/<id>/`, which any agent of that account can write, with no
  consent. Code from there would run in every later turn of that account, `foreignCode` included. A turn now reads:
  - *Nothing that loads or runs code.* `harnessLoaderSources` (`turn.ts`) sets `noExtensions`, `noSkills`,
    `noPromptTemplates` and `noThemes`, so dev3's explicit `extensionPaths` is the only extension source, a trusted
    project's included. The settings manager is built over pi's `FileSettingsStorage` wrapped by `withoutCodeSettings`
    (`account-dir.ts`), which hides `packages`, `extensions`, `skills`, `prompts`, `themes` and `npmCommand` in both
    scopes before pi parses them: pi resolves packages from the raw scopes, and an `npm:` package not installed makes
    it run `npmCommand` (`npm root -g`) on every reload, `PI_OFFLINE` or not, before `noExtensions` filters anything.
    A write pi makes keeps those keys in the file. The MCP extension gets `loadConfig: NO_MCP_CONFIG`, so neither the
    account's nor the project's `mcp.json` spawns a server; MCP comes back as a list dev3 asks consent for, in the
    trusted tier (H5). A `"!command"` value in `auth.json` or `models.json` (pi runs it to resolve a key or header)
    refuses every runtime the worker builds, with an error naming the file and key: `createAccountRuntime`
    (`account-dir.ts`) runs `configCommandRefusal` before each `ModelRuntime.create` (the turn, the model list and a
    sign-in). Listing models resolves `auth.json` keys at create, outside any turn. A file that does not parse as
    strict JSON is refused too, never skipped: pi reads `models.json` with comments and trailing commas, so a lenient
    file could hide a command dev3 never checked. dev3's own sign-in writes strict JSON and never a command; the fix
    is to correct the file or remove it and sign in again. Sign-out needs no runtime: on a refused account it drops
    the provider's entry from a strict-JSON `auth.json` itself (`signOutWithoutRuntime`, as pi's logout does), so a
    listed provider whose own entry carries the command is cleared from Settings (review 2591 C-N2). A refusal left in
    another entry or `models.json` comes back as the sign-out's error. The write never follows a link: a symlinked
    `auth.json` is refused, and the temp file is a random name opened `O_EXCL` (review 2599 W1, N1). The check runs when a runtime is built, so a write during a
    turn is seen by the next one (pi caches `auth.json` after its first read; not verified end to end).
  - *No `SYSTEM.md` or `APPEND_SYSTEM.md`.* `systemPrompt: ""` stops pi discovering `<agentDir>/SYSTEM.md` (or a
    trusted project's), which would replace pi's base prompt, and `appendSystemPrompt` is never undefined, which stops
    `APPEND_SYSTEM.md`; dev3's own text goes in through `appendSystemPrompt`, as before.
  - *Prompt text it keeps, on purpose.* The account's `AGENTS.md`/`CLAUDE.md` (see below) is where a user gives this
    account standing instructions, the twin of `~/.claude/CLAUDE.md` for a terminal agent. `~/.agents/skills` is
    where dev3 installs its own skills, shared with the terminal agents; `~/.claude/skills` and the checkout's
    `.claude/skills` load too (`harness-loads-claude-code-files`). Both are writable by any same-user agent,
    review tasks included, and so are an accepted prompt-injection persistence surface: prompt text runs nothing by
    itself, and the terminal agents read the same places.
  Contract scenario `account-dir-resources` (each of the above fails it when removed; a control runs the same files
  through pi's unwrapped storage and MCP loader and must fire both) and `account-env-spawn`.
- **The contract test:** H2a runs a `foreignCode` worktree carrying `.pi/extensions` and `.pi/settings.json`, and
  proves neither loads, also after an extension calls `ctx.reload()`.

`AGENTS.md` and `CLAUDE.md` context files load regardless of trust in pi. *H2a:* dev3 keeps that for the user's own
code, but a `foreignCode` turn drops the context files inside the worktree (`contextFilesFor` in `turn.ts`): someone
else's branch must not write this agent's instructions. The account's own file (its agent dir) and any above the
worktree still load; the agent can still read the branch's files as data with its tools.

**Worker env (n1).** The worker's env is dev3's **patched** `process.env` (the PATH that `src/bun/spawn.ts` relies
on) plus the account's variables. MCP stdio servers and extensions' own spawns inherit it. Bash additionally gets the
task's variables through its `spawnHook`. *H2a:* under Bun 1.3.14 a Worker's `env` reaches only its JS `process.env`:
the sync `child_process` calls and `Bun.spawn`/`spawnSync` without an `env` hand children the app's OS env. The
worker patches those five to default to its own env before pi loads (`worker-spawn-env.ts`), for what an extension
spawns. pi's own `!command` config values went through them too until review 2591; the worker now builds no runtime
for an account that has one. The async `child_process` calls already inherit.

**Packaging and version (I3).**
- `@earendil-works/pi-coding-agent` is an exact-version dependency (no `^`). It installs through the Artifactory
  mirror via the repo's `.npmrc`; mirror URLs are scrubbed from `bun.lock`. Pick a release at least two weeks old,
  because fresh tarballs can 403 there. *H2a picked **1.7.0** (2026-11-27) and re-ran S0's packaged probe on it.*
- **Privacy (AGENTS.md telemetry).** Every account worker gets `PI_TELEMETRY=0`, `PI_OFFLINE=1` and
  `PI_SKIP_VERSION_CHECK=1`, and every turn `enableInstallTelemetry: false` (`src/bun/harness/privacy.ts`, guarded by
  `harness-privacy.test.ts`). pi 1.7.0 removed install telemetry altogether; the flags stay so a pi change cannot turn it
  back on. `PI_OFFLINE` also stops pi's remote model catalog refresh: models come from pi's built-in list and the
  account's `models.json`.
- A pi upgrade is a dev3 release.
- **Every user pays the size (DW2),** setting on or off. Options:

  | Option | Cost |
  |---|---|
  | **A. Bundle pi as a separate chunk (rec)** | Built with `PI_BUNDLED_NODE=true`, imported only by the harness worker: +11.9 MB on disk, about +2.1 MB compressed per download (measured), about 3 % of the 351 MB app. While the setting is off it is never imported: no memory and no CPU, only bytes on disk |
  | B. Download pi on first enable into `~/.dev3.0` (versioned, hash-verified) | No size cost, but a second update channel; enabling fails offline and behind registries like this machine's mirror |
  | C. Ship pi's `node_modules` tree | 148 MB (25 MB compressed), for no gain over A |

- **The packaging spike, S0, runs before H1** (D6). It builds that chunk inside Electrobun's build, starts a worker from
  the **packaged** `.app`, and runs the fake-endpoint turn with an extension, an image and codemode. If it fails, D1 is
  reopened before any harness data model ships.
- The user's own `pi` on PATH (the terminal pi preset) is unrelated and never opens harness transcripts.
- pi declares `node >= 22.19`. Bun ran every scenario here. MCP, codemode, OAuth and images are untested under Bun.

**Trusted tier in-process.** The user's enabled pi extensions are passed as `additionalExtensionPaths` to the worker's
resource loader and loaded by pi's jiti. They run with the worker's rights, which are dev3's process rights. Consent
says so.

**Lock (W9).** `harness/<taskId>/run.lock` holds `{ pid, instance, runId, startedAt }` and is created exclusively.
Liveness is the pid being alive plus a heartbeat mtime. A stale lock is taken over and noted in the ledger. Only the lock
holder drains the task's on-disk message queue, so two dev3 instances never write one session tree.

**dev3 quit, update or crash (W4).** In-process there is no runner to detach: every live turn dies with dev3. Options:
- (a) a detached host: impossible without returning to a child process;
- **(b) Defer (rec):** quit and the updater wait for live turns, with a "Quit anyway";
- (c) Accept: interrupt and resume.

(b) and (c) together: whatever still dies is marked `interrupted` in the ledger. The transcript shows its dangling tool
call as "interrupted", not as an error (N8). A dev3 crash takes every live turn with it.

### D2. Transcript: pi's own JSONL in a new dev3-owned path

| Option | Trade-off |
|---|---|
| **A. `<projectDataDir>/harness/<taskId>/` (rec)** | Survives the worktree, one place per task, independent of account switches |
| B. pi's default `~/.pi/agent/sessions/--<cwd>--/` | Keyed by the worktree path, which dies with the task; split per account |
| C. Inside the worktree | Destroyed at completion |
| D. A dev3-normalised copy next to pi's file | Two sources of truth |

The folder holds pi's `<timestamp>_dev3-<taskId>.jsonl`, dev3's `runs.jsonl` and `run.lock`. The ledger is
append-only, one record per turn: id, start, end, outcome, pi version, session header version, and the pending approval
or question. It is a **new parallel path** resolved through `projectDataDir()` (`src/shared/project-storage.ts`). By
default that is `~/.dev3.0/data/<slug>/` under the frozen `projectSlug()`. Under in-project storage it is
`<project>/.dev3/data/`, and the storage switch's tree copy carries it along. Nothing existing is moved or renamed.

*H2a (built).* `harnessTaskDataDir()` names the folder, and `runHarnessTaskTurn` (`run-turn.ts`) is the single entry
point: take the lock, write the ledger, run the turn, release the lock. It refuses while the setting is off, before
anything is created on disk.
- **The ledger, `runs.jsonl`:**
  - a `run-start` record (run id, pid, dev3 instance, pi version) is written before the turn, so a newer pi that dies
    mid-turn still makes an older one refuse the session;
  - a `run-end` record (outcome, stop cause, error, pi version, session header version) is written after it;
  - a `lock-takeover` record notes a stale lock that was taken over.

  Each line is one `appendFileSync`. Readers skip a torn line, and a writer that finds one starts a new line, so the
  torn line never swallows the next record. A `run-start` with no end is a turn that died with dev3, and the next
  run closes it as `interrupted`. A `run-end` that cannot be written (a full disk) leaves the turn's result intact:
  the next run closes it the same way. An `ask_user` question the turn ended on is in its `run-end` (H4b-1); the
  parked batch is its `parked` (H4b-2a), with the worktree and its commit at parking time.
- **The lock, `run.lock`:** one turn per task across every dev3 on the machine.
  - It is created by `link()` from a complete temp file.
  - It is live while its pid lives and its mtime is fresh: the holder touches it every 10 s, and it is stale after
    60 s.
  - A random instance id per dev3 process stops a reused pid from passing as the holder.
  - A stale lock is renamed aside and checked before it is replaced, so two dev3s taking it over at once cannot both
    win. That rename touches only this lock, in this new folder, which no older dev3 reads, so it is not the kind of
    rename AGENTS.md's on-disk rules forbid.
  - A lock that vanished or that another dev3 just took over is looked at again, never removed: an unreadable stale
    lock whose moved-aside copy is readable belonged to a newcomer and is put back.
  - A moved-aside lock keeps its old mtime, so another dev3's sweep of crash leftovers may delete it before it is
    read. The taker then starts over instead of guessing what it moved (a contender crashed on this under load).
  - A holder whose touch finds someone else's lock aborts its turn: it no longer owns the task.
  - Release survives another dev3 moving the lock aside mid-release: it removes its lock, then any moved-aside copy
    of it (so a pending put-back fails, which the evictor tolerates), then looks once more for a put-back that
    already landed. A finished turn neither throws nor leaves the task busy for a stale window.
  - Taken only by the module instance the host marked at boot (`markDev3HostThread`, from `configureHarnessRuntime`):
    a harness worker importing the module would be another instance with the same pid. Not `isMainThread`, because
    Electrobun runs the whole desktop app inside a Worker (that check refused every desktop send).
  - A second turn on a busy task throws `HarnessTaskBusyError`.

**Versions (W8).** The writer is the pi that dev3 embeds, so an older dev3 means an older pi.
- **The runner** refuses to open a session whose header version is newer than its pi's, or whose ledger names a newer
  pi. An old pi can therefore never migrate a newer file.
  *H2a:* both checks run in the worker before `SessionManager.open()` (`versions.ts`). A refused turn has outcome
  `refused`, records no pi version and leaves the file byte-identical.
- **The reader** renders known entries and shows unknown ones as generic blocks. A newer header version is read-only,
  with "Update dev3 to continue".

**Retention (N9).** The folder is deleted with the task, kept on complete and cancel, and indexed by the conversation
archive (H4c). *Built: see `decisions/2026/12/12/dev3-conversation-retention.md`, which adds doctor's view and orphan prune.*

### D3. The lifecycle without a pane

- **Status** comes from `session.subscribe` events, with no hook round trip:

  | Event | Column |
  |---|---|
  | A turn starts | `in-progress` |
  | `prompt()` resolves | `review-by-user`, also with Automatic AI Review (decision A below) |
  | A parked approval or question | `user-questions` |
  | Error, deadline or interrupt | `user-questions` + attention |

- *H4a-1 (built):* `harness/board.ts` maps a turn's start and end onto the terminal hooks' table
  (`getAgentHookTargetStatus`); `harness-turn-status.ts` applies it inside the task's `agentPromptLedger` queue with
  `ifStatus` and no questions badge, and raises attention (`turn-attention.ts`, shared with the CLI) with the reason
  when a turn ends on a stop cause, an interrupt, a refusal or an error. `HarnessConversations` chains each task's
  moves, so an end never lands before its start. A card left in `in-progress` with no turn running here or under a
  live `run.lock` is put right from the ledger: at boot (`rehydrate.ts`) and when the view opens (an unended run →
  Has Questions with attention, an ended one → Your Review, none ever → Has Questions). **Decision A (coordinator,
  2026-12-12):** a turn's end goes to `review-by-user` even with Automatic AI Review on, because no harness reviewer
  exists and a terminal column agent cannot run in a harness task (`launchLifecycleColumnAgent` refuses one, review
  2565 W1); revisit when a harness reviewer exists. **Decision B:** start parks the card in Has Questions without
  attention; since H4a-2 the description then goes out as the first turn through the inbox. The fullscreen shortcut
  ignores a harness task's route (`isTaskTerminalRoute`). Known gap: attention raised at boot reaches the OS
  notification but no badge, because badges are renderer state fed only by live pushes (as for terminal tasks).
- **Approvals (policy decided by the user).** The default is **never ask**, as upstream pi does. Opt-in "ask for
  destructive tools" (it reads MCP-style `annotations`) uses the hybrid: a short live `confirm` through the host UI, then
  park. Options: never ask, always wait live, always park, **hybrid (rec, accepted)**.
  - Parking blocks **every** call in the batch with `terminate` (W1).
  - On approval, the next turn's dev3 extension runs the approved call itself (DW4). It does not wait for the model to
    re-issue an identical call.
    - **Transcript shape:** the parked call already has its `toolResult` (blocked, `isError`), so the outcome is **not**
      a second result for that `toolCallId`; that would break the provider's tool_use/tool_result pairing. Instead it
      is a custom message (`customType: "dev3.approvedCall"`, via `sendMessage`), carrying the tool, its arguments,
      who approved it and when, and the output. It enters the next turn's context ahead of the user's text.
    - **Before running:** dev3 re-checks the worktree path and the argument hash recorded when the call was parked.
    - **Expiry:** an approval expires (default 24 h, or when the worktree's HEAD moved). An expired approval becomes
      "approval expired; ask again" and nothing runs.
  - A new user message while an approval is parked denies the call with "the user sent a new message instead".
  - Approvals are host-owned, never a slot (`decisions/2026/12/09/extensions-run-with-honest-full-trust.md`).
  - *H4b-2a (built), park only; the live in-turn confirm is H4b-2b (split approved by the coordinator, 2026-12-12):*
    one global setting, `harnessApprovals`, off by default and shown under Own harness only while it is on (superseded
    2026-12-12: the mode is per variant, `dev3-harness-is-a-launch-variant` point 7). Gated is
    every call but pi's built-in `read`/`grep`/`find`/`ls` and dev3's own `ask_user`/`tool_search`, recognised by tool
    identity (`sourceInfo.path`: `builtin:<name>`, `<inline:<factory>>`), never by name, and never trusting an
    extension's `readOnlyHint` (review 2577 W3: a file extension can name a tool `read` or claim it only reads).
    `approvalGate` (`harness/approvals.ts`) parks every call of a message that has a gated one and, as
    for `ask_user`, cuts the next `turn_start`: pi answers an unknown tool or invalid arguments before any hook, so the
    batch rule alone fails open (review 2576 B1). The worker returns the batch (`toolCallId`, name, canonical sha256
    of the arguments, `gated`, a one-line summary); `run-turn` records it with the worktree and `git rev-parse HEAD`.
    It parks only a message whose calls pi would run: pi runs tool calls on any stop reason but `length` (it fails
    those as truncated), `error` and `aborted`, and openai-completions maps `finish_reason: "stop"` with tool calls to
    `stop`, which pi still runs, so the review's "park only `toolUse`" would fail open; `piRunsCalls` is the rule, and
    `matchParkedCalls` refuses a batch in any other message (review 2577 W1, scenarios `fake-park-length`/`-stop`).
    The host decides under the task's lock (`run-turn`'s `decide`, review 2577 N1): the approval names its batch by
    `parkedAt` and the ordered argument hashes, never the provider's call id (W4), and expiry (24 h, a moved HEAD,
    another worktree, approvals turned off) is checked there; only the approval's own `decideHarnessApproval` with
    `run === true` sends `run` (N6), any other message sends `replaced`, an expired batch sends `expired` and no longer
    holds queued messages back (N5). The card shows every call in full as the session stored it (a bash command as
    is, other arguments as JSON); a call longer than 20 000 chars, or one that cannot be read back, leaves the card
    without Run (W5). What the card shows is what runs (review 2577 D1): `visibleApprovalText` turns control, bidi,
    zero-width and tag code points into `⟨U+XXXX⟩` and a run of blank lines or a wide gap into one marker naming its
    size, and the card names each call's line count and says when its box scrolls. The opt-in also lives in `harness-approvals.json` beside settings.json, which wins, so an older
    build's whitelisted save cannot turn it off unseen (W2, the `auto-account-exclusions-sidecar` pattern). The HEAD
    check misses uncommitted edits made since parking; the card shows the arguments, not the files they touch. In the worker, `approvalDecision` answers `before_agent_start` with a `dev3.approval` custom
    message (deviation: one type for every outcome, not `dev3.approvedCall`). For `run` it first matches every parked
    call against the session's stored calls by id, name and hash (any mismatch → `changed`, nothing runs), then runs
    them through pi's own `runToolCall` over the session's tools, ids `<id>:approved`, so the approved call is dev3's
    extension running the same tool implementation, never a host reimplementation. Its output (cut at 30 000 chars)
    reaches the model in that message; the transcript shows it as an `approval` record with the calls that ran. The
    contract scenario `approvals` proves off/park/run/deny/changed and the unknown-sibling cut against the real worker.
    Not built: who approved and when in the record (one user per install today), a batch that mixes `ask_user` and a
    gated call (the question wins and blocks the rest).
  - *H4b-2b (built), the live half:* pi awaits every `message_end` handler before it runs a call, so `approvalGate`'s
    handler awaits a `confirm` (`harness/turn.ts`) before it decides. The worker posts `confirm` (every call with its
    arguments and hash, a fresh `confirmId`) and later exactly one `confirm-closed`; the host answers with
    `confirm-answer` (`HarnessAccountWorker.answerConfirm`). Run lets the batch through in the same turn; Don't run
    blocks every call (not terminating) and the model goes on; no answer within `HARNESS_LIVE_CONFIRM_MS` (2 min), a
    Stop, or a failing confirm parks it as H4b-2a does (fail closed). The worker takes an answer only when its
    `confirmId` and ordered hashes match the waiting confirm, settles it once, and drops anything later; the host
    binds the card by `parkedAt` and hashes as for a parked batch, sends one answer (`decideLive`), recomputes each
    call's hash before it offers Run, and pushes the card (`approval` event, `HarnessApproval.live`). The idle
    deadline pauses while a confirm is open (`armDeadlines`); the wall deadline does not. The card moves to Has
    Questions (`{ kind: "confirm" }`, the PermissionRequest mapping) and back once answered. Writing while it waits
    queues the message; it does not decline. Contract scenario `live-approvals`. No "always allow".
    *A Run runs what the card showed (review 2590 W1; checked at execution since 2026-12-22):* the gate takes one
    snapshot of the calls, shows it, and binds each call to its tool name, source (`sourceInfo.path`) and arguments
    hash in the form pi executes (`validateArgs` in `turn.ts`). `guardTools` wraps the tools each request hands
    pi's loop (`agent.prepareRequest`), and `ApprovedCalls.guard` compares at `execute`, then gives the tool its own
    copy of the arguments. Each approval runs once and is void at the next assistant message; a gated call without
    one is refused. A parked batch dev3 runs itself gets the same check (`approvedTool`), plus the parked record's
    `source` (absent on older records, then not compared). A refusal is not terminating. Bypass passes every call
    untouched; nested calls (`ctx.executeTool`) are not bound. Contract cases with `rewrite-bash.ts`, live and parked.
    Blocked, declined and held calls render as "Not run", never as a failure (W2, N5); a call summary is escaped
    (`visibleSummary`) before it reaches the board, a toast or an aria-live announcement (W3).
- **Questions** (superseded on 2026-12-22 by `decisions/2026/12/22/ask-user-async-by-default.md`: async by default, several open, no cut after the
  question; what follows is the first version):
- **Questions:** dev3's built-in extension registers `ask_user` (`model-only`, `terminate`), with the same
  batch rule. Its options render as host UI, and the answer becomes the next message.
  *H4b-1 (built):* `askUserExtension` (`harness/turn.ts`) registers the tool. At an assistant message's end, a
  message that calls `ask_user` makes every other call in it blocked and terminating, so the run stops after one
  model request with nothing done before the answer. The question (trimmed, at most 6 options) goes into the turn
  result and its `run-end`. `pendingQuestion(ledger)` is the only source of "the agent waits": it is the newest
  run's question, cleared from the next `run-start`. The card goes to Has Questions with "The agent asks: …"; every
  inbox drain waits while a question is pending, so a peer's message goes out after the user's answer, never instead
  of it. The view shows each `ask_user` call as an inline card where it was asked. Only the question the host says
  is pending gets one-click option buttons (secondary role), each sending the option's text through the ordinary
  send path, and the composer's placeholder asks for the answer. Earlier questions keep their options as a
  read-only list.
  *Review 2576 fixes:* the batch rule alone failed open. pi answers an unknown tool or invalid arguments before
  `tool_call`, so such a sibling never reached dev3's block, the batch did not terminate, and the next model request
  could act before the answer. So once `ask_user` has executed, the next `turn_start` aborts, and the question is kept.
  pi then stores an empty aborted assistant message; `withoutQuestionCuts` (`harness/transcript.ts`) leaves exactly that
  message out of the view. The contract scenario `ask-user-siblings` pins both sibling kinds. A blank question is
  refused. An option button calls `answerHarnessQuestion` with the question's `toolCallId` and the option's index;
  the host answers only the question `pendingQuestion` names and takes the text from its own record, never from the
  view. `pendingQuestion` skips runs that never reached pi, and idle reconcile moves the card for a recorded question.
  A held peer message stays held until the user answers: a coordinator does not answer for the user, and the
  `dev3 message` reply says so. Not done: reserving the `ask_user` name against another extension's tool (review N7).
- **Inbound text:** `deliverAgentPrompt` gets a `harness` arm. With no live turn it starts one. With a live turn it calls
  `session.followUp()` (rec; `steer()` for a "now" send). Messages are written to the on-disk queue first, and the lock
  holder drains them, so messages arriving together become one turn and a restart loses none.
  *H4a-2 (built), with a deviation approved by the coordinator (2026-12-12):* there is no mid-turn `followUp()` or
  `steer()` yet. `deliverAgentPrompt`'s harness arm writes the text, trailer included, to the task's `inbox/`
  (`harness/inbox.ts`: one exclusive-create file per message, its name sorting by arrival) and answers `held`.
  `HarnessConversations.drain` sends everything waiting as one turn: at once when no turn runs here, right after a
  turn pi answered ends, at boot (`recoverHarnessTask`, not awaited), when the setting goes on, and when the view opens.
  It drains only a task that takes messages (`harnessTaskTakesMessages`: an active status, not hibernated, not
  tearing down), never one `stopTask` is tearing down (taken again at activation or the user's own send; a wake
  from hibernation reopens it and sends the queue, `wakeHarnessTask`, review 2574 D-W1 / 2575 W2), never after the
  user's Stop or a turn that did not reach pi, and never a conversation a newer dev3 continued. That hold has one
  source, the ledger (review 2575 W1): `run-end` records `stoppedBy` (`user` or `teardown`), and `lastRunHeld` holds
  the queue behind a user's Stop (a hung one included), a refusal or `promptSent: false`, never behind a deadline, a
  teardown or a crash. The quiet drains and the boot drain respect it, so it survives a restart (D-N1). `enqueue` sweeps answered leftovers before it counts the bound (D-N2). `run-start` records the ids it
  took and `run-turn.ts` refuses a batch another turn already recorded (`HarnessInboxTakenError`). The files go only
  after `run-end`: a turn that ended before pi had the prompt (refused, extensions or model failed) writes
  `promptSent: false` and its messages wait for the next turn (review 2574 B2). A run with no `run-end` (dev3 or the
  worker died) counts its batch as taken, so the window where a message can be lost is a crash between `run-start`
  and pi appending the prompt: at most once, never twice. The inbox is bounded (50 messages, 2 MB: past that the
  sender hears `not-delivered`); a file too long to send, or one unreadable for 5 minutes, is dropped and logged so
  it cannot block the queue; the view shows how many wait. A drain that cannot start (no signed-in account, say) keeps
  the messages and parks the card with the reason. Starting a task queues its description ahead of anything already
  waiting (`first`), which replaces decision B's interim parking; a To Do task takes no messages. *Follow-up path:* a
  worker `follow-up` message calls `session.followUp()` on the live run with the drained batch and records its ids
  the same way (a `run-followup` ledger line), handing them back the same way when pi never took them. Review 2573 W1
  also landed: `harnessIdleState` reads the ledger before the lock.
- **CLI inside a turn:** the agent's bash runs `dev3 …` with `DEV3_TASK_ID` from the spawn hook and cwd = the worktree.
  Blocking commands keep the turn alive. An approved completion destroys the worktree and ends the turn; the transcript
  survives in D2.
- **Notes:** the first turn of a session gets the 5 newest notes.
- **Protocol (W5):** a **harness body variant** in `src/shared/agent-skill-content.ts` is passed as
  `appendSystemPrompt` on every turn. It keeps the dev-server section and drops tmux, panes, peek and hibernate. It
  stays under `AGENT_SKILL_BODY_LIMIT` with its own budget-test entry. Options:
  - **`skillsOverride` filters out the shared `dev3` skill (rec)**, so the model sees one protocol;
  - make the shared skill harness-aware;
  - state precedence in the body.

  A meter line (turn, context, cost) comes from dev3's extension (built: `decisions/2026/12/18/harness-model-meter.md`).
- **tmux (W6):** the agent itself needs no terminal. `dev3 dev-server` and `dev3 pane run` keep working through a
  terminal session created on demand (tmux or native) that is not attached to the agent. A user terminal is a plain
  shell opened on demand.
- **Hidden for harness tasks:** hibernate, wake, restart-agent-session, auto-hibernate and extra agents. `dev3 peek`
  answers with the transcript tail.

### D4. Output: Markdown rendered by dev3; plugins in two tiers (format decided by the user)

The agent writes Markdown, as it does today. dev3 renders it in its own chat-style conversation view on Cordis with
the existing `MarkdownContent` (Streamdown), switched from `mode="static"` to streaming, so partial Markdown renders
while text arrives. **There is no agent-authored HTML and no iframe in v1.** An agent that wants HTML makes a dev3
artifact (`dev3 show-artifact`), shown as a link card.

- **Sanitising:** raw HTML in agent text stays literal (`remarkHtmlAsText`), and Streamdown's hardener runs.
- **Links:** `http`, `https` and `mailto` only (`safeLinkHref`), opened outside the app. Relative and path links resolve
  in the worktree. `<seq:N>` and `<pr:N>` become links.
- **Images:** worktree-relative images go through `readFilePreview`, which caps their size and gates their path.
  Remote images: **click to load (rec)**, against loading them inline as PR descriptions do, or never. A transcript is
  partly attacker-influenced, because the agent reads web pages, so it must not fetch on view.
- **Code blocks:** highlighting plus a copy action; Mermaid as in PR review.
- **Other content:** thinking is collapsed. Tool calls are host cards: bash with output, edit/write as a diff through
  the existing diff view, and read.

Plugin tiers:
- **UI tier (H5):** Cordis slots that extend the Markdown renderer and the conversation:
  - `harnessMarkdownBlocks`, keyed by a fenced-code language (for example ` ```chart `), with fallback to the plain code
    block;
  - `harnessToolRenderers`, keyed by `toolName`, with a `next()` chain;
  - `harnessPanels`.

  They are data-shaped and run under honest full trust.
- **Trusted tier:** pi extensions in the account's worker (D1).
- **Never slots:** the composer's send path, approvals, `ask_user` answers, secret prompts, account and model pickers.

> Superseded in part on 2026-12-12 by `decisions/2026/12/12/dev3-harness-account-kind.md`: the harness no longer
> offers pi accounts. It has its own account kind (Settings → Accounts → dev3 harness) with an in-app sign-in, and
> reads only that; "pi registry" and "managed pi accounts" below now mean those accounts.

**Account and model (decided 2026-12-12, option B).** The composer owns an account and model picker. The choice is
kept per task in its D2 folder (`composer.json`) and, as the default for other tasks, in
`<dev3Home>/data/harness-composer.json`. The default order is the task's own choice, the last one used, the pi
registry's default account, then any account not known to be signed out; the model defaults to that account's
`defaultProvider`/`defaultModel` in its `settings.json`. Only dev3's managed pi accounts are offered, never `~/.pi/agent`
itself. With none usable the composer is disabled and points to Settings → Accounts. Rejected: one global harness
account (no per-task choice), and a pick at task creation stored on `Task` (a schema change, fixed for the whole
conversation).

*H2b-1 (built):* `src/bun/harness/conversation.ts` (`HarnessConversations`) with the RPC domain
`rpc-handlers/harness-conversation.ts`: `getHarnessConversation`, `listHarnessModels` (the account's own worker
lists them: `ModelRuntime.getAvailable()`), `setHarnessComposerChoice`, `sendHarnessMessage` (resolves once the turn
holds the lock) and `abortHarnessTurn`; turn progress goes out as the `harnessConversationEvent` push (`turn-started`,
`assistant-delta`, `assistant-done`, `turn-ended`). The transcript is read on the main thread without pi
(`transcript.ts`): the path from pi's newest session entry to the root, user and assistant text only. Every handler
refuses while the setting is off.
- **Review fixes (2569):** a send claims the task before its first await, so a concurrent second send is refused
  and never ends the first one's turn. `onStarted` fires once the worker holds the turn, so a Stop pressed while the
  turn starts is passed on and reaches pi's cancel guard. Lifecycle teardown (`destroyTaskPty`) ends a harness
  task's turn, waiting at most 15 s, before its worktree goes. Text deltas are coalesced (60 ms or 4 KB). A
  message is capped at 100 000 chars (raised to about 1 MB by `decisions/2026/12/20/harness-message-limit-1mb.md`), and the prompt and error a push carries are clipped.
- **Transcript reading:** the session file is read backwards, asynchronously, in 64 KB chunks. Each line's id,
  parent and role come from its first 512 bytes, which relies on pi's key order, with a full parse as the
  fallback. Only the user and assistant entries on the path are parsed. A line stays as the chunks it was read in and is
  joined once, only if it is parsed: joining each chunk onto the rest of its line was quadratic (review 2569 D-W1). The newest 200 messages come back, with
  `truncated` set when there are older ones. The leaf is the last entry that has a `parentId` key; the session
  header is skipped, as in pi's own index.
- **QA isolation:** a managed pi account links the non-private entries of `~/.pi/agent` into its dir on every
  resolution, `models.json` and extensions included. dev3 refuses a `HOME` override for a dev server, and the QA scope
  keeps `HOME` real on purpose, so `qaScopeEnv` sets `DEV3_PI_AGENT_HOME` to an empty dir instead;
  `defaultAccountPaths` reads it.
- **Provider keys from the shell (decided 2026-12-12; superseded on 2026-12-18 by `decisions/2026/12/18/harness-account-models.md`: the worker now drops them on every board, and only a turn's commands get them back):** parity with terminal pi. A turn sees the user's own
  `*_API_KEY`/`*_TOKEN` variables, because they are the user's credentials on their own machine. With `DEV3_QA_SCOPE`
  set or under vitest, `harnessWorkerEnv` drops them and the user's `PI_*` config (`withoutUserCredentials`), so only
  the scoped account's own env and dir can authenticate.

*H2b-2 (built):* `HarnessConversationView` replaces the terminal for a harness task (`TaskWorkspacePane`), with the
`HarnessComposer` under it. Replies render through `HarnessReplyMarkdown` (Streamdown in `taskText` mode: agent HTML
stays literal text, unsafe link schemes are blocked) and stream while the turn runs. A stopped reply is marked
`stopped`, not failed. The QA endpoint's `fake-markdown` model streams a Markdown reply in chunks.
- **Review fixes (2570):** no image in a reply is fetched: each renders as `Image: <alt>`, linked only when it is a
  web address (`imagesAsLinks`); H3 brings click-to-load. A view opening mid-reply starts from the running message's
  text as already pushed (`runningReply`, since H3a `runningMessage`; read after the handler's last await so the pushes that follow continue it),
  and pi appends the message to its session as it emits `message_end`, when the buffer resets. Finished messages are
  memoized, so a delta re-renders only the live reply.

*H3a (built):* the transcript carries each assistant message as ordered blocks (`text`, `thinking` with `redacted`,
`tool` with its result attached from the `toolResult` entry on the path), and the push adds `thinking-delta`,
`tool-started`, `tool-progress` and `tool-ended`. `tool-view.ts` clips what reaches the renderer: result text and
string args to 8 000 chars (head and tail), an edit's `details.patch` to 32 000, a running tail to the last 4 000;
images are named, never shipped. Progress is throttled per tool (250 ms, empty tails dropped, nothing after the end).
The view renders a tool as a collapsed card (status in words, one-line summary, diff for edit/write, Copy) and
thinking as a disclosure; a tool with no result is "running" only inside the running turn, otherwise "No result".
`conversation()` reads the transcript again when a message ended during the read (review 2570 Delta nit), so the
message is never missing from both the transcript and `runningMessage`.

*H3b (built):* an image in an agent's reply (`GatedImage` in `pr-review/markdown.tsx`) is read by the host
(`readHarnessImage` → `harness/worktree-image.ts`), never through `readFilePreview`, whose gate compares path strings:
the file's `realpath` must lie inside the worktree's `realpath`, so a symlink out of it (a foreign-code branch can
commit one) stays a label, and its bytes must be an image by their magic, at most 4 MB. Each reply reads at most 40
distinct images and keeps no cache past itself, so a later reply naming the same file shows it as it is now. Mermaid
in a reply stays code: its labels and `img` shapes would load remote images on view (review 2572). *Superseded on
2026-12-21 by `decisions/2026/12/21/inline-charts-in-harness-replies.md`: it is drawn now, in a no-network frame,
and its SVG is cleaned before it reaches the app.* An http(s) image
is a placeholder until its "Load image" click, then loads with `referrerPolicy="no-referrer"`; any other scheme stays
text. `conversation()`
adds `interrupted` (an unended `run-start` while no live dev3 holds `run.lock`; the lock spans run-start to
run-end, so the turn running here never counts) and `newerVersion` (the worker's own `versionRefusal`, judged on
the host from the chunk's `package.json` version and `BUNDLED_PI_SESSION_VERSION`, which a contract test pins to
what the bundled pi writes). The view shows a muted note for the first and disables the composer for the second.
The conversation follows content that grows after a render (a `ResizeObserver` on the column) and lets go only when
the reader scrolls up. Review-2571 fixes: a tool already in the transcript is dropped from the live turn (no
duplicate card); Copy falls back to `execCommand` where the async clipboard is missing (plain http); a codemode
call made inside another tool (`parentToolCallId`) pushes nothing live, as it is never persisted; the transcript
response stays under `TRANSCRIPT_BODY_BUDGET` by shortening older tool and thinking bodies, newest first, marked
`shortened` (text is never cut), and an image tool result is parsed without its base64. A stored message
re-renders only when its own tools change, and an opened card stays open through the turn's end.

### D5. Release isolation: one setting; off means hidden (decided by the user)

`experimentalOwnHarness`, default off, in Settings → Advanced Experience. A task is a harness task when it has the new
optional field **`Task.agentHost: "harness"`**, deliberately not `runtime`, which is taken (W7). The field goes into
`docs/glossary.md`.

While the setting is off, nothing about harness tasks is visible or running, and their data stays on disk untouched.
Turning the setting back on shows them again. The filter sits at these choke points:

1. **The bun read seam:** `loadTasks` and `getTask` in `src/bun/data.ts`.
   - They drop harness tasks, and `getTask` answers "not found".
   - Every RPC list, socket CLI command, remote-mode client, poller and scheduler reads through them. No module outside
     `data.ts` writes tasks.json, so filtering a read cannot erase anything on disk.
   - Consumers where hiding would cost data or mislead a decision get an explicit unfiltered read:
     - boot recovery's protected worktree paths;
     - shared-media retention and deletion;
     - board copy;
     - the storage-switch and git-workflow blockers;
     - port, resource and disk attribution.
   - The setting is read from a module cache, refreshed at boot and on save, like `setFocusMode`.
2. **The push seam:** `setPushMessage` (`src/bun/rpc-handlers/shared-pure.ts`). It drops `taskUpdated` for a harness
   task, and id-only pushes (removal, sound, attention, toast, merge) for ids in an in-memory set that `data.ts` keeps.
   It covers windows, browser clients and peer-instance broadcasts.
3. **The notification seam:** `deliverTaskNotification` (`src/bun/rpc-handlers/shared.ts`), next to the existing
   `isProjectSilenced` gate. It covers OS notifications, web push, outbound hooks and the notification log.
4. **The CLI's direct reads:** the task lookups in `src/cli/context.ts` and `dev3 conversations`. They read the setting
   straight from `settings.json`, as `src/cli/commands/pr.ts` does. `dev3 doctor --worktrees` stays unfiltered.

`Task.hidden` is not reused: it already means "hidden from the Active Tasks sidebar". The harness tasks do not run while
hidden: the runner, the schedulers and the pollers see no task.

**H1 audit (n5).** About 43 `src/bun` modules call `loadTasks`. H1 ships the classification (filtered or unfiltered,
and why) as a table plus a test that fails on a new unclassified caller. A missed destructive consumer, such as orphan
or retention logic acting on an "absent" task, would lose data.

**Older builds (DW3).** A build without this design has no filter, and it would show a harness task as an ordinary
card with no terminal. Its own flows (open terminal, restart agent, keep-alive, auto-resume) could then launch the
default agent in that worktree, and nothing shipped later can fix that build. Options:
- **A. Keep harness tasks in a parallel file (rec):** `harness-tasks.json` next to `tasks.json`, the
  "new parallel path" pattern from AGENTS.md. Older builds never read it, so they never see the tasks. "Hidden while
  off" is then simply not loading that file. `data.ts` reads both files, and every mutator routes by `agentHost`.
  - **Location:** the file lives in `projectDataDir()` like `tasks.json`, so in-project storage keeps it in the
    project.
  - **Worktree root (R2-W2):** harness task dirs get their own root, `~/.dev3.0/harness-worktrees/<slug>/<id>/`
    (`<project>/.dev3/harness-worktrees/` under in-project storage). An older build's `dev3 doctor --worktrees` scans
    only `worktrees/` roots. Without this, it would report every harness task dir as `orphaned` ("no task record in
    any project"), and a user who trusts that report would delete merged ones with `--orphans`. The daily cleanup job
    never prunes orphans, so the risk is a manual run. The new build's `taskDirFor` and doctor learn the new root.
    Options:
    - **a separate root (rec)**;
    - a marker file in the task dir, which older doctors ignore anyway, so it does not help;
    - accept it as a residual risk.
  - **Setup and cleanup scripts (H1 follow-up):** the project's `setupScript` runs inside the terminal launch, so a
    harness task never runs it, and teardown skips its `cleanupScript` too (`runCleanupScript`, `executor.ts`).
    A cleanup would undo a setup that never happened, and running it in a throwaway tmux session would start a tmux
    server for a task that promises none. Running it headless was rejected for now: the two scripts are a pair, so
    H2a decides them together when harness tasks gain a setup step.
  - **Every direct reader of `tasks.json` must also read `harness-tasks.json` (R2-W1).** These bypass `data.ts`
    (grep of `projectTasksFile` and `tasks.json`, 2026-12-10):
    - `src/cli/context.ts`, in seven places: `resolveFromWorktreePath`, `resolveFromVirtualPath`, `resolveFromEnv`
      (`DEV3_TASK_ID`, which is what every `dev3` call made by the harness agent depends on), the legacy-path probe,
      `taskIdsWithSeq`, `expandShortId` and `readTaskDirect`;
    - `src/cli/commands/conversations.ts` `loadProjectTasks`;
    - `src/cli/commands/doctor-worktrees.ts` `readTasks`, also used by the daily cleanup job;
    - `src/bun/rpc-handlers/settings-config.ts`, the storage-switch file comparison;
    - `src/bun/project-storage-switch.ts` `restampUnstartedTasks`, which must restamp unstarted harness tasks too.

    H1 routes all of them through one shared helper that returns both files. The n5 test fails on any new direct
    parse of a tasks file, not only on new `loadTasks` callers.
  - **Cost, seq:** an older build allocates seqs from `tasks.json` alone (`nextSeq`), so it can reuse a harness task's
    seq. The new build allocates from both files. On a duplicate seq found at load time it re-seqs the harness task,
    keeping the `id`, and records the old seq as an alias on the task and in the ledger. A `seq:N` lookup that hits an
    alias then warns about the ambiguity instead of silently picking one task (r2-n2).
- B. Reuse a marker older builds refuse to activate (draft, or a terminal status). It is a lie in the data model, and a
  draft has no worktree, so worktree cleanup could act on it.
- C. Accept the risk, and rely on H1 verifying N-1 and N-2 by hand.

**The setting itself.** `normalizeSettings` (`src/bun/settings.ts`) is a key whitelist, and every released build
rewrites `settings.json` from its own list. One launch of an older build therefore strips `experimentalOwnHarness`, as
it does any newer setting. The user then finds the harness tasks gone until they switch it back on. That fails safe.
So it does not look like data loss, Settings → Advanced Experience shows, next to the off toggle, how many harness
tasks are kept on disk. That line is the only trace while off. Moving the flag into its own file would survive older
builds, but it would make it the only setting that does.

**Inbound traffic while off (W10).**
- `dev3 message`, scheduled messages, `--start-after` and `pr watch` aimed at a hidden task are refused with a new
  documented exit code in `src/shared/cli-exit-codes.ts`. Nothing is queued silently, because nobody could see the
  queue.
- The merge and rebase hand-offs skip a hidden task.
- `dev3 task create` refuses a harness task while the setting is off.
- Boot recovery never treats a harness task as a lost tmux run (W7).

### D6. Slicing (each PR small, straight to `main`, all behind D5)

| PR | Ships |
|---|---|
| **S0** | Spike, not merged as product code: pi built as a chunk inside Electrobun's build, a worker started from the packaged `.app`, the fake-endpoint turn with an extension, an image and codemode; the size delta measured on the real artifact. A failure reopens D1 |
| **H1** | The setting, `Task.agentHost`, `harness-tasks.json` with its seq and alias rule, the harness worktree root, the shared tasks-file helper for every direct reader (D5), the glossary entry, the D5 choke-point filter, the `loadTasks` caller classification and its test, the exit code; the create flow and an empty view in place of the terminal; boot recovery skips harness tasks in this build |
| **H2a** | `src/bun/harness/` headless: account worker, turn, D2 storage and ledger, lock, deadlines, heartbeat, recycle. Contract tests against the fake endpoint, which becomes a fixture: everything in Investigation §1, §5 and the Appendix, plus the `foreignCode` trust test (D1). Also a memory regression check. *Split in two PRs (2026-12-12): the chunk, account worker, turn and contract tests first (#2566); D2 storage, ledger, lock, deadlines, heartbeat, recycling and the memory check second. Folder retention moves to H4c* |
| **H2b** | Host-owned composer; transcript RPC and push events; the Markdown conversation view, text only. *Split in two PRs (2026-12-12): H2b-1 the backend (transcript, composer choice, send/abort, push events), H2b-2 the view and composer UI* |
| **H3** | Tool cards, thinking, streaming polish, images and links per D4, the interrupted and version states. *Split in two PRs (2026-12-12): H3a the structured transcript, tool and thinking events, tool cards, thinking and the activity line; H3b images, worktree links, the interrupted and newer-session states* |
| **H4a** | Statuses from events, the `harness` arm of `deliverAgentPrompt`, the on-disk queue. *Split in two PRs (2026-12-12): H4a-1 statuses from turn events, the card put right at boot, the column-agent and fullscreen gates; H4a-2 the `deliverAgentPrompt` arm, the on-disk queue and the description as the first turn* |
| **H4b** | Hybrid approvals, injected approved calls, `ask_user`. *Split in three (coordinator, 2026-12-12): H4b-0 the two UX fixes the user meets first, H4b-1 `ask_user`, H4b-2 approvals (default still never ask). H4b-0 (built): another agent's message renders as an agent-traffic card (sender, title, role, subject, body). The card comes from what dev3 recorded when it delivered the message, never from the text (review 2575 B1): the scheduler hands the sender to the inbox, `inbox/../messages.jsonl` keeps each message's length, sha256 and sender, and `harness/user-parts.ts` gives a stored user message its parts only when it is exactly a recorded turn's messages, stored inside that run. A body imitating an envelope stays that card's body, and the user's own text, the description and agent output never become cards; `wrapAgentMessage` also neutralizes envelope tags in the body for every task. Amended 2026-12-21 by `decisions/2026/12/21/harness-chat-dev3-event-rows.md`: envelopes read out of text (PR status, board, agent, artifact) now render as event rows, a text-read agent envelope as an unverified card, never the traffic card. Also, the New Task dialog's Save & Start starts a harness task on the host (`startHarnessTask`) instead of opening the agent launch dialog; Scratch stays terminal-only. H4b-1 (built): `ask_user`, see Questions above* |
| **H4c** | The harness protocol body and skill filter, notes, hidden pane-only surfaces, peek, the conversation archive |
| **H5** | Open the D4 slots (minor `EXTENSION_API_VERSION` bump, docs, example); trusted-tier install and consent |
| **H6** | Dogfooding: footprint against Claude Code with the §4 method plus concurrent peaks, a real provider, MCP startup per turn, Windows; then a release decision |

## Risks

- **The in-process trade (user's choice).** These are the honest costs against a child process:
  - pi and every trusted extension share dev3's process;
  - a dev3 crash or quit ends every turn;
  - a runaway session can take the app's memory with it (a 39 MB session peaked at about 470 MB);
  - the high water stays until the worker recycles;
  - process-level state (`process.title`, signals, `chdir`) is shared even across workers.

  Workers contain the event loop and the JS heap, not the process.
- **Hung abort:** measured. The design abandons the session and recycles the worker, so a misbehaving extension costs
  every turn in its account's worker.
- **Size:** pi adds 15.2 MB to every install (measured on the packaged 1.7.0 chunk; the standalone estimate was
  12 MB), about 2 MB per compressed download, including for users who never enable the setting.
- **Proxy settings are inert in-process (S0, recorded in H2a, not fixed):** pi installs
  `undici.setGlobalDispatcher(new EnvHttpProxyAgent(…))`, but Bun's built-in undici only stores the dispatcher and Bun's
  `fetch` never uses it, so pi's proxy and idle-timeout settings do nothing under Bun. A gap for corporate-proxy users;
  H6 checks it with a real provider.
- **Worker env is JS-only under Bun (recorded and contained in H2a):** a spawn path the worker does not patch, such as
  `Bun.$` or a native addon's own spawn, still gets the app's OS env, so without the account's variables or the privacy
  flags. The five patched calls cover what pi 1.7.0 uses; the `account-env-spawn` contract scenario guards them
  with an extension's sync spawns. The full fix is account workers as child processes, which D1 rejected for memory.
  `HOME` is the exception the other way: a Bun 1.3.14 Worker takes it from the OS env and ignores the `env` option's
  value (measured), so pi's `~/.agents` lookups always see the app's real home. The contract test therefore starts its
  driver with a scratch `HOME`.
- **Loading code blocks the worker:** jiti compiles a TypeScript extension on the worker's thread, so a large
  extension on a slow machine is silent for seconds. A heartbeat that only counted silence would convict a healthy
  turn there, and CI did exactly that. So the worker announces each code load: the pi chunk and a turn's
  `resourceLoader.reload()`. During one, silence convicts only after `loadWindowMs` (120 s); outside, it still convicts
  after two checks. An extension frozen in its own load is still caught, only later. Contract scenario `slow-load`
  covers both cases. Not covered: an extension's `ctx.reload()` in the middle of a turn, which gets no load window.
  *De-flake (2026-12-12):* the scenario's healthy turn came back `interrupted` on CI twice (PRs 2572 and 2577) and
  never locally, not even at 10× CPU oversubscription; its 1 s checks convicted after 2 s of silence anywhere outside
  a load. It now uses 2 s checks like `heartbeat`, a 7 s spin and a 12 s window, and a conviction's error names the
  silence and whether code was loading, so the next one says where it happened.
- **Bun is not pi's declared host:** pi targets Node. A silent incompatibility in an untested path (MCP, codemode,
  OAuth) shows up as a turn failure, not a crash. H2a's contract tests are the guard.
- **pi drift:** events, session format and SDK signatures belong to pi. A version upgrade is a dev3 change with the
  contract tests rerun.
- **Older dev3 builds** never see harness tasks on the board, because they live in `harness-tasks.json`, nor their
  task dirs in `doctor --worktrees`, because those have their own root (D5). What remains:
  - a possible duplicate seq, which the new build repairs and keeps as an alias;
  - the stripped setting, which fails safe;
  - an older build's shared-media retention, which cannot see harness tasks' references, so after 60 days it may prune
    media that only a harness task uses.
- **Never-ask default:** a harness agent runs every tool without asking. The boundary is the environment (worktree,
  account, OS user), as for today's pi preset.
- **Telemetry (N3):** the harness adds no egress. Prompts, transcripts and tool output never leave the machine. Any
  later turn-count or duration event goes through `telemetryEnabled()` and the buckets in `telemetry-profile.ts`.
- **Adoption,** not technology, is the hard part: parity on messages, PRs, approvals and notes comes first.

## Alternatives considered

- **`pi --mode rpc` child per message:** H0's recommendation. Rejected by the user on 2026-12-10 in favour of the SDK in-process. It gave a
  process boundary and released all memory at exit (79 MB footprint per run, 0 idle), for 230–320 ms of startup per
  turn and a spawn per message.
- **`pi --mode json` per message:** no dialogs and no `steer`; cancel only by signal.
- **Agent-authored HTML in a sandboxed iframe, or sanitised inline HTML:** rejected by the user. Markdown plus dev3
  artifacts covers it, and renderer slots come later.
- **Harness tasks read-only while the setting is off:** rejected by the user in favour of hiding them.
- **Claude Code or Codex per turn, or a custom GUI over them:** rejected earlier; their backends stay closed and
  resident.
- **A FreeHand-style loop of our own:** pi already provides sessions, providers, accounts, extensions and an SDK.
- **One pi session kept alive per task between messages:** gives back the memory win.

## Appendix: measurements

Machine: macOS 26.6.2, 128 GB. Fake OpenAI-compatible endpoint on 127.0.0.1. Each SDK turn builds every service,
prompts, gets 2 model calls and 1 bash call, then disposes. Footprint is macOS `footprint -p`; RSS overstates, because
it counts mapped and shared pages. After 17 h, dev3's own bun process showed 7.1 GB RSS against a 486 MB footprint.

| Configuration | RSS | Footprint | Idle cost |
|---|---|---|---|
| Claude Code, 24 idle tasks (2026-12-09) | median 490 MB self, 704 MB with MCP children; sum 20.9 GB | median ≈ 340 MB | resident |
| pi RPC child, one run (2026-12-09) | 118–121 MB | 79 MB | 0, the process exits |
| SDK, empty bun → pi imported → 1 turn | 30 → 142 → 174 MB | 114 MB after 1 turn | stays |
| SDK, 600–1 400 sequential turns, main thread | plateau ≈ 400 MB (344 at 200, 404 at 1 400) | 161 MB at 600 | stays |
| SDK, 24 tasks concurrently × 20 rounds | 612–652 MB | 298 MB | stays |
| SDK, one long-lived Worker, 600 turns, then `terminate()` | 404 MB | 239 MB → 74 MB after terminate | released on recycle |
| SDK, a new Worker per turn, 50 turns | 416 MB and still rising | n/a | leaks |

- The JS heap stayed at 27–30 MB throughout. `MIMALLOC_PURGE_DELAY=0` did not change the RSS.
- Growth was the same with one growing session and with a fresh session per turn.
- In-process turns took 32–37 ms each, and a Worker per turn took 246 ms. An RPC child reached its first event in
  230–320 ms warm and 1.8 s cold.

| Containment scenario | Result |
|---|---|
| A tool_call handler throws | pi catches it; the turn settles |
| An extension's timer throws outside pi | dev3-style `uncaughtException` handler logs it; the turn settles; the process survives |
| A tool_call handler never resolves; deadline 1 s → `abort()` | `abort()` still pending after a 5 s grace; turn stuck at `tool_execution_start` |
| A tool_call handler spins synchronously for 4 s on the host thread | host event loop froze: 4 of 85 expected heartbeats; the deadline timer could not fire |
| The same spin inside a Worker | host kept beating (58 of 60); `worker.terminate()` ended it at the deadline |
| `createBashTool(cwd, { spawnHook })` | bash saw `DEV3_TASK_ID=task-xyz`; without it bash sees the host's env |
| `new Worker(url, { env })` | the worker saw its own `PI_CODING_AGENT_DIR`; a write inside it did not reach the host |
| `/hello` handled by an extension command | `prompt()` resolved with 0 events and 0 model requests |
| `read` + parked `bash` in one batch | a second model request: the run continued |
