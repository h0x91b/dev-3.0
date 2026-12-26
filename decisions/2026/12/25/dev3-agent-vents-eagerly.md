# dev3 Agent vents eagerly, and a vent says which dev3 wrote it

> Superseded in part by `decisions/2026/12/26/dev3-counts-its-own-failures.md`: every agent now gets one short vent section, read-only subagents name problems in their answer, and a vent may also carry the kind of failure it reports.

## Context

`dev3 vents` worked, but agents rarely used it: the protocol framed a vent as an exception, at most once per message. Subagents had no instruction at all. The vents that did arrive did not say which version they were about, and about 50 of 70 described one bug.

## Decision

- **dev3 Agent has its own section** (`SKILL_VENT_HARNESS`): venting is expected, at the moment of the problem, one per problem, up to 3 per user message, under 120 words in a fixed shape. Terminal bodies keep their text, because they have no room under the Windows command-line cap. A subagent with a shell gets `SUBAGENT_VENT_RULE`; read-only roles have no shell, so they get nothing.
- **Two facts are added**, which ends the zero enrichment of `decisions/2026/06/15/agent-vent-feedback.md`: the app version and the agent family. The CLI reads the family from the proof that only dev3's harness puts in the environment, and sends one of two fixed words, never the proof. The host accepts nothing else.
- **The text is redacted.** `redactPaths()` moved to `src/shared/` and runs over the title and the body. It also learned that a home folder alone ends in the user's name, and to cut `~/`, `/root`, `/mnt` and `/Volumes` paths; telemetry gains the same.
- **Repeats are named, not refused.** The reply lists vents of the last 30 days that share at least two telling words and half of the shorter title. The rule was tried on the 70 real titles.

Files still stay on the machine, and nothing is pruned.

## Risks

- A chat that asks before every command would show a card for each vent, so the agent is told not to vent there. Such chats stay quiet until `dev3 vents` passes the approval gate by itself.
- The list comes after the file is written, so each new conversation can still add one repeat of a known bug.
- Redaction catches paths and addresses, not a bare project name. That still depends on the agent.

## Alternatives considered

- **Refuse a similar vent**: a word match is too rough to throw away a report.
- **Send the task or chat, and let the host work out the family**: it would put an identity into an anonymous request.
