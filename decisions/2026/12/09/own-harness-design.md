# dev3's own agent harness: Pi backend, Cordis frontend (H0 design)

Status: **Proposed on 2026-12-09**, waiting for the user's approval. H1 and later start only after it. Track H in
`docs/extensions-platform.md` (Phase 5). Where a choice below lists options, the recommended one is marked **(rec)**.

## Context

Every Claude Code or Codex task keeps a process resident while idle, and hibernating is the only lever; that caps how
many agents a machine runs. Terminal UIs are poor at large text. The user's requirements for dev3's own harness:

- **One harness run per user message**, then the process exits. Memory is the main win.
- **tmux is optional.** The task UI shows with no agent process running; a user may still open their own terminal.
- **The conversation is HTML on Cordis**, extendable by plugins.
- **It ships behind a default-off setting** in Settings → Advanced Experience (not a feature flag) until complete.

Driving Claude Code or Codex per turn (`-p`) was rejected earlier: it loses their interactive features.

## Investigation

Verified on 2026-12-09 against **pi 1.3.0** (`@earendil-works/pi-coding-agent`, brew, Node 22), its bundled
`docs/` and `dist/`, and live runs. Each run used an isolated `PI_CODING_AGENT_DIR` and a local fake
OpenAI-compatible endpoint on 127.0.0.1, so no credentials and no network. The bash tool ran for real, under a dev3-style
gate extension. Nothing was installed and no global config was touched.

### 1. One run, then exit; resume; approvals; cancel; streaming

- **Modes** (`docs/cli-integration.md`): print (final text only), json (events, prompts fixed at start, stdin unused),
  rpc (JSONL commands on stdin, events on stdout, "long-lived"), SDK (in-process). RPC lives exactly as long as we
  keep its stdin open, so "one run" = spawn, `prompt`, wait for `agent_settled`, close stdin. **Measured:** the
  process exits 6–13 ms after `agent_settled`, exit code 0.
- **Settle, not end:** `agent_end` can be followed by retries, compaction or queued work; `agent_settled` is final
  (`docs/rpc.md`, "Run lifecycle"). The runner keys on `agent_settled`.
- **Resume:** `--session-dir <dir> --session-id <id>` opens that session or creates it. With `--session-dir` the file
  is `<dir>/<timestamp>_<id>.jsonl`, flat, not grouped by cwd. Lookup is by the header's `id`, not the filename
  (verified by a hand-built file). **Measured:** three separate processes on one id sent the model 2 → 6 → 10
  messages, so the whole history came back each time.
- **Approvals mid-turn:** plain pi never asks (`docs/security.md`). A `tool_call` handler can await
  `ctx.ui.confirm()`, which RPC turns into an `extension_ui_request`. The client answers it with
  `extension_ui_response` (`docs/rpc-extension-ui.md`). JSON and print modes have no UI. **Measured:** allow runs the
  tool; deny persists `toolResult.isError: true` with the reason, and the model continues.
- **Park instead of wait:** a `tool_call` result `{ block: true, terminate: true }` ends the run after that tool batch
  (`dist/core/extensions/types.d.ts`, `ToolCallEventResult`). **Measured:** one model request, then settle and exit.
  So an approval can wait on disk instead of in a live process.
- **Cancel:** the RPC `abort` command. **Measured:** abort at 800 ms into a 3 s model call: `agent_settled.aborted:
  true`, the assistant message is persisted with `stopReason: "aborted"`, and the process exits after we close stdin.
- **Streaming:** `message_update` carries deltas (`text_delta`, `thinking_delta`, `toolcall_delta`); `message_end`
  is the authoritative message. Tools emit `tool_execution_start/update/end` (`docs/json.md`).
- **Queueing:** while a run is live, `steer` (after the current tool batch) and `follow_up` (after the run) are
  accepted; a bare `prompt` during streaming is an error (`docs/rpc-commands.md`).

### 2. Transcript on disk

- Pi's session is JSONL: a `session` header (`version: 3`), then a tree of entries (`id`/`parentId`). Entry types
  include `message` (system/user/assistant/toolResult/custom), `model_change`, `compaction` and `usage`
  (`docs/session-format.md`). Compaction keeps every original entry in the file.
- **Pi rewrites the file in place** when it migrates an older session version: `migrateToCurrentVersion` →
  `_rewriteFile()` (`dist/core/session-manager.js:722`). So a newer pi can upgrade a file that an older dev3 then reads.

### 3. dev3 today

- Every text a task's agent receives (`dev3 message`, scheduled messages, the PR, merge and rebase hand-offs) already
  goes through one seam, `deliverAgentPrompt` (`src/bun/agent-prompt-delivery.ts`), with tmux and native arms.
- Status comes from hooks. For pi that is a generated extension (`src/shared/pi-status-extension.ts`) calling
  `dev3 hook pi` on `agent_start`, tool events, `ui_prompt_start/end` and `agent_settled`.
- pi already reads dev3's skills from `~/.agents/skills/` and takes the protocol through `--append-system-prompt
  <file>`, on fresh and resumed launches alike, because the session keeps no appended prompt
  (`agent-support-matrix.md`). Accounts work through `PI_CODING_AGENT_DIR`.
- A precedent for the setting: `experimentalAgentTraffic` "leaves no trace" while it is off
  (`src/shared/types/global-settings.ts`, `settings.agentTrafficCaveat`).

### 4. Memory baseline (this machine: macOS 26.6.2, 128 GB, 2026-12-09)

Method: `ps -axo pid,ppid,rss,pcpu` snapshot. Claude Code is every `~/.local/bin/claude`; "tree" adds its descendant
processes (MCP servers). macOS `footprint -p` is the physical footprint. For pi, a sampler read the RSS of the pi
process tree every 40 ms during an 8–12 s run (two model calls 4 s apart plus one bash tool), three runs.

| | RSS, self | RSS, with children | Footprint | While idle |
|---|---|---|---|---|
| Claude Code, 24 idle tasks (<1 % CPU) | median 490 MB (365–946) | median 704 MB (581–3027); sum **20.9 GB** | median ≈ 340 MB (86–595), all 26 | resident |
| pi, one run (RPC) | 118–121 MB | same (no MCP configured) | 79 MB | **0, no process** |

- Startup: first event 230–320 ms warm; 1.8 s on the very first run (compile cache cold).
- A 39 MB session (4 000 messages, all of it sent as context) resumed with its first event at 270–290 ms and a 465–473
  MB peak. Per-run cost grows with the session file and the active context, and only while the run lasts.
- Caveats: the fake provider sent no TLS traffic and used small requests; this run had no MCP servers, skills or
  context files. RSS counts shared pages in every process. The comparison is per-task residency, not a benchmark.
- The idle Claude Code children are MCP servers (Playwright, Trino, REA…), about 40–50 MB each. A pi task with MCP
  configured would start them **per run**, costing latency instead of memory.

### 5. FreeHand lessons that apply

From the FreeHand research (`seq:2734` reports): describe the environment instead of prescribing workflow. Give the
model a meter (turn, context, cost) instead of instructions. Boundaries belong to the environment, not to
per-action approval prompts. History is a file in the provider's format. Lower-tier models still benefit from presets.

## Decision

### D1. Runner: dev3's bun process spawns `pi --mode rpc` once per message

| Option | Trade-off |
|---|---|
| **A. RPC child per message (rec)** | Process boundary, memory freed at exit, pi upgrades independently; dialogs, `abort` and `steer` all work |
| B. pi SDK inside dev3's bun | No spawn cost, but agent memory, full-trust pi extensions and any hang or crash live in dev3 itself; pi targets Node (`engines.node >= 22.19`) |
| C. `pi --mode json` per message | Simplest, but stdin is unused, so no dialogs, no `steer`, cancel only by signal |
| D. A dev3 wrapper script per message embedding the SDK | Same as A plus a layer to maintain |

A run: spawn with `cwd` = worktree, `--session-dir` + `--session-id` (D2), `--model`, the account's
`PI_CODING_AGENT_DIR`, `DEV3_TASK_ID`, the harness protocol file and dev3's own pi extension. Then `prompt` and stream
events to the renderer as push messages. Wait for `agent_settled`, close stdin, reap. One run per task at a time,
guarded by a lock. A run that dev3 quits under (stdin EOF) or that crashes is marked `interrupted` and the task moves
to Has Questions with a "Continue" action.

### D2. Transcript: pi's own JSONL in a new dev3-owned path

| Option | Trade-off |
|---|---|
| **A. `~/.dev3.0/data/<slug>/harness/<taskId>/` via `--session-dir` (rec)** | Survives the worktree, one place per task, independent of account switches |
| B. pi's default `~/.pi/agent/sessions/--<cwd>--/` | Grouped by the worktree path, which dies with the task; split per account dir |
| C. Inside the worktree | Destroyed at completion |
| D. A dev3-normalised copy next to pi's file | Two sources of truth that drift |

The folder holds pi's `<timestamp>_dev3-<taskId>.jsonl` and dev3's `runs.jsonl`, an append-only ledger with one record
per run: id, start, end, exit, outcome, pi version, pending approval or question. It is a **new parallel path**:
nothing existing is moved, renamed or rewritten, and the slug is the frozen `projectSlug()`. Readers must tolerate
unknown entry types and fields; an unknown entry renders as a generic block, never as an error. Since pi migrates files
in place (Investigation §2), the runner refuses to run a pi older than the version recorded in the ledger. This keeps
N-2 dev3 builds reading the transcript and never lets an older pi touch a newer file.

### D3. The lifecycle without a pane

- **Status:** the runner observes the events itself, with no hook round trip. Spawn or `agent_start` →
  `in-progress`. `agent_settled` → `review-by-user` (`review-by-ai` when Automatic AI Review is on). A parked approval
  or question → `user-questions`. A stop with an error or a non-zero exit → `user-questions` plus an attention badge,
  like Claude's `StopFailure`. `dev3 hook pi` is not used for harness tasks.
- **Approvals:** the mechanism is a hybrid. The gate waits live through `ctx.ui.confirm` for a short window, then
  parks with `block + terminate`. The answer starts the next run, which pre-approves exactly the parked call (by an
  argument hash). Options:
  1. Never ask, as upstream pi does.
  2. Always wait live: the process stays resident for as long as the user is away.
  3. Always park: every approval costs a model turn.
  4. **Hybrid (rec).**

  The default policy stays **never ask**, matching today's pi preset and the FreeHand lesson. An opt-in "ask for
  destructive tools" policy reads MCP-style `annotations`. Approvals are host-owned UI, never a slot
  (`decisions/2026/12/09/extensions-run-with-honest-full-trust.md`, Decision 5).
- **Questions:** dev3's pi extension registers an `ask_user` tool (`model-only`, `terminate: true`). Its options render
  as host-owned UI, and the answer becomes the next user message. A plain question in the final text needs nothing:
  the run ends anyway.
- **`dev3 message` and every hand-off:** `deliverAgentPrompt` gets a third arm, `harness`. No live run → start one with
  the envelope as the prompt. A live run → RPC `follow_up` (rec; `steer` is an option for a "now" send). Messages that
  arrive together become one run, as the tmux hold does today. Queued messages are written to disk first, so a restart
  loses none. Scheduled messages, `dev3 pr watch` and the Create-PR, merge and rebase hand-offs need no change of their own.
- **CLI inside a run:** the agent's bash runs `dev3 …` with `DEV3_TASK_ID` and cwd = worktree, unchanged. Notes, overview,
  labels and `dev3 pr create` work as they do now. Blocking commands (`task move --status completed`, up to 10 min)
  keep the run alive. An approved completion destroys the worktree and kills the run, while the transcript survives in D2.
- **Notes at start:** the first run of a session gets the 5 newest notes, as Claude's `SessionStart` does.
- **Protocol and skills:** skills come unchanged from `~/.agents/skills/`. The protocol goes through
  `--append-system-prompt <file>` on every run, because pi does not persist it. It is a **harness body variant** in
  `src/shared/agent-skill-content.ts`: no tmux, panes, peek, hibernate or "typed text" sections, and runs and status
  described as the environment does them. It stays under `AGENT_SKILL_BODY_LIMIT` and gets its own budget-test entry.
  A meter line (turn, context, cost) goes into the run's context through the extension, as FreeHand does.
- **Surfaces that do not apply:** hibernate, wake, restart-agent-session, auto-hibernate and extra agents are hidden for
  harness tasks. `dev3 peek` answers with the transcript tail. A user terminal is a plain shell pane opened on demand.

### D4. Plugin surface: two tiers

- **UI tier:** Cordis slots in the renderer, under honest full trust, with data-shaped contracts:
  - `harnessMessageRenderers`, keyed by content-block type or custom message `customType`;
  - `harnessToolRenderers`, keyed by `toolName`, with a `next()` fallback chain mirroring pi's `registerToolRenderer`;
  - `harnessPanels`: side panels such as a PR tracker or a browser.

  Built-ins render text, thinking, bash, edit/write diffs, read and images. **Agent-authored HTML** renders in an
  opaque-origin sandboxed iframe (`sandbox` without `allow-same-origin`), because the agent's HTML is untrusted content.
  Options: a sandboxed iframe **(rec)**; sanitised inline HTML (fragile, and no scripts means no widgets); a dev3
  artifact link only (loses the inline value).
- **Trusted tier:** pi extensions in the pi process: tools, providers, context transforms, gates. dev3 passes the
  enabled ones with `--extension` per run. Consent is the same full-trust consent as UI extensions, worded as "this
  runs code with your account's rights". A pi tool's `details` pairs with a UI renderer of the same key, so one
  extension can ship both halves.
- **Never slots:** the composer's send path, approvals, `ask_user` answers, secret prompts, account and model pickers.

### D5. Release isolation

One global setting, `experimentalOwnHarness`, default off, listed in Settings → Advanced Experience. While it is off
the harness leaves no trace: no preset, no create option, no conversation view, no runner start. Harness tasks created
while it was on keep showing their transcript read-only when it is turned off, with the composer disabled. Data is
never hidden or lost. Recommended over the alternatives: a per-project toggle multiplies the states to test; an env var
fails the "a setting the user switches on" requirement; a hidden build flag ships dead code.

### D6. Slicing (each PR small, straight to `main`, all of it behind D5)

| PR | Ships | Behind the setting by |
|---|---|---|
| **H1** | The setting; task `runtime: "harness"` (optional field); create flow and an empty conversation view in place of the terminal; no tmux session for such tasks | The option and the view exist only while it is on |
| **H2** | `src/bun/harness/` runner (D1), D2 storage and ledger, lock, abort, crash recovery; host-owned composer; transcript RPC + push events; plain-text rendering. The fake OpenAI endpoint becomes a test fixture | Only `runtime: "harness"` tasks reach it |
| **H3** | Conversation UI on internal Cordis slots: built-in message and tool renderers, streaming, sandboxed HTML; approvals and composer host-owned | Same view as H1 |
| **H4** | D3: statuses from events, the `harness` arm of `deliverAgentPrompt`, hybrid approvals, `ask_user`, notes, the harness protocol body, hidden pane-only surfaces, peek | Harness tasks only |
| **H5** | D4: open the harness slots to extensions (minor `EXTENSION_API_VERSION` bump, docs, example); trusted-tier install, consent and per-run `--extension` | Slots register only while it is on |
| **H6** | Dogfooding on the user's machine. Memory and parallelism measured against Claude Code with the method above, plus a real provider; then a release decision | No code beyond fixes |

## Risks

- **Per-run cost:** every run re-reads the whole session file and respawns MCP servers. A 39 MB file still started in
  under 0.3 s, but heavy MCP setups add latency per message. H6 measures this with a real provider.
- **pi drift:** the RPC protocol, event names and session format belong to pi, and pi rewrites files on migration (D2
  pins the minimum version). The matrix verified pi 0.99.2 and this design 1.3.0. Contract tests in H2 run a real pi
  against the fake endpoint.
- **Older dev3 builds** see a harness task with no tmux session. H1 must check what N-1 and N-2 do with it, and must not
  let them try to launch an agent for it.
- **Never-ask default:** a pi agent runs every tool without asking. The boundary is the environment (worktree, account,
  OS user), as it is for today's pi preset. The opt-in gate is a convenience, not a sandbox.
- **Adoption,** not technology, is the hard part. The harness must reach parity on the daily flows (messages, PRs,
  approvals, notes) before users move.

## Alternatives considered

- **Claude Code or Codex per turn (`-p`)**: rejected by the user earlier; their interactive features would need
  rebuilding anyway.
- **A custom GUI over Claude Code or Codex**: rejected; the backend would stay closed and resident.
- **A FreeHand-style harness of our own**: a minimal loop is attractive, but pi already provides sessions, providers,
  accounts, extensions and RPC, and dev3 already supports it. Building a loop would redo that work.
- **Keeping one pi RPC process per task alive between messages**: lower latency, but it gives back the memory win the
  harness exists for.
