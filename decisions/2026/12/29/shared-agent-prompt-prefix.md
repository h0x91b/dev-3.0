# Share the stable start of the agent prompt across checkouts

## Context

The install path and the checkout path in every project instruction header came before content that could be identical across worktrees. Each unnecessary tool round or worker also has to process its own context. A stable prefix alone cannot guarantee a cache hit.

## Decision

`base-prompt.ts` keeps pi's section order and rule precedence. Render checkout paths relative to cwd, list skills by name and description when `skill_load` supplies the path on demand, and put the engine README path after cwd. The tool for targeted edits is a choice, not required; batching still applies.

On Anthropic's own Messages endpoint, split pi's final cached system block just before cwd, leaving its existing cache marker on the shared text. Keep the identity, tools and conversation markers unchanged. Other providers keep their native cache policy and session identifiers.

`instruction-files.ts` limits each AGENTS.md or AGENTS.override.md excerpt to 64 KiB including notice, after filtering. This bounds prompt bytes, not pi's initial disk read. The separate 512 KiB read safeguard for global instructions remains.

## Work and verification

`subagents.ts` keeps the existing research rule but recommends writing code in the parent unless asked or there are substantial independent parts. One or two workers is guidance, not a concurrency cap or a change to the user's model, account or payment settings. `base-prompt.ts` favors short edits, focused checks while work is in progress and required verification once the change is coherent.

## Bash output

`patches/pi-bash-output.patch` passes 32 KiB to pi's existing output accumulator for bash only. Its public bash factory does not expose this option. Cutting the returned text afterwards would lose output between 32 and 50 KiB without a recovery file. The separate structured output for programs and the read tool keep their limits.

`bash-output.ts` reads bounded windows from the saved log, giving the start and middle a quarter each and the end half because failures usually come last. Only the final answer to the model is sampled. Failed log reads fall back to pi's tail.

## Risks

A rule past the limit needs a targeted read. Old conversations can receive a one-time section update. Different tools, rules or providers can still prevent reuse; offline payload tests prove the common prefix, not a cache hit.

## Alternatives considered

Moving global rules after the project would change precedence. Sharing a session ID could mix provider session state across chats, and adding an extra cache marker risks exceeding the provider limit.
