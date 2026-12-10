# dev3's own agent harness: Pi backend, Cordis frontend (H0 design)

Status: **Decided on 2026-12-10.**
- **Decided by the user:** D1 (the runner is the pi SDK inside dev3's bun process, against H0's recommendation), D3's
  approval policy, D4's output format (Markdown rendered by dev3, no agent HTML), and D5 (harness tasks are hidden while
  the setting is off).
- **Recommended by H0** and reviewed in <seq:2770>: everything else. Where a choice lists options, the recommended one
  is marked **(rec)**.

H1 can start. Track H lives in `docs/extensions-platform.md` (Phase 5).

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
- **Cancel:** `session.abort()`. In RPC, abort at 800 ms into a 3 s call persisted `stopReason: "aborted"`.
  **Measured (SDK): `abort()` never returns while an extension handler's promise never settles.** It was still pending
  after a 5 s grace period, with the turn stuck at `tool_execution_start`.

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

### 4. Memory (this machine: macOS 26.6.2, 128 GB)

Method:
- **RSS** comes from `ps` or `process.memoryUsage()`.
- **Footprint** is macOS `footprint -p`. It is the honest number, because RSS counts mapped and shared pages: dev3's
  own bun process showed 7.1 GB RSS against a 486 MB footprint after 17 h.
- **SDK runs** are sequential or concurrent turns in one bun process against the fake endpoint. Each turn builds every
  service, prompts, gets 2 model calls and 1 bash call, then disposes.

| Configuration | RSS | Footprint | Idle cost |
|---|---|---|---|
| Claude Code, 24 idle tasks (2026-12-09) | median 490 MB self, 704 MB with MCP children; sum 20.9 GB | median ≈ 340 MB | resident |
| pi RPC child, one run (2026-12-09) | 118–121 MB | 79 MB | 0, the process exits |
| SDK, empty bun → pi imported → 1 turn | 30 → 142 → 174 MB | 114 MB after 1 turn | stays |
| SDK, 600–1 400 sequential turns, main thread | plateau ≈ 400 MB (344 at 200, 404 at 1 400) | 161 MB at 600 | stays |
| SDK, 24 tasks concurrently × 20 rounds | 612–652 MB | 298 MB | stays |
| SDK, one long-lived Worker, 600 turns, then `terminate()` | 404 MB | 239 MB → 74 MB after terminate | released on recycle |
| SDK, a new Worker per turn, 50 turns | 416 MB and still rising | n/a | leaks |

- The **JS heap stayed flat** at 27–30 MB over 1 400 turns, so `dispose()` releases the session's objects. The RSS
  growth is native high water that bun does not return to the OS. `MIMALLOC_PURGE_DELAY=0` did not change it.
- Growth was the same with one growing session and with a fresh session per turn, so it is per turn, not per byte
  of history.
- **Turn latency:** 32–37 ms per in-process turn against the fake, versus 230–320 ms to the first event for an RPC child
  and 246 ms per Worker-per-turn.
- A 39 MB session (RPC, 2026-12-09) peaked at about 470 MB during its run. In-process, that peak lands in dev3's
  process.

### 5. In-process containment (SDK, measured 2026-12-10)

| Scenario | Result |
|---|---|
| A tool_call handler throws | pi catches it; the turn settles |
| An extension's timer throws outside pi | dev3-style `uncaughtException` handler logs it; the turn still settles; the process survives |
| A tool_call handler never resolves; deadline 1 s → `abort()` | `abort()` hangs (above). The only way out is to abandon the session |
| A tool_call handler spins synchronously for 4 s on the host thread | the host event loop froze: 4 of 85 expected heartbeats; the deadline timer could not fire |
| The same spin inside a Worker | the host kept beating (58 of 60), and `worker.terminate()` ended it at the deadline |
| Per-task env | `createBashTool(cwd, { spawnHook })` gave bash `DEV3_TASK_ID=task-xyz`; without it bash sees the host's env |
| Per-account agent dir | `new Worker(url, { env })` gives the worker its own `process.env`; a write inside it did not reach the host |

Process-global state: pi reads `getAgentDir()` = `process.env.PI_CODING_AGENT_DIR` where the SDK option does not reach.
That covers MCP config, MCP OAuth tokens, the MCP log, auth and model store defaults, and the crash log (review I1).
`configureHttpDispatcher` (undici's global dispatcher) is called by the CLI entry points only, not by the SDK path.

### 6. Packaging

`@earendil-works/pi-coding-agent@1.3.0` is on the Artifactory mirror; its tarball answered 200 on 2026-12-10, and the
mirror's latest is 1.6.1. The installed tree is about 148 MB with WASM, `quickjs-wasi` and the photon image library.
It also loads extensions with `jiti` through dynamic imports. Nothing here proves it bundles into Electrobun's
`main.js`.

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
3. Build every service explicitly from the account dir: `ModelRuntime.create({ authPath, modelsPath })`,
   `SettingsManager`, and `DefaultResourceLoader({ cwd, agentDir, appendSystemPrompt, skillsOverride,
   additionalExtensionPaths })`.
4. `createAgentSession({ cwd, agentDir, … })` with a `createBashTool(cwd, { spawnHook })` that sets the task's whole
   env: `DEV3_TASK_ID`, the account's variables and dev3's patched `PATH`.
5. `bindExtensions({ uiContext })`, with dev3's host UI for confirm and select.
6. `subscribe` → stream to the renderer.
7. Await `prompt()` under the deadline.
8. `dispose()`, then release the lock.

Nothing task-specific outlives the turn: the model runtime, loader, session and listeners are all per turn. Only module
code stays: pi itself, and extension factories, which pi caches per cwd and clears when the cwd changes.

**Containment.**
- **Deadlines:** every turn gets a wall deadline, plus an idle deadline with no event for N minutes. Then `abort()` with
  a grace period. If `abort()` does not return (measured), the runner disposes without awaiting, marks the turn
  `interrupted` and recycles the worker once it has no other live turn.
- **Heartbeat:** the worker posts one every second. Ten silent seconds means a synchronous hang: the runner terminates
  the worker, and every live turn in it becomes `interrupted` with a "Continue" action.
- **Errors:** per-turn `try/finally`, the worker's `onerror`, and dev3's existing process handlers keep the app alive.
- **Memory:** the runner recycles an idle worker after M turns or above a footprint threshold. H2 picks the numbers.

**Trust (W3).** In-process there is no `--no-approve` flag, so the runner passes `resolveProjectTrust` to
`reload()`:
- `false` for a `foreignCode` task, so the branch's `.pi/extensions`, `.pi/mcp.json` and `.pi/settings.json` never load;
- otherwise the account's saved pi decision, defaulting to `false`, because nobody can answer a prompt.

`AGENTS.md` and `CLAUDE.md` context files load regardless of trust, as they do in pi.

**Packaging and version (I3).**
- `@earendil-works/pi-coding-agent` is an exact-version dependency (no `^`). It installs through the Artifactory
  mirror via the repo's `.npmrc`; mirror URLs are scrubbed from `bun.lock`. Pick a release at least two weeks old,
  because fresh tarballs can 403 there.
- A pi upgrade is a dev3 release.
- H2a's first gate is loading pi from the **packaged** `.app`. If bundling breaks jiti or WASM, ship pi's tree as a
  copied resource and import it by path.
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
| **A. `~/.dev3.0/data/<slug>/harness/<taskId>/` (rec)** | Survives the worktree, one place per task, independent of account switches |
| B. pi's default `~/.pi/agent/sessions/--<cwd>--/` | Keyed by the worktree path, which dies with the task; split per account |
| C. Inside the worktree | Destroyed at completion |
| D. A dev3-normalised copy next to pi's file | Two sources of truth |

The folder holds pi's `<timestamp>_dev3-<taskId>.jsonl`, dev3's `runs.jsonl` and `run.lock`. The ledger is
append-only, one record per turn: id, start, end, outcome, pi version, session header version, and the pending approval
or question. It is a **new parallel path** under the frozen `projectSlug()`; nothing existing is moved or renamed.

**Versions (W8).** The writer is the pi that dev3 embeds, so an older dev3 means an older pi.
- **The runner** refuses to open a session whose header version is newer than its pi's, or whose ledger names a newer
  pi. An old pi can therefore never migrate a newer file.
- **The reader** renders known entries and shows unknown ones as generic blocks. A newer header version is read-only,
  with "Update dev3 to continue".

**Retention (N9).** The folder is deleted with the task, kept on complete and cancel, and indexed by the conversation
archive (H4c).

### D3. The lifecycle without a pane

- **Status** comes from `session.subscribe` events, with no hook round trip:

  | Event | Column |
  |---|---|
  | A turn starts | `in-progress` |
  | `prompt()` resolves | `review-by-user` (`review-by-ai` with Automatic AI Review) |
  | A parked approval or question | `user-questions` |
  | Error, deadline or interrupt | `user-questions` + attention |

- **Approvals (policy decided by the user).** The default is **never ask**, as upstream pi does. Opt-in "ask for
  destructive tools" (it reads MCP-style `annotations`) uses the hybrid: a short live `confirm` through the host UI, then
  park. Options: never ask, always wait live, always park, **hybrid (rec, accepted)**.
  - Parking blocks **every** call in the batch with `terminate` (W1).
  - On approval, the next turn's dev3 extension runs the approved call itself and injects its result. It does not wait
    for the model to re-issue an identical call.
  - A new user message while an approval is parked denies the call with "the user sent a new message instead".
  - Approvals are host-owned, never a slot (`decisions/2026/12/09/extensions-run-with-honest-full-trust.md`).
- **Questions:** dev3's built-in extension registers `ask_user` (`model-only`, `terminate`), with the same
  batch rule. Its options render as host UI, and the answer becomes the next message.
- **Inbound text:** `deliverAgentPrompt` gets a `harness` arm. With no live turn it starts one. With a live turn it calls
  `session.followUp()` (rec; `steer()` for a "now" send). Messages are written to the on-disk queue first, and the lock
  holder drains them, so messages arriving together become one turn and a restart loses none.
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

  A meter line (turn, context, cost) comes from dev3's extension.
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

`Task.hidden` is not reused: it already means "hidden from the Active Tasks sidebar". The new setting joins the
`normalizeSettings` whitelist. An older build rewrites `settings.json` without unknown keys, so it turns the setting
off, which fails safe (hidden). The harness tasks do not run while hidden: the runner, the schedulers and the pollers
see no task.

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
| **H1** | The setting, `Task.agentHost`, the glossary entry, the D5 choke-point filter and exit code; create flow and an empty view in place of the terminal; boot recovery skips harness tasks in this build |
| **H2a** | `src/bun/harness/` headless: account worker, turn, D2 storage and ledger, lock, deadlines, heartbeat, recycle. Contract tests against the fake endpoint, which becomes a fixture: everything measured in Investigation §1 and §5. Also a memory regression check, and loading pi from the packaged app |
| **H2b** | Host-owned composer; transcript RPC and push events; the Markdown conversation view, text only |
| **H3** | Tool cards, thinking, streaming polish, images and links per D4, the interrupted and version states |
| **H4a** | Statuses from events, the `harness` arm of `deliverAgentPrompt`, the on-disk queue |
| **H4b** | Hybrid approvals, injected approved calls, `ask_user` |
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
- **Bun is not pi's declared host:** pi targets Node. A silent incompatibility in an untested path (MCP, codemode,
  OAuth) shows up as a turn failure, not a crash. H2a's contract tests are the guard.
- **pi drift:** events, session format and SDK signatures belong to pi. A version upgrade is a dev3 change with the
  contract tests rerun.
- **Older dev3 builds** see `agentHost` as an unknown field. H1 verifies that N-1 and N-2 do not try to launch an
  agent for such a task.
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
