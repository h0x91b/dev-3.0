# Extensions platform: macro plan and status

A living document. Update it when a phase moves; it is the one place that says where the effort stands.
Last updated: 2026-12-09.

## The goal

Prove that a dynamic UI built on Cordis plugins works well and reliably inside dev3, then gradually rebuild
dev3's own surfaces on that runtime, so almost any part of the app can be shipped, replaced or extended as an
extension. This only works if agents can write, debug, see and install extensions on their own, so agent
developer experience is a first-class part of the goal, not an afterthought.

**Cordis** (npm `cordis`) is the plugin runtime this rests on: each plugin gets a context `ctx`, registers what it contributes and uses services the host provides (`ctx.board`), and unloading a plugin removes all of it automatically. React still renders; Cordis tracks who contributed what and for how long. Glossary entry: `docs/glossary.md`.

## Phases

| # | Phase | Status |
|---|---|---|
| 1 | Board views on Cordis: the first real proof | Done; merged to `main` via #2143 (2026-11-07) |
| 2 | Agent DX for writing extensions | Skill shipped (`dev3-extensions`, 2026-11-07); `dev3 extension` CLI not started |
| 3 | Reliability bar: what "works well and reliably" means before migrating more | Partly covered by phase 1; versioning policy decided |
| 4 | Migrate dev3 surfaces to plugins, one at a time | In progress: internal migration track done (every surface on internal slots, built-ins only; shipped in v1.65.2); opening track started: `commands` is the first slot opened (API 1.2.0), the template for the rest; the three harness UI slots followed (API 1.3.0) |
| 5 | dev3's own agent harness: Pi backend, Cordis frontend | Design accepted (H0, 2026-12-11); S0 spike done; H1 shipped; H2a (pi chunk, account worker, turn, D2 storage, lock, deadlines, heartbeat, recycling) in review in two PRs; H5a opened the UI-tier slots to extensions (API 1.3.0); ships behind a default-off setting |

### Phase 1: Board views on Cordis (umbrella PR #2143)

Integration branch `feat/dev3-cordis-board-host`. Child PRs are squash-merged into it, and it goes to `main` once.

Done:

- Cordis `4.0.0-rc.11` pinned exactly; root context, `ctx.board` service, view registry (#2143 base).
- Kanban rewritten as `builtin:kanban` on the contract (#2146).
- Table view (#2145), Tree view (#2157) with Group by epic (#2164) on top of global epics (#2140).
- Attention view with token-query buckets (#2144); `has:pr`, `pr:`, `is:stalled` tokens (#2142).
- Extensions: loader (RPC + blob module + import map), trust and consent, Settings → Extensions, kill switch,
  `DEV3_EXTENSIONS=off`, built-in view toggles, sample extension, `docs/extensions.md` (#2158).
- Switching: filter-row switcher, `V 1–9` / `V V`, command palette, View → Board View, docs/ux (#2159).
- CI green on the umbrella head. The extension path was verified in Chromium, Playwright WebKit 26, and on
  2026-11-07 by Arseny in the desktop app (WKWebView on `views://`).

Closing checklist:

- [x] UX polish of every new screen (better-interface / better-ui pass, zebra rows, 2026-11-07).
- [x] Remove `feat/dev3-cordis-board-host` from `on.pull_request.branches` in `.github/workflows/build.yml`.
- [x] Move the changelog entries to the actual merge date.
- [x] Merge #2143 (Arseny's go, auto-merge on green CI).

Design records: `decisions/2026/10/31/pluggable-board-views-on-cordis.md`,
`decisions/2026/10/31/board-host-cordis-provision.md`,
`decisions/2026/11/01/kanban-board-view-on-the-contract.md`,
`decisions/2026/11/01/board-view-extensions-loader-and-trust.md`.

### Phase 2: Agent DX for extensions

Done:

- `dev3-extensions` agent skill, installed into every agent's skill dirs on startup (`src/bun/agent-skills.ts`).
  It carries the contract itself, so it works without a dev3 clone: manifest, a working template, `ctx.board`,
  Cordis traps, install and trust, a scoped-QA screenshot recipe, and a symptom → cause table. Tests pin it to
  `BoardService` and the manifest validator so it cannot drift. Verified by a blind run (a fresh agent with only
  the skill wrote, installed, screenshotted and broke an extension on a scoped instance).
- Settings → Extensions links to `docs/extensions.md`, which tells authors without a clone where the skill comes
  from.

The gaps today (status after the skill):

1. An agent cannot install an extension on a real dev3: install and trust exist only in the desktop UI, and the
   remote/headless session refuses both. Workaround in the skill: a scoped QA home, where the agent writes the
   trust record itself. Never on the real `~/.dev3.0`.
2. Edit → reload works only on a scoped instance (copy `index.js`, reload the page); a real install needs a
   reinstall per change.
3. Failures reach bun but no CLI yet. Every extension failure (load, `apply()` after load, an item's render crash
   or callback, a guard refusal) logs an `[extensions] <id> …` console line and is reported to bun, which keeps
   the current failure and the last 20 events per extension in memory (`getExtensionFailures` RPC,
   `decisions/2026/12/09/extension-failure-channel.md`). Settings → Extensions shows the reason on the row; a
   `dev3 extension status` CLI reading that RPC is the next step. `agent-browser errors` misses the console
   lines; `agent-browser console` has them.
4. Outside a dev3 clone there are no types for `ctx.board`; the skill and `docs/extensions.md` carry the prose.
5. Screenshot recipe: closed for the in-clone case (scoped QA, in the skill). The no-clone case has no way to run
   a throwaway instance yet, and no released build with extensions existed to try it against on 2026-11-07.
6. A reload drops the browser on the dashboard (no board in the URL), so every QA loop costs a click back.

Options:

- **A. Skill only.** Cheap, but it would have to teach workarounds (hand-editing trust state) and fixes none of
  1–3.
- **B. Skill plus `dev3 extension` CLI** (recommended): `new <id>` scaffold, `validate <path>`, `dev <path>`
  (link a folder in dev mode after one user approval, reload on change), `status` / `logs <id>`, `types`
  (emit the contract `.d.ts`), and a screenshot recipe through the headless dev server. The skill then teaches
  the commands, not workarounds. Start with the skill, then `dev` and `status`/`logs`.
- **C. B plus a published npm types/SDK package.** Better for outside authors, but a separate release cycle while
  the contract is still moving. Later.

Distribution: dev3 already installs skills into every agent's skill directory on startup
(`src/bun/agent-skills.ts`, how `ask-dev3` ships), so a `dev3-extensions` skill reaches users who never clone
dev3. It must be its own skill file, not part of the dev3 protocol body, which is capped by the Windows command
line limit.

### Phase 3: Reliability bar

Already covered: StrictMode and plugin-dispose tests, an error boundary that falls back to Kanban, the kill switch
and `DEV3_EXTENSIONS=off`, "Restart with extensions off" on crash screens, desktop-only install and trust,
anonymous telemetry (`builtin:<id>` or `third_party`). Every slot has a dispose test: `plugins/__tests__/slot-dispose.test.ts`
finds the slots by importing the app, fails on one it does not know, points to each surface's `[dispose]` test, and
runs one registry case per slot (all share `SlotRegistry.register` today, so the cases are a tripwire for an override).
Every slot also has a crash-escape row: `plugins/__tests__/slot-crash-escape.test.tsx` throws from each callback a
contribution hands the host and checks that the surface stays up and the guard logged it.
Performance budgets are tests: `board-perf-budget-e2e.test.tsx` (CI and `test:full` only, ~10 s) (2400 cards and a 2400-row sidebar: at most one
subscription per slot, and a change in a slot a row does not read re-renders no row), `task-header-perf-budget.test.tsx`
(one subscription per header region, none to other slots) and `plugins/__tests__/extension-load-budget.test.ts`
(100 extensions through `syncPlugins`). They assert counts; their wall-clock ceilings only catch an order-of-magnitude regression.

Open:

- No sandbox, by decision: extensions are the user's own code with full trust
  (`decisions/2026/12/09/extensions-run-with-honest-full-trust.md`). Trust is bound to a content hash
  (`~/.dev3.0/extensions-trust-hashes.json`; any code change asks again, with a reason on the Settings row and a
  one-time notice), and bun validates the writes that have a checkable value
  (`decisions/2026/12/09/bun-checks-value-checkable-writes.md`). Still to build: consent copy that says what full
  trust means (the agent conversation and approvals included). An opaque-origin realm per extension is the
  documented upgrade path in that record.
- `EXTENSION_API_VERSION` is `1.2.0` (`commands` opened, 2026-12-09). Policy decided (`decisions/2026/11/21/gui-plugin-slots-and-api-versioning.md`):
  minor per additive slot, service or manifest kind; major on any incompatible change (removal, rename, signature,
  type or semantics), after which extensions whose `engines.dev3` no longer matches show as incompatible and stay
  off, with a migration note in `docs/extensions.md`. It stayed `1.1.0` through the internal migration track.
- Cordis is a release candidate; moving to 4.0 stable is a deliberate bump that must re-run the runtime tests.

### Phase 4: Migrating dev3 itself

Planned on 2026-11-21 (coordinator task seq:2526): `decisions/2026/11/21/gui-plugin-slots-and-api-versioning.md`.
Two slot kinds (replace, contribution), add-only for third parties, built-ins register through the slot call
that will become public. **Internal first:** every surface moves onto slots with built-ins only and no new public API (foundations:
app root, generic slot registry and host; then Settings and the four task-header bars in parallel, including the
user's header layout; then commands, context menu, dock panels, replace slots for sidebar/home/destination bodies,
terminal contributions). **Then the opening track** exposes slots and `ctx.*` services to third parties one kind
at a time, each a public PR with a version bump, docs, example and skill update. The app shell and terminal
renderer stay host-owned. Each move keeps behaviour identical.

**Progress.** The internal foundations are in `src/mainview/plugins/`: the app root (`root.ts`, slots declared
with `defineAppSlot`), the generic `SlotRegistry` (`slot-registry.ts`; board views run on it), the runtime that
guards every slot (`runtime.ts`), `<SlotHost>` for replace slots (the board uses it) and `<SlotItems>` for
contribution slots. Global Settings and the Project Settings tab bodies render through the internal `settingsSections` slot
(`src/mainview/settings-sections/`, `decisions/2026/11/21/settings-sections-slot.md`; built-ins only). The task header
draws its four bars from the internal `taskHeader` slot (`src/mainview/task-header/`), one built-in item per control
(`decisions/2026/11/21/task-header-status-items.md`). The ⇧⌘P palette lists the
internal `commands` slot (`src/mainview/commands/`, `decisions/2026/11/21/commands-slot.md`); each command runs itself. Destination
bodies (Sessions, Stats, Changelog, Agent traffic, Home) sit on the internal `destinationBodies` replace slot (`src/mainview/destination-bodies/`,
`decisions/2026/11/21/destination-body-slots.md`), the built-in as the only option. The task view's Active Tasks
sidebar sits on the internal `sidebar` replace slot (`src/mainview/sidebar/`, `decisions/2026/11/21/sidebar-slot.md`),
wide-only as before. The file explorer beside a terminal (task pane and Repo) sits on the internal `terminalCompanion`
replace slot (`src/mainview/terminal-companion/`, `decisions/2026/11/21/terminal-companion-slot.md`). Terminal links
(file paths, OSC 8, `dev3://`, tap targets) come from the internal `terminalLinks` contribution slot
(`src/mainview/terminal-links/`, `decisions/2026/11/22/terminal-link-providers-slot.md`). Passive
glyphs after a terminal window tab's name come from the internal `terminalTabDecorations` contribution slot
(`src/mainview/terminal-tab-decorations/`, `decisions/2026/11/22/terminal-tab-decorations-slot.md`). The file
explorer's row menu and a window tab's menu draw from the internal `fileMenu` and `terminalWindowMenu` contribution
slots, which share `taskMenu`'s guarded row helper (`src/mainview/plugins/menu-rows.ts`,
`decisions/2026/11/22/file-and-window-menu-slots.md`). The "Did you know?"
tips are data registered into the internal `tips` contribution slot (`src/mainview/tips/`, `decisions/2026/11/22/tips-slot.md`);
rotation, cool-down and snooze stay in the host. The Go-to
palette's rows (projects, tasks, spaces) come from the internal `goToSources` contribution slot; the host merges, orders
and ranks them (`src/mainview/go-to-sources/`, `decisions/2026/11/22/go-to-sources-slot.md`). The "Open in…" rows are data from the internal
`openInTargets` contribution slot (`src/mainview/open-in-targets/`, `decisions/2026/11/22/open-in-targets-slot.md`);
the host opens a row only by app id.
The file preview's body comes from the internal `fileViewers`
contribution slot, first match by `order`; review-comment anchoring stays in the host (`src/mainview/file-viewers/`,
`decisions/2026/11/22/file-viewers-slot.md`). A finished task's detail body (sections and metadata rows) comes from the
internal `taskDetailSections` contribution slot; the draft editor stays host-owned (`src/mainview/task-detail-sections/`,
`decisions/2026/11/22/task-detail-sections-slot.md`).
A dashboard project's actions (the row icons and the narrow sheet) come from
the internal `projectActions` contribution slot; reorder and the danger group stay with the host (`src/mainview/project-actions/`,
`decisions/2026/11/22/project-actions-slot.md`). The task workspace's right-hand dock draws its tabs
from the internal `taskPanels` contribution slot, with the artifact viewer as the first built-in panel
(`src/mainview/task-panels/`, `decisions/2026/11/21/task-panels-slot.md`,
`decisions/2026/11/21/artifact-viewer-dock-panel.md`). The passive identity glyphs on a task card and a sidebar row
come from the internal `taskMarkers` contribution slot (`src/mainview/task-markers/`,
`decisions/2026/11/22/task-marker-slot.md`). The public
`contributes` generalisation (plan item 0.4) waits for the opening track.

**Opening track.** Each slot opens in its own PR: a manifest kind (declared ids the guard allows), a public item type
and a narrow `cmd`-style context instead of the internal one, origin chosen by id (`builtin:` keeps the internal
path), host-drawn source attribution, failures through the failure channel, a minor version bump, `docs/extensions.md`,
the example extension and the `dev3-extensions` skill. Three rules learned on `commands`:
- **Snapshot validated public input; never keep a live reference.** Copy each field once at `register` (own properties,
  checked type) into a frozen host object; a getter, an inherited key or a later mutation must not reach the host.
- **A `builtin:` id is accepted only from a built-in plugin's context** (`isBuiltinContext`, `plugins/runtime.ts`),
  never from `ctx.root` or another non-built-in caller (`refuseReservedId`).
- **A new manifest kind requires an engines floor** (`MANIFEST_KIND_SINCE`, `src/shared/extensions.ts`): a manifest
  using it must not admit an older API, or an older host unloads the whole extension.
- Done (2026-12-09): `commands` (⇧⌘P), API 1.2.0. `contributes.commands` declares ids; an extension registers
  `{ id, title, scope?, order?, when?, run }` and `when`/`run` receive only `projectId`, `taskId`, `locale`, navigation
  to the dashboard or a project, and a toast (`src/mainview/commands/public.ts`). Rows list after every built-in with a
  "From <extension name>" hint (`decisions/2026/12/09/public-command-contract.md`).

**Opening-track preconditions.** Before any contribution slot opens to extensions:
- Done (2026-12-09): a render crash of an extension's item is reported into that extension's failure state, and
  its Extensions row shows the reason (`reportSlotItemFailure`, `plugins/runtime.ts`;
  `decisions/2026/12/09/extension-failure-channel.md`).
- Done (2026-12-09): a plugin whose `apply()` throws after load (it injects `board`, so it starts only once a board
  opens) is reported the same way, from its fiber reaching `FAILED` (`internal/status`), and the extension is marked
  **Failed to load** instead of staying **Active**.
- Done (2026-12-09): a page-shaped slot places built-ins before extensions by origin, not by `order` alone. A slot
  opts in with `builtinsFirst` (`SlotOptions`, `plugins/slot-registry.ts`), so `list()` and `listRegion()` already come
  that way: `settingsSections`, `boardViews` (already open: an untyped `order` could put an extension view before
  Kanban), `commands` and `goToSources`. Slots whose hosts already split by origin keep doing so (`SlotItems`, the menus,
  `taskDetailSections`, `taskPanels`, `taskMarkers`, `terminalTabDecorations`, `projectActions`). `fileViewers`,
  `terminalLinks` and `openInTargets` stay ordered by `order` on purpose: there it is precedence (which item claims a
  file, a link or an app's row), a separate decision before each opens. `tips` has its own item below.
- Done (2026-12-09): the extension guard checks only the item that was just registered (`SlotRegistry.onRegistered`,
  `enforceDeclared` in `plugins/runtime.ts`), and finds its owner through a fiber index instead of a scan of every
  extension. It used to rescan every item of every slot on each change, so loading grew as N²;
  `extension-load-budget.test.ts` now counts the items it reads and fails on a rescan.
- Before `taskMenu` opens, a crashed submenu should show the one-line slot notice instead of an empty flyout
  (today it falls back to nothing, logged; a crashed phone sheet just closes).
- Before `terminalCompanion` opens, the terminal must survive a companion swap (load, unload or crash); for example the
  host owns the terminal node and portals it into the companion. Today any swap remounts it: the PTY survives, but
  client scroll, selection and focus are lost (`decisions/2026/11/21/terminal-companion-slot.md`).
- Before `tips` opens, an extension's tip must not be able to take over the rotation with a self-assessed score
  (rank extension tips after built-ins, or cap them per tier), and tip text needs an i18n contract: `titleKey` and
  `bodyKey` are host `TranslationKey`s today. A non-built-in tip's id is also its persisted cool-down key, so
  extension keys need a namespace or one can share a built-in's cool-down.
- Before `projectActions` opens: no extension item rests on the dashboard row. Extension actions go behind one `…`
  overflow at the row cluster's end, rendered only while at least one applies to that project, holding at most 5. The narrow
  sheet shows at most 5, after reorder and before Remove. An extension item is never styled as danger and never replaces or
  hides a built-in. The `…` is a new row control, so it needs its own /ux-principal pass and manifest entry.
- Before `openInTargets` opens, its seam stays as it is: a target is data only, with no callback, and the host opens it
  through `openInApp({ appId })`, which bun refuses for any id outside `DEFAULT_EXTERNAL_APPS` and the user's
  `settings.externalApps`. A target can only restyle an app bun detected. The settings write path is validated:
  `saveGlobalSettings` stores only launchable entries (a plain app name, no path or option, no built-in or duplicate
  id), and `openInApp` filters the stored list again because older versions write it unchecked
  (`src/shared/external-apps.ts`). Renderer code can still add any installed app by name and open it by id: no value
  check tells an editor from any other app, and extensions keep full trust
  (`decisions/2026/12/09/extensions-run-with-honest-full-trust.md`), so that residual is by design.
- Before `fileViewers` opens, its anchoring contract (`data-preview-line` marks, `imageRef` on the picture) is public
  API and must be documented in `docs/extensions.md`, and an extension viewer that matches every file must not hide
  dev3's own viewers (rank built-ins first for kinds they own, or scope extension matchers by path).
  The host must also ignore a `data-preview-line` that is not an integer within `1..lineCount` of the loaded text (today
  a garbage mark anchors a comment to wrong lines or `NaN`), and the contract must say that a non-built-in viewer for a
  kind other than text or image is wrapped in the host's scrolling `overflow-auto p-4` box, which built-ins draw themselves.
- Before `taskDetailSections` opens: an extension section's heading is its own `title()`, and it must
  become the host-drawn `From <extension name>` label, which needs the extension's identity on the item; and a
  section must stay read-only (links and navigation only), a contract rule the host cannot enforce under full trust.
  Its once-per-failure log (`reportedFailures` in `TaskDetailSections.tsx`) is module-global and cleared only in
  tests, so it must reset when an extension unloads, or a reloaded one that fails the same way logs nothing.

### Phase 5: dev3's own agent harness (Pi backend, Cordis frontend)

The Cordis GUI move (phases 1–4) is the frontend half of dev3's own agent harness. The backend is Pi, already a
supported dev3 harness; the frontend is the Cordis slot platform. The agent writes Markdown, which dev3 renders in a
chat-style view rather than a terminal, and the renderer and the rest of that UI extend through plugins. Goals recorded on
2026-11-21 and restated on 2026-12-09.

Why:

- **Memory.** Today every Claude Code or Codex task keeps a process alive even while idle, and hibernating is the only
  lever. That is the main limit on how many agents run in parallel. The harness runs per message: one turn, then
  nothing task-specific stays resident, while the UI keeps showing the conversation.
- **Large text.** Terminal UIs are hard to use with large volumes of text.
- **Customisation.** Backend and frontend can both be changed through plugins.

Not the route: driving Claude Code or Codex in a per-turn non-interactive mode (`-p`). It loses their interactive
features (backgrounding, switching between subagents, settings), so they would have to be rebuilt anyway.

What it changes:

- tmux becomes optional for harness tasks: showing a task needs no long-running executable. A user can still open
  their own terminal session in it.
- Order: Cordis first (phases 1–4). Harness work starts once the opening track's preconditions are met, unless the
  user decides otherwise.
- Release isolation: the harness ships behind a default-off setting in Settings → Advanced Experience (a setting,
  not a feature flag) until it is complete; Canary builds have it on unless the user chose otherwise. Phases 1–4 keep shipping normally.
- The harness UI slots open under honest full trust (H0 § Plugin tiers): data-shaped, and never the composer,
  approvals, `ask_user` answers, secret prompts or the account and model pickers. Full trust still means an extension
  could reach past that contract, so the consent dialog names conversation access. The opaque-origin realm with
  capabilities stays the upgrade path (`decisions/2026/12/09/extensions-run-with-honest-full-trust.md`,
  "Upgrade path").

Design (H0, accepted on 2026-12-11): `decisions/2026/12/09/own-harness-design.md`. The pi SDK runs inside dev3's bun
process, in one worker per account, for one turn per message, and the session is disposed after it. The transcript is
pi's JSONL under a new `harness/<taskId>/` folder in the project's data dir. Output is Markdown rendered by dev3, and harness
tasks are hidden while the setting is off. The record also maps the lifecycle and the two plugin tiers, and slices
H1–H6.

Progress: S0 proved the packaging (2026-12-11). H1 shipped the setting, `Task.agentHost`, `harness-tasks.json` and the
empty view. H2a is split in two: the first slice ships pi 1.7.0 as a lazily imported chunk, the account worker
(`src/bun/harness/`), the turn and the contract tests (`decisions/2026/12/12/pi-harness-chunk-build.md`); the second
adds D2's storage and `runs.jsonl` ledger, the version refusal, the `run.lock`, the deadlines, the heartbeat, worker
recycling and a memory regression check, with `runHarnessTaskTurn` (`src/bun/harness/run-turn.ts`) as the entry point
H4a's `harness` delivery arm will call.
H5a (API 1.3.0) opened the UI tier to extensions: `harnessMarkdownBlocks`, `harnessToolRenderers` and
`harnessPanels` (`src/mainview/harness-slots/`, `decisions/2026/12/12/harness-ui-plugin-slots.md`, example
`examples/harness-extension`). The trusted tier (pi extensions in the account worker) is decided in
`decisions/2026/12/13/harness-trusted-tier-extensions.md`: H5b-1 (API 1.4.0) lets the extension store install, pin
and consent to an `agent.js` part; H5b-2 loads it into turns (worker per extension set, fail closed with Disable).
S1+S4 of the 2026-12-12 redesign (`decisions/2026/12/12/dev3-harness-is-a-launch-variant.md`) replaced
`Task.agentHost` and the parallel file with `agentId: "builtin-dev3"` in `tasks.json`, importing legacy records once.

## Tech debt

- **Built-ins on the public contract only.** For now a built-in slot item may use internal modules (`api`,
  hooks) behind its slot registration (the record's placement rule). End state: every built-in runs only on
  public `ctx.*` services, like `builtin:kanban`. Pay it down when a public service covers what a built-in
  reads, in the same PR; it does not block opening a slot kind. Open until the last built-in is off internals.

## Open decisions

- The order of `dev3 extension` CLI commands (`dev` + `status`/`logs` first is the proposal); it starts
  with Phase 4's opening track, when public host services exist.
- The reliability criteria that gate Phase 4's opening track (the internal track is not gated by them).
- The order in which Phase 4's opening track exposes slot kinds to extensions.
- Whether extensions keep full trust once third-party harness slots open, or move to the opaque-origin realm
  (Phase 5; `decisions/2026/12/09/extensions-run-with-honest-full-trust.md`, "Upgrade path").
