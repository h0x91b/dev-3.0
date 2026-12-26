# dev3 counts its own failures and asks for a vent inside them

## Context

An audit of real chats found 64 events worth a vent and 1 vent. Agents do not notice dev3's failures, or do not think of reporting them, and louder prompt wording had not helped.

## Decision

- **Counters.** `~/.dev3.0/failure-counts/<day>.jsonl` counts failed CLI commands (one `exit` listener), failed tool calls of dev3 Agent, subagents that ended at their time limit or went silent, and the text dev3 adds to its chats. It never leaves the machine and is not telemetry.
- **Append-only.** Many processes write at once, so each write is one appended line of increments and the reader adds them up. The harness buffers for a turn (five minutes at most); the CLI writes only when it failed. The daily housekeeping folds days older than yesterday into one line per version and removes those past 90 days.
- **Fixed words only.** A key is built from lists in `src/shared/failure-counts.ts` or the CLI's command registry. A name that is not listed becomes a bucket (`unknown`, `extension-or-mcp`, `section-other`).
- **Not failures:** the user's own no, a pending approval, a check that reports a problem (`doctor`, `extension status`), and an agent's failed shell command or edit.
- **Reminder.** One line inside the failed result, once per kind and chat, unless a vent of the last 14 days names that kind. It is left out for wrong flags and invalid arguments, which are counted, and where commands wait for approval. `--kind` in it ties a vent to its counter. A hashed empty file in the temp folder remembers what a chat was told, because the CLI has no memory between calls.
- **Prompt.** One vent section for all agents, about 700 characters, for what no counter sees: contradictions, missing features, noise. A read-only subagent has no shell, so it writes `dev3 problem:` in its answer.

## Risks

- A worker that crashes loses the counts of its running turn, at most five minutes of them.
- A documented refusal and a real bug can share exit code 1, so the reminder says "if dev3 is at fault".
- A vent without `--kind` counts in the total only, and silences the reminder only when its title names the command or tool.

## Alternatives considered

- **One counter file rewritten under a lock**: a lock for every failed command, and a crash between read and write loses a day.
- **Counters in the app**: the CLI fails most often when the app is not there.
- **A question at the end of the work**: an extra turn, and it invites invented complaints.
