# Agent launches start without the user

## Context
On 2026-12-27 seven launches asked for between 05:03 and 05:55 were each withdrawn after 13 minutes, although auto-approval was 30 s and a dev3 window was open. The user was asleep.

## Investigation
The app log shows the only page as `visible: false` all night, with its own 2 s reports up to 27 minutes apart: WebKit had all but stopped it. No request logged that its dialog reached the screen. The rule from `decisions/2026/12/22/host-option-probe-holds-agent-dialogs.md`, that a launch no client has drawn is not auto-approved while a client is connected, then held every one until its CLI gave up. The day before, the same launches started at their deadline: that rule was not in the build yet. A viewer or another dialog left open on a visible page blocks the same way.

## Decision
Two times, both for launch-kind requests only, decided on the host (`autoApproveWhenDue` in `src/bun/agent-requests.ts`):

1. **The auto-approve time** also applies when nobody can be looking. `userAwaySince()` (`src/bun/renderer-watchdog.ts`) says since when: every client's page is hidden, or has not beaten for 8 s, or has had no input for 3 minutes. The launch starts once the auto-approve time has passed since both the request and that moment. A hold sent by a page does not stop it.
2. **A time limit** (`agentLaunchLimitMinutes`, 5 minutes by default, 0 = none) counted from the request. At the limit the launch starts whatever the user is doing, behind any other dialog, without opening its own; a toast says so when a user was there and no dialog had opened. A dialog already on screen counts down no further than the limit.

A limit shorter than the auto-approve time gives way to it, and with auto-approval off there is no limit. A dialog the user touched never starts by itself. Each request keeps its own clocks, so a batch does not wait for its head. Secrets, completion, cancel and reset have neither time.

The CLI waits at least two minutes past the longer of the two times. If it still runs out, it asks the app (`approvals.list`) and says whether the dialog was touched, shown or never shown.

## How "away" is known, by platform
| | Input on this computer | Page |
|---|---|---|
| macOS | `CGEventSourceSecondsSinceLastEventType`, no permission needed | visibility, input age, silence |
| Windows | `GetLastInputInfo` | the same |
| Linux | none: X11 needs an extension library, Wayland has no common call | the page alone |
| Remote tab | never used: that keyboard is not its user's | the page alone |

On Linux a user working in another app with a dev3 window in view counts as away after 3 minutes without input in dev3. That matters only when something keeps the dialog off the screen.

## Alternatives considered
- **System idle time alone.** Misses a hidden window on a computer in use, says nothing on Linux, and is wrong for a remote tab.
- **Page visibility alone.** The page reports it well everywhere, but a visible page with a viewer left open overnight still looks like a user.
- **Show the dialog from a hidden page, or keep that page awake.** WebKit decides how often a hidden page runs, and a dialog drawn there is seen by nobody.
- **Go back to approving every unseen launch at its deadline.** Brings back starts while the user types 30 s into a sentence.

## Risks
A video longer than 3 minutes watched full screen without touching anything counts as away. The launch then starts at the user's own auto-approve time, which is what he set for an unanswered request.
