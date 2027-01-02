# Product UX Bible — dev-3.0

Status: Live — hand-authored, edited alongside the code it governs
Source: Hand-authored decisions, originally seeded from a repository audit
Owner: Product UX Architecture
Last updated: see `git log -- docs/ux/PRODUCT_UX_BIBLE.md` — a date written by hand here went stale within weeks

**Evidence notation says where a claim came from, never whether it matters.** `Observed` (backed by code/docs), `Inferred` (likely rule from repeated patterns), `Proposed` (recommended, not yet consistent), `Unknown` (insufficient evidence).

`Observed` does **not** mean "restates the code, safe to delete". A section can be marked `Observed` because its rule is visible in the code *and still be a decision that exists only here* — §5's surface admission rules and §10's rejected placements are the clearest cases. Judge a section by whether the code could be rewritten from it, not by its marker. This is the exact misreading that a 2026-08-21 audit made, and it nearly deleted `ux-architecture.yaml`; see `decisions/2026/08/21/split-ux-principal-from-the-better-skills.md`.

## 1. Purpose

Canonical UX architecture reference for dev-3.0. It defines how the app organizes navigation, screens, surfaces, actions, and design-token roles, and **where** new features should live. Agents must consult this (via the `ux-principal` skill) before adding a destination, surface, or action.

It is deliberately **not** the craft rulebook. Colour, contrast, typography, copy, motion, layout grammar and accessibility belong to the `better-*` skills; §9a keeps only this project's deltas and its documented overrides of them. Changing how an existing control looks or feels does not need this file at all — see `docs/agents/ui.md`.

### 1.0 North-star principle — the user is the star; optimize for the lazy human — `Observed`

**When a default, shape, or amount-of-typing trades off the human's effort against a machine's, always favor the human.** The user is a person — lazy by design, and rightly so: they should type/click the minimum and get the obvious, most-wanted outcome. Agents, scripts, CI, and supervisors are not — they can happily emit a longer command with explicit flags, read a man page, or carry extra config. So:

- **Defaults serve the human's most common intent**, even if that diverges from a machine-world convention. Example: `dev3 remote` (a hand-typed command) **backgrounds by default** because "start it and give me my shell back" is what a person wants — Docker/nginx default to foreground, but a human typing the command is not Docker. The foreground/supervised path is the one that pays the extra `--no-detach` flag, because the thing that needs it (systemd, a Docker `CMD`, a script) is a machine and doesn't mind the verbosity. See `UX_DECISIONS.md` (2026-06-28, detach-by-default).
- **Push required verbosity onto the non-human caller**, never onto the person. If exactly one side must say more, make it the agent/script/supervisor.
- This applies to CLI defaults, flag polarity (prefer `--no-x` opt-outs over `--x` opt-ins when the human wants `x` by default), prefilled form values, smart defaults in dialogs, and "do the obvious thing on Enter."
- It does **not** mean hiding power or breaking safety: destructive/irreversible actions still demand explicit confirmation (the human's effort there is the point). It means the *happy, safe, common* path is the lazy path.

Litmus test when choosing a default or flag polarity: *"who is typing this, and what do they most want with the fewest keystrokes?"* If the answer is "a human, who wants X" — make X the default and let machines opt out.

### 1.1 Instrument & celebrate — countable progress feeds the Velocity Cockpit — `Proposed`

**dev-3.0 ships a surface whose entire job is to make shipping *feel* rewarding — the read-only Productivity Stats / Velocity Cockpit (`stats`).** People love a number that ticks up; the cockpit is where the product turns raw activity into motivation. Treat it as a first-class consumer of every new feature, not an afterthought.

- **Instrument by default.** When a feature produces a *countable, repeatable* signal (a thing shipped, a run completed, a streak, a volume, a milestone crossed), emit that signal into the stats pipeline **at build time** — extend the `getProductivityStats` event shape (`src/bun/rpc-handlers/productivity-stats.ts`) and/or the pure aggregation engine (`src/mainview/utils/productivityStats.ts`) — rather than bolting analytics on months later. The data should *exist* even if you don't draw a chart for it yet.
- **Then surface it — selectively.** If the metric is *motivational* (progress, momentum, achievement, milestone), add a visualization to the cockpit. If it is merely *diagnostic*, keep the data but do **not** clutter the cockpit with it.

**Guardrails — this is not a license to dump every counter onto one screen:**
- The cockpit is **read-only**. Never add a **data filter** (slicing by project/agent/label — a new dimension beyond the time axis), durable config, or any mutation there (`ux-architecture.yaml surfaces.stats_dashboard.forbidden`). It celebrates; it does not operate. **Permitted exception — temporal navigation of the existing time range:** the prev/next period stepper (browse past days/weeks/months) is an *extension of the time-range switch on the same axis*, not a new control class — it stays read-only, its offset is ephemeral (not persisted), and it adds no new data dimension. Time is the one axis the cockpit already governs; navigating along it is allowed, filtering across new ones is not.
- Respect a **complexity + honesty budget**. Prefer one strong motivational signal over five weak ones; consolidate; a new metric must *earn* its place. A wall of near-zero gauges is worse than no gauge.
- **Forward-only honesty.** If a signal only starts being recorded now, show an honest "tracking since" / empty-state treatment (as the LOC views do) — never backfill fake history or imply data you don't have.
- **Motivational ≠ vanity-at-any-cost.** The number must be *true*. Don't inflate or double-count to look impressive — a dishonest cockpit destroys the trust that makes it motivating.

Litmus test when shipping a feature: *"does this produce something countable a developer would be proud to watch tick up?"* If yes — emit the data now, and surface it on the cockpit when it motivates. See §5 (Productivity Stats surface), §9 (budgets), §10 (placement rules), and `UX_DECISIONS.md` (2026-06-29).

### 1.2 Human attention is the scarcest resource — `Proposed`

**Many agents, one person: every question, badge and card is paid for with their attention.** Before adding one, ask whether the agent could avoid asking, then whether it is in the right order.

- Questions reach the person through the coordinator when there is one, highest priority (P0 to P4) first, then the oldest.
- What an agent settles instead of asking is always visible, with its reason.
- How much a coordinator may settle is the person's setting. Nothing else moves it: not past answers, not silence.
- Saving attention never costs control: no answer is never consent.

What a coordinator's user must know without reading the chat has one place, "While you were away", and what the coordinator settled has its own beside it, "Decided for you": never one list for both, never a further strip, badge or notification. Both buttons stay when read or empty, only paler (`decisions/2026/12/29/while-you-were-away.md`, `decisions/2026/12/30/decided-for-you-apart.md`).

Above the message box, leave 6px between rows. Background commands take one full-width line below the decision and jump row, inside the subagent frame if present. A preview grows upward; no command reserves space when idle (`command-line-above-the-composer`).

Question priority, "Decided for you", the autonomy switches and a child's question going to its coordinator first are built. What is settled, proposed and rejected: `decisions/2026/12/27/human-attention-is-the-scarcest-resource.md`.

## 2. Product overview

### Product type — `Observed`

- **App type:** Full-screen desktop web app. Electrobun shell (Bun main process) renders a React 19 + Tailwind + Vite webview. Not Electron, not a website.
- **Primary users:** Developers running multiple AI coding agents (Claude Code, Codex, Gemini CLI, Cursor) across many tasks; terminal-centric power users.
- **Primary jobs:** create a task → get an isolated git worktree + tmux terminal with a preconfigured agent; track tasks on a Kanban board; run git/PR/dev-server operations per task; manage multiple git-repo projects with lifecycle scripts.
- **Operating mode:** Long-lived window, keyboard-heavy, many concurrent terminals. Density is expected and tolerated by the audience — but not unlimited (see budgets).

Evidence: `concept.md`, `AGENTS.md`, `src/mainview/state.ts`, `src/shared/types.ts`.

### Known gaps

- No URL routing — navigation is a screen-based `Route` union (`src/mainview/state.ts`).
- No formal `<Button variant>` component — buttons are inline-styled with semantic tokens.
- No multi-select / bulk-action model on the board (per-task actions only).
- No dedicated `--info` semantic token (accent/blue is reused).

## 3. Object model — `Observed`

| Object | Route (screen) | Detail | Owner | Common actions | Evidence |
|---|---|---|---|---|---|
| Project | `dashboard` | `project` | workspace | add, clone, open settings, reorder, remove, pull main | `types.ts (Project)`, `Dashboard.tsx`, `ProjectSettings.tsx` |
| Project (kind: virtual) | `dashboard` (badged) | `project` | workspace | add (Operations), open, rename, remove | `types.ts (Project.kind)`, `AddProjectModal.tsx`, `data.ts (addVirtualProject)` |
| Task | `project` (card) | `task` (full terminal) / split in `project` | project | create, move status, rename, set overview, note, spawn variants, add attempts, duplicate, delete, watch, keep-alive, open-in, git, dev-server | `types.ts (Task)`, `TaskCard.tsx`, `TaskHeader.tsx`, `application-menu.ts` |
| Extension | Settings → Extensions; its tools: chat's Context tab | — | workspace; tools: one chat | install from folder (desktop), trust (danger consent, Cancel focused), enable, remove, kill switch (remote: off only); tool switches (this chat) | `extensions.ts`, `ExtensionsSettingsSection.tsx`, `context-extensions.tsx` |
| MCP server | chat's Context tab; Settings → Agents → Bobr | — | one chat, or every chat | Load / Unload (this chat), switch per tool (this chat), switch (every chat), Retry; one click when the user's own app has it, else the whole definition first; desktop only, never on foreign code | `context-mcp.tsx`, `HarnessMcpSection.tsx` |
| Label | — (overlay on tasks) | — | project | create, rename, recolor, assign, filter | `types.ts (Label)`, `LabelPicker.tsx`, `LabelFilterBar.tsx` |
| Epic | — (card chip; Settings → Tasks & Board → Epics) | — | workspace (global) | create, rename, recolor, archive, assign, filter `epic:` | `types/epics.ts`, `EpicChip.tsx`, `EpicsSettingsSection.tsx` |
| Custom Column | — (board column) | — | project | create, rename, recolor, set LLM instruction, attach agent | `types.ts (CustomColumn)`, `KanbanView.tsx` |
| Note | — (clamped preview in inspector → own overlay) | — | task | add, edit, delete | `types.ts (TaskNote)`, `NoteItem.tsx`, `task-info-panel/TaskNotes.tsx`, `TaskNotesOverlay.tsx` |
| HTML Artifact | — (conditional Runtime-bar entry; rows in the archived task modal) | docked panel or popup (§5) | task | view, fullscreen, navigate history, find in content (⌘F), download HTML/ZIP, open in web browser | `types.ts (SharedArtifact)`, `TaskArtifactViewer.tsx`, `show-artifact.ts` |
| Automation | — (managed in `project-settings` tab `automations`) | — | project | create, edit, enable/disable, run now, view run history, delete | `types.ts (Automation)`, `ProjectSettings.tsx`, `automations-scheduler.ts` |

**Automation (`Observed`, 2026-07-05):** a per-project scheduled agent run — an RFC 5545 RRULE subset + IANA timezone, a stored prompt, and an agent choice. When a schedule fires, it creates an **ordinary task** on the board — automations never grow their own board, destination, or task list. Provenance: the created task records its `automationId` and the card shows a small clock glyph; run history is persisted per automation and shown only inside the Automations tab. Missed runs are surfaced (toast + per-automation status), never silently skipped. A built-in **"What I shipped" report template** pre-fills the create form; the resulting digest is again just a task. CLI: `dev3 automations …`.

Task lifecycle states (`ALL_STATUSES`): `todo`, `in-progress`, `user-questions`, `review-by-ai`, `review-by-user`, `review-by-colleague`, `completed`, `cancelled`. Most transitions are hook-driven, not manual.

**Project kind (`Observed`, 2026-10-22):** `Project.kind` is `git` (default) or `virtual`. A **virtual "Operations" board**'s tasks run an agent + shell in a managed or chosen folder; an attached repo (`Task.attachedRepo`, Git-bar **Attach repository**) adds read-only diff + review. A git project can switch its **git workflow** off (`gitWorkflow: false`, Board tab): its tasks share the project folder unless one takes `Task.ownWorktree` (New Task Working folder), which keeps its own Git bar. Both hide the AI/PR review columns, and a shared-folder task the branch/diff/PR tooling. Built-in board hosts **Quick-shell** (⇧⌘`). See `per-project-git-workflow-switch`, `own-worktree-in-a-gitless-project`.

**Keep alive (`Observed`, 2026-10-20):** `Task.keepAlive` is a **property of the task**, same class as `Task.draft`/`hibernated`/`sensitive` — never a column, a kind, or an action. Inert but for the bun watchdog that auto-revives a task whose agent process exited, via `resumeTaskSession`. Surfaced NOT as a column (the task keeps its status) but a passive card marker + an `is:keepalive` filter; toggled from the context menu / `dev3 keep-alive`. Why: [keep-alive-is-a-task-property-not-a-column](../../decisions/2026/10/20/keep-alive-is-a-task-property-not-a-column.md).

**Project sensitivity (`Proposed`, 2026-08-05):** `Project.sensitive` is a **property of the project**, in the same class as `Task.draft` / `Task.hibernated` — never a column, a kind, or an action. It is inert on its own: it changes nothing until streamer mode is on, and then it changes three things at once — the project's name and its tasks are masked wherever they render, the project cannot be entered, and no notification from it reaches the user. It is the only property that is allowed to refuse a route (§10 privacy-sensitive object row).

## 4. Navigation model — `Observed`

The app uses a **screen router** (`Route` union + `useReducer` with a 15-entry back/forward history), not URLs.

### Global navigation

Destinations: `dashboard`, `project` (Kanban — the daily home), `task`, `project-terminal`, `settings`, `project-settings`, `changelog`, `stats` (Productivity Stats / Velocity Cockpit), `agent-traffic` (§5.9). Menu-only routes (no nav item; kebab, View menu, palette): `sessions`, `library` (§5). Debug: `gauge-demo`, `viewport-lab`.

Mechanism: `GlobalHeader` breadcrumbs (`Dashboard > Project > Task`) + back/forward + native application-menu `View`.

- **Allowed:** stable destinations, workspaces, major product areas.
- **Forbidden:** one-off actions, filters, temporary state, object-specific controls.
- **Budget:** ≤ 8 top-level destinations, max depth 2. Debug screens stay menu-only. The eight above **are** the budget — spent, so a ninth replaces one. Was 7 while `main` shipped 8: a violated budget teaches arguing past the number, not consolidating.

### Breadcrumbs — `Observed`

Show location only. Text click navigates; a segment's chevron opens a **switcher over that segment's own object** — project name → project switcher, task `#seq-N` badge → variant menu (`SiblingPopover`, chevron only with ≥2 live variants, so it is never a dead control). Switching is not a command; no commands in breadcrumbs. A space the user came through is a **plain-link** level between home and the chip (`dev-3.0 / AI / Nanochat`); the tail always carries the switcher, naming the space on a space board and the project below it. The task segment also carries the passive **native-backend marker** (§5.6) — identity, not an action.

Evidence: `GlobalHeader.tsx`.

### Tabs — `Observed`

Only in `project-settings` (`global | project | worktree | automations`). Budget ≤ 6 visible tabs.

### Command palette (⇧⌘K nav · ⇧⌘P actions) — `Observed`

Keyboard-only, one `PaletteShell`; modes, hotkeys and rules: the palette note under the §5 table. Nav complements `Cmd+1..9` and the breadcrumb dropdown. `Find coordinator…` opens a scoped picker of active coordinators (by `taskType`, all projects, state-labelled).

## 5. Surface model — `Observed` unless noted

| Surface | Purpose | Allowed | Forbidden | Evidence |
|---|---|---|---|---|
| Global header | Location + switching + app utilities | breadcrumb, destination, project switcher, settings/changelog entry, tmux manager, prevent-sleep (awake) toggle, **≤3 resource pills** (memory, CPU, disk; each only at warn/critical), **≤1 conditional agent-traffic pill** (§5.9), stale-tmux pill (§12.6), agent rate-limit readout (dwell-armed account switch; Sessions link) | task-scoped action, dense filters, destructive primary | `GlobalHeader.tsx` |
| Application menu (native) | Canonical home for the full action taxonomy | every action type | — | `application-menu.ts`, `menu-actions.ts` |
| Board (`BoardHost`, §5.11) | Primary work surface, one board view at a time | shared filter row (token DSL + funnel; label chips are a view of it), view + Active|All switches + options; Kanban: cards, create-in-column, drag-move, column config | durable global config, route state | `BoardHost.tsx`, `KanbanView.tsx`, `LabelFilterBar.tsx`, `FilterFunnel.tsx` |
| Task card | Compact task summary | status dot, labels, variant dots (≤3 → sibling popover), open, context menu, git badge, native-backend marker (§5.6), held-messages chip, **one dev-server split control (open \| stop, §9)** | full settings, global destination, unbounded dot rows, dev-server start/restart/logs | `TaskCard.tsx` (large: watch density) |
| Task info panel (inspector) | Active-task control: git, dev server, scripts, notes, tmux, open-in | object/git/dev-server actions, metadata, **capped** notes preview (§5.8) | global destination, cross-project action, an uncapped note list | `TaskHeader.tsx` (densest surface) |
| Agent traffic (destination) | Live map of recorded message attempts, either presentation (§5.9) | inspect tasks/messages, search, history window, delivery filter, pick presentation, open task, short message | agent launch/resume, task lifecycle action, inferred replies, own chrome above the header | `agent-traffic/AgentTrafficScreen.tsx` |
| Task notes log | The whole agent-written note log of one task | read every note, add, edit, delete | task lifecycle action, git mutation, global destination | `TaskNotesOverlay.tsx` (sheet narrow, dialog wide; §5.8) |
| Terminal immersive fullscreen | Ephemeral task-bound terminal workspace for focused tmux work | tmux terminal, existing tmux window/pane controls, `dev3` brand, one wide Exit full screen action | global/app header, task switching UI, inspector controls, route persistence, any tmux pane/layout mutation | `App.tsx`, `TaskHeader.tsx` |
| Harness conversation (flag) | One tab row, none for a lone chat. Make primary reroutes messages. | Collapsed handoff, time/icon rail, streamed safe Markdown, folded tools/steps/thinking, click-load images (Expand, also of question, sent and generated pictures: task image viewer; open-comment count on the picture), question/approval/card/comment dock, subagent/command strip, margin discussions, status/errors, dev3 crash resume/Retry/follow-up, AWS sign-in card when a Bedrock session ended, ≤100-row paging under a whole-chat scrollbar, ⌘F find, jump to latest/own message, Session first. One composer: images, files, pastes, model/effort/account/permissions/text-size chip, usage, switch divider, Send ↔ Stop | terminal controls, agent HTML/iframe, automatic remote images, second composer, status moves, native dialog | `HarnessConversationView.tsx`, `TaskTabs.tsx` |
| Diff review viewer | Full-screen read + inline-review of a task's diff | view-mode toggle, file-tree nav, search, mark-read, per-file copy-path, inline comments, review export/copy/reset | task lifecycle action, git mutation, global destination | `TaskDiffViewer.tsx` (see 5.3) |
| Task image viewer | Task-bound lightbox for images, video, audio and 3D models from `dev3 show-image`/`show-media` and dev3 replies (rail, newest first); the only viewer for reply media | image display, clip play (no autoplay), video transport (frame step, speed, timeline comment ticks, Comment at playhead), Annotate strip above the stage (default on; markers + Comments, never on the picture), history nav (thumbnails, prev/next, arrows), stage zoom, copy image, download (header + own right-click menu), reveal path, 3D model stage (toolbar: surface modes, Maps menu, projection; view cube and camera pill on the picture; Annotate: a click pins a point to the surface, a drag still turns, shapes belong to one view that opening their comment restores; the rest in one Scene / Details side panel), delete clip file or older large clips (destructive, right-click + rail-end button, confirm) | global destination, task lifecycle/git mutation, persistent inspector button (badge is conditional), SVG render (v1) | `TaskImageViewer.tsx` |
| Task artifact viewer | Interactive HTML plus local CSS/JS/raster assets via `dev3 show-artifact`; docked panel by default; lightbox for Bobr, opt-in or slotless | sandboxed display, history nav, theme sync, floating ⌘F find over the content (§10), network integrations, HTML/ZIP download, open in the OS web browser (§10), live page | global destination, task lifecycle/git mutation, parent DOM/RPC access, native dialog (trusted scripts can self-navigate their iframe), a second viewer instance | `TaskArtifactViewer.tsx`, `artifact-panel.tsx`, `shared-artifacts.ts` |
| Library (destination) | Every artifact and shown media, all projects and task statuses | search, type/project/sort, unseen filter, disk-by-project/task strip, open in the task viewers, open task (archived too); row `⋯` (copy path, desktop reveal, delete clip) + a selection bar deleting clips via the shared-media APIs; keep/pin next | own viewer, own delete logic, index file, header button | `library/LibraryScreen.tsx`, `shared/library.ts` |

**Archived tasks reach their agent outputs through enumerated rows, not the Runtime bar (`Observed`, 2026-08-08).** A completed/cancelled task has no Runtime bar, so `TaskDetailModal`'s archived view lists every image and artifact as its own clickable row (`SharedOutputsList.tsx`), above Notes: the deliverable outranks the commentary. Rows open the App-hosted viewers at their own index.
| File explorer | Read-only tree beside a terminal/chat (task, Repo) | browse, preview, copy/insert path | mutation, git colour, board mount | `FileExplorerFrame.tsx` |
| Modal | Focused create/confirm | create flow, confirm, focused config | navigation, persistent dashboard | `*Modal.tsx` |
| Popover | Contextual preview/hint | preview, hint, quick action, remediation | multi-step flow, primary destination | `*Popover.tsx` |
| Context menu | Right-click / long-press object actions; ONE menu per object class, shared by every surface | object action, open-in, destructive | global destination | `TaskContextMenu.tsx` |
| Settings | Durable configuration | configuration, preference, integration, scripts | daily operational action | `GlobalSettings.tsx`, `ProjectSettings.tsx` |
| Sidebar | Active-task jump list (readiness-tier work queue: headerless coordinators tier → NEEDS YOU = Your Review, Has Questions, PR Review → custom columns → WAITING = Agent is Working, AI Review; priority-sorted). Row zones mirror the Kanban card: LIFECYCLE rail → title → signals → muted identity line | destination, task jump, **lifecycle move + quick-complete (shared `TaskCardRail`, `autoLabel` form, §9)**, priority re-order (badge picker), terminal preview, search + token-DSL task filter (funnel, active-statuses pool), variant dots (≤3, clickable → sibling popover), native-backend marker (§5.6) | durable config, action strip, git/dev-server action | `ActiveTasksSidebar.tsx`, `ActiveTaskRow.tsx`, `TaskCardRail.tsx`, `sidebarTiers.ts`, `FilterFunnel.tsx` |
| Command palette (⇧⌘K/J/L nav / ⇧⌘P actions) | Type-to-find nav (3 Tab-switchable modes: projects / tasks / combined) + type-to-run commands, one shell | destination, fuzzy search, object jump (project + task), command runner (action mode, `commands` slot) | destructive action, modal/inline flow, durable config without friction, dense filters (funnel chrome) | `PaletteShell.tsx`, `GoToPalette.tsx`, `CommandPaletteModal.tsx`, `commands/` |
| Keyboard-shortcuts overlay | Read-only keymap reference (App + Terminal tabs) | grouped shortcut rows, tab switch | action runner, durable config, nav destination | `KeyboardShortcutsModal.tsx`, `keymap.ts` |
| Hint navigation overlay | Keyboard-only jump-to-target (Vimium-style) | per-target letter badge over any `[data-hint-id]` (task card, project row, sidebar task), type-to-jump | mutation/destructive target, visible chrome, durable config | `HintOverlay.tsx`, `utils/hintLabels.ts` |
| Toast | Transient feedback for **every** origin (in-app action, agent/CLI push, background watcher) — one anatomy: optional source line → message → optional click target → swipe/X dismiss | status, error, success, warning, click-through to the surface the toast is about | persistent/primary action, multi-step flow, a fabricated source line | `toast.tsx` (see §5.7) |
| Diagnostics (crash + error surface) | Make renderer faults visible in remote/mobile where there is no devtools | crash fallback (error boundary), bootstrap phase + timeout→retry, captured error list, copy/clear, conditional floating entry | navigation destination, mutation of app data, permanent chrome in the happy path | `RootErrorBoundary.tsx`, `BootstrapScreen.tsx`, `DiagnosticsPanel.tsx`, `DiagnosticsIndicator.tsx`, `diagnostics.ts` (see §5.5) |
| Inline help (Tooltip / HelpSpot → HelpCard / help mode) | Explain what a section is, why it exists, what to do in it | fast control tooltip, section (i) in header-bearing surfaces, rich read-only HelpCard, screen-wide help-mode overlay | mutation inside a HelpCard, permanent (i) in quickbars/cards/toolbars | `Tooltip.tsx`, `HelpSpot.tsx`, `HelpCard.tsx`, `HelpOverlay.tsx`, `help.ts` (see §5.4) |
| Productivity Stats (Velocity Cockpit) | Read-only showcase of shipping output over time | hero speedometer gauges, SVG bar/area charts, per-project gauge wall, counters, time-range switch + prev/next period navigation, per-project→board jump | mutation, lifecycle/config action, header button, data filter (new dimension beyond time) | `ProductivityStatsView.tsx`, `components/stats/*` |

**An agent output gets a pane's slot; one host mounts it (`Observed`, 2026-11-21).** Images use an App-hosted lightbox. The artifact viewer is the dock's artifact panel, three shapes: **docked side panel, a terminal agent's default**; that lightbox, **Bobr's default** (its dock button is remembered), else for `openArtifactsInPopup` or no room (archived modal, narrow, off-screen toast); **hidden** when its task is not on screen (route left, inline diff, immersive) or behind a tab, never a popup over a board. It stays mounted, re-hosted on a flip (`artifact-viewer-dock-panel`). A new task-scoped viewer inherits the lightbox; other panels join as tabs.

Note: native menu is the **overflow/expert** surface; frequent actions are mirrored into DOM toolbars (inspector, board).

The **command palette** is keyboard-only (no button, no creep), one `PaletteShell`. **Navigation** is a 3-mode `GoToPalette` — Projects (⇧⌘K; plain ⌘K stays with the terminal), Tasks (⇧⌘J), Combined (⇧⌘L); Tab or the tap strip switches. Projects fuzzy-match (`utils/fuzzyMatch.ts`); Tasks reuse the token-DSL **matcher** (`utils/taskSearch.ts`, never the funnel — no dense filters), recency-ordered on view. **Actions (⇧⌘P):** fuzzy-run a command from the `commands` slot, context-applicable only, no destructive/modal flows. It is **not** the task switcher — that (Option+Tab) hold-cycles *active* tasks; the palette type-searches. Hotkeys avoid `Cmd+T` (new-tab; the terminal intercepts it). Two-surfaces-one-shell: `UX_DECISIONS.md` (2026-06-18, 2026-10-08), `decisions/2026/10/08/go-to-palette-three-modes.md`.

### 5.1 Task info panel — bar model (2×2) — `Observed`

The inspector header (`TaskHeader.tsx`, both collapsed and expanded states) is a **2×2 grid of quickbars**: two rows, each split into a left and a right bar by a `flex-1` spacer. Width beats more rows above the terminal (height budget `MAX_RATIO = 0.33`). **Each bar owns exactly one action domain. Panel chrome is not a bar.**

| Bar | Position | Domain | Contents | Evidence |
|---|---|---|---|---|
| Context | row 1, left | task identity & lifecycle | variant switcher (conditional, leading), watch toggle, status dropdown, diff-summary badge, include-tests toggle, label strip | `task-header/builtin-status.tsx` |
| Session/Agent | row 1, right | drive the session & agents | migrate to dev3, new terminal (chat-led task only), spawn extra agent, bug hunters, pane controls (on a dev3 task only while its terminal is in front), send message later | `task-header/builtin-session.tsx`, `TaskPaneControls.tsx` |
| Git | row 2, left | branch & PR | branch chip, changes summary, git actions, PR | `task-header/builtin-git.tsx` |
| Runtime & access | row 2, right | project runtime outputs + access to them | open-in, scripts, dev server, ports, separate conditional Images and Artifacts controls (count>0 only); ports/resources also render as detail in the expanded body | `task-info-panel/TaskOpenIn.tsx`, `TaskSharedImages.tsx`, `TaskArtifacts.tsx` |

Rules:

- **Row 1 = "Drive"** (what the task is + how I control its session). **Row 2 = "Outputs"** (what the work produces and how I access it: branch/PR + open-in/scripts/running server). open-in lives here because it opens the produced worktree, and keeps the Runtime bar balanced.
- **Chrome** (collapse/expand, fullscreen toggle, ⚙ worktree-settings) is pinned to the far right edge of row 1 and is **not** counted as a bar or against any bar's budget.
- A new control must be assigned to exactly one domain and placed in that bar. Do not drop it into whichever bar has room — that is how the pre-2026-06 "everything in row-1-right" dumpster happened.
- **Label overflow:** the Context bar shows up to `MAX_INLINE_LABELS` (4) chips inline, then a `+k` chip (hover lists the rest). The full label list still renders in the expanded metadata grid, so the inline strip may truncate safely.
- **Variant switcher (conditional):** when the task's variant group has ≥ 2 **alive** (active-status) variants, the Context bar leads with a compact segmented switcher — one numbered chip per alive variant (status-colored, current highlighted); click switches the workspace to that sibling. It counts as **one composite control** (like the label strip) and is an explicit conditional exception to the four-control budget; no unrelated control inherits the exception. Keyboard: `⇧⌘[` / `⇧⌘]` cycles alive variants (registered in `keymap.ts`).
- **Tight bars fold, they never overflow:** each bar is boxed (`min-w-0 overflow-hidden`) so its contents cannot paint over the neighbouring bar or the pinned chrome, and the fold order is driven by the **panel's own width** (`useContainerWidth`, not `useCompact`): `< 1280px` folds the label strip to its `+k` chip, clamps the branch name and drops the text labels of the tmux-layout and Runtime controls; `< 900px` also drops the label strip and the include-tests toggle. Long sentence labels are banned from a bar — the chip carries the short label, the sentence lives in the tooltip (see decision 164).
- **Registry-driven (§5.12):** `Observed`: each bar is a `taskHeader` region (one built-in item per control). `Proposed`: each item declares one region (none = rejected); chrome stays pinned, unbudgeted, built-in only. A per-region ghost "More" holds only extension and user overflow; a 5th built-in still promotes its domain to a row. All layouts read the same items; user layout (§5.10) is global.
- Per-bar visible-action budget stays at the toolbar default (≤ 4 visible, then overflow). **Explicit exception:** the Runtime bar may additionally show separate `Images` and `Artifacts` controls when those outputs exist; both are conditional, user-selected identities rather than permanent chrome. Do not use this exception for unrelated controls.

### 5.2 Keyboard-shortcut registry, editor + reference overlay — `Observed`

Keyboard shortcuts are the app's primary interaction model, so they get a **single source of truth**:
`src/mainview/keymap.ts` declares every **app-level** shortcut as data (`id`, machine-readable
`defaults` bindings, `descKey`, `category`, `remappable`). The registry **drives dispatch**: handlers
ask `matchesShortcut(e, id)` instead of hand-writing modifier conditions, so a user rebind takes
effect everywhere at once. Display strings are *derived* from the bindings, never authored twice.

**Three consumers, one registry — each with its own job:**

| Surface | Job | Rule |
|---|---|---|
| `keymap.ts` + `resolveKeymap()` | data + dispatch | the only place a combo is defined; overrides layer on top of `defaults` |
| `KeyboardShortcutsModal` (⌘/) | ephemeral **reference** | read-only; shows the *resolved* combo, never the default; no edit affordance |
| Settings → **Keyboard** category | durable **configuration** | the only place a binding is changed |

Reference and editor are **not duplicates** — they are different action classes (`onboarding/help`
vs `configuration`), and the manifest forbids durable configuration inside the reference overlay. The
overlay may carry exactly **one** `link` to the editor ("Customize…"), never inline editing.

The overlay is reached only via **Help → Keyboard Shortcuts**, the **⌘/ (Ctrl+/)** chord, and the
**⇧⌘P** palette — never a toolbar/header button (toolbar-button-creep) and never a navigation
destination (ephemeral reference ≠ a place). The same `keymap.ts` data renders the README table and
the website (`docs/index.html`). Adding a new app-level shortcut **must** add a `keymap.ts` entry.

**Not every shortcut is remappable, and the UI must say so rather than hide it.** Structural
bindings — the `g`-prefix chord sequences, the `⌘1–9` / `⇧⌘1–9` digit families, the hold-modifier
task switcher, and `Esc` — stay fixed and render as read-only rows with a one-line reason. Hiding
them would make the editor read as an incomplete keymap; greying them out with a *why* is the honest
form.

See `UX_DECISIONS.md` (2026-06-19, 2026-08-02).

### 5.3 Diff review viewer — `Observed`

Full-screen surface (`TaskDiffViewer.tsx`) opened by `diff_summary_badge` (Branch) and `changes_summary` (Uncommitted if dirty), pinned. It is a **read + review** surface: it renders a task's diff and lets the user attach inline comments, then export them as an XML review prompt for the agent. It performs **no git mutation and no task-lifecycle action** — those stay in the inspector and native menu.

Layout = left **Files aside** (collapsible, `22rem`) + right **diff stream**.

**A history step, not a destination (`Observed`, 2026-08-22):** because it fills the screen it reads as a page, so Back must return to the task and Forward to the diff. It earns that by riding the task route as a `diff` field (`routeWithDiff`, action `openTaskDiff`) — no new `screen`, no breadcrumb segment, no nav entry. **The bar is full-bleed replacement of the surface underneath**: an inspector, a popover, a bottom sheet or a docked pane must NOT become a history entry, or Back stops meaning anything. See `decisions/2026/08/22/diff-view-is-a-history-step.md`.

- **Top toolbar (right of file tree):** diff-mode segmented control (`uncommitted | branch | unpushed | recent`, mode persisted), view-mode toggle (`split | unified`), include-tests toggle, search (`Cmd+F`, in-diff find with next/prev + highlight), close/back (`Esc`). The `recent` ("Recent commits") segment is a **split-button**: the body activates `HEAD~N..HEAD` (committed-only, clamped to the branch's own commits) at the current N; a `▾` caret opens a preset popover (1/2/3/5/10). N is **not** persisted — it resets to 1 on every diff open — while the mode selection follows the same localStorage preference as the other three. Body label reflects the selected N; the header sub-label reflects the *effective* (clamped) count honestly.
- **Files aside** contains two cards: the **Review export card** (top) and the **Files card** (read-progress + expand/collapse-all + the file tree).
- **Per-file header (diff stream):** status chip (A/M/D/R/C/T/?), path (click = expand/collapse), **copy-file-path** icon button (role `neutral`/icon), `+N/−N` stat pill, **mark-read** checkbox (success-tinted when read), expand/collapse caret. The path renders as **one truncating line at every width** (directory truncates, basename always survives) and the identity column carries a `basis-[15rem]` floor, so the trailing controls wrap onto a second row instead of squeezing the path into a one-character-per-line column.
- **Inline comments:** drag across the gutter for a line range (or hover `+` for one line) → composer opens → comment is added to a per-file/per-side/per-line thread. Threads render inline and are editable/deletable in place.
- **Inline comments in the markdown preview — selection-triggered:**Select prose inside a file's md preview → a **floating `Add comment` button** over the selection (zero toolbar slots, same exemption class as the split-resize grip in §10) → the shared composer opens under the selection → the comment lands in the *same* per-file/per-side/per-line thread as a gutter comment, because rendered blocks carry their source line range (`data-md-line-start/end`, from mdast positions). Side follows the rich-diff block: `removed` comments `oldFile`, `added`/`context` comment `newFile`. **Rules:** no gutter, no per-block hover `+`, no "comment mode" toggle in the toolbar. A selection that resolves to no source line (mermaid SVG, an image, a caret-only click) shows **no** button rather than a disabled one. Preview mode must also **show the file's existing local threads**, both halves required: the commented **block is marked in place** (accent left border, via the line-stamping component override — never by mutating the DOM under React), and the threads render **in full under the preview**, ordered by line, each row scrolling to and flashing its block. Bubbles are *not* interleaved between blocks: the document is parsed as one unit, so splitting it would break reference links and footnote definitions. GitHub threads on the file get one slim `N review threads → Source diff` link (never silently dropped).
- **Composer actions (budget: 3):** `Cancel` (`neutral`), **`Send now`** (`secondary`), `Add comment` (`primary`). `Send now` is the one-shot lane: parked in the review and shipped to the agent in one click. **No send ever deletes a comment** — a resolved send only proves the keys left dev3, so the text is marked `Sent` and kept; clearing stays the explicit, confirmed `Reset review` (decision `never-destroy-a-review-on-send`).
- **Per-comment actions (budget: 3, no growth):** `Edit` (`neutral`), `Delete` (`destructive`), `Send to agent` (`secondary`) — the same pattern as the GitHub thread action, pushing that single comment into the task terminal. Sending is per comment and **sticky**: the comment is marked `Sent`, persisted with the review, and leaves the export payload, so `Copy review` and the batch send cover **only unsent** comments; editing a sent comment clears the mark. Once the agent resolves a comment, `Send` becomes `Reopen` — still three controls. The batch send marks rather than wipes (the pre-2026-08-10 auto-clear destroyed reviews whose delivery was never proven).

**Review export card — action hierarchy (the one budgeted cluster):**

The whole cluster lives on the card's **title line** — count and all three actions in one `h-7` row — and the card collapses to that single line plus one hint sentence when the review is empty. Rare actions do not get full-width buttons here; an empty review renders no buttons at all.

| Control | Role | Token | Visibility |
|---|---|---|---|
| Copy | `primary` (the single primary here) | `bg-accent-fill` solid, success-tint on copied | only when ≥ 1 comment |
| Send | `secondary` | `bg-base` + `border-edge`, success-tint on sent | only when ≥ 1 comment |
| Reset review | `destructive`, low-emphasis, **icon-only** (`aria-label` + tooltip) | ghost-danger: `text-danger` + `border-danger/30` + `hover:bg-danger/10` | only when ≥ 1 comment; confirmation required |
| Comment count | `status` | plain mono text, **never a bordered box** (a boxed number reads as an editable input) | only when ≥ 1 comment |
| Comment item | `link`-like (scroll-to) | `bg-raised/65`, accent on hover; titled `Comment N/total` | per comment |

**GitHub PR review layer (read-only) — `Observed` (2026-07-19):** when the task has a PR, the viewer renders its review threads inline on their lines (same widget/extend mechanism as local comments; GitHub glyph, author, timestamp, markdown body) plus a collapsible **"Conversation (N)"** strip at the top of the diff stream for top-level PR comments. That strip is the layer's one control cluster (collapse, show-resolved toggle, refresh, fetched-at, PR link) — never toolbar buttons. Unresolved threads expand by default; resolved hide behind the toggle; threads that no longer map onto the diff collapse into a per-file "Outdated" group (absent files group inside the conversation block) — nothing is silently dropped. Inline anchoring is **branch-mode only**; other modes show a slim "N review threads → Branch diff" hint. Per-thread actions: `Send to agent` (`secondary` — a fix prompt into the task terminal; the surface primary stays Copy review), `Open on GitHub` (`link`), `Include in export` (opt-in; exported entries carry an origin marker). **Hard rule: no writes to GitHub from this surface — links out instead.** Data: one cached on-demand RPC (gh GraphQL) on diff open / manual refresh; badge counts stay on the background PR poller.

Rules specific to this surface:
- **One primary only** — `Copy review` owns it. `Reset review` is destructive and must never carry primary/accent fill (would compete and risk an accidental data-loss click). It sits below Copy, lower-emphasis, gated behind a `confirm()` dialog.
- **The review lives on the task record, and the agent closes it.** Comments are `Task.review` entries (`src/shared/review.ts`), one RPC per change: the same list on the desktop, in a remote browser and in the agent's `dev3 review list`. Each carries a typed anchor — `diff-line` here, `artifact-element` from the artifact viewer — and the export card lists both, artifact entries last. No TTL: the agent resolves a comment (`dev3 review resolve <id> --reply "…"`), its reply renders under the bubble and `Send` becomes `Reopen`; the user clears with **Reset review** or Delete. Clipboard is transport, not store; leaving the surface discards nothing. An old `localStorage` review imports once.
- **Artifact comment mode shares this review — `Observed` (2026-09-16):** the artifact viewer's one header toggle turns the frame into a picking surface (click reports selector, text, nearest heading) and opens a 22rem aside with the *same* composer and bubbles (`src/mainview/review`). The frame draws numbered pins itself; ids unplaceable after a republish show as `Not found in this version`, never dropped. One batch button, unsent only. Escape leaves comment mode first. The image viewer's Annotate strip places numbered point/box/ellipse/arrow/free-hand markers (`image-region`, paused frames too); the file preview and a harness reply offer `Add comment` on a selection (`file-range`, `chat-text`) — all share one composer and review. A terminal selection only copies (chip cut 2026-09-24); stored `terminal-text` comments still render.
- No new top-level destination, no toolbar-creep into the inspector: the whole review lifecycle lives inside this surface.

### 5.4 Inline help system — Tooltip / HelpSpot / help mode — `Observed`

**Problem.** The app explains itself through ~227 native `title=` attributes: slow (OS hover delay), unstyled, control-scoped — they can name a button but never explain a *section* ("what is this toolbar, why does it exist, what do I do here"). No shared Tooltip primitive exists; each custom popover re-implements positioning.

**Doctrine — help coverage is owed, not earned.** dev-3.0 ships no manual users actually read: the UI is the product's **only** channel for conveying what the author meant by a surface, a field, or a smart default. Feature *tips* are earned (see the tips policy); **help is owed** — shipping a user-facing surface or a non-self-evident control without registered help means shipping it unexplained. The counterweight is unchanged: coverage lives in the registry + help mode (zero permanent chrome), while permanent (i) icons stay strictly budgeted.

**One registry, three layers:**

1. **`Tooltip`** — a fast styled popover primitive (portal, shared positioning util, ~250 ms hover-intent, instant re-show grace) that progressively replaces native `title=` on icon-only controls. Control-level: *what does this button do*. Migration is incremental — densest surfaces first (inspector bars, GlobalHeader, TaskCard).
2. **`HelpSpot` → `HelpCard`** — a small ghost **(i)** icon allowed **only** in surfaces that already have a header/title row (SettingsSection headings, modal headers, Kanban column headers, diff-viewer toolbar, stats section titles), plus — earned, never wholesale — a form-field label whose field has *surprising* behavior (e.g. the contextual branch prefill); a row of (i) on every field is banned. Hover (intent) or click (pins) opens a **HelpCard**: topic title, 2–4 sentence body, optional "what you can do here" bullets, optional shortcut chips (crosslinked to `keymap.ts` ids), optional nav link (e.g. "Open Keyboard Shortcuts"). Budget: **≤ 1 HelpSpot per section header**; icon role `ghost`, hover emphasis reuses `accent` (no new `--info` token). Every registry-backed HelpSpot renders its own `data-help-id`, so it is **automatically a help-mode zone**.
3. **Help mode — the master surface.** A screen-wide "Explain this screen" overlay. Entry points: the header **(?)** button, Help menu, `⇧⌘/`, `⇧⌘P` palette entry, header kebab (narrow/touch — the native menu is absent in remote). Every registered zone (tagged `data-help-id`, mirroring the hint overlay's `data-hint-id`) gets an (i) badge + outline; hover/click any zone opens the same HelpCard; `Esc` exits. It explains the **current screen state**: the zone scan reads the live DOM and skips covered elements, so with a modal open it lights the modal's own zones (per-field included) instead of the board behind it. This is how dense headerless zones and form fields get help **with zero permanent chrome**.

**Registry:** `src/mainview/help.ts` (`HELP_TOPICS`: id, titleKey, bodyKey, optional bullets/shortcutIds/link) — the same declare-as-data pattern as `keymap.ts` and `tips/builtins.ts`; content localized in an `help.ts` i18n domain. Help copy is never hardcoded in components. Topics may crosslink tips (`tip.*`) instead of duplicating text. Form-field topics use the `field.*` namespace.

**Coverage law (hard rule):**
- Every §5 surface/section, and every form field or control whose behavior is not fully evident from its label (smart default, contextual prefill, hidden fallback, side effect), MUST have a registry topic reachable in help mode. Inside a modal, help mode lights each registered field individually — that, not a permanent (i) per field, is how per-field intent reaches the user.
- New user-facing UI ships its topic + zone **in the same commit** — the same lockstep discipline `keymap.ts` imposes on shortcuts.
- **Coverage floor (positive manifest).** The dangling/orphan checks only police ids that are *already* referenced — a surface with **no** help id at all is invisible to them, so pre-doctrine surfaces silently read as "covered". `help.ts` exports `REQUIRED_HELP_SURFACES`, the curated list of canonical §5 surfaces/sections; `help.test.ts` asserts every entry resolves to a topic **and** mounts a reachable zone. Adding a §5 surface means adding it to that list in the same commit — you cannot then ship it uncovered. The list is surfaces/sections only (not every sub-zone); dynamic `board.column.*` ids stay guarded by the per-status test; transient nav/help overlays, confirm/error/search modals, native menus, the chrome-free immersive **fullscreen** terminal, and the earned/remote-only Diagnostics surface (§5.5) are deliberately excluded (documented in the manifest, not oversight). The ordinary task terminal is NOT exempt, and a reachability check cannot tell which branch of a twice-rendered component mounted a zone: `decisions/2026/08/22/help-mode-was-blind-on-the-task-screen.md`.

**Correlation invariant (hard rule):**
- Help mode shows a **superset** of all inline help. A HelpSpot only renders registry topics (automatic via layer 2; the one exception is ad-hoc `content` for user-authored objects, e.g. custom-column descriptions). Prefer *also* tagging the section container with the same id — the help-mode scan keeps the first visible DOM match, so a container outline naturally wins over the tiny icon.
- A `data-help-id` (or HelpSpot `topicId`) with no registry topic is a **silent no-op** — HelpSpot renders nothing and help mode skips the zone; the 2026-07 settings re-org silently lost help for three settings categories exactly this way. `__tests__/help.test.ts` guards both directions: every referenced id resolves to a topic, every topic is mounted somewhere.

**Hard rules (chrome):**
- A permanent (i) never sits inside quickbars, task cards, or action toolbars — those zones are covered by help mode only (creep protection; see §11).
- HelpCard is **read-only**: navigation links allowed, mutations forbidden.
- HelpCard clamps to the viewport (`max-w-[calc(100vw-2rem)]`), honours `prefers-reduced-motion`, is keyboard-reachable (HelpSpot is a focusable button, `Enter` pins, `Esc` closes) and announced via `aria-describedby`/`role="dialog"` when pinned.

#### 5.4a First run — three steps to a first job — `Observed`

A new install is **never at zero projects** (first boot creates the Operations board), so the
dashboard's zero-projects empty state is unreachable code. First run gets the user to a result.
Evidence: [first-start-in-three-steps](../../decisions/2026/12/28/first-start-in-three-steps.md).

- **`FirstStartScreen` replaces the dashboard** until a first job runs: AI, folder, job, one Start. Only
  where nobody ever added a project or a task; Skip is remembered, the strip keeps the way back. No git
  words until a repository is picked; nothing is written before Start.
- **A sign-in found on this computer is offered first**, as step 1's one primary button, with the ordinary sign-ins below.
  Nothing uses it before the click ([borrow-the-codex-sign-in](../../decisions/2026/12/31/borrow-the-codex-sign-in.md)).

- The `?` earns attention **next to itself**, never over the first start or its first job — a dismissible callout on the header button until
  closed once (`helpModeDiscovered`, one-way; `HELP_ATTRACTOR_SCREENS`). A screen's centre belongs
  to that screen's content, never to teaching.
- Every substantial **modal carries its own help entry**: the header `?` is unreachable behind one,
  and help mode already lights a modal's own zones.
- An **empty state may not name a control its column lacks** — `kanban.noTasksHint` ("the button
  below") belongs to To Do alone.
- **No tips at zero tasks.** Tips are earned; one about hovering a task card spends the newcomer's
  only screen on nothing.
- A **first-run-only action** (the sandbox button) belongs **inside the first-run strip**, never beside the
  screen's own primary action: `decisions/2026/08/22/the-sandbox-is-a-real-repo-dev3-owns.md`.

#### 5.4b Guided tours — the sequence surface — `Observed`

Help mode answers *what is this*; a tour answers *what do I press* — unanswerable per zone, because
the answer spans four surfaces. One mechanism (`mainview/tour.ts` + `TourOverlay`), never a bespoke
wizard. Evidence:
[a-guided-tour-points-it-does-not-drive](../../decisions/2026/08/23/a-guided-tour-points-it-does-not-drive.md).

- **A step owns the screen** — its control and card are the only live things. Pointing alone failed
  live: the user pressed past the step and the tour lost the thread.
- **The step's button presses that control**, never fakes progress; a step waiting on the user's
  own choice has no button.
- **Progress is observed, not reported.** A step ends when the DOM shows the next
  `data-tour-anchor`; participating costs one attribute, never a callback.
- **A lost anchor offers leaving**, never a silent end. Out is Skip or Esc, never a slip.
- **The tour follows the app, never rewinds it.** No Back onto a step that pressed a control; a
  step whose screen is gone resyncs to the furthest visible one; a step may declare that it waits
  for an anchor the agent has yet to produce (`waitsForAnchor`), and the LAST step's anchor going
  away is the ending, not a loss.
- **One owned dead end starts it** (an empty sandbox board), every visit until walked to the end
  (`completedTours`); help mode's banner restarts it after.
- **Where the user will not type, dev3 types** (prefill from one shared constant), and a tour is
  never the only route to a control — a shortcut through the product, not a gate in front.

### 5.5 Diagnostics — crash & error surface (remote/mobile) — `Observed`

**Problem.** In browser remote mode — especially on a phone with no devtools — a renderer fault is invisible: a React crash unmounts the tree to a blank page, a stuck bootstrap spins a bare "Loading…" (up to the 120s RPC timeout), and `window.onerror`/`unhandledrejection`/WebSocket failures go only to console/GA4/a backend file the user can't see. The user can neither see nor report what broke.

**One store, three surfaces (+ a pre-React loader):**

1. **`diagnostics.ts`** — a framework-agnostic ring buffer (cap 50, deduped) fed by `window.onerror`, `unhandledrejection`, the React boundary, and RPC/WS transport failures/connection-state changes. No React import, so the crash fallback can read it even when the provider tree is unmounted.
2. **`RootErrorBoundary`** — wraps the providers **and** `App` in `main.tsx` (so a provider crash is still caught). Self-contained English fallback (a **documented i18n exception** — the translation provider may be what threw) with the message, recent diagnostics, and Reload / Copy details.
3. **`BootstrapScreen`** — replaces the two bare loading spinners: names the phase (connecting / authenticating / loading) and, after a ~12s stuck timeout, flips to an actionable panel (likely cause + last captured error + Retry/Reload).
4. **`DiagnosticsPanel` + `DiagnosticsIndicator`** — the full viewer (copy/clear, viewport-clamped for phones) opened from a **conditional** floating pill that renders **only in remote mode and only when `errorCount > 0`** — zero chrome on the happy path (no button-creep), absent in the Electrobun desktop shell (which has devtools + "Open logs"). Plus a static pre-React loader in `index.html` (inside `#root`, replaced on mount) so a failed bundle shows a hint + Reload instead of a blank flash.
5. **`ConnectionStatusPill`, docked with the above in `StatusDock`** — the post-boot half of `BootstrapScreen`. Without it a dropped remote socket is invisible: the board goes stale and actions queue until the 120s RPC timeout. The pill names the unhealthy transport state (warning tokens, pulsing dot), is itself the retry (`reconnectRpc()`), and confirms recovery with a ~2.5s "Back online" (success tokens) so the user gets closure. `auth-failed` is excluded — the scan-QR screen owns it. `StatusDock` owns the bottom-left corner and safe-area insets so the two conditional pills stack instead of overlapping, and it sits **outside** the terminal-immersive gate: transport health is not immersive chrome.

**Hard rules:** the crash fallback and pre-React loader use inline/neutral styling and no providers (they must survive a broken theme/i18n). The diagnostics entry point is earned, not permanent — never a toolbar/header button, never a nav destination. All in-app diagnostics are pure React (no native dialog). Only a failed Windows desktop launch **without a renderer** uses a system message in the active session: explain the failure, recovery and log path, never ask for confirmation. Only Setup can offer to install WebView2, with explicit consent. See `UX_DECISIONS.md` (2026-07-10, 2026-07-25).

**Owed by every transport-fed screen (data-fetch states):** a fetch over the remote transport may hang or die, so the screen must show a **delayed skeleton** (~200 ms, so local fetches don't flash) instead of its empty state, an **error panel** that names the transport cause and offers Retry, and a **self-heal refetch** when `rpcState` returns to `connected`. **Cached data always wins** — a background refetch or a reconnect must never blank a board the user is already reading. Reference implementation: `ProjectView` + `KanbanBoardSkeleton` / `BoardLoadFailed`; an empty board where a load failed is a bug, not an empty state.

### 5.6 Identity markers — task identity glyphs — `Observed`

One shared, non-interactive glyph (`NativeBackendMark`) — a bolt in a rounded frame — marks the **three task-identity surfaces**: before the title on the Kanban card, between the `#seq` badge and the title in the Task View breadcrumb, and at the head of the Active Tasks row's **identity line, before the agent badge** (it qualifies the task, not the agent that runs it). It states the task's **persisted terminal-backend identity** and nothing else — never that a terminal is running, connected, healthy, focused, or owns a writer lease.

- **Renders only for an explicit `native` record.** Explicit `tmux` and legacy records with no field render nothing, so the dense surfaces stay quiet; an unknown value never guesses. Identity comes only from the shared `terminal-backend-identity` codec — never a raw field check, platform sniff, or session-liveness inference.
- **Consumes no action slot and no budget:** not focusable, no shortcut, no setting, no menu item, no tip. Accent-toned, no new design token.
- **Never colour-only:** localized tooltip + accessible name in every locale. On the sidebar the row is a `role="button"` with its own `aria-label`, which overrides descendants — so the backend label is appended to **that** name, not left on the inner span.


**Second member — foreign code (`ForeignCodeMark`, 2026-08-10).** An eye glyph marks a task about commits the user did not write (`Task.foreignCode`): on the Kanban card next to the backend mark, and in the inspector metadata beside the branch it qualifies. Same contract as above — non-interactive, no action slot, no budget, accent-toned, localized name + tooltip.

- **Accent, never warning, on an identity surface.** The glyph answers *whose code*, which is not a fault; most review tasks are ordinary work. The loud signal belongs where the user must act: the `warning`-toned RUNS badge on a changed executable-config file in the diff viewer (`.dev3/config.json`, `.mcp.json`, `.claude/settings.json` — `shared/executable-config-files.ts`). Amber on the board would spend the warning token on the happy path, and `danger` is already "deleted" one badge to its left in that same diff row.
- **A marker states a property; it never enforces one.** `foreignCode` blocks no transition and makes nothing read-only. The one consequence — this branch's `.dev3` commands and agent trust are not used — is stated in the tooltip and in the inspector row, which also carries the single control that hands trust back (confirm-gated, `TaskHeader`).
- **The board carries the glyph only because the property belongs to the task.** A branch-level marker was rejected for the card: the card never shows a branch name, so a glyph about the branch has no object there to qualify (board noise is the project's top anti-pattern, §11).

**Third member — role band (`TaskRoleBand`, 2026-11-07).** A role (coordinator, board cleanup) is an opaque band under the status strip, not a hue: found by silhouette. **Not action-free:** the coordinator band hosts the lineage "N created" filter, moved out of the card body (no new slot). Only coordinator rows carry a filled chip and a blue title. Dashed is draft-only; never warning/danger (§6). Fills, halo, APCA: `decisions/2026/11/06/coordinator-role-band-not-a-hue.md`.

Evidence: `NativeBackendMark.tsx`, `ForeignCodeMark.tsx`, `TaskRoleBand.tsx`, `TaskCard.tsx`, `TaskHeader.tsx`, `TaskDiffViewer.tsx`, `ActiveTasksSidebar.tsx`, `GlobalHeader.tsx`.

### 5.9 Agent traffic — `Observed`

- **Two presentations, one feature.** Experiment 2 (Coordination, default) and 1 (orbit) share data/filters/selection. A toolbar radiogroup picks the mounted stage; no preference means 2.
- **Beta, off by default.** Settings → System → Advanced Experience gates every entry point and the tip; off leaves no trace.
- **Presence follows data; the badge follows unread.** Kebab persists; the desktop pill needs project traffic, read or not. Per-browser last-look; unread caps at `9+`.
- **A route, not an overlay.** Entry points reach `/app/agent-traffic`: standard header, Back/Forward; Escape/⇧⌘M step back. Ninth destination by exception, never a nav item (yaml `global_nav`). Entry picks the trailing hour, plays it once; nothing else replays.
- **Identity, not ownership.** Endpoints carry real identity, role, current runtime and overview. Seq is display only; historical nodes have no dead links. Wires avoid cards and show message flow, not parentage. With 2+ coordinators in a project, Experiment 2 lays them out as side-by-side trees (persisted **Coordinator trees** canvas toggle returns to the stacked grid and refits the overview): a recorded `task.origin` coordinator ancestor places a card first; without one, the first coordinator that wrote to it (coordinator → card, resolved across the project's full task set from a durable first-contact index) claims it and later traffic, paging, quiet senders, or window changes never move it. Quiet/hibernated bands disclose a count; hibernated stays grey below the rest; completed/cancelled carry a stamp.
- **Coordination transport.** Below the graph: play, pause, steps, speed, event slider; Replay restarts, Live exits. Wire verdicts/counts follow the cursor. Replay reveals parked endpoints without waking. Follow: pair glide, idle overview; named five-wide project blocks. Manual/minimap pan stops Follow; Focus frames one. Lists on request; calendar days auto-load local history.
- **Attempts, not receipts.** Writer pushes and lazy fs observers cover mixed-version appends; no renderer poll, close at exit. Finite directional pulses mark recorded attempts only. In 2, violet drops show direction; failures stay red. Verdicts live in details. Neither means read/queued. Reduced motion stops flights/glides.
- **Inspect before navigating.** Nodes/messages open details; only the explicit task action navigates. One composer, selected task only, is the sole write: user-origin, never launches/resumes; finished says why, not a box; a stopped session warns; a refusal keeps text. Lists work without WebGL. Search, delivery filters and history windows stay on-screen.
- **History is recorded events; unrecorded state is unknown.** Status and column rebuild from movement records; runtime and PR checks stay current. An unrecorded past reads neutral, never today's. Show retention, oldest day, page limits. Preserve complete subjects (old rows use body head), spill pointers, delivery proof. No inferred replies, importance, ownership, merge order, narratives or progress; no interactive terminal, import/export or synthetic queue; one read-only TEXT snapshot per task, never a screenshot.

Evidence: `agent-traffic/`, `agent-traffic.ts`, `agent-message-log.ts`.

### 5.7 Toast anatomy — one shape for every origin — `Observed`

The user runs many tasks in parallel, so a toast must answer **"which of my tasks is this about, and how do I get there"** before it says anything else. Origin (in-app click, `dev3 notify` push, background watcher) must not change the shape.

| Slot | Rule |
|---|---|
| Source line | **Where it came from**, one line, `truncate`, `text-micro font-mono text-fg-muted`. Task → `#seq · project · task title`; no task but a project → the project name; neither → the app area (`Settings`, `Update`, `Dashboard`, `Terminal`, `Menu`). `#seq` leads so ellipsis eats the title, not the identifier. |
| Message | The sentence. `break-words`, no truncation. |
| Click target | The **most specific surface the toast is about** — image viewer, diff, settings section. The owning task is the *fallback*, never an override. |
| Dismiss | Swipe right (pointer + touch) **and** the X button **and** auto-timeout. Swipe is never the only way (§12 gesture law). |

Rules:

- **Never fabricate a source line, never leave one blank that could be filled.** Every toast has an origin other than the app's own name.
- **The fallback order is task → project → app area, first match wins.** An app area is a label, not a destination: it gets no click target, because there is nothing specific to open.
- **Origin is resolved centrally, not composed per call site.** A caller passes one token — `taskId`, `projectId`, or `source` — and `ToastHost` composes the line and default click through a resolver from `App.tsx`. Explicit `context`/`onClick` always win.
- **`contextDetail`** appends one segment after the origin (`dev-3.0 · Nightly digest`) for a named thing inside that scope.
- **The clickable overlay's accessible name is `context — message`**, not the message alone: a screen reader must hear which task it opens.
- **News waits under a popup.** While a viewer, dialog, menu or popover is open, `background` toasts (errors too) are held; closing it replays them as ordinary toasts, in arrival order. The user's own results show at once, top right first, then down that edge, clear of fields, buttons and, space allowing, approval dialogs.
- **Pointer clicks arm 600 ms after a toast appears/moves** (keys exempt); a replacement keeps its slot and stacks covered messages as a ≤2-layer deck in the gap with an exact `+N earlier` tab (covered, not unread); X ends it.

- **Documented exception to one origin / one click target: agent-to-agent traffic.** Source line `#7 Coordinator → #42 Receiver`, each an underlined link (`#seq` never truncates; projects named only across boards), plus one row: sent `#7` · `Agent traffic` · inbox `#42`. Card → **sender** (inert if unknown); traffic only via its action; links/actions never nested. Violet = identity; silent for human/failed sends.

Evidence: `toast.tsx`, `App.tsx` (`ToastHost` mount, `openTaskFromNotification`).

### 5.8 Agent-written log — clamped preview + own overlay — `Observed`

Task notes look like a few sticky notes and behave like a log: **2 999 of the 3 030 notes on disk were written by `dev3 note add`, not by a human** (31 user notes). The average agent note is 929 characters, the worst task carries 143 of them (313 321 characters), and rendering that inline turned the mobile actions sheet into 45 900 px of scroll. Any object-scoped content an agent appends to without a ceiling inherits this shape.

The rule, three parts:

- **The body clamps.** An agent-written body folds at 6 lines (`NoteItem`, `clamp` prop) with a `Show more` / `Show less` toggle. The toggle appears **only when the body actually overflows** — measured while folded, since an unfolded body never overflows itself. A `Show more` on a two-line note is noise. Editable (user) bodies are never clamped: they already sit in a fixed-height `textarea`, and folding a field you are typing into is a bug.
- **The list caps.** The object's own surface shows the **newest 3** entries — the p90 task has 5 notes and the median exactly 1, so the common case still reads with zero taps — plus a count beside the section title and one `Show all N` row. Below the cap nothing changes; the row does not exist.
- **The tail gets a surface.** `Show all N` opens `TaskNotesOverlay`: `BottomSheet` on narrow (the actions sheet closes first — a log replaces a sheet, it never stacks on one), a centered dialog on wide. It renders the whole log, still clamped per entry, so 143 entries stay a bounded DOM and no virtualization is owed.

The archived-task path (`TaskDetailModal`) is already a dedicated surface, so it takes the clamp and skips the cap.

### 5.10 Simplified Mode onboarding + personal hiding — `Observed`

**Simplified Mode** (Settings → Appearance) is temporary onboarding toward the **Full interface**. Fresh installations start simplified; upgrades preserve the existing choice. Mode-owned preset hiding is separate from personal `hiddenControls`; switching either way preserves personal choices. New controls outside the closed preset remain visible. Configuration stays in Settings, never a header toggle or checklist page.

**Invitation:** after 3 hours of active use, then 1, 3, 9 and every 14 days from postponement; manually enabling starts a recurring 14-day schedule. Timing persists across restarts, and the host prevents duplicate prompts across windows. Active = focused/visible with trusted key/pointer/wheel/touch input within 60s; 15s heartbeats union windows, gaps >30s earn nothing. Calm = dashboard/project without active task, ≥10s since input, no typing context, back layers, portal overlays, artifact, help, hint or tour. One React invitation shows 2–3 benefits and a small static example; “Explore the full interface” switches immediately, “Remind me later”/dismiss postpones. No forced switch or second confirmation. This delayed consent invitation is the narrow exception to §5.4a's no-centre-teaching rule. Acceptance stops reminders and shows one dismissible lesson on hiding individual controls and restoring Simplified Mode. The invitation and lesson temporarily suppress the header help callout. Returning switches immediately; optional feedback must not block it.

**Hiding a control:** right-click (Shift+F10 or menu key; long-press on touch) a header item → Move left/right, Move to More (in More: Show in bar), Use instead of… (hide + place, one write), Hide; global-header controls offer Hide only; chrome never; open-in, dev server and ports only move. The eye restore lists hidden items by bar; the narrow sheet adds restore rows but ignores personal hiding (Simplified Mode applies). Layout: `GlobalSettings.taskHeaderLayout`, global. No "Customize toolbar" button.

**Restoring — task info panel:** one conditional restore control in panel chrome beside ⚙/collapse (§5.1; no bar-budget cost). Dropdown groups by bar: click runs the action, return icon restores (hover on desktop, always visible on touch); permanent "Show all". Ids: yaml `simplify_mode.panel_hideable`.

**Restoring — global header:** no new icon. Exactly three ids are hideable there — `agent-traffic`, `project-terminal-button`, `remote-access-qr` — folding into the existing kebab as restore rows when hidden. Nothing else in the header is hideable: the ambient resource readout, the rate-limit indicator, and the header's tmux session manager are **not** in this set.

**Non-toolbar surfaces** — no right-click affordance of their own, hidden by the Simplified Mode preset: `stats-nav`, `automations-tab`, `keyboard-shortcut-editor` (the ⌘/ reference overlay is a different surface and stays), `custom-column-creation`, `label-creation`, `spawn-variant`.

**Never hideable, by design:** hint navigation (`f`/`⌘G`) — no visible anchor to right-click and no row to restore it from, so gating it would silently dead-key its own ⌘/ advert; notes, image/artifact viewers, help mode/tours, diff-review comments and the GitHub review layer, the running dev-server control, open-in, ports.

**Semantics, always:** hidden = unreachable at every entry point, never disabled — backing data/schedulers keep running (an automation still fires; existing labels/columns/variants/scheduled messages still render). A user parked on a hidden destination (`agent-traffic`, `stats`) redirects to `dashboard`. `FLAGGED_SHORTCUTS` (`keymap.ts`) is the only sanctioned way a shortcut may go dark with a hidden control.

Evidence: `hideable-controls.ts`, `hidden-controls.ts`, `global-settings-cache.ts`, `HideableControl.tsx`, `PanelRestoreControl.tsx`, `InterfaceOnboarding.tsx`, `useInterfaceOnboarding.ts`, yaml `surfaces.settings.simplify_mode`.

### 5.11 Board views — `Observed`

A project or space board renders through one **board view** at a time: a Cordis plugin in `BoardViewRegistry`, listed in registry order (Kanban, Table, Tree, Attention, extensions). Records: `decisions/2026/10/31/board-host-cordis-provision.md`, `decisions/2026/11/01/kanban-board-view-on-the-contract.md`.

- **Model:** one board query (the filter row's tokens) feeds every view across switches; each view owns its layout (columns, sort, expanded nodes, buckets), saved per board × form factor (`wide`/`narrow`) in `board-views.json`.
- **Not a destination:** the view is board state — never `Route`, never history (⌘[/⌘] skip it). Show Board opens the board in its saved view.
- **Host chrome** (`BoardHost`): view `Select` at the filter row's left end (saved views on top), hidden with one offered view or in Simplified Mode, its last row "Manage views…" → Settings → Extensions (trust: §3 Extension row); a ghost "View options" icon at its right end only when the view ships `Options` (the popover is the view's). A crashing view renders Kanban under an inline danger notice and keeps the saved choice; Kanban never goes away. An always-shown Active | All switch follows (per board; `status:` overrides).
- **Switching:** the dropdown; `V 1–9` / `V V` (board only; skipped in fields, terminals, dialogs); ⇧⌘P "Board view: X" per offered view, extensions included; View → Board View (built-ins only — the native menu is static). Off a board, menu/palette open the board first; a view it does not offer gives an info toast.
- **Table:** virtualised rows; columns per spec D18 (title fixed; project on by default on space boards); header sort, default last activity ↓; inline status / priority / labels with the card pickers; right-click or ⇧F10 = card menu; ↑/↓/Enter. Options: column toggles.
- **Tree:** lineage forest — parent = origin, variants one node, an off-board parent is a ghost root; collapsed by default, a query opens ancestors of matches. Options: lineage-only, expand / collapse all (group-by-epic waits on epics).
- **Attention:** buckets = named token queries, a task lands in the first it matches; ≤20 rows + "Show N more"; re-evaluated every 60 s. Defaults: Needs you, Ready to start, Stalled, Waiting on PR. Options: the bucket editor (name, query, sort, order, add/remove, reset).
- **Narrow (<768):** the `Select` stays inline in the compact filter row. Kanban → carousel, Table → card list, Tree → outline indenting to 3 levels then a level marker, Attention → stacked buckets; a `supportsNarrow: false` view is not offered.
- **Volume:** views get every status (~2400 tasks), so each bounds itself: Table virtualises, Tree collapses, Attention and Kanban cap.

Evidence: `board-views/`, `keymap.ts` `board-view`, `application-menu.ts`.

### 5.12 Plugin slots — `Proposed`

Surfaces become Cordis slots. **Internal first:** every surface moves with built-ins; then extensions get slots, kind by kind. Record: `decisions/2026/11/21/gui-plugin-slots-and-api-versioning.md`.

- **Replace slot:** one body at a time behind a chooser shaped like §5.11's (per-slot "Manage…" label). The built-in is the undisableable fallback; a crash renders it under an inline danger notice, keeping the choice. Board view, sidebar, destination bodies (route stays), terminal's left companion.
- **Contribution slot:** host-owned items: task header (§5.1), settings sections, ⇧⌘P commands, task menu, dock panels (dev3 conversation's: ⇧⌘P only), conversation fence/tool renderers (host fallback), card/sidebar marker, finished-task detail (`main`/`meta`; not the draft editor). The host owns chrome, order (user layout → built-ins → extensions) and budget; a failed contributor's items vanish (reason on its Extensions row, never inline); only a crashed built-in settings or task-detail section shows an inline notice.
- **Extensions are add-only:** never replace, hide or displace a built-in item, region or section; no new settings category. Header items start in overflow; settings sections sit under a "From <name>" label; task-menu items in one trailing "Extensions" group; task-detail sections are read-only. Every action header item is also a palette command (extensions' unbound).
- **Not slots:** app shell (header, breadcrumbs, layout), terminal renderer, native menu, `Route` destinations, the card inline strip. Dialogs only via `ctx.ui`.
- **Settings → Extensions:** kill switch → Built-in (by slot) → Installed (per-kind toggles, load state, failure reason); search above ~12 rows.

## 6. Action taxonomy — `Observed`

| Action type | Definition | Placement | Token role |
|---|---|---|---|
| primary_action | Main safe action for screen/flow (Create Task, Add Project, Save) | modal footer / page header | primary (`bg-accent-fill`), max 1 visible |
| object_action | Acts on one task/project (rename, overview, watch, duplicate, open-in) | inspector, card context menu, menu `Task` | secondary / ghost |
| git_action | pull, push, create PR, merge, rebase, branch status | inspector `builtin-git`, menu `Project`, board git-pull | secondary; runs in visible terminal (decision 008) |
| dev_server_action | start / stop / restart / status | inspector `TaskDevServer`, menu `Project.DevServer` | neutral; risky variants flagged |
| lifecycle_action | move task status, complete, cancel (mostly hook-driven) | board drag, status dropdown, menu `Task.MoveToStatus` | status-colored |
| configuration | durable behavior change (scripts, columns, labels, theme, locale, gh account) | settings, project settings | secondary |
| destructive | delete task, remove project, cancel, reset terminal, hard refresh | overflow, context menu, confirm dialog, danger zone | destructive (`text-danger`/`bg-danger`), confirmation required |
| expert_shortcut | rare known action (debug screens, tmux cheat sheet, zoom, gauge/viewport lab) | menu `View`/`Debug`, keyboard | neutral |
| onboarding_help | explains a surface/section (help topics, tips, shortcuts reference) | HelpSpot in section headers, help-mode overlay, menu `Help`, TipCard | ghost icon; accent reused for informational emphasis |
| agent_request | an agent asks the user to let it act (complete a task, launch another task) | blocking dialog, never a toast — `confirm()` for yes/no, own modal when the answer needs input | **identity is fixed, severity is not**: always accent border + AI-agent-request badge + autofocused decline; the accepting button is `destructive` only when the action destroys state (completion), `primary` when it creates state (launch) |

**Why identity and severity are separate axes (§6, `agent_request`):** the badge answers *who asked*, the button color answers *what it costs*. Painting a constructive agent request red to signal "an AI wants this" spends the danger token on a reversible action and trains the user to click through red — so the AI-origin signal lives entirely in the border, badge, and focus placement, and never in the accept button's role.

## 7. Design token & variant policy — `Observed`

Tokens are CSS custom properties in `src/mainview/index.css`, mapped to Tailwind in `tailwind.config.js`, with `dark` (default) and `light` themes. **Never hardcode hex/rgb in components** (AGENTS.md). There is **no `variant=` prop** — document semantic role → token class.

### Button roles

| Semantic role | Token class | Use for | Do not use for |
|---|---|---|---|
| primary | `bg-accent-fill` / `hover:bg-accent-fill-hover` (white text) | the one main safe action | competing CTAs, destructive actions |
| secondary | `bg-raised`/`bg-elevated` + `border-edge`, or `text-accent bg-accent/10`; `secondary-lift` on panels and dialogs | supporting visible action | the irreversible main action |
| ghost | transparent + `hover:bg-raised-hover`/`hover:bg-elevated-hover` | dense-toolbar icon/utility buttons | critical-path primary |
| destructive | `text-danger`, `hover:bg-danger/10..15`, `border-danger/30` (or solid `bg-danger`) | delete, remove, cancel, reset | safe routine actions |
| link | `text-accent hover:text-accent-hover` | inline navigation / open-in | form submit primary |

Evidence: `TaskDetailModal.tsx` (primary `bg-accent`, destructive `hover:bg-danger/10`), `TaskHeader.tsx:585` (destructive delete).

### One dropdown primitive — `Select`

`src/mainview/components/Select.tsx` is the app's only dropdown. It is portalled, viewport-flipped, keyboard-driven, and registered in the overlay-layer stack. Two opt-in capabilities extend it instead of forking it: `searchable` adds a filter input inside the panel (focus moves into the panel, `aria-activedescendant` rides the input), and `allowCustom` lets the typed text be committed as the value, rendering a "use this" row and marking an off-list current value as custom. Reach for `allowCustom` wherever the app's own enum list may lag reality — model ids, permission modes, effort levels, budgets. Do not add a second combobox component; `LabelPicker`'s create-a-label flow stays label-specific.

### State colors

| Role | Token | Use for |
|---|---|---|
| success | `--success` / `--success-hover` (green) | completed, healthy, running dev server |
| warning | `--warning` (yellow) | needs attention, degraded, your-review |
| danger | `--danger` (red) | failed, destructive risk, cancelled |
| awake | `--awake` / `--awake-hover` (amber, both themes) | sleep-prevention active (the header coffee toggle); a distinct "always-on" affordance, not a warning |
| info | **none** (`Proposed`) | no dedicated token; accent/blue reused |

### Status colors — documented exception

`STATUS_COLORS` / `STATUS_COLORS_LIGHT` (`types.ts`) are inline hex for column headers, card borders, and dots. This is the one allowed hardcoded-color case.

## 8. Screen patterns — `Observed`

- **List screen** (dashboard, board): header with create entry; label filter (board) / search (sidebar); per-item context menu; open navigates; compact empty states (decision 047).
- **Detail screen** (task): two-row task header; `TaskHeader` inspector; task-scoped object/git/dev-server actions; full-screen or split terminal.
- **Settings screen** (Global / Project): Global Settings is a left-nav master-detail with twelve Settings categories, localized entry search and immediate persistence; Project Settings keeps its tabs; destructive removal stays behind confirmation.
- **Library inside a Settings category** — sanctioned only where one category owns dozens of same-shaped records. The Settings entry renders a **filterable list + exactly one detail editor**; the record's own actions live in the editor, never repeated on list rows; it stays inside the category's detail pane and is never a second left-nav. Reference instance: **Settings → Agents → a terminal agent** (~100 launch presets). Its list groups presets by the same Model → Mode labels the launch picker derives (`groupLabel`/`modeLabel`), so Settings and launch speak one language. Narrow (<768): list first, picking a record swaps the pane to the editor with a visible back affordance (§12.3). Enum fields in such an editor use the searchable creatable `Select` (§7) so a value the app has never heard of stays typeable.
- **Settings → Agents** is one list of all agents (Bobr first, terminal agents below, three in view, the rest folded), then the default choices, then what all agents share. A row opens that agent's **inner page**: a route step (`agent`), so Back, Esc and "‹ Agents" return to its row. A setting one agent owns lives on its page; a link names the setting and `settingsLocation` finds the page. No menu item per agent.
- **Topic label under a dev3 answer:** tertiary; its card holds the rest; guesses open, no toast.

Global Settings vocabulary is deliberate: a left-nav item is a **Settings category**, and each searchable/anchored setting is a **Settings entry** registered in `src/mainview/settings-registry.ts`. The registry documents metadata and integrity, while existing bespoke controls own rendering and CRUD behavior. Legacy deep-link ids remain accepted and map through `LEGACY_SETTINGS_CATEGORY_MAP`; Project Settings' internal `global` tab remains labeled “Board” in its UI (known collision, out of scope).

## 9. Complexity budgets

| Surface | Budget | Overflow rule |
|---|---:|---|
| Global nav destinations | 8 — **all spent**, see §4 | replace one / demote to menu |
| Page header primary | 1 | demote to secondary |
| Page header secondary | 2 | overflow |
| Task card inline actions | 4 (strip is **full**: Open-in, dev-server split, Watch, +Variant) | push to context menu; ≤1 split control on the card |
| Toolbar visible actions | 4 | overflow after 4 |
| Tabs | 6 | more-menu / subpage |
| Task info panel | 4 bars (2×2), ≤ 4 visible per bar | one domain bar per control; a 5th built-in ⇒ its domain's own row; "More" = extension/user overflow (§5.1) |
| Task dock tabs | 4 per column, 2 columns per side (+ `…` and Hide) | "More"; everything else in the `…` menu, also on right-click |
| Extension marker, card/sidebar row | 1 passive glyph (§5.6) | none; never an action |
| Active Tasks sidebar row | 2 resting (lifecycle rail, priority) + 1 hide, hover or touch | demote to the row context menu; the row is a navigator, not a board |
| Finished-task detail, extension items (§5.12) | 2 sections; 3 metadata rows | sections: one `More from extensions (N)` disclosure; rows: not drawn |
| Settings library toolbar (§8) | 4 visible controls; 5 always-visible editor fields | extra editor fields go behind the single `Advanced` disclosure; list rows stay actionless |

**Split lifecycle controls count as one.** The status control may carry a second half that commits the pipeline's own terminal move (the ✓ → Completed) without spending a second card slot, provided it is glued to the status trigger, shares its hover surface, is desktop-only (narrow keeps the BottomSheet's promoted Completed row at ≥ 44px), and disappears when `getAllowedTransitions` forbids the target. Any other action costs its own slot.

## 9a. Quality floors — dev3's deltas from the `better-*` skills

**This section is not the craft rulebook.** The general rules for accessibility, colour, typography, copy, motion and layout live in the `better-*` skills, which are deeper and better maintained than any copy of them here would be. Load the owning skill and follow it.

| Domain | Owner | This section adds |
|---|---|---|
| Accessibility | `better-accessibility` | §9a.1 |
| Colour & contrast | `better-colors` | §9a.2 |
| Typography | `better-typography` | §9a.3 |
| Copy | `better-writing` | §9a.4 |
| Motion | `better-ui` | §9a.5 |
| Layout grammar | `better-layout` | §9a.6 |

What follows is only what those skills **cannot** know: this repo's specific traps, its named constants, and its three documented overrides. Still a gate, not a goal — a floor is not earned by meeting it once, and a regression resets the clock. All six subsections are `Proposed` unless noted.

### 9a.0 Overrides — where dev3 wins and where `better-ui` wins

Settled on 2026-08-21; a `better-*` pass must not re-open them (`decisions/2026/08/21/split-ux-principal-from-the-better-skills.md`).

| Subject | Ruling |
|---|---|
| Borders that exist only to fake depth | **`better-ui` wins.** Replace them with layered transparent `box-shadow`. Borders that carry structure or state stay: dividers, layout separators, selection, focus, and the `STATUS_COLORS` identity borders. Glass morphism keeps its blur and its translucency — this is about the border, not the surface |
| Looping hover animation on the `tmx-` / `gtx-` / `hdr-` / `th-` icon families | **dev3 wins, deliberately.** `better-ui`'s motion-restraint rule does not reach them: the loop is the personality of those surfaces, it runs only while the cursor rests on one icon, and it never delays the interaction it decorates. Do not file it as a finding |
| Motion primitives — press feedback, icon transitions, entrance animations | **`better-ui` wins.** Use its exact values, not locally invented ones. There is no motion library in `package.json`, so take its no-library CSS path; do not add `framer-motion` to satisfy the rule |

### 9a.1 Accessibility — `Proposed`

Owner: `better-accessibility`. dev3-specific:

**The focus-ring specificity trap.** Every interactive element shows the global `:focus-visible` ring from `index.css`, and there is exactly one way to lose it:
- **`focus:outline-none` is banned** — Tailwind compiles it to `.focus\:outline-none:focus` at specificity (0,2,0), beating the global `:focus-visible` rule at (0,1,0) regardless of source order, and the keyboard ring dies.
- Bare `outline-none` (0,1,0) is fine — it loses to the global rule by source order, because the ring is authored after `@tailwind utilities`.

| Constraint | dev3 delta |
|---|---|
| Touch targets | `.touch-actions` in `index.css` is the **sheet default, not opt-in** — 44×44 px comes for free inside it |
| `role="tab"` | Is a promise of roving tabindex. If you will not implement it, ship plain buttons with `aria-pressed` |
| Focus trap | `useFocusTrap` is the one implementation; every `aria-modal` surface uses it, plus an accessible name and focus restore |
| Landmarks | One `sr-only` `<h1>` per route, and `document.title` follows the route — the tab title is the only orientation cue in remote mode |
| Live regions | `assertive` / `role="alert"` is reserved for urgent errors; routine updates are `polite` |

**Documented exception — no skip link.** The keyboard jump layer (command palette ⇧⌘P, hint overlay `f`/⌘G, task switcher Option+Tab) replaces it. `better-accessibility` triggers on "skip link"; this is not a finding here, and future audits must not re-flag it.

**Documented exception — pinch-zoom is capped on purpose** on browser remote (`user-scalable=no, maximum-scale=1`): the surface underneath is a live terminal that owns touch, so pinch fights the pane geometry instead of magnifying. Do not "fix" it. Reflow is the accessibility path here — every surface must still render at 200% zoom and at a 320px viewport.

### 9a.2 Colour & contrast — `Proposed`

Owner: `better-colors`, including the APCA thresholds (|Lc| ≥ 75 body, ≥ 60 non-body). dev3-specific:

- **Non-text floor:** |Lc| ≥ 15 for elements that must merely be discernible — borders, resize grips.
- **Measure the rendered pair, in both themes** — never a token against its opaque fallback. Alpha-modified tokens (`bg-raised/65`, `border-danger/30`, `bg-fg-muted/40`) must be composited through the real layer stack before the pair is checked. This is the mistake that keeps recurring here, because almost every dev3 surface is translucent.
- The repo carries an automated contrast check over the design-token pairs; **any new pair must be added to that fixture before shipping**.
- Notation stays `rgb(var(--token) / alpha)`. Do not introduce OKLCH values into components; §7 owns the token list.

### 9a.3 Typography — `Proposed`

Owner: `better-typography`. dev3-specific:

| Rule | Detail |
|---|---|
| Closed type scale | Named rungs only; `text-[…]` arbitrary sizes are **banned** — they silently inherit ancestor line-height |
| Dense chrome minimum | After `MOBILE_DENSE_FACTOR` (~0.67×) in `zoom.ts`, meaning-bearing text needs a px-pinned floor. One bounded dense tier is legitimate (weight ≥ 500, non-essential or duplicated copy only) rather than pretending a uniform 12px floor applies everywhere |
| `tabular-nums` | Make it a property of the badge/stat primitive, not a per-callsite decision — counters, diff stats, gauges, timers, LOC totals, percentages, chart axes |
| Truncation | An identifier (branch, path, URL, PR ref) or an error message may only be clamped when the full value is reachable **on the same surface** — tooltip, expand, or copy |
| `line-height` | `leading-none` for single-line non-wrapping chrome only; anything that can wrap is `leading-snug` minimum; `≥1.4` at three or more lines |
| 16px inputs | Applies to **every** text-entry control in browser mode, not an allowlist of three types |
| Long-form columns | Changelog and help prose cap the text column at ~65ch, not just the page |

Litmus test: does the text stay readable on a 390px screen with the dense factor applied?

### 9a.4 Copy — `Proposed`

Owner: `better-writing`, including sentence case as the default. dev3-specific:

| Rule | Detail |
|---|---|
| Frozen Title Case nouns | Sentence case everywhere, except these proper nouns which stay as-is: `To Do`, `AI Review`, `Your Review`, `PR Review` |
| Confirmation buttons | `confirmLabel` is **required** and repeats the consequence — the confirm service rejects a generic default so "OK" cannot come back |
| Error messages | Every error ends with an imperative next step; `{error}` is a parenthetical detail, never the whole message. Reference shape: `en/kanban.ts` |
| Empty states | Three parts: what this is → why useful → one action. "No X" alone is incomplete; search empty states name the query and offer an exit |
| Settings paths in tips/help | Never spell a path in prose — declare the destination as data and let the carrier render the link. Tips set `Tip.settingsSection` (`SettingsRouteSectionId`, `tips/registry.ts`) and `TipCard` renders "Open the setting" via `OPEN_SETTINGS_SECTION_EVENT`. In an agent's reply `<settings:NAME>` is that link, labelled by dev3 |
| i18n defects | `(s)` is a defect — use `t.plural`. `...` is a defect — use `…` |

### 9a.5 Motion — `Proposed`

Owner: `better-ui`, and per §9a.0 its exact values win: `scale(0.96)` on press, icon cross-fade `scale 0.25→1` / `opacity 0→1` / `blur 4px→0` on `cubic-bezier(0.2, 0, 0, 1)`, keyframes reserved for one-shot sequences. dev3-specific:

- **No motion library.** `package.json` has neither `motion` nor `framer-motion`, so use `better-ui`'s CSS path: keep both icons in the DOM, one absolutely positioned, and cross-fade. Adding the dependency to satisfy a motion rule needs its own decision record.
- **The looping icon families are exempt** (§9a.0). Budget for them: under ~3s per cycle, never blocking or delaying the interaction it decorates, and only while the cursor rests on that one icon.
- Prefer compositable properties (`transform`, `opacity`); paint properties like `stroke-dashoffset` are for genuinely one-shot moments.
- Motion is **never** the only feedback channel — every animated state change also has a static cue.

### 9a.6 Layout grammar — `Proposed`

Owner: `better-layout`. dev3-specific:

- Every fixed-width overlay clamps: `max-w-[calc(100vw-2rem)]`. Absolutely-positioned portals clamp and flip against `innerWidth`.
- A surface that shares the viewport with another sizes itself with `useContainerWidth`, per §12.1 — not with viewport breakpoints.
- **Plan for string growth:** p90 expansion en → ru/es is ~1.9× on short labels (`Retry` → `Попробовать ещё раз` is 3.8×). No fixed heights on label-bearing controls — use `min-h`.
- A control must look interactive next to static text.

## 10. Placement rules — `Observed`/`Inferred`

| Feature class | Place in | Reject | Rationale |
|---|---|---|---|
| destination | global header, menu `View`, sidebar | card, modal, toolbar | navigation = places, not commands |
| object_action (single task) | inspector, card context menu, menu `Task` | global header, dashboard chrome | actions belong to the object surface |
| object_action — the one dashboard exception | the dashboard's own **task row**, at the row end: **exactly one ✓ Complete**, hover/focus-revealed on desktop, always visible and ≥44×44 on narrow; always routed through the terminal-move confirmation (`alwaysConfirm`), absent on hibernated tasks | a second row action, a per-row kebab or context menu on the dashboard, the same action in the project header or dashboard chrome | the dashboard is the *attention triage* list — every row is there because it waits on the user, and clearing a finished one is the job that screen exists for. The row **is** the task's surface (it already navigates to the task), so this is not app chrome. Capped at one: the moment a second action lands, the row needs a menu and the triage list becomes a second board (issue #1252) |
| git_action | inspector (frequent), menu `Project` (rare) | header, card inline | git surface is already dense |
| configuration | global/project settings | board, inspector, toolbar | durable behavior lives in settings |
| notification preference | Settings → **Notifications**: Focus Mode, watch default, sound, browser alerts, Web Push | Tasks/System, toast setup, top-level destination | one home answers when and how task events reach the user |
| destructive | context menu, confirm, danger zone, overflow | primary button, header | needs friction + destructive styling |
| debug surface | menu `Debug` | header, dashboard, sidebar | dev surfaces must not leak to users |
| diagnostic surface (crash/error) | error boundary around providers, bootstrap phase+timeout state, conditional floating pill (remote + errorCount>0) → `DiagnosticsPanel` | permanent header/toolbar button, nav destination, desktop-shell chrome | faults must be visible where there is no devtools (mobile) without adding happy-path chrome (see §5.5) |
| transport health (`status`) | conditional floating pill in `StatusDock` (remote + transport unhealthy), tap = reconnect, ~2.5s success confirmation on recovery; per-screen skeleton / retry-panel / self-heal refetch for the data it blocks | header status dot or banner (permanent chrome + layout shift), a toast (transient — the condition persists), silence until the 120s RPC timeout | a dropped socket must be visible and retryable for as long as it lasts, without adding happy-path chrome (see §5.5) |
| ambient resource telemetry (`status`) — host-machine capacity the user spends by launching work | **permanent** global-header readout (≤1, see §5 budget), framed as *headroom left* not *usage*, colour driven by the OS's own pressure verdict; hover/tap → popover (desktop) / BottomSheet (narrow) with the who-took-it breakdown, own-app share stated separately from the agent share; the same numbers repeated as a **non-blocking** banner at the launch decision point (create-task, launch-variants) | a fault-style conditional pill (not a fault: a continuous decision input), a percentage threshold we invented instead of the OS signal, a bare quantity labelled only "memory", blocking/gating a launch, toasts or attention badges on pressure, memory history/graphs on the cockpit, **any action on memory we do not own** (top consumers are read-only — we do not kill the user's browser) | unlike transport health and diagnostics (faults → conditional chrome, §5.5), capacity is useful on the happy path: the user learns *normal* only by seeing it when nothing is wrong, even with zero tasks running. Same class as the prevent-sleep toggle (`--awake`), not an error indicator. It also exists to answer a blame question honestly — so the app's own share must never be flattered (decision 2026-07-30) |
| unbounded object-scoped log (agent-appended notes, run history) | the object's surface keeps a **capped, per-entry-clamped preview** (newest 3 + count + one `Show all N` row); the full log lives in its own overlay — `BottomSheet` on narrow, dialog on wide (see §5.8) | rendering the whole log inline "because it usually fits", moving the whole section behind a tap, a nav destination for it, virtualization instead of a cap | the distribution is the argument: the median object holds one short entry and the tail holds hundreds, so both hiding everything and showing everything are wrong. Cap + clamp keeps the common case free and bounds the tail without a scroll wall (decision 2026-08-14) |
| hint navigation (jump) | `HintOverlay` over any `[data-hint-id]` target; activate with bare `f` / `⌘G` | mutation or destructive targets, visible button | hints are destinations, not actions; keyboard-only avoids button-creep |
| view mode (board view) | filter-row `Select`, `V` chord, ⇧⌘P, View → Board View (§5.11) | `Route`/history, nav, header, sidebar | a view shows a place; it is not one |
| keyboard expert nav | bare-key + `g`-prefix sequences (`g d/p/t/s`), `/` focus search, `c` new task — declared in `keymap.ts`, matched on `e.code` | native menu accelerators (Electrobun can't bind chords/sequences) | layout-independent; reserve `g` for the go-to prefix |
| project grouping (`Space`) | the **dashboard** only: a left rail listing `Everything` + each space + the computed `Home` (name and member count only — no activity dots), a collapsible group header per space whose rows are **indented under it with a hairline rule**, membership chips + a `Spaces…` action on the project row, and **every space action behind one `…`** — carried identically by the rail row and the group header, placed against the space name rather than the far side of the column: `Edit projects…`, `Move up`/`Move down`, `Rename`, `Delete`. Selecting a rail entry **filters the overview in place**. The rail owns `New space`, as the last entry of its space list (see the row below for order), and appears only while the dashboard's own column is ≥1024px — measured on the container, never the viewport. Below that width the same choice moves into a **BottomSheet** opened from a filter control beside the dashboard search field, and the selection **survives the resize** | a space route/screen, a space colour, a stored `Home`, membership changed by drag, a per-space entry in global nav, a reorder mode in the rail, an add-only `+` beside the space name, a rail that hides on a viewport media query, activity dots on a rail row, a filter silently cleared when its control goes off screen, an inert reorder cluster on a board that cannot be reordered, an `All projects` label on a row that lists spaces as well, a sub-44px space menu on touch | a space never became a screen: it rides the board route as a subject, and the dashboard rail filters in place. Drag stays order-only because with many-to-many memberships a drag cannot show which edge it removed. One menu, not a menu plus a `+`: an add-only control cannot undo, from the space, an add made there. The rail's own gate is its **container's** width: the desktop shell shares the window with app chrome, so the viewport measures the wrong box (`useContainerWidth`; width 0 means *not measured*, never *narrow*). A rail row shows a name and a count only: dots had no legend there; the group headers keep the split, in words. Narrowing the window never changes what the list shows: the sheet keeps the filter reachable, so only a space that stopped existing clears it. A space carries its own **hide-on-camera** flag (`Space.sensitive`, toggled from the same `…`) on top of the member-derived one: the client's name is the secret even when no single project of theirs is marked, and it blurs in the rail, the filter sheet, the group header, the row chips and the picker. The group header's `…` is a bordered 44px control at the row's right edge below `md`, folding back to the inline glyph beside the name above it — the rail's copy stays a glyph, being desktop-only. Zero spaces ⇒ the dashboard renders its pre-Spaces flat list, rail absent |
| space **membership** | `Edit projects…` in the space's `…` menu: one dialog listing **every** project with the members ticked, searchable by name and path, `Save` inert until something changed, plus a `New project…` hand-off pre-linked to the space. The project's own side of it stays on the row's `Spaces…` action and Project Settings → Spaces, rendered as removable chips + a dashed `Add to space` pill | a `+` that can only add, removal only from the project's row, membership by drag, a management screen per space, auto-sorting members to the top of the dialog | the question a user asks at a space header is "what is in here", and that question has two answers — in and out. Ticks give both in one place; the previous `+` gave one and hid the other behind the project it had just grouped. Order stays the project order so a tick never makes the list jump under the pointer |
| space **order** | the **rail** for pointers — drag a row, advertised by a resting grip glyph — plus `Move up` / `Move down` in the space header's own `…` menu for touch and the keyboard. One write either way (`reorderSpaces`). With `Number keys follow spaces` on, spaces and standalone projects share one order (`reorderMixedOrder`) via a space-header grip; ⌘1–9 and the rail follow it | a rail-local reorder mode, per-row ↑/↓ in the rail, a second grip on the space group headers outside that mode, a `Manage spaces` overlay | the rail already **is** the collapsed name-only list a reorder needs, so drag belongs there and nowhere else. The stepwise path covers touch and keyboard (HTML5 drag has neither) and sits in an overflow: a second visible control in a 180px row starves the name. A modal reorder mode was built and removed as a duplicate of the grip |
| ⌘1–9 slot pins | the row / space-header ⌘N chip (≥`md`) → keypad of all nine keys; click or digit pins. Per key (`digitSlots`), any mode | header button + modal | changed where it is read |
| board entry from a project row | the row's **name** (accent + underline on row hover, chevron accent + nudge) plus one always-present **footer row** per project: `↗ Open board` and the counts it is not showing, including `N in To Do` from `getAllProjectTasks().todoCount` | a dedicated `Open board` icon in the row's action cluster, pointing the row's task rows at the board instead of the task | the board is the product's centre, and a dashboard that lists every waiting task turned it into a detour with no stated reason to take it. The footer answers "where is the rest of my work" with a number instead of an arrow; the old background-summary line carried the same counts and led nowhere. |
| **project order inside a space** | drag the row's grip; every row in that space collapses to a one-line name for the duration of the drag, and expands again on drop. Stepwise ↑/↓ stay beside the grip on desktop, and in the row's action sheet on touch | dragging across spaces (that would be a membership change), collapsing groups the drop cannot reach, a persistent compact mode | a resting row carrying tasks and a footer is ~300px tall, so a handful of them never fit one screen: the drop target was somewhere the user had to scroll to with the pointer held down. Collapsing exactly the rows that accept the drop keeps "compact" and "droppable" the same statement |
| cross-project task list on the dashboard | **nowhere** — the dashboard's project rows already list every task waiting on the user. Cross-project task search lives in a project's `ActiveTasksSidebar` switched to global scope, and in the palette | a task panel beside the dashboard's project rows, a second dashboard-specific panel, a copy of the sidebar's row/tier logic | the panel and the project rows rendered **the same attention tasks at the same time** — five duplicates were visible without scrolling either list. §10's own row calls the dashboard the attention triage list and sanctions one action on those rows, so the rows are the surface and the panel was the newcomer. The component is untouched: in the project view the centre is a board, not a task list, so there it is not redundant |
| countable/motivational metric (`data_visualization`) | emit into the stats engine first (`productivity-stats.ts` + `productivityStats.ts`), then a viz on the Velocity Cockpit (`stats`) | controls/config on the cockpit, a new top-level screen per metric, a header counter, diagnostic noise | the cockpit is the one home for shipping signal — keep it read-only and within the honesty/complexity budget (see §1.1) |
| onboarding_help (inline help) | `help.ts` registry topic reachable in help mode (`data-help-id` zone; HelpSpot auto-registers as one); HelpSpot in a header-bearing section, or — earned — on a surprising form field's label; entries in menu `Help` / header (?) / `⇧⌘/` / palette. **Coverage owed:** new user-facing UI ships its topic + zone in the same commit | permanent (i) in quickbars/cards/toolbars or on every form field, a `data-help-id`/`topicId` without a registry topic (silent no-op), hardcoded help strings in components | the UI is the product's only teaching channel — coverage is mandatory but chrome-free (help mode is the master surface); permanent (i) stays budgeted; content is data, not JSX (see §5.4) |
| onboarding_help **outside help mode** — two carve-outs | **(a) First-run callout:** anchored to the one control it advertises, dismissible, once, killed by the one-way flag entering help mode also sets (§5.4a). **(b) Blast-radius copy:** a standing quiet statement at the top of a dialog about to act on the user's own files or remotes — what dev3 writes and where. **Two lines, hard cap** — a wall of reassurance reads as a warning | a help destination, two callouts on one screen, a launch modal, an (i) standing in for (b), and — for (b) — hedged copy or an unverified claim about OS behaviour | a dialog pointed at someone's work monorepo has no second visit, and the user who cannot answer *what will this write* closes the app instead of filing an issue. Standing, not once-only. See `decisions/2026/08/22/blast-radius-copy-is-not-an-info-icon.md` |
| feature-gated preset | keep visible in the launch picker but **disabled** (muted + lock) until the gating capability is on; disabled-click → clickable toast that deep-links to the enabling settings section (`OPEN_SETTINGS_SECTION_EVENT` → `Route.section`); the capability's manager is a normal settings section | hiding the preset until enabled, auto-starting the dependency on selection, a bespoke modal | discoverable without a hidden side effect; configuration lives in settings (decision 112) |
| privacy-sensitive display value (identity/secret) | render through the streamer-mode masking pattern: `streamer-private` / `streamer-private-media` class (or the `Private` wrapper, `src/mainview/streamer-mode.tsx`) so `data-streamer="on"` blurs it; the toggle itself is `configuration` (Settings → Appearance, `local` storage) + a `⇧⌘P` palette command + a `?streamer=on\|off` URL param (machine entry point — agent QA screenshots are ALWAYS masked, per AGENTS.md) | an unmasked email/org/home-path/tunnel-URL/QR on a new surface, a header quick-toggle button (chrome creep), hover-to-reveal (leaks live on stream) | recordings/screenshots are a first-class use (the developer demos the app); masking is CSS-only so coverage is one class per value, and every new identity-bearing surface is OWED the class in the same commit (decision 161) |
| privacy-sensitive **object** (a whole project the user must not show on camera) | one `Project.sensitive` toggle in Project Settings → **Board** tab, own `SettingsSection` (it is project-record state, so it must not live in the git-committed Project/Worktree config tabs). While `data-streamer="on"`: the project's **name** and **every task of it** carry `streamer-private` on the text container wherever they render outside the project (dashboard rows, breadcrumb, pickers, task switcher, tmux session manager); its dashboard row / picker option stays **visible but non-selectable** (`aria-disabled`, lock glyph, `cursor-not-allowed`), a blocked click fires one clickable toast that deep-links to Settings → Appearance; the single `navigate()` choke point in `App.tsx` refuses any route into it and turning streamer mode on while inside it redirects to `dashboard`; every notification path (native, web, toast, bell/attention) drops its events at the bun-side `deliverTaskNotification` gate plus the renderer-side toast gate. **Documented exception to CSS-only masking:** `document.title` cannot be blurred, so a sensitive project's title prefix is *replaced* with a neutral placeholder | hiding the project from the dashboard (a project that silently vanishes reads as data loss), a card-wide blur that also blurs the lock affordance, a header "sensitive projects" indicator or counter (chrome creep — the lock on the row is the indicator), an unlock-per-session escape hatch, making the flag act outside streamer mode | the flag exists for one moment — the camera is on — and the failure it prevents is a single accidental click, so the guard belongs at the routing choke point rather than in each of the ~10 entry points; keeping the row visible-but-locked preserves the demo's continuity (decision 161's reason for blur over text replacement) while making the block self-explaining |
| the user's own one-click Complete/Cancel in the Active Tasks sidebar (cards, Activity rows: modal) | `confirm({ anchor })`: the dialog as a popover by the button, no dim, subject card, gated unsaved-work check; focus returns | a modal per row | the choice is about the row pointed at; merge/agent asks stay modal. `decisions/2026/11/07/user-completion-confirm-anchored-not-modal.md` |
| merge/agent completion ask | `completionOfferStyle`: Dialog (default) or buttons floating at the task's bottom | a card corner; a row under the header | `completion-offer-style-setting`, `completion-buttons-float-at-the-bottom` |
| keep-alive / auto-revive (a background task property) | a `Task.keepAlive` flag from the context menu; a passive card marker (`danger` only when it gave up); an `is:keepalive` filter; gave-up → toast + attention badge | a status/custom **column**, a new destination, an always-visible card **button** (§9 full), warning tone on the healthy marker | never a column (§3 class); the column feel is a filter view (decision 2026-10-20) |
| find in content (`⌘F` search over what a viewer renders) | **Content toolbar exists** (diff viewer §5.3) → a toggle + inline box in that toolbar, beside the other content controls. **Full-bleed content, no content toolbar** (terminal canvas, artifact iframe) → the search UI is a **floating bar over the content**, top-right; `⌘F` is the primary trigger and must be registered in `keymap.ts`. A **modal** viewer claims `⌘F` unconditionally; a non-modal one (the docked artifact panel, the terminal) only while focus is inside it, which leaves the browser's native find intact everywhere else in remote mode. **One earned magnifier icon button** in the viewer header may toggle that bar (accent-tinted while open) — an explicit §11 button-creep exception, and a *trigger for content UI* owning no state of its own | a search input living in the header, a second entry point per viewer beyond that one icon, a global find destination, a permanent always-visible search field over content | why in UX_DECISIONS 2026-07-30; do not let unrelated controls inherit the icon exception |
| hand-off of viewed content to the OS (open in web browser) | the **viewer's own header**, one neutral icon-only button (external-link glyph) placed **immediately beside download** — the two are the same class: take this document out of dev3. Desktop hands the stored file path to the OS default browser through an RPC; browser/remote opens a blob URL of the already-composed document in a new tab, and the `window.open` must fire **synchronously inside the click** or the popup blocker eats it. Failure → toast, never a native dialog | a second entry point (context menu + header + inspector) for the same hand-off, an accent tint (it owns no state), a keyboard shortcut, gating the button on transport (both transports get a working path — only the mechanism differs) | a viewer is a reduced browser: real find, print, zoom, devtools and a window that survives navigating dev3 all live in the actual browser, so the escape hatch belongs on the document being viewed. It costs one header slot and is only earned next to an existing export control — the viewer header is now full (search, theme, download, open-in-browser, fullscreen, close); the next control replaces one (exception: the Bobr dock/popup button beside Close) |
| layout boundary manipulation (resize a split) | **on the boundary itself** — a `role="separator"` overlay strip centred on the split, hit target ≥ 9px, resting grip visible at rest (`bg-fg-muted/40`), accent on hover/focus/drag, `col-resize`/`row-resize` cursor, ghost line during drag and one commit on pointer-up. Zero toolbar slots, so it is exempt from §11 button-creep. Hidden when the split does not exist (single pane) or is not visible (zoomed pane, narrow one-at-a-time carousel) | a "Resize panes" toolbar/inspector button, a size dropdown, a numeric field, a renderer-only resize that is not persisted through the owning backend, live per-pointermove commits over a live TUI | a boundary is a direct-manipulation object: the affordance must sit where the hand already is, and a control for it elsewhere is pure chrome on a canvas that is otherwise chrome-free (§10 find-in-content row). A resting grip is the only thing that makes an invisible boundary discoverable; commit-on-release exists because every intermediate ratio would SIGWINCH every pane and repaint the whole TUI |
| launch favorite (quick-pick) | one compact **leading "Favorites" column** (peer to Provider/Model/Mode, with its own label so it aligns in-row) inside the launch picker (`AgentConfigPicker`, `showFavorites` on Launch/Retry, Spawn, Bug Hunters): a narrow fixed-width trigger showing a Nerd Font **star that fills gold** (`--favorite`) when the current `(agentId,configId,account)` is saved, opening a left-aligned portal **popover** (`FavoritesMenu`) — top row toggles **Save ↔ Remove** the current combo (gold when saved), below it the favorites list (apply on click, `×` per row removes, accent + check on the active one). Column is **always present** (save reachable at 0 favorites). NO persistent chip row, NO 1-click row star. Stored globally (`GlobalSettings.favorites`), cap 10, LFU-then-LRU eviction. An agent AWS pays for shows AWS profile + Model region where the login stood | a persistent chip row above the cascade, a right-side `[★│▾]` split, a 4th text dropdown eating width ×N, a favorites pseudo-provider, favorites in the Settings default-agent pickers, click-to-launch | the launch picker is instantiated **once per variant** in `LaunchVariantsModal`, so a persistent row rendered inside it duplicated the identical global list N times and pushed the cascade down; a leading labeled column with a narrow star trigger keeps favorites one earned icon (button-creep budget §11), aligned in-row, zero added height, and each trigger unambiguously targets its own picker (decision 125, sibling to 112) |
| task/PR ref, path in agent text (`<seq:N>`, `<pr:N>`, `o/r#N`, `path:`); a `#N` the app prints for another task | inline link where the text renders (`TaskRefText`, markdown `a`, terminal, `TaskSeqLink`); task in-app, PR/`o/r#N` on GitHub, file to preview; never answers an ask | chips, a surface's own `#seq` | one token, inline |

## 11. Known anti-patterns in this project

- **Toolbar button creep** — the changelog shows repeated additions of always-visible git/tmux/dev-server buttons (`always-visible-git-buttons`, `tmux-action-buttons`, `push-button`, `create-pr-button`, …). `TaskHeader` (34K) and `TaskCard` (33K) are the pressure points. For `TaskHeader`, follow the §5.1 bar model: assign each new control to one domain bar; do not pile everything into row-1-right. Group or overflow before adding.
- **Dangling or orphan help** — a `data-help-id`/`topicId` no registry topic backs (a silent no-op, §5.4), or a registry topic no component mounts (dead copy). One registry, help mode is the master surface; `help.test.ts` guards both directions.
- **Hardcoded colors** — raw hex/rgb instead of semantic tokens (forbidden except `STATUS_COLORS`).
- **Colour token that shadows a font-size rung** — a key in `theme.extend.colors` whose name matches a `fontSize` rung makes Tailwind emit `.text-<name>` twice, as a size *and* as a colour; the colour wins and repaints everything that only meant to set the size. `base` did this and left 107 icon glyphs drawn in the page background colour. See [decision 206](../../decisions/2026/08/06/base-color-token-shadowed-text-base.md).
- **Untranslated strings** — UI strings must use `t()` and exist in every locale.
- **Actions in breadcrumbs** — header is location + switching only.
- **Debug-surface leak** — `gauge-demo` / `viewport-lab` outside the Debug menu.
- **Touch-unreachable feature** — an action whose only path is a keyboard shortcut (⇧⌘K/⇧⌘P/⌘1..9/hint overlay) or the native application menu. On narrow (<768) it is dead, because the native menu is absent in remote and there is no keyboard. Every feature needs a touch path (palette touch entry, action sheet, or inline control). See §12.4.
- **Fixed-width overlay on narrow** — a `Modal`/palette/popover with a hardcoded `w-[NNrem]` and no `max-w-[calc(100vw-2rem)]` overflows a 390px phone (`PaletteShell` 34rem, `TaskDetailModal` 35rem, `confirm()` 26rem, diff aside 22rem). Overlays must clamp to the viewport on narrow. See §12.3.
- **Non-wrapping toolbar on narrow** — an icon/action row (`flex … justify-end` / `justify-between`, no `flex-wrap`) that silently overflows under 768px (GlobalHeader ≤9 buttons, TaskCard footer, inspector collapsed bar). On narrow, wrap or move to a bottom sheet — never a clipped row. See §12.6.
- **Hover-reveal as a control's only visibility state** — `opacity-0` → `group-hover:opacity-100` on an action cluster means the action does not exist for anyone who has not already found it, and it dies on touch. Every control needs a resting emphasis level; hover *raises* emphasis (tone step + hover surface), it never creates the control. Same reasoning as the resting split-resize grip in §10. Reference: the Dashboard project-row cluster (`ProjectActionButtons.tsx`), which rests at `text-fg-3` and lifts to `text-fg` + `bg-elevated` per button.
- **Gating layout on `isElectrobun` instead of width** — transport ≠ viewport width. Browser/remote can be wide; desktop can be narrowed. Gate layout on `useNarrowViewport`; use `isElectrobun`/`useMobile` only for transport/viewport-meta decisions. See §12.1.

## 12. Narrow-viewport (mobile) doctrine — board `Observed`, rest `Proposed`

The app's secondary form factor is a **phone reached over `dev3 remote`** (any sub-768px viewport: a phone browser, a narrowed desktop browser window, or a hypothetical Electrobun-mobile build). The desktop UI is dense, wide, and keyboard-first; it must **degrade to a touch-first, one-thing-at-a-time form** on narrow screens — without becoming a second app. This section is the canonical ruleset; the Kanban board carousel (Ittai Zeidman's idea) is the **reference implementation** the rest generalises from. Full plans preserved in git history (removed feature-plans/).

**The one principle:** *On a narrow viewport, show exactly one sibling at a time and move between siblings by swipe + a visible pager.* Columns, tasks-in-a-column, terminal panes, active tasks, settings sections, diff files — all collapse to the same one-at-a-time carousel/stack idiom. This is a **responsive view-mode of existing screens**, never a new destination, nav item, route, or "mobile mode" setting. Layout follows the viewport automatically.

### 12.1 Breakpoint ladder — `Observed` (reconciled)

Three distinct widths exist in code; they are **not** the same thing and must not be conflated:

| Name | Width | Hook / signal | Reactive? | Governs |
|---|---:|---|---|---|
| **narrow (mobile)** | `< 768px` | `useNarrowViewport(768)` (matchMedia, `CAROUSEL_MAX_WIDTH`) | yes | **the mobile doctrine** — carousel/stack/sheet layout switch. This is THE gate. Aligns with Tailwind `md`. |
| **compact** | `< 1600px` | `useCompact()` (`COMPACT_MAX_WIDTH`) | yes | dense-desktop label hiding + header overflow kebab; **not** mobile. A wide-but-not-huge desktop is compact, not narrow. |
| **device-class** | `screen.width < 1024` | `useMobile()` | no (mount-once) | viewport-meta decision plus the **portrait-only device guard** — is this physically a small device. NOT a layout gate. |
| **container width** | per-surface | `useContainerWidth(ref)` (ResizeObserver) | yes | a surface that shares the viewport with another one (the inspector beside the board) — its own box, not the window. Use it whenever a viewport breakpoint would lie. |

Rules: **gate layout on `useNarrowViewport`** (reactive, viewport-width) — unless the panel does not own the window, in which case measure its container (`useContainerWidth`) and treat width 0 as *not measured*, never *narrow*: the dashboard's spaces rail is gated this way, on the flex row holding both panels, because measuring its own sibling would make showing the rail shrink the number that decides it. Use `useMobile()` for the `<meta viewport>` choice and the portrait-only device guard. Never gate a layout on `isElectrobun` (transport ≠ width) — browser mode can be wide, desktop can be narrowed. `useViewport()` serves **device-width** to the browser so a phone reports its true width and the media queries fire (the old fixed `width=1024` is replaced). The earlier "sub-1024 / `useMobile`" wording was wrong for layout — the shipped layout gate is **768 / `useNarrowViewport`**.

**Portrait-only device guard — `Observed`:** A physically small device is locked to portrait when the browser permits the Screen Orientation API. If the lock is unsupported or rejected outside fullscreen, `MobilePortraitGate` blocks the root shell in landscape with a localized rotate-to-portrait prompt and makes the underlying app inert. Narrowed desktop windows are unaffected because they are not the mobile device class.

### 12.2 The one-at-a-time pattern + gesture law

| Surface class | Narrow form | Swipe rule |
|---|---|---|
| **scroll-body** (board columns, lists, settings sections) | one sibling = 100vw via CSS `scroll-snap`; the body scrolls on the *other* axis | **full-surface swipe allowed** — the body scrolls vertically only, so horizontal motion is unambiguous (delegate axis disambiguation to the browser) |
| **live-content** (terminal pane, diff stream, any canvas/TUI) | one element + a position indicator (dots) | **full-surface swipe allowed, but axis-arbitrated** — the content consumes touch (vim/htop/less, code scroll), so the handler claims a gesture only once it is *clearly horizontal* (capture-phase `preventDefault`+`stopPropagation`, cancel any nascent selection); vertical drags and taps fall through to the content. Native `scroll-snap` can't do this (a canvas has no sibling slides) → manual gesture. *(Revised 2026-06-29 — was "swipe forbidden, pager only"; a bottom pager bar collides with the mobile keyboard. See decision 089.)* |

**Gesture law (always):** every swipe has a **button + keyboard equivalent** (pager chevrons, dots, Arrow Left/Right); swipe is never the only way. Focus follows the active sibling's heading; `aria-live` announces it. `prefers-reduced-motion` snaps instantly (no smooth scroll) — honoured everywhere, not just the carousel (see §12.7).

### 12.3 Per-surface adaptation map — `Observed` (board) / `Proposed` (rest)

Every surface from §5 gets an explicit narrow form. "—" = unchanged.

| Surface | Desktop form | Narrow (<768) form | Status |
|---|---|---|---|
| Mobile orientation | natural device orientation | **portrait-only device guard**; best-effort platform lock plus a blocking rotate prompt fallback in landscape | `Observed` (`MobilePortraitGate`, `usePortraitOrientation`) |
| Kanban board | all columns side-by-side | **column carousel** (one column/screen, swipe; vertical task scroll; collapsed cols excluded, empty kept) | `Observed` |
| Task move (drag) | drag card across columns | **tap the card's status rail** → status sheet on the existing path (long-press stays the drag); completion reuses `confirmTaskCompletion` | `Observed` |
| Board filters/search | `LabelFilterBar` + `FilterFunnel` (token DSL), view `Select` first | compact row: `Select` + search inline, funnel → bottom sheet | `Observed` |
| Board views (§5.11) | Table rows · Tree · Attention bucket grid | card list · outline (indent ≤3) · stacked buckets | `Observed` |
| Terminal panes | tiled tmux panes | **pane carousel** — one zoomed pane + axis-arbitrated horizontal swipe over the terminal, a slim non-overlapping top dots strip, Arrow keys; keep-zoom via `tmuxPaneNavigate` (`MobilePaneCarousel.tsx`) | `Observed` |
| Terminal windows | **navigator** (always; no tmux bar): tabs + `+`; agent ✦ first; output/bell dots; rename: 2×click/✎/F2; ends: full-width/130-col toggle + gear to its setting, hidden if a tab splits sideways (`TerminalWindowNav.tsx`); with chats: `TaskTabs.tsx` | **window switcher** — ‹ dropdown › over the pane bar, ✦ to agent; no swipe. >1 window, no chats (`MobileWindowCarousel.tsx`) | `Observed` |
| Terminal text input (touch) | direct typing into the focused terminal | **docked composer** (gate = `!isElectrobun && isTouchDevice`, NOT width — an input-model switch): terminal tap never summons the OSK; an autogrow chat-style composer between the terminal and `ExtraKeyBar` owns text entry (Send = mode-2004-aware paste + Enter; Insert = paste only; expand state for long prompts; terminal tail stays visible); sticky `⌨` **raw** toggle on `ExtraKeyBar` restores direct typing + select-to-copy/TUI mouse; covers Quick Shell too. See `UX_DECISIONS.md` (2026-07-02) | `Proposed` |
| Harness conversation | timeline; prose ≤48rem; wide panes pair blocks; discussions in the margin | full width, discussions under their block, rail icons stay <40rem; touch: Enter = newline, Send sends; pickers truncate, ≥44px; tool output scrolls in card; diffs unified | `Proposed` |
| Active tasks | `ActiveTasksSidebar` (split, 240px) | no persistent task strip; use the existing task-switcher overlay and breadcrumb → board carousel to change tasks | `Observed` (strip removed 2026-07-19) |
| Task inspector (`TaskHeader`, 2×2 bars) | 2×2 quickbar grid | the 2×2 cannot fit — collapse to **one summary bar + a "task actions" bottom sheet** (the bars' actions become sheet sections); metadata grid already reflows | `Proposed` |
| Diff viewer | 22rem files-aside + diff stream | **stack/one-at-a-time** — files-aside becomes a bottom-sheet file picker; the diff stream owns the screen (live-content: pager/explicit nav, no full-surface swipe). The four mutually exclusive diff modes (Branch / Uncommitted / Unpushed / Last N) are a segmented control, and four long labels cannot share a phone row: they collapse to **one trigger naming the active mode → `BottomSheet` of the four options**, per §12.6's shed-never-stack rule | `Proposed` |
| Modal (`*Modal`) | fixed 26–35rem centered | **full-bleed sheet**: `max-w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)]` (or bottom-sheet for action-style modals) | `Proposed` |
| Context menu (right-click) | popup at cursor | desktop / sidebar row only — a card's long-press is its drag; task actions = inspector sheet | `Observed` |
| Settings (left-nav + detail) | left-nav Settings categories + one category detail pane; localized search groups registered Settings entries | **category list first → one category detail at a time** with a visible back affordance; same route and persistence, no horizontal overflow | `Observed` (`GlobalSettings.tsx`, `settings-registry.ts`) |
| Dashboard (Activity) | project list + resting-visible action icons + drag-reorder | vertical list, full-width cards (`p-3` not `p-7`); per-project actions **+ reorder** collapse into a **kebab → `BottomSheet` action sheet** (the desktop icon cluster, grip drag, and the `hidden md:flex` up/down steps are all dead on touch); touch targets ≥44px | `Observed` |
| Command palette (⇧⌘K / ⇧⌘P) | keyboard-summoned, `34rem` | needs a **touch entry** + `w-full max-w-[calc(100vw-2rem)]` — see §12.4 (it is the action fallback for the absent native menu) | `Proposed` |
| Global header | single row, ≤9 utility buttons | reflow: logo + truncated breadcrumb + **one overflow (kebab)** for all utilities; never a 9-icon row (`useCompact` at 1600 only hides labels, it does not reflow for 390px) | `Observed` |
| Hover terminal preview | popover on card hover | **disabled** on touch/narrow — gated in `useTerminalPreview` | `Observed` |
| Task image viewer | lightbox + thumbnail rail | full-bleed; filmstrip → bottom scroll strip; image is live-content (axis-arbitrated swipe + prev/next + dots); touch entry = inspector badge + palette action | `Proposed` |
| Task artifact viewer | docked panel / popup | narrow **forces the popup**: a 360px panel is unusable on a phone | `Observed` |
| Toast | top-right, clamped | `max-w-[calc(100vw-2rem)]` | `Observed` |

### 12.4 Navigation & action reachability on touch — `Proposed`

Mobile's hardest gap: **the keyboard-first nav layer is dead on a touchscreen, and the native application menu is absent in remote mode.** Keyboard-only and therefore unusable on a phone: ⇧⌘K / ⇧⌘P palettes, Cmd+1..9 project switch, the Cmd+/ hint overlay. The native menu (task moves, git, dev-server) does not exist in the browser at all.

Doctrine:
- **The breadcrumb spine stays the touch nav backbone**: logo→dashboard, project name→board, project chevron→switcher dropdown, back/forward. These must remain reachable (not pushed off-screen by a long task title) — give the project switcher a touch-sized target (≥44px) and a `right-0` fallback so the dropdown never clips.
- **The command palette gains a touch entry on narrow** (a single search/jump affordance) and a responsive width. Because the native menu is gone in remote, the **action palette / per-object action sheets become the canonical action surface on mobile** — every action that on desktop lives only in the native menu must be reachable on mobile via a palette entry or an object action sheet. This is the one sanctioned exception to "palettes are keyboard-only / no button" — on narrow, a touch entry is mandatory, not button-creep.
- **The browser application menu bar is a wide-layout surface**: hide its standalone row below 768px so the existing GlobalHeader `More` bottom sheet and command palette remain the compact touch entry points; desktop/browser menu parity is unchanged.
- **No feature may be touch-unreachable.** If an action's only desktop path is a keyboard shortcut or the native menu, it MUST have a touch path on narrow (action sheet, palette, or inline control).

### 12.5 Overlay primitive — `BottomSheet` — `Observed`

`BottomSheet` is the narrow rendering for: context-menu→action-sheet, board filters, column-jump list, "Move to", the inspector actions sheet, the diff file picker, and the narrow form of action-style modals. It slides from the bottom, respects `env(safe-area-inset-bottom)`, traps focus, restores focus on close, and dismisses on backdrop tap / swipe-down / Esc. A pure React component — works identically in desktop and browser (no native dialog, per the no-native-dialogs rule). Do not scatter ad-hoc sheets.

Evidence: `BottomSheet.tsx` — used by `GlobalHeader` narrow kebab, `ActivityOverview` project action sheet, `MobilePaneCarousel` manage sheet. `prefers-reduced-motion` suppresses the slide animation (`bottom-sheet-panel` in `index.css`).

### 12.6 Narrow complexity budgets & touch targets — `Proposed`

| Surface | Narrow budget | Overflow rule |
|---|---|---|
| Global header utilities | logo + breadcrumb + **1** overflow kebab + stale-tmux pill (icon-only, never folds) | everything else into the kebab/sheet; agent traffic is desktop-only (§5.9) |
| Page primary action | 1 (a FAB or header button) | rest into a bottom sheet |
| Inspector | 1 summary bar (+ conditional output readouts) | all *actions* into the actions sheet |
| Any toolbar/action row | **shed, never stack** — one row that drops its lowest-priority items in a declared order; wrapping to a second row is not an option | shed item moves to the bottom sheet |
| Touch target | **≥ 44×44px** for standalone/primary controls and sheet rows; the global coarse-pointer floor is 24×24 (WCAG 2.5.8) | bump primary controls per surface — a blanket 44px floor inflates inline chips and badges and wrecks card layout |

**A control row sheds; it never stacks.** A second row costs the phone a whole band of screen and moves every control the user was aiming at — worse than losing the least important one. So every narrow control row is `flex-nowrap`, carries a written priority order, and drops from the bottom of that order as width runs out. Two consequences are binding: **anything shed must already have a sheet path** (drop it only when that path exists, or add the sheet row in the same change), and **the last survivors must degrade by truncation, not by clipping** — the row's flexible text gets `min-w-0` + `truncate`, so an unusually long custom-column name shortens instead of pushing the kebab off-screen. Thresholds are container queries on the row itself (`[container-type:inline-size]`), not viewport breakpoints: the row, not the window, is what runs out of room.

**Conditional agent-output readouts stay on the inspector summary bar — until the bar cannot hold them.** The diff badge, `Images` and `Artifacts` are not folded into the sheet by default: they exist only when the task actually produced that output, they carry an unread state, and their whole value is being *seen* without opening a menu — the same status-not-action logic as the header's ambient readout, and the sibling of the desktop Runtime-bar exception in §5.1. They sit next to priority, render at the 44px touch target, and are **also** kept as sheet rows, because the sheet is the phone's complete action inventory. That sheet row is what makes them sheddable: below the width where the bar fits, they drop in the order diff badge → artifacts → images, and the status label goes icon-only before anything is clipped. Only agent outputs inherit the resting-visible part; an ordinary action still folds unconditionally. **The diff is the one exception to that drop:** it sheds its *width* — below 400px an icon-width chip takes the wide badge's place, and an uncommitted-only diff keeps that chip at every width.

**Resource pills are a desktop-width slot, capped at three.** On roomy widths memory, CPU and disk each earn a pill only at warn/critical, because a *status* earns its place by being seen without looking. On narrow it folds into the kebab sheet: a phone header has room for the breadcrumb and one kebab, and a number nobody acts on at a glance is the first thing that should give that room back. Inside the sheet it keeps the 44×44px touch target and opens its breakdown as a BottomSheet, not a floating popover.

**A menu row that hides a panel opens on hover, and the panel opens beside the menu — never over it.** A row inside the header kebab that carries its own detail surface (memory breakdown, tmux session list) is indistinguishable from a label as long as only a click opens it: once those two readouts moved off the header bar into the menu, nobody found them again. So such a row opens its flyout on hover intent (~180 ms dwell, ~200 ms leave grace, a click pins it, `Escape` and outside-click dismiss), and the flyout is anchored on the **menu's** outboard edge — level with the row — so the pointer can keep travelling down the menu. Two consequences are binding: the flyout is portaled, so the menu's outside-click dismissal must exempt it (`data-header-flyout`) or the first click inside it kills both; and the hover path is desktop-only — on narrow the same content is a BottomSheet, where there is no hover to intend with. Shared geometry lives in `src/mainview/utils/menuFlyout.ts`; only these rows, the task menu's pickers (`task-menu-hover-flyouts`) and the update popover's restart-blockers row earn one, by *containing data*.

**The breakdown carries destructive actions, and only over memory we are wasting.** Leftover processes still running inside task worktrees — an agent's detached headless browser, a watcher, a dev build that outlived its task — are the app's own leak, so the popover that already refuses to flatter our share also has to let the user reclaim it: a **conditional** fifth section at the bottom of the dev3 group, gated on `count > 0`. Three controls, no more: `Kill all` in the section header, a per-row kill revealed on hover/focus, and a rescan icon. All ghost-danger, never primary fill. **Confirmation is priced by blast radius, not by the word "kill":** `Kill all` sweeps tasks the user may have scrolled past, so it asks first (`confirm({ danger: true })`, popover closed before the dialog opens); a row is one named task whose count is already on screen, so it fires immediately and the row vanishing is the receipt. There is deliberately **no** reassuring empty state — a permanent "nothing leaking" line trains the eye to skip the region, and the section means something precisely because it only appears when it is true. The scan is on-demand (popover open, plus once at startup for the log), never in the memory poller: it costs an `lsof` snapshot of the whole process table. **Startup detects and never kills** — the app does not end a user's process without a click, and a worktree still claimed by a live task may legitimately hold a browser an agent is using right now, so tasks with a live session are excluded from the list entirely. This exception is narrow and does not generalise — it exists because the memory is *ours*; the top-consumer rows above it stay read-only forever.

### 12.7 Accessibility, motion, input — `Proposed`

- Honour `prefers-reduced-motion` on every animated transition. `index.css` covers toast-swipe, bottom-sheet slide, close-pane marching-ants, and several icon-animation families; `useReducedMotion` is used in gauges, git/dev-server spinners, launch modals, and skeleton loaders.
- Keep the `.browser-mode` 16px input-font rule (prevents iOS focus-zoom); honour `env(safe-area-inset-*)` (the viewport already sets `viewport-fit=cover`).
- Reuse the `TerminalView` touch→mouse bridge model for any canvas surface; reuse `ExtraKeyBar`'s vw-based sizing for mobile toolbars.
- Carousels: `aria-roledescription="carousel"`, siblings as `group`/`tabpanel`, pager as the tablist; arrow-key support when the pager is focused.

## 13. Open questions

- Multi-select + a real selection toolbar on the board, or is per-task action intentional?
- Add an `--info` token, or keep reusing accent (blue)?
- `ProjectSettings` (59.9K) is still very large — does it need a documented sub-surface budget or splitting? (`TaskHeader` is now governed by the §5.1 bar model.)
- Should status colors migrate to named theme tokens, or stay as the documented hex exception?
- Narrow nav: is a persistent bottom tab bar (Dashboard · Board · Task · More) the right touch nav spine, or do the breadcrumb + a touch palette entry suffice? (§12.4)
- Does the mobile primary action want a FAB, or stay in the (reflowed) header? One per screen either way. (§12.6)
- Should `useMobile()` become reactive (it is mount-once at 1024) so the viewport-meta decision tracks live resizes, or is mount-once acceptable since device class rarely changes mid-session? (§12.1)

## 14. Glossary

Shared UX vocabulary, specialized for this project.

- **Destination** — a stable place users navigate to; in dev-3.0 a **screen** in the `Route` union (`dashboard`, `project`, `task`, `settings`, …), not a URL.
- **Action** — a command that changes state or performs work: primary, object, git, dev-server, lifecycle, configuration, destructive, expert-shortcut.
- **Surface** — a UI container that owns a class of interaction: global header, application menu (native), Kanban board, task card, task info panel (inspector), modal, popover, context menu, settings, sidebar, toast.
- **Primary action** — the one main safe action for the current screen/flow. Styled `bg-accent-fill`. Max one visible per screen.
- **Destructive action** — delete, remove, cancel, reset, hard refresh. Styled `text-danger`/`bg-danger`, requires confirmation, never primary styling.
- **Configuration** — a durable change to project/app behavior (scripts, columns, labels, theme, locale, gh account). Lives in Global or Project Settings.
- **Settings category** — one of twelve Global Settings nav items: Appearance, Profile, Tasks & Board, Notifications, Keyboard, Terminal, Agents, Accounts, API models, Extensions, Workspace, or System.
- **Settings entry** — a registry-described individual setting with localized title/description metadata and an optional scroll anchor; the category surface owns its control.
- **Complexity budget** — a project-specific cap on visible controls per surface (e.g. ≤2 inline actions on a task card, ≤4 visible toolbar actions); exists because of dev-3.0's documented toolbar-button-creep history.
- **Inspector** — the `TaskHeader`: the contextual control surface for the active task (git, dev server, scripts, notes, tmux, open-in). The densest surface in the app.
- **Variant / Attempt** — multiple parallel agent runs of the same task (a *variant group*, shared `groupId`/seq; "group" is reserved for this concept — feature grouping is **Epic**). Each variant stays its own honest card; group affordance is one unified pattern on both card surfaces: **≤ 3 clickable status dots** (self ring-highlighted + lowest indexes, no `+N`) opening the **SiblingPopover** group overview (per-variant title, agent/config, status, current marker), plus the inspector Context-bar **variant switcher** and the `⇧⌘[`/`⇧⌘]` cycle for in-workspace switching. Never collapse a group into one card.
- **Custom column** — a user-defined Kanban column with a name, color, optional LLM instruction, and optional auto-spawn agent config.
- **Token** — a semantic CSS custom property (`bg-accent`, `text-fg`, `border-edge`, `--success`…) mapped to Tailwind; components must use tokens, never raw hex — except `STATUS_COLORS`.
- **Status color** — per-status hex (`STATUS_COLORS` / `STATUS_COLORS_LIGHT`) used inline for column headers, card borders, and dots; the one documented exception to the no-hardcoded-color rule.
