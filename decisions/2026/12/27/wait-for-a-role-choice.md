# A subagent whose role has nobody chosen keeps its question open

## Context

On 2026-12-27 a parent agent stopped two waiting Workers about 10 seconds after they asked who should run them. Stopping the last waiting job removes the question, so the picker closed while the user was choosing. The text dev3 gave the parent invited this: stop it if the work should not wait, and do it yourself.

## Decision

The text in `src/bun/harness/subagents.ts` (`WAITING_RULES`) now separates two waits. With nobody chosen for a role (Worker, Scout or Vision), the parent waits while the work is needed, goes on with independent work, and stops the subagent only if the work becomes unnecessary or the user asks. For other waits the old rule stays: a parent that cannot wait stops the subagent first. Some of them end by themselves once a subscription can do the work; choosing who replaces a failed subagent does not, so the text no longer promises it for all. The 10-minute reminder says the same.

## Risks

- This is guidance. A model may still stop the subagent, and the question then closes.
- With the user away, needed work waits until they answer. The reminder after 10 minutes calls them once more.
- When the reason changes from a missing role to an account at its limit, the parent hears it only with that reminder, and not at all if the reminder has already come.

## Alternatives considered

- **Block the parent's stop while the user edits the question:** the user chose the text change; a block would need its own rules for urgent stops.
- **A longer timer:** no timer closed the question.
