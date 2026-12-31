# Reviewer takes the chat's model and a fresh perspective

## Context

The existing roles only differed in tools and routing. Reviewer was already a popular example of a user-defined name, including for kinds that can write files.

## Decision

- `builtin:reviewer` unambiguously selects the built-in role. A plain Reviewer resolves to the user's kind first, including on restart. A colon cannot occur in a kind name.
- `defaultRoleChoice` defaults Reviewer to `inherit`, not `lower`: keep the calling turn's account, model and effort without upgrading a small model. Give it an independent session and an explicit tool list: reads and bash, not edit or write.
- Global Settings shows the same role prompt that `subagentRequest` adds to a built-in child's preamble. Only that child gets the user's addition, from `harness-subagent-instructions.json`. Old versions never write this file. A custom kind retains its own instructions instead of receiving those of the role that supplies its tools.

## Risks

Bash is not a read-only sandbox: a command could change files or publish something. Reviewer is instructed not to, inherits approval checks, and is not labelled read-only. The parent is told to reserve it for requests or risky handoffs because the chat model may cost more.

## Alternatives considered

Reserving Reviewer retroactively could silently change a user's chosen tools, model or payer. Putting additions in the parent tool schema would expose them to unrelated tasks and invalidate the prompt cache.
