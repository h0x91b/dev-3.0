> Amended on 2026-12-23 by `decisions/2026/12/23/claude-usage-measured-per-session.md`: a drop with an unchanged deadline is accepted when the session's own history proves a new response. The rule below now applies only to readings without that proof.

# Order Claude usage by reset time

## Context
Claude sessions can report different usage for the same login. Auto and the usage panel share the account dump.

## Investigation
A full five-hour window appeared nearly empty and then full again before the reset. Claude supplies the reset time but no measurement timestamp. The wrapper timestamps receipt.

## Decision
In `src/cli/commands/statusline.ts`, serialize account writes with `withFileLock`. For each active five-hour and weekly window, prefer the later reset, then the higher usage. The monitor checks the login digest before attribution and applies the same rule in capture order across files for one login. A fully rejected replay keeps the previous timestamp. Task dumps stay raw. Only the account dump carries a local digest of the OAuth account and organization so changing a known login starts fresh.

Explicitly setting `CLAUDE_CONFIG_DIR=~/.claude` selects `~/.claude/.claude.json`. The wrapper keeps this reading separate from the default login in `~/.claude.json`. The usage scope requests this distinction explicitly so the picker still follows the launcher’s pin policy.

If a project login becomes unreadable, the monitor matches the saved digest against registered Claude subscriptions so Auto still sees their exhausted quotas. API profiles never match. A known login change invalidates the dump before attribution.

## Risks
A genuine downward correction with the same reset time stays hidden until rollover. Two unidentified readings still rely on folder identity. An unreadable identity leaves the existing quota in force until reset or a confirmed login change. A project pin without a verified owner keeps its own directory key. A legacy dump has no identity proof, so its first merge relies on the folder.

## Alternatives considered
Receipt order lets a stale session reopen an exhausted account. Holding a full account until wall-clock expiry misses manual resets that move the deadline forward.
