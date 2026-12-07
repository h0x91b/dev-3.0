# Focus time for board work, artifact frames and reading pauses

## Context

After `focus-time-from-renderer-heartbeats`, "your time" still missed three common kinds of work. Time on a project with no task open (the Kanban board, project terminal, project settings) was dropped because `shouldCreditFocus` required a `taskId`. Input inside an artifact iframe never reaches the parent window, so a remote tab reading an artifact went idle. And the 60s idle threshold cut off anyone reading a diff or watching agent output without touching the mouse.

## Decision

- `shouldCreditFocus` credits any focused client with a `projectId`; `taskId: null` means board time. `FocusTracker` buffers it under `project:<id>` and flushes it through `data.addProjectFocusMs` into a new `~/.dev3.0/project-focus.json` (`{ [projectId]: { focusMs, focusByHour } }`), never into `Task.focusMs`. `getProductivityStats` returns it as `projectFocus` for known projects, and `computePeriodTime` adds it to the total and to that project's focus, clipped by hour like task focus.
- `composeArtifactDocument` injects `inputScript()`: trusted `keydown`/`input`/`pointerdown`/`pointermove`/`wheel` inside the frame post `dev3-artifact-input` over the artifact channel, at most once a second. `TaskArtifactViewer` records it with `artifactInputSeen`, and the heartbeat carries it as its own `artifactInputIdleMs`, apart from the window's `inputIdleMs`. `shouldCreditFocus` uses it only where host HID idle is unknown (remote tabs, Linux/Windows); on macOS HID already sees real input in the frame.
- `rawLoadProjectFocus` normalizes every entry (finite positive `focusMs`, object `focusByHour`, positive hour values) and drops non-object entries, since every installed version reads the file and one bad entry would otherwise throw in `computePeriodTime` and in every flush.
- `IDLE_THRESHOLD_SEC` goes from 60 to 180.

## Risks

- A walk-away with the window still focused now credits up to 3 minutes instead of 1.
- Artifact pages are untrusted: their script can post `dev3-artifact-input` itself, every second. `artifactInputSeen` only takes it while a viewer is open and the page is visible, and stamps the current time. On macOS desktop it is ignored, since HID idle decides. On a remote tab or off macOS a forging artifact can keep a focused, visible page counted as active with nobody there; that inflates a local stat only.
- `project-focus.json` is a new file. Older app versions ignore it, so nothing breaks, and their board time is simply not recorded.
- Board time is not in `dev3 stats productivity` (a per-task listing) and does not add a project to the per-project table unless the project completed something in the period, which is how task focus already behaves.

## Alternatives considered

- **`Project.focusMs`/`focusByHour` in projects.json**: a per-minute rewrite of a file many pollers read, and an hour map that grows with the project's life and travels with every project list sent to the renderer.
- **A synthetic stat event per project**: would be counted as a task by everything that iterates events.
- **A longer threshold only when a task or artifact is on screen**: more state for the same practical result. One threshold is easier to reason about.
- **Treating a focused artifact iframe as active**: a cursor left on a report would count forever on remote tabs, which have no host HID to cap it.
