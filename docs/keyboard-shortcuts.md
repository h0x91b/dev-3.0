# Keyboard shortcuts

Press **⌘/** (**Ctrl+/** on Linux) inside the app — or open **Help → Keyboard Shortcuts** — to
see every shortcut in one panel (App + Terminal/tmux tabs). This page mirrors that panel.

The single source of truth is [`src/mainview/keymap.ts`](../src/mainview/keymap.ts); the overlay,
this page and the website all read from it.

<p align="center">
  <img src="screenshots/keyboard-shortcuts.jpg" width="800" alt="In-app keyboard shortcuts panel">
</p>

## App

| Action | macOS | Linux |
|---|---|---|
| Go to project (quick switch) | ⇧⌘K | Ctrl+Shift+K |
| Go to task (quick switch) | ⇧⌘J | Ctrl+Shift+J |
| Go to anything — projects + tasks | ⇧⌘L | Ctrl+Shift+L |
| Zoom out to the space board | ⇧⌘U | Ctrl+Shift+U |
| Command palette | ⇧⌘P / ⇧⌘Space | Ctrl+Shift+P / Ctrl+Shift+Space |
| Keyboard shortcuts panel | ⌘/ | Ctrl+/ |
| Agent traffic screen (beta — Settings → System → Advanced Experience) | ⇧⌘M | Ctrl+Shift+M |
| Play or pause the traffic replay (inside the traffic log) | Space | Space |
| Board view: Nth view / back to the previous one (on a board) | V then 1–9 / V then V | V then 1–9 / V then V |
| Help mode (explain this screen) | ⇧⌘/ | Ctrl+Shift+/ |
| Open current project/worktree in an app (picker) | ⌘O | Ctrl+O |
| Terminal immersive fullscreen | F11 / ⇧⌘F | F11 / Ctrl+Shift+F |
| Show or hide the side panels (task view) | ⌘\ | Ctrl+Shift+\ |
| Show or hide the file explorer | ⇧⌘E | Ctrl+Shift+B |
| Find in the focused terminal | ⌘F | Ctrl+Shift+F |
| Find in an HTML artifact | ⌘F | Ctrl+F |
| Find in an open file preview | ⌘F | Ctrl+F |
| Search the whole open chat with Bobr, dev3's built-in agent (also `/find` in its message box) | ⌘F | Ctrl+F |
| Go to your previous / next message (in a Bobr chat, its message box included) | ⌥⌘↑ / ⌥⌘↓ | Ctrl+Alt+↑ / Ctrl+Alt+↓ |
| Send a review comment to the agent (in the comment box) | ⌘Enter | Ctrl+Enter |
| Recall an older message of yours as an editable copy (Bobr message box, caret on the first line) | ↑ | ↑ |
| Step back toward your draft through recalled messages (Bobr message box, caret on the last line) | ↓ | ↓ |
| Edit your last message, or take back the last one you queued (in an empty Bobr message box) | ⌥⇧↑ | Alt+Shift+↑ |
| Stash the draft and clear the box; in an empty box, bring the newest stashed draft back (Bobr message box) | ⌃S | Ctrl+S |
| Stop Bobr's running turn; with a steer waiting, interrupt the current step and send it now (focus in its conversation) | Esc | Esc |
| Steer Bobr while it works: it reads your message after its current step | ↵ | Enter |
| Send your message, or queue it for after the run while Bobr works (Bobr message box with a draft) | ⇥ | Tab |
| Move a queued message up / down (focused row of the Bobr "Up next" tray) | ⌥↑ / ⌥↓ | Alt+↑ / Alt+↓ |
| Steer or send a queued message now (focused row of the Bobr "Up next" tray) | ⌘↵ | Ctrl+Enter |
| Preview a queued message's images and pasted text (focused row of the Bobr "Up next" tray) | Space | Space |
| Media viewer, video: previous / next frame (hold to keep stepping) | , / . | , / . |
| Media viewer, video: go to the start / end | Home / End | Home / End |
| Media viewer, video: back / forward 15 seconds | J / L | J / L |
| Media viewer, video: slower / faster playback | ⇧, / ⇧. | Shift+, / Shift+. |
| Media viewer, video: comment on the current moment | C | C |
| Media viewer: annotation tools on / off (marks the picture or the paused frame) | M | M |
| Media viewer, marker tool: point / box / ellipse / arrow (switches annotating on; ⇧-drag for a square or a circle) | P / B / E / A | P / B / E / A |
| Media viewer, marker tool: free-hand outline (switches annotating on) | D | D |
| Media viewer, free-hand: thinner / thicker line | [ / ] | [ / ] |
| Media viewer: undo the last marker of the comment being written | ⌘Z | Ctrl+Z |
| Media viewer: zoom in / out / toggle fit and fill (0 fills a tall or wide picture opened at the 2× limit, also while annotating or comparing) | + / - / 0 | + / - / 0 |
| Media viewer: compare two versions A/B (on / off) | V | V |
| Media viewer, comparing: side by side ↔ wipe / swap A and B | W / X | W / X |
| Media viewer, comparing video: hear A or B / loop 4 s around the playhead | S / O | S / O |
| Media viewer, 3D model: front / back / left / right / top / bottom | 1 / 2 / 3 / 4 / 5 / 6 | 1 / 2 / 3 / 4 / 5 / 6 |
| Media viewer, 3D model: fit to view / perspective ↔ orthographic (+ / - / 0 zoom and reset) | Z / O | Z / O |
| Media viewer, 3D model: rotate (add ⌥ / Alt to pan) | ⇧ + arrows | Shift + arrows |
| Agent requests dialog: previous / next waiting request | ← / → | ← / → |
| Split pane vertically / horizontally | ⌘D / ⇧⌘D | Ctrl+Shift+E / Ctrl+Shift+O |
| Zoom the focused pane (toggle) | ⇧⌘Enter | Ctrl+Shift+Enter |
| Swap pane with previous / next | ⇧⌘, / ⇧⌘. | Ctrl+Shift+, / Ctrl+Shift+. |
| Close pane / new tmux window | ⌘W / ⌘T | Ctrl+Shift+W / Ctrl+Shift+T |
| Focus the pane left / right / up / down | ⌘⌥← / ⌘⌥→ / ⌘⌥↑ / ⌘⌥↓, or ⌥⇧+arrows | Ctrl+Alt+← / → / ↑ / ↓, or Alt+Shift+arrows |
| Send the tmux prefix (⌃B) — rebind it to ⌘A to make ⌘A your prefix | ⌘B | Ctrl+Shift+B |
| Back / Forward | ⌘[ / ⌘] | Ctrl+[ / Ctrl+] |
| Previous / next live variant | ⇧⌘[ / ⇧⌘] | Ctrl+Shift+[ / Ctrl+Shift+] |
| Switch to project 1–9 (keep view); with Settings → Keyboard → "Number keys follow spaces" on, to space or standalone project 1–9. Pin any space or project to a key by clicking its ⌘N chip on the Dashboard. From Active Tasks or a task, opens that project's most recently used active coordinator task instead, if it has one, and its board if it has no running, visible active task | ⌘1–9 | Ctrl+1–9 |
| Switch to project 1–9 (flip view); same setting | ⇧⌘1–9 | Ctrl+Shift+1–9 |
| Cycle active tasks (this project / all) | ⌥Tab / ⌥⇧Tab | Ctrl+Tab / Ctrl+Shift+Tab |
| New task | ⌘N | Ctrl+N |
| Add project | ⌘P | Ctrl+P |
| New window | ⇧⌘N | Ctrl+Shift+N |
| Settings | ⌘, | Ctrl+, |
| Zoom in / out / reset | ⌘= / ⌘- / ⇧⌘0 | Ctrl+= / Ctrl+Alt+- / Ctrl+Shift+0 |
| Hard refresh | ⌘R | Ctrl+R |
| Toggle Repo (project terminal and files) / open Quick Shell | ⌘` / ⇧⌘` | Ctrl+` / Ctrl+Shift+` |
| Close dialog / step back (not inside a task) | Esc | Esc |
| Quit / Hide | ⌘Q / ⌘H | Ctrl+Q / Ctrl+H |

**Escape never leaves a task view.** Inside a task, Esc belongs to whatever runs in the terminal —
it is how you interrupt the agent — so the app does not step back to the board on it. Modals,
popovers and menus opened on top of a task still close on Esc, as everywhere else. Use ⇧⌘K, `G`
then `D`/`P`, or the breadcrumb to leave a task.

### In a browser (`dev3 remote`)

Two rules shape the keymap there, and both are enforced in
[`src/mainview/keymap.ts`](../src/mainview/keymap.ts):

- **The browser keeps some combos** — ⌘W, ⌘T, ⌘N, ⌘1–9, ⌘0, ⇧⌘J, ⌘⌥←/→, F11, zoom, refresh — and a page
  cannot cancel them. Those bindings do not fire in remote; the panel shows the alternative instead
  (`G` then `1–9` for projects, `G` then `0` for Operations, `C` for a new task, `⌃B x` / `⌃B c` /
  `⌥⇧←/→` for panes, ⇧⌘K then `Tab` for Go to task). **⇧⌘Space always opens the Command Palette**, and every action is a command — so nothing is
  out of reach even where a combo is lost.
- **The shell keeps `Ctrl`** — on Windows and Linux the app modifier is Ctrl, and `^D`, `^W`, `^K`,
  `^[` belong to whatever runs in the terminal. No app shortcut fires while a terminal has focus
  there, and the pane keys sit on `Ctrl+Shift` instead, as in every terminal emulator.

**Fullscreen in a Chromium browser lifts the first rule entirely:** the app calls
[`navigator.keyboard.lock()`](../src/mainview/keyboard-lock.ts) and ⌘W/⌘T/⌘1–9 become the app's
again, so the desktop keymap works verbatim. Escape is deliberately left to the browser so a single
press still leaves fullscreen. Safari and Firefox do not implement the API — there the alternatives
above are the whole story.

## Terminal

On a task whose terminal runs on the **tmux** backend, multiplexing uses tmux's `⌃B` prefix
bindings — see the **Terminal (tmux)** tab in the in-app panel for the current set. They are
defined in [`src/bun/tmux/config.ts`](../src/bun/tmux/config.ts). The one prefix-free binding is
**⌥⇧ + arrows** (Alt+Shift), which selects the pane in that direction; plain **⌥ + arrows** and
**Ctrl + arrows** are deliberately left alone so the shell and agent TUIs keep word motion. A task on the **native**
backend has no tmux and therefore no `⌃B` prefix; its panes are driven from the app's own
controls (and, for agents, `dev3 pane`). The pane-focus shortcuts above work on both backends, ⌥⇧ + arrows
included — dev3 dispatches that alias itself, so a native task answers it exactly like tmux.

tmux never sees ⌘, so it cannot be a tmux prefix. The **Send the tmux prefix** shortcut is the
way around it: it types ⌃B into a focused tmux terminal, and only there — rebind it to ⌘A and ⌘A
is your prefix in the terminal while staying Select All in every text field.
