# Children request their own completion; the coordinator asks only for leftovers

> Superseded in part on 2026-12-23 by `decisions/2026/12/23/remove-lean-protocol.md`: there is no lean launch any more, so a launch that injects the protocol carries both halves.

## Context

The coordinator brief from #2787 said "Request one approval dialog yourself for all accepted, ready children together" and "A worker's no-self-close brief doesn't bind you". Coordinators read that as the normal way to finish a child and told every worker not to close itself. A worker treats a coordinator's message as the user's word, so after its PR merged it refused the ordinary completion request that dev3 was prompting it for.

## Investigation

No shipped text ordered a no-self-close brief; the two sentences above only implied one. The worker side already said "Gate met → run it yourself", and the merge notices in `src/shared/agent-message-envelope.ts` already avoid a second request. A coordinator's brief is frozen in its task description when the role is set, so a fixed `COORDINATOR_PROMPT` alone never reaches one that already runs.

## Decision

`coordinatorPrompt` (`src/shared/types/prompts.ts`) says children request their own completion, forbids blanket holds, and limits the coordinator's own batch to eligible children that stopped without asking. It skips one still working or whose request or merge offer is pending, declined, timed out or unclear. The `/dev3-coordinator` skill interpolates that constant.

The shared protocol (`src/shared/agent-skill-content.ts`) carries both halves, because every agent family and the dev3 Agent read it. The coordinator half sits in the section on starting other tasks, so an opt-in lean launch meets it only when it opens the full protocol before delegating; the lean body has no room under its 45% limit. A coordinator is told that this wins over a role brief that mentions "no-self-close". A worker is told that a blanket "don't close it" from a coordinator does not bar an ordinary request, which only asks. `buildHandoffMessage` (`src/bun/agent-launch-handoff.ts`) adds one sentence of the worker half to the first message of a task an agent launched.

When rules conflict, the order is: a hold the user set (relayed ones included), then the shared protocol, then the saved role brief. Manual completion, the preservation gate, and a named check or report still due all still stop the request. `--force` still needs the per-task opt-in. No approval code changed.

## Risks

- A saved brief and a custom one in Settings keep their old text. Only the protocol beside them corrects it. Re-running `/dev3-coordinator` prints the brief in effect, so with a custom brief it prints that one.
- Cursor and OpenCode get the protocol only in a fresh launch prompt, and Gemini only from its skill file, so a resumed session there keeps the old reading until the skill is read again.
- A worker tells a relayed user hold from a coordinator's own by the wording. A coordinator that relays one without saying it is the user's may see the worker ask anyway; the user then declines.
- `COORDINATOR_PROMPT` is one character under its cap. The room came from existing prose in the brief and the protocol, not from raising a cap.

## Alternatives considered

- **Fix the coordinator brief only.** Running coordinators and custom briefs would keep producing holds.
- **Rewrite saved descriptions at startup.** It edits user data and cannot tell a customised brief from an old default.
- **Let the coordinator be the only requester.** One dialog for many tasks, but every finished task then waits for a coordinator that may be asleep.
- **A host-side guard on brief text.** New machinery that would have to guess intent from prose.
