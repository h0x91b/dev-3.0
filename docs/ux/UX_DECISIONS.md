# UX Decisions

Index of UX architecture decisions — the *why* behind rules in
`PRODUCT_UX_BIBLE.md` / `ux-architecture.yaml`. Max ~5 lines each; detail lives in git
history, PRs and `decisions/`. Newest first.

**Once a decision has a record under `decisions/`, its entry folds to a pointer:** the rule
in one clause, where it lives, and the record for the why. Two files carried the same
reasoning (48 of 50 dates), so the record wins and this file stays an index. Write an entry
in full only while no record exists, and never compact one by deleting its reasoning.

The 35 entries dated 2026-05 and 2026-06 that had a why now keep only the rule. The why, status and
evidence are in `decisions/2026/12/24/ux-log-reasons-2026-05-and-06.md`: read it before you overturn one.

2027-01-02 — `Ask` on each news row quotes it in the chat's own message box; nothing is sent. Rejected: a discussion beside the news. Record `news-quote-is-a-paste`.

2026-12-31 — Windows launch failure before a renderer exists: system message only on an interactive desktop, bible §5.5. Record `windows-webview-launch-failure`.

2026-12-30 — "While you were away" and "Decided for you" are two lasting buttons at the end of the question row: names while they fit, else icons; pale once read. Rejected: one list, a row of their own, decisions in the message box, hiding routine decisions. Record `decided-for-you-apart`.

2026-12-29 — "While you were away": one tab of the question bar for news, late topic answers and a coordinator's own decisions. Rejected: a line of its own, three open lines, a number on the card. Record `while-you-were-away`.

2026-12-29 — Active Tasks gets one View menu in the filter row: nest child tasks (off by default) and show hidden tasks, which replaces the state-gated eye; the red dot moves to View. Record `active-tasks-nest-child-tasks`.

2026-12-29 — What an extension's button sends stands on the user's side of the chat under "Sent with ‹name›": the user acted, the words are not theirs. Rejected: a plain user row (hides whose words), a peer card (hides that the user pressed). Record `extension-buttons-answer-the-agent`.

2026-12-29 — Session, Context, Topics and Output each stand on either side of the chat, one layout for all tasks, width per task; up to two columns a side, made by the user only. The tab row shows `…` and Hide; `…` and right-click open one menu. Rejected: `+` and Move buttons (the row changed height), Hide alone (nothing said the menu exists), a layout per task. `side-panel-tabs-on-both-sides`.

2026-12-28 — Hiding the task dock hides it in that task only, shared by its chats and terminal; a task with no choice shows it. Record `task-dock-visibility-per-task`.

2026-12-28 — A dev server's log comes to the front of the dock by itself in a dev3 Agent task, never opening a shut dock; Hide is per task and yields only to a failure; a dot on Output says a server runs or failed. Rejected: a strip under the chat, a pane beside it, a menu action alone. `dev-server-log-comes-forward-by-itself`.

2026-12-28 — The QR window has two tabs once the mesh beta is open, "My machines" and "Browser"; not in Settings, not one page. A browser session opens it from "More". Record `mesh-window-and-command`.

2026-12-25 — A subagent waiting for an account reads "Waiting for an account, not started", in amber, never as working. Record `subagents-say-when-they-wait-for-an-account`.

2026-12-25 — The task dock stands left or right, one side app-wide: drag its strip or a button. Record `task-dock-on-either-side`.

2026-12-25 — The user's own terminal in a dev3 task opens from the Session bar; its tabs join the one row, which stays hidden without one. Rejected: a row always visible, a dock tab. `user-terminal-in-dev3-tasks`.

2026-12-25 — In a dev3 Agent task an artifact opens as the popup; its button docks it for all of them (§5). Record `artifacts-open-as-popup-in-dev3-agent`.

2026-12-24 — Background commands share the subagents' strip; the turn's Stop leaves them. `background-bash-commands`.

2026-12-24 — News toasts wait under a popup (§5.7), then replay as ordinary toasts. Records `hold-background-toasts-under-popups`, `replay-held-toasts`.

2026-12-24 — Own subagents: listed under the built-in ones in Settings, a form for the rest; one the agent proposes waits in the dock. Record `own-subagent-kinds`.

2026-12-26 — Subagent accounts: Auto by default, one kept account per provider in settings. The dock asks only when no subscription can work or a key would pay; each button says under its label what it does and for how long. At a limit it also offers another model and account for this start, with a tick box to keep the model. Record `subagents-take-auto-by-default`.

2026-12-23 — Subagent roles: shared in Settings, a chat's own in a dialog, "Lighter model than the chat" is the default and "Same as the chat" a choice; the dock asks once for a model that reads images, and before a chat's API key pays. `route-subagents-by-role`, `subagent-roles-inherit-the-session`.

2026-12-22 — Asleep, a dev3 chat shows a card and Send reads Wake and send. Record `user-send-wakes-a-hibernated-chat`.

2026-12-22 — Draft pastes edit in the attachment popup. Record `edit-pasted-text-in-the-attachment-popup`.

2026-12-21 — Built-in harness = "dev3 Agent"; own Agents section. Record `dev3-agent-user-facing-name`.

2026-12-21 — Chat tabs share a task; the primary is chosen explicitly. Record `same-task-harness-chats`.

2026-12-16 - A task's priority badge is its picker everywhere but the `#ref` preview (yaml `priority_badge_picker`). Why: decisions/2026/12/16/priority-badge-is-a-picker-everywhere.md.

2026-12-11 - Stale tmux server = header pill at every width, not a launch toast (yaml `global_header`). Why: decisions/2026/12/11/stale-tmux-server-pill.md.

2026-11-21 - Named saved views are presets atop the board view `Select` (bible §5.11, yaml `board_view_host`). Why: decisions/2026/11/21/named-saved-views-are-presets.md.

2026-11-09 — Completion asks: dialog by default, a bar in the agent's pane on request: bible §10 "merge/agent completion ask", yaml `task_info_panel.completion_strip`. Why: decisions/2026/11/09/completion-offer-style-setting.md.

2026-11-09 — The user's own Complete/Cancel confirms beside the clicked button: bible §10 "the user's own one-click Complete/Cancel", yaml `popover.own_click_confirm`. Why: decisions/2026/11/07/user-completion-confirm-anchored-not-modal.md.

2026-11-07 — Cards and sidebar rows show created + freshness-tinted last-activity stamps (yaml `task_card.age_stamps`). Why: decisions/2026/11/07/task-age-stamps-freshness.md.

## 2026-11-04 — A gone pre-strict agent path warns, not fails
- **Rule:** PATH fallback + toast with Reset path; record `grandfather-stale-custom-agent-paths`.

2026-11-01 — Board views: one board, many views: a view is never a destination, switched from the filter-row Select, `V 1–9`/`V V`, ⇧⌘P and View → Board View (bible §5.11, yaml `board-view-is-not-a-destination`). Why: decisions/2026/10/31/board-host-cordis-provision.md.

## 2026-10-27 — CPU and disk pills, earned by user-set levels
- **Rule:** yaml `global_header.ambient_resource_readout`.
- **Why:** user asked for pills; no OS verdict exists, so levels are a setting with defaults, and pills show only at warn/critical so a calm machine keeps a calm header.

2026-10-20 — Keep-alive (auto-revive) is a task property, not a column (bible §3/§10): a monitored task keeps its real status; surfaced by a passive card marker + an `is:keepalive` filter and toggled from the context menu / `dev3 keep-alive`, never a column or lane. Why: decisions/2026/10/20/keep-alive-is-a-task-property-not-a-column.md.

2026-10-16 — Account sign-in runs in a modal terminal, not a copied command (yaml `modal.observed`): Escape stays with the CLI, X hides, Cancel ends. Why: decisions/2026/10/16/embedded-account-login-terminal.md.

2026-10-14 — Agent toast bursts stack as a ≤2-layer deck with an exact `+N earlier` tab (bible §5.7, yaml `surfaces.toast`). Why: decisions/2026/10/14/agent-toast-burst-deck.md.

## 2026-10-08 — The navigation palette gains three modes (projects / tasks / combined)

Bible §4/§5 `command_palette`, yaml `command_palette`: one `GoToPalette` with Tab-switchable modes (⇧⌘K/J/L), tasks reusing the token-DSL matcher (not the funnel) ordered most-recently-viewed first; the tap-reachable mode strip keeps it touch-usable. Why: decisions/2026/10/08/go-to-palette-three-modes.md.

2026-10-08 — Agent toast card opens the sender; toasts ignore stray clicks. Bible §5.7. Record `agent-message-toast-card-opens-the-sender`.

2026-09-25 — Clips play inside the image viewer (yaml `task_image_viewer`). Why: decisions/2026/09/25/show-video-additive-shared-videos-field.md, decisions/2026/10/27/show-media-replaces-show-video.md.

2026-09-22 — One task context menu for card and sidebar row; yaml `context_menu.task_menu`. Why: decisions/2026/09/22/one-task-context-menu-for-card-and-sidebar-row.md.

## 2026-09-20 — Simplified Mode leads toward the Full interface

Bible §5.10 / yaml `simplify_mode`: fresh-only onboarding, calm persisted invitations, Appearance ownership and separate personal hiding. Repeated invitations encourage discovery without forced switching; merging preset and personal ids cannot preserve personal choices when leaving the preset. Supersedes the September 15 single-set rule; no new permanent chrome.

2026-09-15 — Per-control hiding replaces a hardcoded mode. Preset ownership superseded 2026-09-20; in-place Hide and per-container restore remain — bible §5.10.

## 2026-09-12 — Traffic terminal is an observation

Bible 5.9 + yaml; `decisions/2026/09/12/traffic-terminal-snapshot-is-text.md`.

2026-09-14 — Simplify mode subsumes Advanced Experience (single-boolean design). Superseded 2026-09-15 by the per-control preset rework — bible §5.10.

## 2026-09-12 — The traffic inspector may send one short message

Reverses "no composer" — bible §5.9, yaml `agent_traffic_screen`. Why: `decisions/2026/09/12/agent-traffic-inspector-sends-one-short-message.md`.

## 2026-09-12 — The selected task's conversation is a third inspector tab

Bounded reader beside Messages and Tasks, labelled `Live` or `Archived` — bible §5.9, yaml `agent_traffic_screen`. Why: `decisions/2026/09/12/task-conversation-in-the-traffic-inspector.md`.

2026-09-12 — Toast into traffic opens all projects. Why: `decisions/2026/09/12/notification-entry-to-traffic-opens-all-projects.md`.

## 2026-09-08 — Agent traffic becomes the ninth destination, not an overlay

Routed screen under the standard header with Back/Forward and a fixed anonymous screen path; entry autoplays the trailing hour once. Reverses the 2026-08-25 "still an overlay" ruling — bible §5.9, yaml `agent_traffic_screen`. Why: `decisions/2026/09/08/agent-traffic-becomes-a-destination.md`.

## 2026-09-07 — Agent traffic gets a second presentation, defaulting to it

Two gated presentations; Coordination v3 replay/follow/focus live on the traffic screen — bible §5.9, yaml `agent_traffic_screen`. Why: `decisions/2026/09/07/coordination-v3-replay-and-camera.md`.

## 2026-09-07 — The artifact panel is the default; the popup is one opt-in toggle

One App viewer docks by default or uses a lightbox via `openArtifactsInPopup` in Settings → Tasks & Board; leaving a task hides it, preserving drafts. No second viewer or three-way mode — bible §3/§5/§12.3, yaml `task_artifact_viewer`. Why: `decisions/2026/09/07/artifact-panel-default-popup-opt-in.md`, `decisions/2026/09/07/docked-artifact-waits-offscreen.md`.

2026-09-07 — `Task.hidden` hides a variant group from Active Tasks only; hibernated and agentless tasks sit behind the same eye. Why: `decisions/2026/09/07/hide-tasks-from-active-sidebar.md`, `decisions/2026/10/01/active-tasks-hide-hibernated.md`.

## 2026-09-05 — HTML artifacts open as a popup

Superseded 2026-09-07 by the entry above. `decisions/2026/09/05/artifact-popup-replaces-resizable-panel.md`.

## 2026-09-05 — Agent traffic becomes a live orbit

Superseded in part 2026-09-07 (the orbit is Experiment 1) — bible §5.9. Why: `decisions/2026/09/05/live-agent-traffic-orbit.md`.

## 2026-09-03 — Touch scrollback return is a floating button

One round floating button over the canvas, only while that pane is scrolled up, touch only; never a key-bar, composer or pane-bar slot — yaml `terminal_scrollback_return`. Why: `decisions/2026/09/03/touch-scroll-to-latest-button.md`.

## 2026-08-30 — Sidebar rows carry the task_card PR badge cluster

`surfaces.sidebar` may render `git_status_badge` — the shared `TaskPrBadges` component, leading the row's signals line, without the board's discovery poll. Why: `decisions/2026/08/30/sidebar-pr-badge-without-discovery-poll.md`.

## 2026-08-27 — Notification preferences have one Settings home

- **Rule:** Settings → Notifications owns focus, watch default, sound, browser alerts, and Web Push; anchors stay stable. **Why:** `decisions/2026/08/27/notification-preferences-settings-home.md`.

2026-08-26 — Header presence follows data, unread is only the badge (§5.9). Why: `decisions/2026/08/26/header-slot-presence-follows-data-not-unread.md`.

2026-08-25 — Traffic was an overlay (§5.9); presentation superseded 2026-09-05, overlay reversed 2026-09-08. Why: `decisions/2026/08/25/agent-traffic-readout-and-log.md`.

## 2026-08-25 — A self-previewing option list earns a disclosure, not a Settings category
- **Rule:** the terminal font picker stays in Settings → Terminal behind a collapsed "Compare all N" disclosure of preview rows; no category of its own. **Why:** `decisions/2026/08/25/terminal-font-width-is-clamped-to-the-reference.md`.

## 2026-08-23 — A guided tour points; it does not drive

- **Rule:** one tour mechanism (`mainview/tour.ts` + `TourOverlay`, `data-tour-anchor`, bible §5.4b): a step rings a real control, never performs it, and progress is read from the DOM.
- **Record:** `decisions/2026/08/23/a-guided-tour-points-it-does-not-drive.md`.
- **Status:** Observed.

## 2026-08-22 — The ordinary task terminal is owed help coverage
- **Rule:** the immersive-fullscreen exemption in the §5.4 coverage floor does not cover the task screen's terminal (`terminal.task`), and a twice-rendered surface needs its own guard because reachability cannot tell which branch mounted a zone. **Why:** `decisions/2026/08/22/help-mode-was-blind-on-the-task-screen.md`.

## 2026-08-22 — A first-run-only action lives in the first-run strip
- **Rule:** the sandbox button sits inside the dashboard's first-run strip, never beside `Add project` — bible §5.4a. **Why:** `decisions/2026/08/22/the-sandbox-is-a-real-repo-dev3-owns.md`.

## 2026-08-22 — Blast-radius copy is not an info icon; the nav budget is 8, spent
- **Rule:** a dialog acting on the user's own files or remotes states what dev3 writes, where, and what it pushes — bible §10, §4/§9. **Why:** `decisions/2026/08/22/blast-radius-copy-is-not-an-info-icon.md`.

2026-08-22 — First run advertises help mode: the header `?` stays highlighted until help mode is opened once; the first-run panel takes the stats card's slot. Bible §5.4a, §5.4, §10. `first-run-advertises-help-mode`.

2026-08-21 — Prompt presets share one picker under the description: preamble-injecting task types (Coordinator, PR review) live in one `Task type` radiogroup under the description, never as scattered toggles — `CreateTaskModal.tsx`. Why: decisions/2026/08/21/coordinator-task-type-preset.md.

2026-08-21 — The manifest owns placement; the `better-*` skills own craft: `ux-principal` is mandatory only for a change that adds a destination, surface or action (or pushes a budget); craft on an existing control goes to the owning `better-*` skill. §9a keeps only dev3's deltas — bible §1/§9a. Why: decisions/2026/08/21/split-ux-principal-from-the-better-skills.md.

## 2026-08-20 — The board card carries the dev server: one split control, open | stop

- **Rule:** `dev_server_action` gains one placement on `task_card.actions` — a single split control (open the lowest dev port | stop), conditional on active + worktree + resolved `devScript` + not hibernated; start/restart/logs stay in the inspector. The card's inline-action budget is reconciled 2 → 4 (shipped code already ran 3) and is now full. Bible §5, §9; yaml `dev-server-control-on-task-card`.
- **Why:** "Which task serves on which port" needed opening each task, and a forgotten dev server is a machine-wide cost; stop earns the card because reversal is one click, while start does not. Rejected: a read-only signals badge (cannot stop anything) and hiding the control when stopped (the row reflows exactly when a server dies).
- **Status:** Planned (task #1602). Evidence: `TaskCard.tsx`, `task-info-panel/TaskDevServer.tsx`, `types.ts (DevServerStatus)`.

## 2026-08-20 — A rendered document is commented by selecting its text, and must show what it collects

- **Rule:** In the diff viewer's markdown preview, a text selection raises a floating `Add comment` button that opens the shared composer and writes to the same per-file/per-side/per-line thread as a gutter comment (blocks carry `data-md-line-start/end` from mdast positions); the preview must also render that file's existing local threads.
- **Why:** A rendered document has no gutter, so the selection itself is the only trigger. Rejected: a toolbar "comment mode" toggle (a mode switch plus a toolbar slot for one action) and a per-block hover `+` (chrome on every paragraph). Rejected outright: creating comments without rendering them — the preview replaces the diff, so the click would look like a no-op.
- **Status:** Proposed. Evidence: `TaskDiffViewer.tsx`, `pr-review/markdown-diff.tsx`, bible §5.3.

## 2026-08-22 — A breadcrumb chevron switches that segment's own object

- **Rule:** The task `#seq-N` badge is a segmented control whose chevron opens the shared variant menu, mirroring the project segment; it appears only with ≥2 live variants. Bible §4 Breadcrumbs, yaml `breadcrumbs.rules`. Why: `decisions/2026/08/22/breadcrumb-variant-switcher.md`.

## 2026-08-19 — A data-bearing menu row opens on hover, its flyout beside the menu — rule now lives in bible §12.6.
## 2026-08-17 — A Space filters the dashboard; it never becomes a place
- **Rule:** a filtering rail over the overview — no space route, no colour, no stored `Home`; the merged-board half superseded 2026-08-28, bible §10 owns it. **Why:** `decisions/2026/08/17/spaces-dashboard-follows-the-proposal-mock.md`.

## 2026-08-21 — The dashboard's spaces surface is calm, container-gated, and stream-safe
- **Rule:** One `…` per space on both surfaces (rail row + group header) holding `Edit projects…` (two-way membership), move, rename, delete, hide-on-camera; no add-only `+` — bible §10.
- **Why:** `decisions/2026/08/21/one-menu-per-space-on-every-surface.md`, `decisions/2026/08/21/rail-gated-on-container-width.md`, `decisions/2026/08/21/space-filter-survives-the-rail.md`.

2026-08-17 — A stored secret is read-only until revealed — rule lives in yaml `stored-secret-revealed-before-edit`.


2026-08-14 — Agent toast: two-task line, own violet. Why: `decisions/2026/08/14/agent-message-toast-two-identities.md`.

2026-08-14 — Agent-written logs get a capped preview — rule lives in bible §5.8 + §10.


2026-08-10 — Settings → Agents is a preset library — rule lives in bible §8.


2026-08-10 — One dropdown (`Select.tsx`), optionally searchable/creatable — rule lives in bible §7.


## 2026-08-10 — Whose-code identity is accent on the board, warning only on the diff
- **Rule:** `Task.foreignCode` renders as an accent eye glyph (§5.6, second identity marker) on the card and inspector, while the `warning`-toned RUNS badge sits on changed executable-config files in the diff viewer.
- **Why:** `decisions/2026/08/10/trust-the-branch-not-the-project.md`.

## 2026-08-10 — A send marks the review, it never deletes it
- **Rule:** No send path (per-comment, composer `Send now`, or batch) may clear inline review comments; they are stamped `Sent`, and only the confirmed `Reset review` destroys anything.
- **Why:** `decisions/2026/08/10/never-destroy-a-review-on-send.md`.

## 2026-08-10 — Review export card is a title line; the composer owns the one-shot send

- **Rule:** The export cluster (count + Copy + Send + icon-only Reset) sits on the card's title line, renders nothing when the review is empty, and the count is plain text — never a bordered box; the composer gains `Send now`, which delivers one remark and drops it.
- **Why:** A reviewer's single remark cost three clicks (add → send → delete) and the card spent a third of the aside on two full-width rare-use buttons plus a boxed number that read as an input; keeping the full-width batch buttons was rejected as the complaint itself.
- **Status:** Implemented. Evidence: `TaskDiffViewer.tsx` (`addAndSendInlineComment`, `InlineCommentComposer`), bible §5.3.

## 2026-08-08 — The memory breakdown may kill leftover worktree processes, and nothing else
- **Rule:** one conditional section in the memory popover lists processes still holding task worktrees, with ghost-danger kill controls — bible §12.6, yaml `global_header.ambient_resource_readout.reclaim_action`. **Why:** `decisions/2026/08/08/reap-worktree-cwd-holders-on-teardown.md`.

## 2026-08-08 — An archived task reaches its images and artifacts as enumerated rows
- Rule lives in bible §3 and yaml `task_image_viewer.reached_from`; why in `decisions/2026/08/08/archived-task-shared-outputs.md` (its standalone-overlay half superseded 2026-09-05).

## 2026-08-08 — On a phone the memory readout folds into the kebab like everything else

- **Rule:** the global header's ambient resource readout (memory headroom) is a roomy-width slot only; on narrow it moves into the kebab bottom sheet next to `PreventSleepToggle` / `RateLimitIndicator`, keeps its ≥44px target there, and still opens its breakdown as a `BottomSheet`. Bible §12.6, yaml `surfaces.global_header.ambient_resource_readout.narrow`, `responsive.global_header`. Supersedes the narrow half of the 2026-07-30 entry below.
- **Why:** the 2026-07-30 rule argued the readout matters most where screen is scarce — in practice a phone header fits a breadcrumb and one kebab, and a number not acted on at a glance should give that room back. The desktop half of the rule is unchanged: capacity is still permanent chrome at roomy widths, still capped at one.
- **Status:** Implemented. Evidence: `GlobalHeader.tsx`, `MemoryHeadroomIndicator.tsx`, seq 1463.

## 2026-08-08 — A phone scales per screen: dense to work in, roomy to browse
- **Rule:** the phone's root font-size factor is chosen by route, not fixed.
- **Why:** `decisions/2026/08/08/phone-density-is-per-screen-not-global.md`.

2026-08-07 — A narrow control row sheds; it never stacks — rule lives in bible §12.6/§12.3. Why: `decisions/2026/08/07/narrow-control-row-sheds-never-stacks.md`.

## 2026-08-07 — The Active Tasks sidebar row carries the Kanban card's lifecycle rail
- **Rule:** the sidebar row mounts `TaskCardRail` with `autoLabel` — ring, bell and the glued ✓ → Completed always, and the upright status word only when the rail measures tall enough to hold it whole — then title → signals → a muted identity line; the agent config no longer opens the row — bible §5.
- **Why:** `decisions/2026/08/07/sidebar-rail-short-labels.md`.

## 2026-08-07 — Every toast has one anatomy, and its origin is resolved centrally

Folded: one toast anatomy, origin resolved once at emit by `ToastHost` — owned by `PRODUCT_UX_BIBLE.md` §5.7 and yaml `surfaces.toast`.

## 2026-08-06 — Opening a viewed artifact in the real browser is one icon next to download

- **Rule:** The artifact viewer header gets one neutral external-link icon beside download; desktop hands the stored HTML path to the OS browser via RPC, browser/remote opens a blob URL synchronously in the click (§10 hand-off row). The header is now full at six controls.
- **Why:** The real browser owns find, print, zoom, devtools and a window that outlives dev3 navigation, so the escape hatch belongs on the document; rejected: a context-menu-only entry (the viewer has none, and it is invisible on touch).
- **Status:** Implemented. Evidence: `TaskArtifactViewer.tsx`, `src/bun/rpc-handlers/app-handlers.ts`.

## 2026-08-05 — A sensitive project is masked, locked and silent — but only while streamer mode is on
- **Rule:** `Project.sensitive` (toggle in Project Settings → Board) is inert until `data-streamer="on"`; then the project name and its task text carry `streamer-private` everywhere outside the project, its dashboard row / picker option stays visible but `aria-disabled` with a lock glyph and an info toast on cl — bible §3 + §10 + yaml; yaml `sensitive-project-masked-locked-and-silent`.
- **Why:** `decisions/2026/07/23/streamer-mode-css-blur-masking.md`.

## 2026-08-05 — The dashboard task row carries exactly one object action: ✓ Complete

- **Rule:** each dashboard task row ends in one ✓ Complete (hover/focus-revealed on desktop, always visible ≥44×44 on narrow, always `alwaysConfirm`, hidden while hibernated) and never gains a second row action, kebab, or context menu. Bible §10 row `object_action — the one dashboard exception`, yaml `placement_rules.dashboard-task-row-single-complete`.
- **Why:** the dashboard is the attention triage list, so clearing a finished row is that screen's job, and the row is the task's own surface, not the app chrome `task-scoped-actions-in-inspector-or-menu` protects. Rejected: a per-row kebab (turns triage into a second board) and a narrow-only long-press (leaves the desktop pain in the issue unfixed).
- **Status:** Implemented. Evidence: `ActivityOverview.tsx`, `utils/moveTaskToStatus.ts (onFailure)`, issue #1252.

## 2026-08-05 — Hover raises emphasis; it never creates the control

- **Rule:** An action cluster may not be hidden behind `opacity-0` → `group-hover:opacity-100`. It rests at a visible tone (`text-fg-3`, the quietest step clearing 3:1 on the light theme's `surface-raised`) and hover only lifts it to `text-fg` + `bg-elevated` — destructive to `text-danger` + `bg-danger/10`.
- **Why:** The Dashboard project row hid settings / Finder / project-terminal / remove until hover: four undiscoverable actions beside the row's resting-visible drag + up/down reorder affordances. Rejected: keep hover-reveal and only raise its contrast — fixes legibility, not discoverability.
- **Status:** Implemented. Evidence: `ProjectActionButtons.tsx`, `ActivityOverview.tsx`.
- **Open tension:** the ✓ Complete action landed on the dashboard *task* row the same day is still hover-revealed on desktop. It is the one known exception to this rule and has not been reconciled yet.

## 2026-08-06 — Agent outputs ride the narrow summary bar, and are duplicated in the sheet

- **Rule:** On narrow, `Images` / `Artifacts` render as conditional 44px readouts on the inspector summary bar next to priority AND stay as rows in the actions sheet (`surfaces.task_inspector`, bible §12.6).
- **Why:** An unread output must be visible without opening a kebab — the same status-not-action logic as the ambient header readout; folding them (the shipped behaviour) hid a produced artifact behind two taps, and the sheet copy is kept because the sheet is the phone's complete action inventory.
- **Status:** Implemented. Evidence: `TaskHeader.tsx`, `task-info-panel/TaskSharedImages.tsx`.

## 2026-08-03 — Local review comments send one-by-one; the batch send covers only unsent ones

- **Rule:** Every local inline review comment carries its own `Send to agent` (role `secondary`, beside Edit/Delete, sending/sent states + toasts); a sent comment is marked `Sent` and leaves the Review export card's copy/batch-send payload, which is now scoped to unsent comments. Bible §5.3, yaml `surfaces.diff_review_viewer.inline_comment_actions`.
- **Why:** reviewers want a comment delivered as soon as it is written, and a batch that still carries already-sent comments makes the agent re-handle them. Rejected: keeping send batch-only (the reported pain) and hiding sent comments from the card (they must stay visible and re-readable).
- **Status:** Decided. Evidence: `TaskDiffViewer.tsx`, `pr-review/GithubThreadView.tsx`.

2026-08-03 - Every shortcut has a primary + an alias slot; no compatibility presets (bible §5.2). Why: decisions/2026/08/03/shortcut-slots-and-no-iterm2-preset.md.

2026-08-02 — `keymap.ts` dispatches (`matchesShortcut`); rebinding lives in Settings → Keyboard, the ⌘/ overlay stays read-only. Bible §5.2, yaml `surfaces.keyboard_shortcuts_editor`. Supersedes the dispatch half of 2026-06-19.

## 2026-08-01 — Split resize lives on the boundary, never in a toolbar

- **Rule:** Native terminal split boundaries carry a `role="separator"` grab strip (resting grip, ≥9px hit target, `col-resize`/`row-resize`, ghost line, commit on release, Arrow-key steps) and no control anywhere else; absent for a single pane, a zoomed pane, and the narrow carousel. Bible §10 row `layout boundary manipulation`, yaml `surfaces.native_terminal_panes`.
- **Why:** the boundary is a direct-manipulation object, so a "Resize panes" button would be chrome on the app's one chrome-free canvas, and without a resting grip the boundary is undiscoverable. Rejected: keyboard-only resize (it already existed and nobody found it) and per-pointermove commits (SIGWINCH storm repainting every TUI).
- **Status:** Implemented. Evidence: `NativePaneDividers.tsx`, `TaskTerminal.tsx`, `split-tree.ts (getSplitBoundaries)`, `rpc-handlers/task-panes.ts (setSplitRatio)`.

## 2026-07-31 — An agent request keeps one identity, but borrows its severity from the action

- **Rule:** Every agent-initiated request wears the same identity (accent border, AI-agent-request badge, autofocused decline) while the accepting button takes its role from what the action does — `destructive` for completion, `primary` for a launch; a request needing more than yes/no gets its own modal and `confirm()` stays boolean. Bible §6 row `agent_request`, yaml `surfaces.modal.agent_request`.
- **Why:** the 2026-06-10 completion rule bundled identity and severity, so a second instance (an agent asking to *start* a task, reversible and creating state) would have shipped a red button for a safe action, wasting the danger token. Rejected: extending `confirm()` to host the agent picker — a boolean service turned form host.
- **Status:** Implemented. Evidence: `AgentLaunchRequestModal.tsx`, `TaskDialogSubjectCard.tsx`, `confirm.tsx`, `agent-requests.ts`, `cli-socket/approvals.ts`. Extends the 2026-06-10 entry.

2026-07-30 — Capacity telemetry is permanent header chrome; faults are not (bible §5, §10 `ambient resource telemetry`, §12.6).

## 2026-07-30 — Hibernated is a card state, not a column or a card action
- **Why:** `decisions/2026/07/31/task-hibernation-property-not-runtime-phase.md`.

## 2026-07-30 — A global default's rare per-object override lives in that object's detail modal

- **Rule:** a durable machine-local preference lives in Global Settings (bible §10 `configuration`); its rare per-object exception lives in the object's **detail modal** as a low-emphasis segmented control — never on the board, a toolbar/header, the create modal, or live object chrome. An unavailable choice stays visible, `disabled`, with its reason in `--warning` text next to it. Evidence: `global-settings/TerminalBackendSetting.tsx`, `TaskTerminalBackendRow.tsx`.
- **Why:** the terminal-backend rollout needed both a fleet-wide default and a one-task escape hatch; the modal already allows `focused_config`, so the exception rides an existing surface, not new toolbar buttons (the project's top anti-pattern). Rejected: a board card affordance and a Create Task field — both advertise a rare expert switch on the happy path.

## 2026-07-30 — Find-in-content follows the content, not the viewer header

- **Rule:** `⌘F` over a viewer's rendered content puts the search UI in that surface's *content* toolbar where one exists (diff viewer §5.3), otherwise on a floating top-right bar over the content, focus-gated to that viewer; the header may carry **exactly one** magnifier icon that toggles that bar and nothing else. Bible §10 row `find in content`.
- **Why:** the two live precedents disagreed (diff viewer = toolbar toggle, terminal = floating keyboard-only bar), and the artifact header already has 8 slots — so the search *field* stays out while one icon is an accepted §11 exception (user-requested: a keyboard-only find is invisible to a pointer user). Rejected: a search input in the header, and multiple entry points per viewer.
- **Status:** Observed (artifact viewer). Evidence: `TaskArtifactViewer.tsx`, `ArtifactSearchBar.tsx`, `TerminalSearchBar.tsx`, `TaskDiffViewer.tsx`, `utils/artifactDocument.ts`, `keymap.ts`.

## 2026-07-29 — Artifact bundles separate authoring from the stable shell

- Rule lives in yaml `surfaces.task_artifact_viewer.security`; why in `decisions/2026/07/30/multifile-artifact-bundles.md`. Supersedes the 2026-07-09 entry's security/export details.

2026-07-28 — A lifecycle split-control counts as ONE task-card inline action (bible §9/§11).

## 2026-07-25 — Transport health is a docked pill + per-screen fetch states, not a banner

- **Rule:** While the remote transport is unhealthy, a conditional pill in the bottom-left `StatusDock` names the state and *is* the retry, then confirms recovery for ~2.5s; every transport-fed screen owes a delayed skeleton, a retry panel, and a self-heal refetch on reconnect (cached data always wins).
- **Why:** Post-boot the app read as frozen — `BootstrapScreen` only covers launch, so a dropped socket left a stale board and silently queued actions for the 120s RPC timeout. A header dot/banner was rejected (permanent chrome + layout shift on phones), a toast too (transient signal for a persisting condition). Bible §5.5 + §10.
- **Status:** Observed. Evidence: `StatusDock.tsx`, `ConnectionStatusPill.tsx`, `ProjectView.tsx`, `KanbanBoardSkeleton.tsx`, `BoardLoadFailed.tsx`.

## 2026-07-25 — A read-only terminal viewer says so, in an earned strip above the canvas
- **Rule:** A native task terminal shared by several viewers (desktop window + remote tabs) gives exactly one of them the write lease; an observer gets a slim NON-overlapping strip directly above the canvas naming the read-only state plus a `Take control` button (secondary, bordered), and that strip flashes `da — bible §5.
- **Why:** `decisions/2026/07/26/native-terminal-remote-viewer-bridge.md`.

## 2026-07-24 — Inspector bars adapt to the PANEL's width, not the viewport's
- **Rule:** A toolbar that shares the viewport with another surface gates its label/fold behaviour on its own container width (`useContainerWidth`, ResizeObserver), not on `useCompact`/`useNarrowViewport`; and every bar is boxed (`min-w-0 overflow-hidden`) so it can never paint over a neighbour or the pinned ch — bible §5.1/§12.1.
- **Why:** `decisions/2026/07/25/inspector-bars-adapt-to-panel-width.md`.

## 2026-07-23 — Streamer mode: privacy masking is a CSS class contract
- **Rule:** Identity-bearing display values (emails, account labels, orgs, home-dir paths, tunnel URLs, QR) must carry `streamer-private`/`streamer-private-media` — bible §10.
- **Why:** `decisions/2026/07/23/streamer-mode-css-blur-masking.md`.

2026-07-21 — Inline-help coverage floor is a positive manifest (`REQUIRED_HELP_SURFACES`); rule now lives in bible §5.4 (coverage floor) and yaml `surfaces.inline_help.doctrine.coverage_floor`.

## 2026-07-20 — Active-tasks split is gated by viewport width, not browser mode

- **Rule:** The task workspace shows the standard `SplitLayout` + `ActiveTasksSidebar` on wide viewports (≥768px) in **both** desktop and remote/browser mode; only narrow (<768px, mobile) viewports drop it for a full-width terminal.
- **Why:** The 2026-07-19 strip removal over-reached — folding all browser mode into the narrow branch also hid the sidebar on wide remote screens, where there is ample room for it (`SplitLayout` only breaks ~<600px). The persistent `ActiveTasksStrip` stays gone; this only restores the sidebar for wide browsers.
- **Status:** Implemented. Evidence: `ProjectView.tsx` (`isNarrow`-only gate), `useNarrowViewport.ts`.

## 2026-07-19 — Remove the persistent browser active-task strip

- **Rule:** Browser task workspaces keep the terminal full-width without a persistent `ActiveTasksStrip`; task switching uses the existing task-switcher overlay and breadcrumb → board navigation.
- **Why:** The strip consumed vertical space and exposed a distracting horizontal scrollbar without being the canonical task-switching surface. Rejected replacing it with another permanent row; existing task-switching surfaces already cover the workflow.
- **Status:** Implemented. Evidence: `ProjectView.tsx`, `TaskSwitcherOverlay.tsx`, `MobileBoardCarousel.tsx`.

## 2026-07-19 — GitHub PR review layer in the diff viewer is read-only

- **Rule:** The diff viewer renders the task PR's review threads + top-level conversation read-only (inline via the local-comment widget mechanism, branch mode only; one "Conversation (N)" control strip at the top of the stream); every item links out to GitHub; per-thread `Send to agent` / opt-in XML export with an origin marker. **No GitHub writes from this surface — no reply/resolve/authoring.**
- **Why:** Writing reviews from dev3 duplicates GitHub's own UI and adds auth/consistency risk for near-zero gain (grilling task 0fa9144c); the agent loop — not commenting — is the product's value. Rejected: reply/resolve buttons proxying `gh`.
- **Status:** Implemented. Evidence: `TaskDiffViewer.tsx`, `ux-architecture.yaml (github_review_layer)`.

## 2026-07-17 — Help coverage is owed; help mode is the master surface (correlation invariant)

- **Rule:** Every user-facing surface/section and every non-self-evident form field MUST have a `help.ts` topic reachable in help mode (`field.*` namespace), shipped in the same commit as the UI; every registry-backed `HelpSpot` auto-renders `data-help-id`, so inline help is always a subset of the (?) overlay; dangling ids and orphan topics are forbidden and `help.test.ts` guards both directions.
- **Why:** The product has no tutorials — the UI is the only channel to convey author intent, so coverage cannot be "earned" like tips; the HelpSpot/zone sets had already drifted silently (dangling `header.rateLimits` zone; the 2026-07-16 settings re-org killed help for three categories unnoticed). Rejected: a permanent (i) per form field (chrome creep — help mode lights registered fields instead, zero permanent chrome).
- **Status:** Implemented. Evidence: bible §5.4 (coverage law + correlation invariant), yaml `surfaces.inline_help.doctrine`, `HelpSpot.tsx`, `__tests__/help.test.ts`.

## 2026-07-16 — Global Settings category navigation and registry
- **Rule:** Global Settings uses seven left-nav **Settings categories** with one detail pane, localized title/description search, and a narrow list→detail drill-down with an in-app back affordance.
- **Why:** `decisions/2026/07/16/global-settings-registry.md`.

## 2026-07-15 — Mobile devices are portrait-only

- **Rule:** `useMobile()` devices attempt a portrait Screen Orientation lock; when the browser rejects it, `MobilePortraitGate` blocks the root shell in landscape with a localized rotate prompt and inert underlying content. Narrowed desktop windows stay unchanged.
- **Why:** The landscape desktop toolbar is not functional on phones, while the lock API is limited and commonly requires fullscreen. A blocking fallback preserves a usable portrait UI; a settings toggle or rotated desktop layout would add configuration and complexity.
- **Status:** Implemented. Evidence: `MobilePortraitGate.tsx`, `usePortraitOrientation.ts`, bible §12.1/§12.3.

## 2026-07-13 — Terminal immersive fullscreen is app-only and ephemeral

- **Rule:** The TaskInfoPanel fullscreen toggle plus F11 / Cmd/Ctrl+Shift+F enters a task-bound renderer view with only a thin `dev3` strip and a wide neutral Exit full screen button; agent-facing notifications and viewer events queue during immersive fullscreen or persistent Focus Mode and flush when the active mode ends, with in-app toast clicks exiting immersive fullscreen before normal task navigation (OS notification clicks never navigate).
- **Why:** Keeping the existing Route and tmux session preserves the user's exact layout and makes the feature identical in desktop and browser mode. Rejected native/browser fullscreen and tmux `resize-pane -Z` because they either diverge by transport or overwrite user-controlled pane state.
- **Status:** Implemented. Evidence: `App.tsx`, `TaskHeader.tsx`, `keymap.ts`, `webNotification.ts`.

## 2026-07-13 — "Recent commits" diff mode is a split-button, N not persisted
- **Rule:** A 4th diff mode `recent` joins the diff-viewer segmented control (peer to branch/uncommitted/unpushed): a split-button whose body activates `HEAD~N..HEAD` (committed-only, clamped to the branch's own commits via the local `origin/base` merge-base — no origin fetch) and whose `▾` caret opens a fixed — bible §5.3.
- **Why:** `decisions/2026/07/13/recent-commits-diff-mode.md`.

## 2026-07-12 — Variant switching: capped clickable dots, inspector switcher, ⇧⌘[/] cycle

- **Rule:** One sibling affordance on both card surfaces — max 3 clickable status dots (self ring-highlighted + lowest variantIndexes, NO `+N` counter) opening an upgraded `SiblingPopover` (current-variant marker + per-variant titles); the inspector Context bar leads with a conditional segmented variant switcher (alive variants only, one composite control); `⇧⌘[`/`⇧⌘]` cycles alive variants (`keymap.ts`).
- **Why:** Per-variant cards stay honest to sidebar readiness tiers and diverged titles; the grilling (task seq 1042) rejected collapsing a group into one card and epic-style click-to-filter chips — the proven kanban dots+popover mechanic gets unified across surfaces and bounded instead.
- **Status:** Agreed, implementation pending. Rules: bible §5.1 + surface table + glossary; yaml `variant-switching-affordances` + `surfaces.task_card.variant_dots`.

## 2026-07-12 — PR Review always belongs in NEEDS YOU
- **Rule:** Every `review-by-colleague` task stays in the sidebar's top NEEDS YOU tier and the `is:attention` filter, regardless of its live bell count.
- **Why:** `decisions/2026/07/12/pr-review-needs-you-tier.md`.

## 2026-07-11 — Scheduled agent message ("Send later")
- **Rule:** A one-shot text queued to a task's **live agent** (deliver at a wall-clock time / after a delay; type + Enter) is a **session action** — bible §5.1.
- **Why:** `decisions/2026/07/11/scheduled-agent-message.md`.

## 2026-11-11 — Task message draft lives inside Send later
- **Rule:** The per-task message draft is edited in the Send later dialog (autosave; Not now / Now / When agent stops / In / At) and shown in the existing deferred-timer chip; no new bar control or card badge.
- **Why:** session bar at its 4-control budget, one deferred-work slot per card. `decisions/2026/11/11/task-message-draft.md`.

## 2026-07-11 — Favorites: leading "Favorites" column on the launch picker (NOT a chip row / split)
- **Rule:** The Provider→Model→Mode picker (`AgentConfigPicker`) carries ONE compact favorites control as a **leading labeled column** (peer to Provider/Model/Mode) on the 3 **launch** surfaces (Launch/Retry, Spawn Agent, Bug Hunters) via `showFavorites`: a narrow fixed-width trigger with a Nerd Font **star tha — bible §10.
- **Why:** `decisions/2026/07/11/agent-favorites.md`.

## 2026-07-10 — Token-DSL task filters: search string is the single source of truth
- **Rule:** Structured filtering on the board and sidebar is a token DSL (`priority:` `label:` `agent:` `status:` `is:attention` `has:port`) living inside the *one* search string; a shared `FilterFunnel` dropdown (grouped PRIORITY/STATUS/LABELS/AGENTS/FLAGS, PRIORITY first, values-in-pool only, empty groups hid — bible §5.
- **Why:** `decisions/2026/07/10/token-dsl-task-filters.md`.

## 2026-07-10 — Diagnostics: in-UI crash/error surface for remote/mobile

- **Rule:** One framework-agnostic diagnostics store feeds three surfaces — a provider-wrapping `RootErrorBoundary` (self-contained English fallback), a phase+timeout `BootstrapScreen` (Retry/Reload replaces the bare spinner), and a `DiagnosticsPanel` opened from a floating pill that appears ONLY in remote mode when `errorCount > 0` (plus a pre-React loader in `index.html`).
- **Why:** Mobile/remote users have no devtools; crashes blanked the page and stuck loads spun silently. Rejected a permanent header/menu diagnostics button (button-creep, and dead on a crashed tree) and an external error reporter (doesn't let the user see/copy it on the phone). The pill is earned, not permanent.
- **Status:** Observed. Evidence: `diagnostics.ts`, `RootErrorBoundary.tsx`, `BootstrapScreen.tsx`, `DiagnosticsPanel.tsx`, `DiagnosticsIndicator.tsx`; bible §5.5.

## 2026-07-09 — HTML Artifacts: sandboxed task workspace + separate Runtime control

- Placement and Runtime-control rules remain in bible §5; the security/export contract is superseded by the 2026-07-29 artifact-bundle decision.

## 2026-07-06 — Feature-gated preset: shown-but-disabled + deep-link to enable
- **Rule:** a preset that depends on an off-by-default capability (e.g — bible §10.
- **Why:** `decisions/2026/07/06/pxpipe-cost-trick-preset.md`.

## 2026-07-05 — Automations: project-settings tab; runs are ordinary tasks

- **Rule:** The `Automation` object (RRULE+tz schedule + prompt + agent, per project) is durable configuration → CRUD lives in a 4th `ProjectSettings` tab (tabs 3→4, budget ≤6); each fire creates a **normal task** on the board (clock-glyph provenance on the card); run history + missed-run status render only inside the tab; failures/missed runs surface via toast + status, never silently.
- **Why:** configuration-in-settings rule + nav budget ≤7. Rejected: a top-level "Automations" destination (a single-feature screen violates the nav budget) and a board-level panel (durable config on an operational surface).
- **Status:** Observed. Evidence: bible §3 (Automation), yaml `objects.automation`, `ProjectSettings.tsx`, `automations-scheduler.ts`.

## 2026-07-05 — Agent rate-limit indicator is ambient header status, not a cockpit metric

- **Rule:** account-wide rate-limit usage renders as a passive icon+percent indicator in the global header (next to prevent-sleep); hidden until data exists, `warning` token ≥80%, `danger` ≥95%; its enable toggle lives in Global Settings → Agents (`rate-limit-tracking` entry, `settings-registry.ts`).
- **Why:** a "battery gauge" to see before hitting a limit, not a countable signal (cockpit rejected) and not task-scoped. Exception (2026-12-22): a dev3 Agent chat runs on its own account, so its usage meter shows that account's limits.
- **Status:** Implemented. Evidence: `GlobalHeader.tsx`, `ux-architecture.yaml` global_header.allowed.
## 2026-07-03 — Inline help: one registry, three layers (Tooltip / HelpSpot / help mode)

Folded: one `help.ts` registry, Tooltip, header-only HelpSpot, help-mode overlay for headerless zones - owned by `PRODUCT_UX_BIBLE.md` §5.4 and yaml `surfaces.inline_help`.

## 2026-07-03 — Close Pane: two-step visual pane picker (no new button; destructive gets spatial friction)

Folded: rule and reasoning in `decisions/2026/07/03/close-pane-visual-picker.md`; yaml `close_pane_picker`.

## 2026-07-03 — Agent picker: Provider → Model → Mode cascade (UI-only grouping, flat `configId` stays the key)

- **Rule:** The launch picker's 3-field cascade is a presentation grouping over the existing flat preset list — the selected leaf resolves to a single `configId`, which stays the durable storage key and command-resolution unit; no data-model decomposition, no migration. Optional `groupLabel?`/`modeLabel?` on `AgentConfiguration` override derivation only when curation beats it. Changing Model preserves the current Mode kind when it exists in the new group (bible §1.0).
- **Why:** Provider matrices are irregular and curated (Codex encodes effort×sandbox in `additionalArgs`, OpenCode's 2nd axis is a persona) — a decomposed `model × mode` cross-product would generate invalid combos, lose per-preset curation, and force a `configId` migration across app versions sharing `~/.dev3.0/` (frozen-layout risk). Rejected: data-model decomposition; optgroup subheaders in one long dropdown (doesn't reduce choice per step).
- **Status:** Observed. Evidence: `LaunchVariantsModal.tsx`, `utils/agentPicker.ts`, `shared/types.ts`.

## 2026-07-02 — Mobile terminal input: docked composer default + sticky raw-mode toggle

- **Rule:** On touch in browser mode (gate = `!isElectrobun && isTouchDevice`, NOT width) the terminal never summons the OSK; a docked chat-style composer owns text entry (Send = mode-2004-aware paste + Enter), with a sticky `⌨` raw toggle on `ExtraKeyBar` restoring direct typing. Bible §12.
- **Why:** OSK leaves ~4 terminal rows — compose-then-paste with the tail visible is the converged industry pattern (Termius/Blink/Happy); rejected fullscreen-compose-default (hides the agent's question) and raw-only chrome collapse (typing stays miserable).
- **Status:** Observed (shipped 2026-07-03). Evidence: `TerminalComposer.tsx`, `TerminalView.tsx`, `ExtraKeyBar.tsx`.

## 2026-07-02 — Shared-images re-open control: a Runtime-bar button, not an inspector chip

- **Rule:** Access-to-produced-output controls belong in the inspector's Runtime & access bar (row 2 right); the images button renders only when count > 0 and is a relocation, not an addition. Bible §5.1.
- **Why:** The Context-bar chip read as passive metadata and was undiscoverable; row 2 is the "Outputs" domain (open-in, dev-server) so produced screenshots belong there; rejected duplicating the control (bar creep) and an always-visible disabled button at zero.
- **Status:** Observed (2026-07-02). Evidence: `task-info-panel/TaskSharedImages.tsx`, `TaskHeader.tsx`.

## 2026-07-02 — Task image viewer v2: windowed card, fill-to-frame, per-image captions

- **Rule:** The image viewer is a centred windowed modal card (~85vw, fullscreen one keypress away), images fill the frame, tall captures auto-switch to fill-width + vertical scroll, and each `--caption` annotates the image it follows.
- **Why:** A full-bleed takeover didn't read as task-bound and never upscaled small captures; ghostty's WebGL canvas paints above DOM scrims in the desktop shell, so the viewer hides `[data-terminal]` via `visibility:hidden` while open. Decision 097 (addendum).
- **Status:** Observed (2026-07-02, verified in-browser). Evidence: `TaskImageViewer.tsx`, `src/cli/commands/show-image.ts`.

## 2026-07-02 — `dev3 show-image` + a task-bound image viewer (new lightbox overlay surface)

- **Rule:** Agent-surfaced images open in a global lightbox overlay (Modal family, not a destination, not the inspector); arrival raises the attention badge + toast, auto-opens only when the user is already focused on that task; a conditional count badge appears next to the diff badge. Bible §5, §12.3.
- **Why:** The missing "agent shows the human a picture" channel; mirrors the diff viewer (task-scoped full surface kept out of nav to protect the ≤7 nav budget and inspector density); files stored in the task worktree (`shared-images/`, additive to the frozen `~/.dev3.0/` layout). Rejected: new destination, inspector tab, toast-only (no history). Decision 097.
- **Status:** Observed (2026-07-02). Evidence: `src/bun/shared-images.ts`, `TaskImageViewer.tsx`, `cli-socket/ui-commands.ts`.

## 2026-07-02 — Period navigation on the Velocity Cockpit (temporal nav ≠ a forbidden control)

- **Rule:** The read-only stats cockpit may gain navigation along the time axis (prev/next period stepper; offset ephemeral, lifetime views stay anchored to now) — but never data filters on new dimensions, mutations, or durable config. Bible §1.1, `stats_dashboard.allowed/forbidden`.
- **Why:** Temporal nav extends the existing time-range switch on the same axis (no new control class); rejected a date picker (turns the celebration surface into an operator console).
- **Status:** Observed. Evidence: `stats/PeriodStepper.tsx`, `utils/productivityStats.ts` (`offset`).

## 2026-06-29 — Dashboard Activity: narrow-viewport action sheet (corrects the "OK" verdict)

- **Rule:** On narrow viewports the dashboard project-row action cluster + reorder collapse into a kebab → `BottomSheet`; touch targets ≥44px; no feature may be touch-unreachable. Bible §12.3/§12.6.

## 2026-06-29 — Narrow-viewport tmux windows switcher

Folded into bible §12 (terminal windows row).

## 2026-06-29 — Dev-server button states: green = running only, spinner = transient only

- **Rule:** The `success` green token means a *running* dev server only (configured-but-stopped = neutral); spinners are reserved for transient start/restart; a healthy long-running process shows a calm pulsing dot. Bible §7, §5.1.

## 2026-06-29 — Alt/Option-click moves the shell cursor (terminal expert gesture, no chrome)

- **Rule:** Expert pointer gestures layered on the terminal surface add zero chrome (no keymap entry, no menu/setting — a tip is the only discoverability); the shell-vs-TUI decision must live on the backend (tmux `pane_current_command`), never on renderer mouse-tracking state.

## 2026-06-29 — Instrument & celebrate: countable progress feeds the Velocity Cockpit (standing rule)

- **Rule:** New features producing countable, repeatable signals should emit them into the stats pipeline at build time and surface a cockpit visualization when motivational; the cockpit stays read-only, honest (no backfill, no inflation), and diagnostic metrics stay off it. Bible §1.1, `placement_rules.instrument-and-surface-countable-metrics`.

## 2026-06-28 — Productivity Stats "flair" pass: animations, heatmap, milestones, momentum headline

- **Rule:** The stats showcase may gain motivational polish (boot animations gated by `useReducedMotion`, a range-independent 12-month heatmap, lifetime milestone medals, a momentum headline) but zero new controls; achievement semantics get their own tokens (`--stat-gold`, `--stat-fire`) rather than overloading accent/danger.

## 2026-06-28 — Productivity Stats is a new top-level destination, entered from the Dashboard

- **Rule:** A read-only stats screen is a genuine durable place → earns a top-level destination (nav budget stays ≤7); entry via Dashboard card + View menu + ⇧⌘P — explicitly NO GlobalHeader button. Rejected: a panel in the Dashboard list, a Settings home.

## 2026-06-28 — `dev3 remote` backgrounds by default (user-first CLI default)

- **Rule:** Hand-typed CLI commands default to what a lazy human wants (detach + print link + return the shell); machine/supervised callers (systemd, Docker, skills) pay the explicit `--no-detach`. Bible §1.0.

## 2026-06-28 — Browser-mode application menu bar (the native menu's stand-in in Remote Access)

- **Rule:** Browser mode renders its own `AppMenuBar` above `GlobalHeader`, built from the SAME `buildApplicationMenu` source as the native menu (relocated to `src/shared/`) — one definition, no RPC, no drift; items not covered by `menuRouter` browser handlers are dropped; labels stay English (documented exception). Never mounted in Electrobun. Rejected: merging it into `GlobalHeader`.

## 2026-06-28 — Narrow-viewport (mobile) doctrine: carousel/one-at-a-time everywhere

- **Rule:** On sub-768px show exactly one sibling at a time with swipe + visible pager; gate layout on reactive `useNarrowViewport(768)` (never `isElectrobun`, never mount-once `useMobile`); full-surface swipe only on scroll-body surfaces (never live-content like terminals/diffs); every swipe has button+keyboard equivalents; `BottomSheet` is the mandated mobile action surface; no feature may be touch-unreachable. Bible §12 + yaml `responsive`. Rejected: a separate mobile app.

## 2026-06-28 — Remote Access modal: network-interface (IP) selector, tunnel-off only

- **Rule:** When the tunnel is off, a styled native `<select>` above the URL block lists candidate IPv4s (+ loopback) and rebuilds URL/QR; hidden when the tunnel is on; requested host validated against the enumerated allow-list; session-local. Rejected: auto-picking with no way to change it.

## 2026-06-27 — Global keyboard focus ring (`:focus-visible`) as the single focus affordance

- **Rule:** One global `:focus-visible` accent outline in `index.css` (keyboard/AT only, never mouse), authored after `@tailwind utilities`; modal shells (`[tabindex="-1"]`) exempted. **Specificity trap: `focus:outline-none` is banned.** Tailwind compiles it to `.focus\:outline-none:focus` at specificity (0,2,0), which beats the global `:focus-visible` rule at (0,1,0) regardless of source order and silently kills the keyboard ring. Bare `outline-none` (0,1,0) is fine — it loses on source order. Rejected: per-component ring classes, a new focus token.

## 2026-06-24 — Built-in Operations board: pinned-first, ⌘0, and a "system object" identity

- **Rule:** The built-in Operations board (`kind: "virtual"` + `builtin: true`) is pinned first everywhere (`orderProjectsForDisplay`), owns `⌘0` (excluded from ⌘1-9; zoom-reset moved to ⇧⌘0), and reads as a system object (bracketed localized name + ⚡ + SYSTEM badge) — no new object, destination, or color token. It cannot be removed. Virtual tasks drop the Dev-Server/Scripts inspector controls; their Git bar only attaches a repo (bible §3).

## 2026-06-23 — Virtual "Operations" board: repo-less ad-hoc work as `Project.kind: "virtual"`

- **Rule:** Repo-less work is a new *kind* of the existing Project object — same dashboard/board/cards/labels stack, git domain hidden entirely, simplified columns; virtual projects live in a separate `~/.dev3.0/virtual-projects.json` (parallel-path rule 5) with synthetic never-reused `~/.dev3.0/ops/<slug>` paths so `projectSlug()`/CLI context stay untouched; working dir is a managed temp folder by default. Directory hidden by default. Rejected: a nav entry, a parallel Workspace object, a no-worktree flag inside git projects.

## 2026-06-22 — Feature-discovery tips are surface-aware and distributed beyond the board

- **Rule:** Tips carry a required `contexts` field used as a sort *boost, never a filter* (matching tips lead, then the full catalogue cycles); the `ActiveTasksSidebar` is the tip carrier for the task/terminal view via the shared `useTipRotation` hook. Rejected: a ticker, a permanent terminal footer, an exclusive-context flag.

## 2026-07-11 — Active Tasks sidebar: readiness tiers + visible priority (supersedes 2026-06-22)
- **Rule:** The sidebar groups by **readiness tier** — `NEEDS YOU` (review-by-user ∪ user-questions ∪ *signalled* review-by-colleague) → custom columns (project order) → `WAITING` (in-progress ∪ review-by-ai ∪ unsignalled review-by-colleague) — not by status; tiers sort by priority; NEEDS YOU: questions first. Non-hibernated coordinators form a headerless tier above all of them.
- **Why:** `decisions/2026/07/11/sidebar-readiness-tiers.md`.

## 2026-06-21 — Hint navigation is a cross-surface primitive; keyboard-first expert layer

- **Rule:** The Vimium-style `HintOverlay` is surface-agnostic (scans `[data-hint-id]` on the innermost clickable element); hints map to navigation/open destinations only — never mutations or destructive actions; bare/sequence keys match on `e.code` (layout-independent).

## 2026-06-19 — Diff review is a 3-day persisted safety net + explicit "Reset review"

- **Rule:** Inline diff reviews persist in `localStorage` with a 3-day TTL (safety net, not a store); clipboard is transport only; `Reset review` is destructive-styled, confirm-gated, visible only with ≥1 comment; the whole review lifecycle stays inside the diff viewer surface (documented as bible §5.2). Rejected: permanent storage, a backend file store.

## 2026-06-19 — Keyboard-shortcut registry as single source of truth + two-tab reference overlay

- **Rule:** `src/mainview/keymap.ts` is the single source of truth for app-level shortcuts (drives the two-tab App|Terminal `KeyboardShortcutsModal`, README, website); the registry documents — the `App.tsx` handler chain stays the dispatcher; entry via Help menu + ⌘/ + palette, never a toolbar button or nav destination. Rejected: registry-driven dispatch, a bare `?` key (the live terminal must receive it).

## 2026-06-19 — Both palettes surfaced in the native View menu (discoverability)

- **Rule:** Keyboard-only surfaces still get native-menu entries (the menu is the canonical action surface); chord accelerators can't be bound in Electrobun (single-char only, decision 044) so the chord is shown in the label text and the keydown handlers stay the sole shortcut owners. No native accelerator: it would double-fire.

## 2026-06-18 — Action palette (⇧⌘P): two-surfaces-one-shell; DOM mirror of the native menu

- **Rule:** Navigation (⇧⌘K) and actions (⇧⌘P) are two surfaces on one extracted `PaletteShell`; the action palette runs commands from the internal `commands` slot (each runs itself); destructive lifecycle + modal flows are excluded by policy (destructive needs friction, not fuzzy-Enter); language-switch labels stay identical across locales so English is always findable.

## 2026-06-18 — Navigation palette introduced (key moved to ⇧⌘K on 2026-10-01)

- **Rule:** type-to-find navigation surface, keyboard-only, zero chrome; short UI entities reuse `utils/fuzzyMatch.ts`. Distinct from the Option+Tab switcher. Now owned by bible §Command palette.

## 2026-06-15 — Option+Tab task switcher is a transient HUD overlay, NOT a command palette

- **Rule:** The task switcher is an `expert_shortcut` rendering the existing `task_jump` action class as a hold-cycle HUD (Option+Tab project / Option+Shift+Tab global; Ctrl+Tab on Linux); MRU in-memory order; live Shift scope toggle; commit respects `dev3-task-open-mode`.

## 2026-06-16 — Browser-style back/forward navigation in the global header

- **Rule:** History arrows live at the far LEFT of the header breadcrumb row (navigation belongs with the "address bar", not the action cluster), as a segmented pill of two icon-only chevrons; ⌘[/⌘] + mouse side buttons drive the existing `state.ts` route-history stack. Rejected: bare chevrons, a history dropdown.

## 2026-06-15 — Compact status-age badge on Active Tasks sidebar cards

- **Rule:** Status-age is a read-only `status` indicator (consumes no action budget): clock glyph + single most-significant unit (`5m`/`7h`/`13d`), live 1s re-render, verbose form in the tooltip only.

## 2026-06-15 — Cmd+Shift+1..9 switches project to the OPPOSITE view

- **Rule:** Shift = inverse of the unshifted chord: ⌘1-9 preserves view mode, ⇧⌘1-9 flips it (and deliberately ignores `dev3-task-open-mode` — explicit Shift means "the other view"). Not in the app menu (chord accelerators impossible, decision 044). macOS takes ⇧⌘3/4/5 for screenshots: documented, not worked around.

## 2026-06-12 — Quiet "behind origin" indicator on the header Git Pull button

- **Rule:** Header convention: *quiet* accent (icon tint + 6px dot) for ambient "something is available"; *loud* accent (filled pill + pulse) reserved for app-update prompts. Status indicators don't consume the header action budget. The 15s poll stays network-free (`fetchOrigin` throttled to 3 min).

## 2026-06-11 — Slash skill autocomplete in the new-task description

- **Rule:** Input assists (inline autocomplete anchored to the field) are zero-chrome and consume no surface budget; a dedicated "insert X" button would be toolbar creep. Rejected: caret-anchored positioning.

## 2026-06-10 — AI-initiated task completion uses a blocking, visually distinct confirm dialog

- **Rule:** Agent-requested completion opens the imperative `confirm()` modal with an `agentInitiated` treatment (accent border + "AI agent request" badge, danger-role confirm, autofocused cancel); the CLI blocks ≤10 min; decline = exit code 6; `cancelled` stays CLI-forbidden.

## 2026-06-03 — Narrow-viewport carousel navigation (mobile / remote)

- **Rule:** Narrow viewports get a responsive *view-mode* of existing screens, never a new destination: board = 2D scroll-snap carousel (full-surface swipe OK — column bodies scroll only vertically); terminal = pane carousel with an explicit pager (NO full-pane swipe — TUIs consume touch); gate on width, not `isElectrobun`. On tmux each step must `select-pane`, then re-zoom.

## 2026-06-03 — Cmd+1..9 preserves the current view mode (task-view vs board)

- **Rule:** Project switching preserves the user's view mode (task view → task view with an explicit "select a task" empty state; board → board); the empty state is a status surface (centered muted text, no button, no auto-selected task).

## 2026-06-03 — Prevent-sleep surfaced as a header toggle with a new `--awake` token

- **Rule:** Prevent-sleep is an always-visible header toggle (coffee glyph, semantic `--awake` amber token in both themes), forced on + locked while remote access is active; enabled = sleep inhibited whole-app-lifetime, not just while agents run.

## 2026-06-03 — TaskInfoPanel governed by a 4-bar 2×2 domain model

- **Rule:** The inspector header is a 2×2 grid of quickbars, one per domain — Context / Session-Agent (row 1 = "Drive"), Git / Runtime (row 2 = "Outputs"); panel chrome pinned far-right of row 1 is not a bar; labels truncate to 4 chips + `+k`. Bible §5.1. Domains separate horizontally, never by adding rows (`MAX_RATIO=0.33` height budget).

## 2026-06-03 — macOS dock-persistence + React quit-confirmation modal

- **Rule:** Standard macOS lifecycle (`exitOnLastWindowClosed: false`; closing windows ≠ quitting); one React quit dialog, only while agents work (`quit-asks-while-agents-work`), driven by a single `before-quit` gate on every deliberate quit; a window-less quit reopens a window that pulls the pending dialog on mount. The dialog must work identically in the remote client.

## 2026-06-03 — Hide-sidebar affordance inside the Active Tasks sidebar header

- **Rule:** Controls that govern a panel (chrome) sit at the panel-chrome convention's far-right edge; the sidebar header follows the toolbar budget (≤4 visible), not the §5.1 bar model.

## 2026-06-03 — Compact (≤1600px) layout for header + task toolbar

- **Rule:** Below 1600px (`useCompact()`), header/toolbar labels collapse to icon-only (tooltips kept) and the rare external links fold into a single `⋯` overflow; no flex-wrap (vertical space is scarce in a terminal-centric app).

## 2026-05-29 — Toolbar button creep flagged as the primary anti-pattern

- **Rule:** Explicit complexity budgets; adding a visible button to `TaskInfoPanel`, `TaskCard`, or board toolbars requires an overflow/group decision first.

## 2026-05-29 — Native application menu is the canonical action surface

- **Rule:** The Electrobun application menu is the authoritative, complete action taxonomy; DOM toolbars mirror only the frequent subset.

## 2026-08-03 — Task card is governed by five zones, and the left rail owns lifecycle

- **Rule:** The board card is a 3px status strip + a full-width identity header + a 20px vertical lifecycle rail (44px on touch) (status control) + a body whose segmented bottom bar carries grouped signals above a reserved action strip; each zone has one admission rule (`surfaces.task_card.zone_model`).
- **Why:** Nothing was zoned, so every feature added a badge row and the status control — the most important button on the card — read as a text label; the rejected alternative was a right-hand indicator rail (constant height, but a bare counter hides severity).
- **Status:** Implemented. Evidence: `TaskCard.tsx`, `TaskCardRail.tsx`.

## 2026-05-29 — Button variants documented as role → token, not as a prop

Folded: role → Tailwind token, no `<Button variant>` API — owned by `PRODUCT_UX_BIBLE.md` §9a and AGENTS.md's semantic-token rule.

## 2026-05-29 — Initial manifest derived from repository

Folded: screens, not URL routes (the `Route` union in `state.ts`) — owned by `ux-architecture.yaml` `routes`.

## 2026-09-01 — The space is a level of the trail, not a remembered mode
- **Rule:** A space on the route renders as a plain-link crumb between home and the chip (`dev-3.0 / AI / Nanochat`), icon-only below `md`; the tail always carries the switcher — bible §Breadcrumbs.
- **Why:** `decisions/2026/09/01/space-rides-into-a-task-by-reducer-inheritance.md`. Status: observed, `GlobalHeader.tsx`.

2026-10-01 — Go to Project moves to ⇧⌘K; Find coordinator joins ⇧⌘P. Why: `decisions/2026/10/01/go-to-project-moves-to-shift-cmd-k.md`.

## 2026-10-03 — The dashboard pins every coordinator above the attention rows
- **Rule:** each active coordinator gets its own navigation-only row in its project's dashboard card, whatever its status — yaml `dashboard-coordinator-rows`.
- **Why:** a working coordinator vanished into the footer count, yet it is what the user opens to talk to a project. Rejected a global coordinators panel (new chrome; ⇧⌘P `Find coordinator…` already exists). Evidence: `DashboardCoordinatorRows.tsx`.

2026-10-04 - Add Project auto-configure is an opt-in switch. Why: `decisions/2026/10/04/opt-in-project-auto-configure.md`.

2026-10-12 — File explorer only beside a terminal, never on the board: yaml `file_explorer`. Why: `decisions/2026/10/02/file-explorer-panel.md`.

## 2026-10-02 — Desktop tmux windows get an in-app navigator: a tab row on top
- **Rule:** a task terminal always shows a tab row on top instead of the tmux bar; agent ✦ first; new windows open in the background unless the user asked. Bible §12.
- **Why:** a new window hid the agent, read as "my task vanished". Rejected breadcrumb, overview-only, and a vertical rail + style setting (tried, dropped 2026-10-14 to keep one layout). User-selected. Evidence: `decisions/2026/10/02/tmux-window-navigator.md`.

## 2026-10-16 — A hibernated rail trades ✓ for ✕ Cancel
- **Rule/why:** a parked task is one the user walked away from; complete stays in Move to. Rejected ✓+✕ (weak) and the hover-only header ✕. yaml `lifecycle`.

## 2026-10-02 - Git workflow is a project property, switched on the Board tab
- **Rule:** `Project.gitWorkflow=false` hides the git domain but keeps the real folder and config. Board-tab ToggleSwitch beside Privacy, refused while a task is live; AddProject's folder pane has the same switch (a non-git folder with it on: `plain-folder-works-directly-first`); no dashboard badge. 2026-10-22: CreateTask's Working folder radiogroup (Project folder / Own worktree, To Do only) gives one task `ownWorktree`: its own Git bar, no local merge, columns unchanged.
- **Why:** project-record state like `sensitive`. Rejected: a per-task coding toggle (columns are board-level), an inspector worktree toggle, a third AddProject kind, a "No git" badge. Records: `per-project-git-workflow-switch`, `own-worktree-in-a-gitless-project`.

## 2026-10-31 — Epics: a global object with no destination of its own
- **Rule:** chip above the card title (click filters `epic:`), an Epic row in the detail metadata grid, optional New Task field, management in Settings → Tasks & Board → Epics; a cross-board footnote reuses the lineage notice. Bible §3.
- **Why:** a nav item or board header button would spend a budget for an occasional job. `decisions/2026/10/31/global-epics.md`.

## 2026-11-05 — Task/PR references render inline where agent text appears
- **Rule:** `<seq:N>` / `<pr:N>` become inline links in description, notes, overview, traffic detail, transcripts and the terminal; toasts and clickable list rows stay plain. Bible §10.
- **Why:** one token beats four prose forms and `#N` collides with GitHub. Rejected chips under the text (loses the sentence). `decisions/2026/11/05/canonical-task-pr-reference-tokens.md`.

2026-11-07 - Start after is a Launch later mode, shown in the deferred-timer slot (yaml `deferred_timer_chip`). Why: decisions/2026/11/05/start-after-conditional-launch.md.

2026-11-09 — Number keys can follow spaces (opt-in): now bible §10 space order. Why: digits by project skipped grouped work. Rejected per-key pinning and slot-of-first-member.

## 2026-11-16 — The phone actions sheet is the complete inventory
- **Rule:** Full screen (first) and Hibernate (last) are narrow sheet rows; narrow offers no hiding and ignores personal hiding (Simplified Mode still trims). Card long-press stays the drag; move = status-rail tap. Bible §12.3, §5.10.
- **Why:** no touch path existed and hidden rows had no restore on a phone. Rejected a restore row and a per-user mobile button setting. `decisions/2026/11/16/phone-task-actions-sheet-is-the-complete-inventory.md`.

2026-11-21 — Surfaces become plugin slots, internal first: now bible §5.12, yaml `plugin_slots`. Why: `decisions/2026/11/21/gui-plugin-slots-and-api-versioning.md`.

## 2026-11-22 — Finished-task detail is a contribution slot; the draft editor is not
- **Rule:** `taskDetailSections` covers the archived view's body (`main`, `meta`), built-ins first; extensions read-only, 2 sections then `More from extensions (N)`, 3 meta rows. Bible §5.12, §9.
- **Why:** sections inside an edit form break focus, dirty state and the one-primary rule. `decisions/2026/11/22/task-detail-sections-slot.md`.

2026-11-22 — ⌘1–9 keys are pinned from the row's own ⌘N chip (bible §10 slot pins). Why: decisions/2026/11/22/digit-slot-pins-over-default-order.md.

2026-11-24 — Video in the image viewer gets its own transport (frame step, speed, marker scrubber); timeline comments are `video-time` review anchors. Why: native scrubbers cannot carry markers. Dropped on purpose: volume level (mute only), PiP, OS fullscreen (viewer `f` covers it). Yaml `task_image_viewer`.

2026-11-24 — Library: one menu-only route for every artifact and shown media, a projection of task records (no index file) — bible §4/§5. Why: `decisions/2026/11/24/library-is-a-projection-not-an-index.md`.

2026-11-24 - A file path in task text, or a `path:<proj>/<path>` token, is a chip only if the file exists; click opens the preview at its line; list rows stay plain (bible §10). `file-path-links-in-task-text`.

2026-12-02 - `owner/repo#N` in task text is the same chip, opening on GitHub; hover reads it through gh as the board's account. Bare `#N` stays text (bible §10). `github-issue-refs-in-task-text`.

2026-12-07 - Repo End session, busy dot. `repo-end`.
2026-12-12 — Harness conversation replaces the terminal slot; one docked composer (bible §5).
2026-12-12 — dev3 harness: Accounts block + HarnessSignInModal (Own harness on); `dev3-harness-account-kind`.
2026-12-12 — dev3 is one Harness entry in the Launch dialog, second in the list, hidden (not disabled) while Own harness is off; Mode = approval policy, no "Runs in" on New Task. `dev3-harness-is-a-launch-variant`.
2026-12-18 - dev3 composer: one settings chip; popover = account, its models, effort slider, Context limits row, text size. Rejected: four limit rows. `harness-composer-settings-chip`, `context-limits-in-tokens-for-every-chat`.
2026-12-26 - One Bedrock account: an Accounts block below the logins, offered in every Bedrock agent and dev3 Agent; a refusal card offers at most two other regions and never moves by itself. `one-bedrock-account`.
2026-12-21 — dev3 chat text size: A−/100%/A+ in the settings chip + ⇧⌘P; 15px prose, 13px tools. Rejected: toolbar, Settings.
2026-12-12 — Harness UI slots: extension panels = ⇧⌘P-only dock tabs. Rejected: a strip by the composer. `harness-ui-plugin-slots`.
2026-12-16 — Requests bundled in one CLI call (`--task a,b,c`) share one checklist modal, per-row exclude; unbundled keep the pager. `batch-agent-approvals`.
2026-12-16 — Agent confirms waiting together share one dialog: pager `N of M`, ‹ › and ←/→, answering shows the next in place. Rejected: a list, a bulk accept. `stack-agent-requests-in-one-dialog`.
2026-12-16 — A `#N` naming another task in app copy is a link; following it never answers an agent ask (bible §10). Why: `task-numbers-in-app-copy-are-links`.
2026-12-17 — Media viewer annotating is on by default, its tools in a strip above the stage, never over the picture. Record `media-annotate-on-by-default`.
2026-12-18 — A dev3 conversation's side panels are the task dock: Session tab first and unclosable, `+` lists built-ins, Hide/⌘\ with a Show pill. Rejected: a new inspector column. `harness-side-panels-are-the-task-dock`.
2026-12-18 — A dev3 conversation's waiting decisions (ask_user, parked calls) dock above the composer, tabbed; the stream keeps a marker, then a record. Rejected: inline cards that scroll away. `harness-side-panels-are-the-task-dock`.
2026-12-19 — Two or more merged-branch asks share one checklist grouped by project; a lone ask keeps its dialog. Why and defaults: `batch-merged-completion-offers`.
2026-12-20 — A bulk start or wake (`--task a,b,c --status in-progress`, `task wake`) asks one launch dialog per task ("Task N of M"), never the batch checklist. `bulk-start-asks-one-launch-dialog-at-a-time`.
2026-12-28 — MCP servers work like skills: found in the user's other apps, they stand in the chat's Context tab with Load / Unload and in Settings with a switch for every chat; that click is the consent, state and Retry are in the row. Typed or edited servers keep the dialog. Rejected: import, a trip to Settings. `one-click-mcp-servers`.
2026-12-28 - A subagent whose AWS session ended waits in the strip with its own sign-in, and the card calls the user. Rejected: a failed card with Restart. `subagent-aws-sign-in`.
2026-12-18 — The free-hand marker (D) keeps its line-width choice (3 presets, [ ]) and Undo inside the Annotate strip, shown only while they apply (free-hand chosen / a draft has markers). Rejected: a slider, a floating palette on the stage. `freehand-marker-polyline`.
2026-12-29 — Context tab: extensions and MCP servers each hold their own tools with a switch per tool; built-in tools are view-only, no switch. Rejected: one Tools card for all, Load / Unload beside the switch. `per-chat-tool-switches`.
2026-12-22 - Context tab: fixed, after Session; skill/MCP controls for this chat apply on next Send: undo, cache cost shown. Limits in the chip. `harness-context-choices`.
2026-12-22 — Inline task button: a dev3 reply card sends its shown text to a dev3 chat or any terminal agent as the user, one button; copy only on failure. No "send anyway". Rejected: the dock. `inline-task-message-button`.
2026-12-22 — `Discuss here` on a reply's text: a margin card (under the block when narrow), answers only there, Resolve folds it to a marker. Rejected: in the stream, a side panel. `margin-discussions`.
2026-12-22 — Docked questions: also a sheet or picture choice, ≤65%. `question-sheets-and-pictures`.
2026-12-22 — User profile: own Settings category; each agent change is one toast opening it. Rejected: a confirm queue. `profile-notice-level-scale`.
2026-12-23 — Chats + tmux windows: one tab row. Rejected: two rows. `one-tab-row-for-chats-and-terminals`.
2026-12-23 — Subagents at work: one strip above the composer; an ended one becomes a card in the stream. Rejected: cards that scroll away. `async-subagents`.
2026-12-23 — `<media>` in a dev3 reply: web files are cards until Load, neighbours a gallery. Rejected: raw `<img>`, a proxy. `inline-media-element`.
2026-12-29 - Bobr, launch and chat: Account first (one row per sign-in, Auto at launch, All accounts), then only its models. `account-first-then-its-models`.
2026-12-24 — Permission card: another task's Claude or Codex permission prompt answered in a dev3 chat; Allow once, Deny and stop (Codex goes on: Deny), Open terminal, none primary, no "always". Rejected: typed keys, a dialog. `answer-permission-prompts-through-the-hook`.
2026-12-24 - Image gen: default on, payer shown. `image-gen-on-chatgpt-subscription`.
2026-12-24 — dev3 account pickers draw the usage list's card. `dev3-account-cards-share-the-usage-list`.
2026-12-24 — dev3 accounts: named by who pays, typed name beside. `name-accounts-by-their-sign-in`.
2026-12-24 — Automations: Agent = Default agent or the launch picker; API-key consent is a checkbox there; history shows outcome and why not started. Rejected: a status screen. `automations-on-dev3-agent`.
2026-12-24 — `Resolve and remove`: destructive ghost beside Resolve, anchored confirm; off while the agent works on it. Rejected: undo toast, modal. `discussion-resolve-and-remove`.
2026-12-24 — A dev3 answer's turn line names its profile topics and level; a click opens the scale card. The user chose it over his own "no controls under answers". Rejected: one-click Too simple / Too complex, an always-visible row. `profile-level-label-under-answers`.
2026-12-24 — Agents rate the user first; the last answer shows the guess open. Rejected: a first-run card, an empty question. `agents-rate-the-user-first`.
2026-12-24 — Own-message navigation: `jump-between-own-messages`. Placement superseded 2026-12-31.
2026-12-25 — Permission cards and unsent task messages stay inline; while one is out of view, the question dock names it on one line (request above the question, message under it). A click goes there, never answers; only a message can be put away. The Session panel lists the same. Rejected: a second bar, the cards themselves in the dock. `waiting-cards-in-the-question-bar`.
2026-12-26 — dev3 chat: a run of work is a story, one line per step in the thought's first sentence, instead of a row per thought and a tool group. Rejected: one summary block, a flat log, a time strip. `agent-runs-as-a-story`.
2026-12-26 — Any picture a dev3 chat holds (replies, questions, sent, generated) opens in the task's media viewer and is filed in Media unannounced; comments go to the chat that showed it. Rejected: marker tools in a second, chat-only viewer. `inline-media-in-the-media-viewer`.
2026-12-24 — Coordinator chat: a Topics tab holds its questions and the user's own threads; a card is headed by its task, one Reply. Off by default; a setting picks cards, Topics or both; an answer recorded from chat says so. Rejected: a full-width messenger. `coordinator-topics`. Contents replaced on 2026-12-27.
2026-12-26 — Completion asks on a task float at its bottom, in dev3 chats in the free side of the jump row above the NEEDS YOU cards. Rejected: a row under the header, a card in the decision dock (both take height). `completion-buttons-float-at-the-bottom`.
2026-12-27 — A 3D model is one more kind in the media viewer: what is used all the time sits in its toolbar, light, background, axis and facts in one side panel. Rejected: a viewer of its own, every option in the toolbar. `3d-models-in-the-media-viewer`.
2026-12-27 — Comments on a 3D model use the viewer's one Annotate strip: Point sticks to the surface and leaves dragging to the camera, shapes belong to the view they were drawn on. Rejected: freezing the view as a picture first. `3d-models-in-the-media-viewer`.
2026-12-27 — Quitting asks only while agents work; a quit that waits takes the update chip's place in the header, never beside it. Rejected: a setting to silence it, a second Cmd+Q that quits. `quit-asks-while-agents-work`.
2026-12-27 — A dev3 chat's scrollbar stands for the whole history, loaded or not: a drag or Home opens that place, and its text column keeps one width while the chat has an open discussion. Rejected: a bar for the loaded page only. `chat-history-room-instead-of-scroll-writes`.
2026-12-27 — Questions get their own P0 to P4, highest then oldest first, on the existing cards; a coordinator's autonomy is the user's setting, global plus per board, never learned. Rejected: a fact score, a percent slider, a global inbox, deciding on silence. `human-attention-is-the-scarcest-resource`.
2026-12-27 — What a coordinator decided itself is the last tab of the question bar, a closed chip when nothing waits, never a badge; its history is in Session. Rejected: a chat message, a side panel section alone. `human-attention-is-the-scarcest-resource`.
2026-12-27 — What a coordinator decides itself is four switches behind one row of the model menu of its chat, and a table in Settings → Agents. That menu is already taller than a small screen: a new setting gets one row at most. Rejected: the switches open in it, levels, and a chip, header or side panel control of their own. `human-attention-is-the-scarcest-resource`.
2026-12-27 — A question the task's coordinator has is a closed chip above the field, never amber, never counted; the card stays in Agent is Working with one line. The user may answer it there. Why: `decisions/2026/12/27/a-childs-question-goes-to-its-coordinator.md`.
2026-12-27 — The chat's text menu offers `Discuss here` and `Write in chat` as two tiles with a picture of where the answer comes; both copy actions share a row to keep it low. Rejected: one Comment item, a button at each paragraph, quotes in the message box. `text-menu-shows-where-the-answer-comes`.
2026-12-27 — A folder without Git gets one question: work directly in it (primary), or Git after a list of what the first version holds. Rejected: `git init` first with a warning. `plain-folder-works-directly-first`.
2026-12-27 — A task's permission question also shows in its coordinator's question bar, in full, with the task named above it and the height of a decision sheet; an answer in either place closes both. Rejected: a line that leads to the task, a message from the coordinator. `a-jobs-permission-question-in-its-coordinators-chat`.
2026-12-28 — First start: three steps instead of the dashboard; a finished job's steps open in its card. Replaces "first run explains, it does not rescue". `first-start-in-three-steps`.
2026-12-27 — An inline discussion card takes the width the reply leaves, its field is always there, and a long thread opens on its newest message with all earlier ones a scroll away. Rejected: a press for earlier messages, a text Reply button, a Reply step before the field, narrowing the main text for the card. `margin-discussions`.
2026-12-28 — A frame or line bounds the transcript; completion offers float over its end. `completion-buttons-float-at-the-bottom`.
2026-12-28 — From its second job on, a first-screen coordinator shows the ordinary launch dialog for 10 s; "Not now" replaces Decline, Launch has the focus, a checkbox skips it for good. No completion dialog in the user's own folder. Rejected: a dialog on the first job, asking when a queued job's turn comes. `launch-dialog-from-the-second-job`.
2026-12-28 — Usage window that reset since its last reading: "unknown · reset 3h ago" over a dashed track, a dash in the header pill, same line. Rejected: 0%, "was 81%".
2026-12-28 — Settings → Agents: every agent opens from one list on an inner page; the menu stays at twelve. MCP servers moved to dev3 Agent's page, a link stays in Extensions. Rejected: menu items per kind, tabs by owner. `agents-open-from-one-list`.
2026-12-27 — Topics tab: a topic is one unfinished matter the agent opens by meaning, and each list holds exactly what it counts. Record `topics-by-meaning`.
2026-12-28 — With several accounts the header usage pill names whose figures it shows (team, else email), roomy width only; `~/.claude` on a managed account's subscription is that account's row. Rejected: a marker in the menu only (the pill is read without opening it), two equal rows. `one-usage-figure-per-subscription`.
2026-12-28 — With a task open the header usage pill is that task's account (the chat on screen, else its terminal agent), "no recent data" when unmeasured; with none open, the account used last. The user chose it: header and chat must always agree. Rejected: always the last used one.
2026-12-29 — The header usage menu starts with "This chat": the open dev3 Agent chat's account, only while no row below is known to be its subscription, or its figures come from the Codex sign-in with the same email, which it then says. Pay per use, "no usage limits reported" and "no recent data" are three lines, never an empty solid bar. Rejected: asking the user to confirm the link. `chatgpt-sign-in-reads-limits-by-email`.
2027-01-02 — Bobr stands in the header usage menu as one group per provider: Auto, its subscriptions, then its API keys, one click for what new tasks use, no confirm for a key. Settings → Accounts has the same choices above the account list, whose rows no longer pick anything. "This chat" stays above, and it and the composer's settings say how the account was chosen, with the switch to Auto and back beside it. Rejected: one default for a whole account, since Claude and GPT limits are independent.
2026-12-29 — `<settings:NAME>` in an agent's reply is a chip that opens that Settings row, labelled by dev3; Back and Esc return to it in the chat. Rejected: a card, a tool, the agent's own label. `settings-refs-in-agent-replies`.
2026-12-29 — `<extension path>` in an agent's reply is a card with one secondary button to the ordinary consent dialog; dev3 writes all of it, the path stands in full. No button for the same code, someone else's code or a browser. Rejected: a tool that opens the dialog. `extension-card-in-agent-replies`.
2026-12-29 — Folder picker: going to a folder (typed, pasted, crumb, place) selects it, and Enter in the path field never confirms; text typed but not opened turns Select off. Opened for an extension, its main area shows the extension as a card, a folder of several as a grid of cards with ordinary folders below, and the one button is `Review and install…`, before the unchanged consent. Nothing there looks like trust. Rejected: Enter confirms the open folder (a double Enter would choose), a badge in the file list, list with details, store rows with a button each.
2026-12-29 — Built-in agent = Bobr; "Bobr, dev3's built-in agent" wherever the name stands alone, a second line in the agent picker. Its name is accent-coloured there and its Settings card accent-tinted, so it stands out a little from the terminal agents. Rejected: a badge. Record `built-in-agent-is-called-bobr`.
2026-12-29 — One conversation has no tab row; a chat that took over from a terminal agent gets the header's New terminal, like a task born on Bobr. Rejected: a lone tab kept for resuming the old terminal. `no-tab-row-for-one-chat`.
2026-12-30 — What stands between a dev3 chat and its message box is one height budget: 6px between its rows, and any number of background commands is one closed line that names a failed or stuck one, else the newest. The list is remembered per chat. Rejected: a badge alone, a line per command. `one-line-for-background-commands`.
2026-12-30 — A restart or quit by hand that would cut off background commands asks in one dialog, named commands with their times: When Done (primary), Now, Cancel; services get one quiet line and never ask. The wait lives in the update chip. Rejected: a warning only in the Update popover, a checkbox per command, "don't ask again". `a-restart-names-the-commands-it-cuts`.
2026-12-31 — Commands get their own line again: with jumps above the composer the shared row cut off both news and titles. `command-line-above-the-composer`.

2026-12-31 — A subagent started with a copy of the conversation carries a "Chat copy" mark on its strip row, card and tab; the card's line ends with what it cost, never truncated. On a subscription only a copy's line names a cost, beside the plan, labelled as an approximate list price. Rejected: the cost only in the open card.

2026-12-31 — My messages and Latest end the decision row: below the composer the arrows went unnoticed. `message-jumps-share-the-chat-edge`.

2027-01-01 — A topic only the coordinator's word keeps in progress is archived once its task is closed, and an In progress card names why it is there, when dev3 can tell, in place of the words "In progress". Rejected: a second label or a tooltip. `a-closed-task-ends-the-agents-word`.
