Partially superseded on 2026-12-27 by `decisions/2026/12/27/wait-for-a-role-choice.md`: while nobody is chosen for the role, the parent waits instead of stopping the subagent and doing the work itself.

Partially superseded on 2026-12-26 by `decisions/2026/12/26/subagents-take-auto-by-default.md`: at a limit a subagent moves to another subscription by itself, and waits only when none has room. "Never on another account" now holds only for an account the user keeps to.

# A subagent that waits for the user's choice says so, and the wait can end by itself

## Context

On 2026-12-25 four subagents of two chats never started. Their role's Claude account had just read 100% of its 5-hour window, so the router asked which account should run them. The question was in the dock and the card was in Has Questions, but the strip said "Getting ready", the parent read "is starting" and later "still at work", and no time limit runs before a subagent starts. The work stood still for over an hour.

## Investigation

- The ask came from `settle` → `question` with `limit`: `spentUntil` took any window at 100% as "the account refuses". The same account answered over 100 later requests of those chats.
- Claude says separately whether the plan paid for a reply. `anthropic-ratelimit-unified-status` is `allowed` or `allowed_warning` inside the plan. Past it, a reply served on paid extra usage has `rejected` with an allowed overage status, or names the overage as in use. Read from Claude Code's own header handling; dev3 kept none of it, so which of the two the incident was cannot be told.
- Nothing looked at the account again, so the wait outlived the limit's reset.

## Decision

- **Full is not spent while the plan serves.** A window at 100% whose reply was served within the plan is marked `served` and does not count in `spentUntil`. A reply paid as extra usage gets no mark: the user is still asked, because subagents must not spend money nobody agreed to.
- **The wait has a state of its own**, `choosing`, in the call's answer, the "still at work" list, the strip and the details. The call waits up to 2 seconds for the route, so its answer is true.
- **The parent is told at once and once more after 10 minutes** (`subagent-waits` in the ledger). Both wake an idle parent. The second also calls the user again. Neither chooses anything.
- **The account the user chose is looked at every minute** while a subagent waits because it could not work. Once it works, the subagent starts on it. Never on another account.
- Stopping a waiting subagent closes its question and takes the badge down.

## Risks

- The headers are undocumented. Without a status header a full window counts as spent, as before.
- A parent that does the work itself and forgets to stop the subagent may see it done twice; the notice tells it to stop it first.

## Alternatives considered

- **Move to another subscription at a limit:** the user rejected it (`one-subagent-account-per-provider`).
- **End the subagent after a time limit:** the user may answer later, and the work would be lost.
- **Never ask at 100%:** extra usage would then be spent unasked.
