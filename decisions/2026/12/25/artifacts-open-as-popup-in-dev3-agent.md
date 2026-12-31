# In a dev3 Agent task an artifact opens as the popup

Focus return superseded on 2026-12-31 by `decisions/2026/12/31/bobr-popup-focus.md`: the shared trap and interrupted draft own it, not a viewer-specific fallback.

## Context
User request: a side panel beside dev3's own chat makes no sense, an artifact there should open large at once. The dock beside that chat is 400 px wide by default, and on a laptop it is a closed drawer, so a published artifact was not visible at all. `openArtifactsInPopup` is one global switch and means "terminal agents too".

## Decision
- **The main agent decides** (`isDev3Variant(task)`). dev3 Agent: the existing popup. A terminal agent, also with dev3 chats beside it: exactly as before. The push carries `dev3Agent`, because the task may not be loaded when its toast is clicked. Live Artifacts are entries of the same viewer and follow the same rule.
- **A new stored choice, `dockDev3AgentArtifacts`.** Absent or false = popup. `openArtifactsInPopup` is not read for these tasks, so an old explicit "panel" cannot hide the new default. The viewer's **Move to side panel** / **Open as popup** button writes it, for every dev3 Agent task, and it is respected from then on. It sits beside Close, outside the scrolling toolbar: in a 400 px panel it was clipped.
- **An arriving popup waits** (`artifact-popup-gate.ts`): 15 s without typing or clicking and no agent dialog (the rule for unsolicited dialogs), plus no popup, menu or viewer open, and no question being answered (focus, a pick or unsent words in the question dock). It stays unread meanwhile. If the user leaves the task or the window first, it becomes the usual toast. A new version of an open artifact updates in place without waiting.
- **The popup takes the keyboard and gives it back**: to the field that had it, caret and draft kept, else the composer. Escape pressed inside the document reaches the viewer through a new frame message, unless the report used the key. Both only in dev3 Agent tasks, so terminal tasks do not change.
- **It belongs to its task.** When another task comes on screen it waits hidden, like the docked panel (`docked-artifact-waits-offscreen.md`).
- **Phone width is unchanged**: popup at once, no wait, no focus change, no move button.
- The freeze recovery (`enable-artifact-popup-after-a-frozen-session.md`) also clears the docked choice, once; docking again after it counts as the user declining.

## Risks
Someone who never pauses for 15 s sees only the unread Artifacts button. A question left with a typed, unsent answer holds the popup until it is sent or cleared.

## Alternatives considered
- Turning `openArtifactsInPopup` on for everyone: changes terminal tasks.
- Reading an explicit `openArtifactsInPopup: false` as "panel here too": the user would not get the popup he asked for.
- Moving it per artifact, not remembered: he would repeat the click every time.
- A toast instead of waiting: it asks for a click for something that should open by itself.
- A second row in Settings: the button on the viewer already is the control; the existing row's text now says so.
