# A dev3 conversation's side panels are the task dock

Superseded in part on 2026-12-29 by `decisions/2026/12/29/side-panel-tabs-on-both-sides.md`: the `+` button and the pinned Session column are gone, and tabs can stand on both sides.

Superseded in part on 2026-12-21 by `decisions/2026/12/21/harness-chat-spans-pane-compact-dock.md`: the dock now starts at 400 px instead of max(420 px, 42 %, pane − 1000 px), a saved width is fitted at render and never rewritten, and the chat keeps 560 px; Show is a rail at every width, no longer a pill over the conversation.
Superseded in part on 2026-12-28 by `decisions/2026/12/28/task-dock-visibility-per-task.md`: Hide is no longer one app-wide flag.

## Context

Direction C of the harness conversation redesign ("Workbench") puts tabbed panels beside the conversation: a Session
overview first, then panels the user adds, hidden and shown with ⌘\. The task dock (`src/mainview/task-panels/`)
already hosts the artifact and agent-output panels in the same place, with tabs, a resize handle and a More menu.

## Decision

- **No new surface.** The side panels are the task dock with three additions. `TaskPanelDef.openable` opts a panel into
  the strip's `+` menu (`panelOpenable` in `registry.ts`; absent means no, so extension panels stay palette-only, as
  `harness-ui-plugin-slots` ruled). A Hide button and the `toggle-side-panels` shortcut (⌘\ on macOS, Ctrl+Shift+\
  elsewhere, because Ctrl+\ is the terminal's SIGQUIT) set one app-wide flag (`dev3-task-dock-hidden` in
  localStorage, `dock-store.ts`). While it is set, docked panels render offscreen (still mounted) and a Show button
  replaces them: a pill floating over a conversation's empty margin, a thin rail of its own beside a terminal, never
  over terminal cells. ⌘\ is a no-op on a task that shows no dock (narrow, nothing open), so the flag never flips
  unseen. Focus moves only when the dock had it or its own button was used: to Show after a hide, to the active tab
  after a show, to the new tab after a `+` pick; from the composer it stays put.
- Bringing a panel to the front clears the flag, opening one behind does not. That includes the agent's
  `dev3 show-artifact` on the task in view: a fresh artifact asks to be seen, even though the user did not ask.
- **Session** (`session-panel.tsx`, `builtin:session-panel`) opens behind on every dev3 task (`TaskWorkspacePane`), first and
  unclosable. It is read-only: what waits on the user, whether a turn runs, queued messages, and the
  branch's changed files (first 8, then a count; the file name kept, the folder cut first). A waiting row scrolls to
  the approval or question card and focuses the card itself, never Run or an option: one stray Space after the click
  must not run a gated call. Its files are what the task header last read (`branchStatusCache`, any compare ref), so
  the two agree and nothing polls twice; with nothing read yet it asks once, the header's way
  (`branchStatusRequest.ts`). It loads only while it is the tab on screen.
- A dev3 task's dock follows the pane at max(420 px, 42 %, pane − 1000 px) until the user sizes it, so from about
  1724 px the chat stops at 1000 px and the dock takes the rest. The formula has no step, unlike a 1900 px breakpoint. That width is kept under its own key
  (`dev3-conversation-dock-width`), written only by a drag that moved or by the keyboard; a double-click restores the
  42 %. The artifact dock's key is written on every change, so nearly every install already has one and the 42 % would
  never apply.
- **Narrow and wide panes (dev3 conversations only).** Under 1180 px, or where a pinned Explorer leaves under 920 px, the dock is a drawer over the chat,
  min(520 px, 62 %), with no resize handle. It starts closed and its open state lives in memory per task
  (`setTaskDockDrawerOpen`), apart from the Hide flag, so entering or leaving the drawer never flips the wide-screen choice. Show,
  ⌘\ and a panel the user asked for (`openTaskPanel(..., { reveal: true })`: a `+` pick, an artifact badge or toast
  click, a script or dev-server run, the palette) open it. **An agent's push never opens it over the chat** (ruling on
  the review of PR #2677): `dev3 show-artifact` fronts the tab in the closed drawer and puts a dot on the Show pill
  (`isTaskDockDrawerUnseen`), and only the user opens it. It never clears Hide either. A docked column keeps the old
  rule: any panel brought to the front shows it; Escape inside it, a pointer down or focus elsewhere in the pane close it
  (so a Session row that focuses a card in the chat also uncovers it). From 900 px of dock (1900 px of pane at the auto
  width) a `pinned` panel, Session, gets a 380 px column of its own: a second seat for the same live instance, and the
  strip carries the other tabs. Terminal tasks keep the side dock as it was: an artifact beside a TUI is not drawn
  over.
- **Since you left.** The Session tab opens with what the agent did while the user was away: the messages that said
  something (tool-only steps are not replies), the files it changed, the subagents it ran and the first line of its
  last reply. The marker is renderer-only (`src/mainview/harness/last-seen.ts`, localStorage `dev3-harness-last-seen`,
  200 tasks at most) and names the newest stored message the user had on screen, not a time, so a browser whose clock
  disagrees with the host still counts the same messages; the time is kept only for "away for". A visit counts from
  that message up to the newest one once the conversation loaded on arrival, so a reply watched live never joins it.
  A glance away that missed nothing keeps the visit; StrictMode's second mount keeps it too. The conversation view is
  keyed by task, so a switch in place never hands the next task this one's newest message as its bound. Nothing goes to
  `~/.dev3.0`. Every window and tab of one origin shares the map, the last to leave winning.
- **Conversation items as tabs.** Where the task has a dock, a tool row (bash, read, a change with its diff) opens as a
  tab of its own instead of expanding in place (`openHarnessItem`, `src/mainview/harness/item-tabs.ts`); without a dock
  it still expands inline. Each item is a task panel registered on demand by the task-panels built-in
  (`harness-item-panel.tsx`) and dropped with its data when its tab closes, so nothing reaches disk. The row
  re-publishes its props while its tab is open, so a running tool's tab follows it, and the row is marked
  (`aria-current`) while its tab is in front. Item ids start with `builtin:` but carry `foldable`, so they fold into
  More like extension tabs; a task keeps six at most, the oldest closing first. A keyboard open, or any open into a
  drawer, moves focus to the new tab, and Escape in the drawer returns it to the row. Every surface showing tool text
  passes it through `src/shared/visible-text.ts` (moved there from the host's approvals so the renderer can use it):
  one-line names escape every invisible code point, bodies escape bidi controls only, so a U+202E file name never
  reads reversed. An item tab is never remembered as the task's last pick, since it is gone after a reload.
  An item is keyed by its message and its call id (`ItemScopeContext`: `m:<entry id>` once stored, `run:<run id>`
  while streaming), because a provider may repeat a call id across turns. When pi stores the streaming message, the
  view moves an open live tab to the stored key in place (`carryLiveItemTabs`, `replaceTaskPanel`), and a row opened
  inline stays open the same way. The swap remounts the tab and its panel, so focus on either moves to the new tab.
  A live tab whose call never got stored (the turn failed or stopped first) says "No result" after the next
  transcript read, unless its run still runs (`settleLiveItemTabs`). The transcript has no run ids, so a run owns
  the assistant messages stored from its start up to the next run's (`run-scope.ts`). Starts come with every read
  from the ledger's `run-start.at` (`runStarts`), written before pi sees the prompt, so a view remounted after a task
  switch still knows runs that started or ended while it was away; both clocks are the host's. Only a transcript
  read carries or settles, never the loading render, and a settled tab never moves. That bounds the live-row dedup, so a call id an
  earlier turn used still shows while it runs, and the carry, so a tab never lands on another run's row. A tab on a
  row an edit replaced keeps the old branch's content, like any removed row. Two calls with one id inside one turn still share a tab, as the live tool state does. A subagent card is an item too, keyed the same way by the parent's call id, which
  exists before the child starts. Never by `subagentId`, which old sessions repeat and which is unknown until the
  child starts. Its tab reads the child's steps itself and opens them in place (`InlineToolsContext`), so a step
  never spawns a tab of its own.
- **Decision dock.** A waiting `ask_user` question and a non-expired parked batch leave the stream for a section above
  the composer (`src/mainview/harness/DecisionDock.tsx`), not for the task dock: an answer belongs next to the box it
  is typed in, and a drawer closed on a 13-inch pane would hide it. One shows at a time, a tab each when two wait; the
  stream keeps a one-line marker that fronts it. It never takes focus on its own; deciding one moves focus to the
  next, or to the composer. Session's waiting rows front it through `showDecision`, with the DOM lookup as a fallback.
  Answered questions and expired batches stay inline as records.
- The copy says "Panels" / "side panels", never "Inspector": the UX bible already uses that word for the task info
  panel.

## Risks

- The hidden flag is global, like the file explorer's mode: hiding on one task hides every task's dock.
- The drawer has no scrim and no focus trap: the chat stays live under its edge, and Tab can leave it (which closes it).
- The away marker is per origin: windows and tabs of one origin share it (two writing at once can drop an entry), the
  desktop app and a remote browser each keep their own, and a crash that skips `pagehide` leaves the older marker.
- An item tab lives only as long as the page: a reload closes it, like every open dock tab.
- ⌘\ is claimed on every task route, terminal tasks included, where it also hides the artifact panel.

## Alternatives considered

- A separate inspector column inside `HarnessConversationView`: a second side surface next to the dock, two resize
  handles, two tab hosts.
- Hidden per task: the user's intent ("give me the room") holds across tasks, and a per-task flag needs storage keyed by
  task that nothing ever cleans up.
