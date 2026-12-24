# Move the May and June 2026 reasons out of the UX log

## Context

`docs/ux/` is read in full by every UX planning run, so `ux-docs-budget.test.ts` caps its size. On 2026-12-24
`main` had 5 bytes left, and three approved pull requests could not land. The entries of `UX_DECISIONS.md`
from May and June 2026 still carried reasons and file evidence for rules that shipped half a year ago.

## Decision

The log keeps every rule of those entries. Their **Why** and **Status** lines moved here unchanged, one section
per entry with the log's own heading. Where a Why line also held a rule or a rejected option, the log kept that
part in short form. The log's header points here. No budget number changed.

## Risks

A planner may overturn an old rule without its reason. The log's header says to read this file first.
This record is longer than one screen because it is an archive; nothing reads it in full.

## Alternatives considered

- Raise the budget: every planning run would pay for it.
- One record per entry: 35 files that nobody looks for.
- Shorten the rules themselves: a rule can get lost in rewording.

## Reasons moved from the log

Paths and decision numbers are as they were written. `decisions/README.md` maps the old numbers.

### 2026-06-29 — Dashboard Activity: narrow-viewport action sheet (corrects the "OK" verdict)

- **Why:** Audit showed the "narrow = OK" verdict was wrong: non-wrapping icon row, ~28px targets, reorder fully touch-dead (HTML5 drag + `hidden md:flex` steps); the doctrine's kebab→sheet fixes all three with zero desktop change.
- **Status:** Observed (2026-06-29). Evidence: `ActivityOverview.tsx`.

### 2026-06-29 — Dev-server button states: green = running only, spinner = transient only

- **Why:** The button painted green for any task with a dev script, misusing the token; a perpetual spinner reads as "stuck loading" — the pulsing-dot idiom already used by `BugHuntersLightbox` signals "alive" without anxiety.
- **Status:** Observed (shipped in #754). Evidence: `task-info-panel/TaskDevServer.tsx`.

### 2026-06-29 — Alt/Option-click moves the shell cursor (terminal expert gesture, no chrome)

- **Why:** dev3's tmux runs `mouse on`, so SGR tracking is always on and the renderer can't distinguish a shell from vim/htop; backend gating keeps the gesture inert in mouse-owning TUIs. Decision 098.
- **Status:** Observed. Evidence: `src/bun/tmux-alt-click.ts`, `TerminalView.tsx`.

### 2026-06-29 — Instrument & celebrate: countable progress feeds the Velocity Cockpit (standing rule)

- **Why:** The cockpit compounds value only if features feed it by default; guardrails (read-only, complexity+honesty budget) prevent it becoming a bloat license.
- **Status:** Proposed (standing practice; cockpit itself Observed).

### 2026-06-28 — Productivity Stats "flair" pass: animations, heatmap, milestones, momentum headline

- **Why:** Vanity surface — "feel alive and rewarding" is on-brief; a "this week" heatmap is meaningless so the year grid stays range-independent; verifiable logic lives in the pure engine.
- **Status:** Observed (2026-06-28). Evidence: `utils/productivityStats.ts`, `components/stats/*`.

### 2026-06-28 — Productivity Stats is a new top-level destination, entered from the Dashboard

- **Why:** Serves the developer-speed positioning; the user chose the Dashboard card over header chrome; LOC is forward-only (captured at completion, decision 084) so the views show an honest "tracking since". Rejected: a panel inside the Dashboard list, a Settings home.
- **Status:** Observed (2026-06-28). Evidence: `ProductivityStatsView.tsx`, `rpc-handlers/productivity-stats.ts`.

### 2026-06-28 — `dev3 remote` backgrounds by default (user-first CLI default)

- **Why:** The Unix foreground-daemon convention optimizes for supervisors, but the primary caller here is a human; rejected keeping foreground default (taxes the human to please a convention that doesn't bind them).
- **Status:** Observed. Evidence: `src/cli/commands/remote.ts`, `remote-service.ts`.

### 2026-06-28 — Browser-mode application menu bar (the native menu's stand-in in Remote Access)

- **Why:** Remote mode lost the canonical action surface; a fresh top strip adds zero pressure to the dense header cluster; rejected merging into `GlobalHeader`, a `getApplicationMenu` RPC, and duplicating the menu (guaranteed drift).
- **Status:** Observed. Evidence: `src/shared/application-menu.ts`, `AppMenuBar.tsx`, `menuRouter.ts`.

### 2026-06-28 — Narrow-viewport (mobile) doctrine: carousel/one-at-a-time everywhere

- **Why:** Phone-over-remote is the real secondary form factor; generalising the proven board carousel avoids forking a separate mobile app; the breakpoint reconciliation fixed a real 1024-vs-768 doc/code mismatch.
- **Status:** Observed (board + terminal + header + inspector shipped; rest tracked per-surface in yaml `surface_adaptation`).

### 2026-06-28 — Remote Access modal: network-interface (IP) selector, tunnel-off only

- **Why:** Auto-picking one interface breaks on multi-homed boxes (VPN/Docker/multiple NICs) and blocks the SSH-forward `localhost` path; configuration inside an existing modal = no new surface; native `<select>` reuses the `ProjectSettings` pattern and is not a banned OS dialog.
- **Status:** Observed. Evidence: `remote-access-server.ts`, `rpc-handlers/remote-access.ts` (`host` param).

### 2026-06-27 — Global keyboard focus ring (`:focus-visible`) as the single focus affordance

- **Why:** App-wide ring belongs in the base stylesheet; the `focus:outline-none` trap was identified as a shipped regression vector (see §9a.1). Rejected: per-component Tailwind ring classes; a new focus token (accent already is the focus color).
- **Status:** Observed (2026-06-27). Evidence: `src/mainview/index.css`, `DESIGN.md`.

### 2026-06-24 — Built-in Operations board: pinned-first, ⌘0, and a "system object" identity

- **Why:** Structurally special (app-provisioned, undeletable) so it must not read as "just another project"; bracketed-name treatment chosen over a new violet token to avoid theme churn; virtual tasks drop Git/Dev-Server/Scripts inspector controls (net budget reduction).
- **Status:** Observed (2026-06-24). Evidence: `shared/types.ts` (`isBuiltinOpsProject`), `App.tsx`, `ActivityOverview.tsx`.

### 2026-06-23 — Virtual "Operations" board: repo-less ad-hoc work as `Project.kind: "virtual"`

- **Why:** A new kind keeps IA/nav/components unchanged while switching git off where meaningless; rejected a new top-level nav entry, a parallel Workspace object (~90% overlap), and a no-worktree flag inside git projects (breaks diff/PR semantics). Directory hidden by default to kill the onboarding problem.
- **Status:** Observed (shipped 2026-06-23 in 6 stages; replaced `home-terminal`, ⇧⌘` = Quick-shell operation). Full spec in git history.

### 2026-06-22 — Feature-discovery tips are surface-aware and distributed beyond the board

- **Why:** Tips previously reached only the Kanban board, so terminal-surface discovery facts never reached terminal dwellers; boost-not-filter keeps every surface cycling everything. Rejected: a ticker (annoying), a permanent terminal footer (chrome creep), an exclusive-context flag.
- **Status:** Observed. Evidence: `tips/registry.ts` (`TipContext`), `hooks/useTipRotation.ts`.

### 2026-06-21 — Hint navigation is a cross-surface primitive; keyboard-first expert layer

- **Why:** Generalizing the existing overlay avoids per-surface clones; `e.key` matching made the feature Latin-layout-only (the real bug); `g`-prefix go-to + `/` + `c` follow Linear/GitHub conventions. Decision 076.
- **Status:** Observed. Evidence: `HintOverlay.tsx`, `utils/hintLabels.ts`, `App.tsx`.

### 2026-06-19 — Diff review is a 3-day persisted safety net + explicit "Reset review"

- **Why:** Reviews previously lived in volatile clipboard + React state and were lost to accidental terminal selections; permanent storage was over-scoped (stale accumulation) — 3 days covers the realistic re-copy window; a backend file store rejected (RPC plumbing + touching the frozen `~/.dev3.0/` zone for ephemeral drafts).
- **Status:** Observed. Evidence: `TaskDiffViewer.tsx` (`pruneExpiredReviews`).

### 2026-06-19 — Keyboard-shortcut registry as single source of truth + two-tab reference overlay

- **Why:** Registry-driven dispatch was rejected as a risky rewrite of edge-case-heavy central code (capture phase, terminal focus, `e.code`); a vitest test guards drift instead; ⌘/ over bare `?` because the live terminal must still receive `?`.
- **Status:** Observed (shipped; also codified in AGENTS.md). Evidence: `keymap.ts`, `KeyboardShortcutsModal.tsx`, `__tests__/keymap.test.ts`.

### 2026-06-19 — Both palettes surfaced in the native View menu (discoverability)

- **Why:** A native accelerator would double-fire against the toggle handlers. Decision 074.
- **Status:** Observed. Evidence: `application-menu.ts`, `menuRouter.ts`.

### 2026-06-18 — Action palette (⇧⌘P): two-surfaces-one-shell; DOM mirror of the native menu

- **Why:** VSCode's chord convention; commands left `handleMenuAction` for the `commands` slot (2026-11). Decision 072.
- **Status:** Observed. Evidence: `CommandPaletteModal.tsx`, `commands/`, `PaletteShell.tsx`.

### 2026-06-15 — Option+Tab task switcher is a transient HUD overlay, NOT a command palette

- **Why:** A command palette was rejected — the sidebar already owns `task_jump` and a new global palette would be surface creep; MRU matches the alt-tab muscle memory the user explicitly invoked. Decision 069.
- **Status:** Observed. Evidence: `TaskSwitcherOverlay.tsx`.

### 2026-06-16 — Browser-style back/forward navigation in the global header

- **Why:** Bare chevrons didn't read as a control (looked decorative); the segmented group is the universal back/forward affordance; far-left placement adds zero pressure to the dense right cluster. History dropdown rejected as scope creep.
- **Status:** Observed. Evidence: `GlobalHeader.tsx`, `App.tsx`, `state.ts`.

### 2026-06-15 — Compact status-age badge on Active Tasks sidebar cards

- **Why:** `movedAt` is written only on real status changes so it faithfully means "time in current status"; compact-only per the user's requirement.
- **Status:** Observed. Evidence: `utils/statusAge.ts`, `ActiveTasksSidebar.tsx`.

### 2026-06-15 — Cmd+Shift+1..9 switches project to the OPPOSITE view

- **Why:** One-chord "reach a project AND the other layout"; macOS swallows ⇧⌘3/4/5 for screenshots — documented, not worked around. Decision 068.
- **Status:** Observed. Evidence: `App.tsx`.

### 2026-06-12 — Quiet "behind origin" indicator on the header Git Pull button

- **Why:** Behind-origin is a status, not an action; backend `fetchOrigin` is throttled (3 min) so the 15s poll stays network-free.
- **Status:** Observed. Evidence: `GitPullButton.tsx`, `git.ts` (`getBehindOriginCount`).

### 2026-06-11 — Slash skill autocomplete in the new-task description

- **Why:** Users invoke skills by `/name` and shouldn't memorize slugs; caret-anchored positioning rejected as needless complexity for a 4-row textarea.
- **Status:** Observed. Evidence: `useSkillAutocomplete.ts`, `SkillAutocompleteDropdown.tsx`, `src/bun/skills-catalog.ts`.

### 2026-06-10 — AI-initiated task completion uses a blocking, visually distinct confirm dialog

- **Why:** Completion destroys the worktree + tmux session (destructive → human approval); the AI-identity badge prevents mistaking it for a routine confirm. Zero new chrome. Decision 067.
- **Status:** Observed. Evidence: `confirm.tsx`, `completion-requests.ts`, `cli-socket/approvals.ts`.

### 2026-06-03 — Narrow-viewport carousel navigation (mobile / remote)

- **Why:** "One screen-width element + swipe to siblings" is presentation of data the screens already own (bible §4); tmux auto-unzooms on pane select so steps must `select-pane` then re-zoom. Idea by Ittai Zeidman.
- **Status:** Observed (board + pane carousels shipped). Evidence: `MobileBoardCarousel.tsx`, `MobilePaneCarousel.tsx`.

### 2026-06-03 — Cmd+1..9 preserves the current view mode (task-view vs board)

- **Why:** Keyboard-heavy users live in the task view; yanking to the board on every switch breaks flow; auto-selecting a task was explicitly rejected — the user asked for an empty pane, not a guess.
- **Status:** Observed. Evidence: `App.tsx`, `ProjectView.tsx`, `state.ts` (`taskView`).

### 2026-06-03 — Prevent-sleep surfaced as a header toggle with a new `--awake` token

- **Why:** Buried in Settings it was invisible; amber/coffee reads "awake" and is distinct from `--warning`; remote-active detection imported lazily to keep the resource monitor free of electrobun-heavy imports.
- **Status:** Observed. Evidence: `PreventSleepToggle.tsx`, `caffeinate.ts`.

### 2026-06-03 — TaskInfoPanel governed by a 4-bar 2×2 domain model

- **Why:** Row-1-right had become a 4-domain dumpster; the panel has a hard `MAX_RATIO=0.33` height budget, so domains separate horizontally, not by adding rows.
- **Status:** Observed. Evidence: `TaskHeader.tsx`.

### 2026-06-03 — macOS dock-persistence + React quit-confirmation modal

- **Why:** The dialog must work identically in the remote client; the pull-on-mount handshake fixed a push-vs-mount race. Decisions 044/060/061.
- **Status:** Observed. Evidence: `quit-manager.ts`, `App.tsx`, `src/bun/index.ts`.

### 2026-06-03 — Hide-sidebar affordance inside the Active Tasks sidebar header

- **Why:** The split could only be collapsed from the top-right; the sidebar needed its own affordance, mirroring the inspector's zoom toggle.
- **Status:** Observed. Evidence: `ActiveTasksSidebar.tsx`.

### 2026-06-03 — Compact (≤1600px) layout for header + task toolbar

- **Why:** 14" MacBooks overflowed the labelled rows; per the action taxonomy, rare external links are the correct overflow candidates. Content-aware (ResizeObserver) v2 noted. Decision 063.
- **Status:** Observed. Evidence: `useCompact.ts`, `GlobalHeader.tsx`.

### 2026-05-29 — Toolbar button creep flagged as the primary anti-pattern

- **Why:** Changelog history showed steady accretion of always-visible git/tmux/dev-server buttons on the densest surfaces.
- **Status:** Inferred (from changelog + file sizes) — now enforced by the budgets in yaml.

### 2026-05-29 — Native application menu is the canonical action surface

- **Why:** The menu enumerates every action; DOM surfaces are intentionally partial to control density.
- **Status:** Observed. Evidence: `src/shared/application-menu.ts`.
