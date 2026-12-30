# Keep accepted agent instructions whole

## Context

An approval rule at the end of a long AGENTS.md could be replaced by an instruction to read the rest. The rule would reach the model only if it made another tool call.

## Decision

Pass accepted global and project instructions to the prompt in full after trust checks and removal of dev3's terminal-only block. Keep the original 512 KiB global file refusal. When replaying stored sections, neither a previous excerpt nor a change of project path is evidence that a rule was revoked.

## Risks

Long instruction files cost more prompt space. Their content is part of the user's instructions, not optional reference material.

## Alternatives considered

A stronger notice still leaves the model responsible for discovering a rule before acting. A fixed prefix or a sampled file cannot guarantee that the relevant rule is included.
