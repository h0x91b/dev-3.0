# Remove the lean protocol

## Context

The lean protocol (`decisions/2026/10/02/lean-protocol-opt-in.md`, h0x91b/dev-3.0#1892) was an opt-in experiment: inject about 12 KB of rules instead of about 27 KB and leave the rest in a file for the agent to read. Its record made an evaluation the condition for changing the default. No evaluation was recorded, and its author does not use it.

## Decision

Remove it whole: the Settings toggle, the `leanAgentProtocol` setting, `DEV3_LEAN_PROTOCOL`, the lean bodies and the skill text that explained them. A launch that injects the protocol now always injects the full one for its task mode; which launches inject it does not change. A `leanAgentProtocol` key left in `settings.json` is ignored, and dropped the next time settings are saved; `DEV3_LEAN_PROTOCOL` has no effect, so nothing is migrated. Old `*-lean.md` files under `~/.dev3.0/data/agent-prompts/` stay where they are.

## Risks

An install that had it on gets about 15 KB more protocol per launch, which matters only to a small-context model. The toggle sent no telemetry, so the number of such installs is unknown.

A resumed OpenCode or Cursor conversation that started lean keeps that text, because those two get the protocol only in a fresh prompt. The full-protocol file it names stays on disk but is no longer refreshed by launches.

## Alternatives considered

- Keep the environment flag and drop only the toggle: keeps the second composition of the protocol, its size limit and its tests, which are the maintenance cost.
- Make lean the default: an agent can skip a rule it never read, and no evaluation shows equal quality.
- Shorten the one protocol everyone gets: still open, and it helps every launch instead of an opt-in few.
