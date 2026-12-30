# Share the stable start of the agent prompt across checkouts

Partly superseded on 2026-12-30 by `decisions/2026/12/30/keep-agent-instructions-whole.md`: accepted instruction files reach the prompt in full, not as excerpts.

## Context

The install path and the checkout path in every project instruction header came before content that could be identical across worktrees. Each unnecessary tool round or worker also has to process its own context. A stable prefix alone cannot guarantee a cache hit.

## Decision

`base-prompt.ts` applies the same rules at startup and on a planned restart. Render checkout paths relative to cwd, list skills by name and description when `skill_load` supplies the path on demand (even for oversized skills), and put the engine README path after cwd. The tool for targeted edits is a choice, not required; batching still applies.

On Anthropic's own Messages endpoint, split pi's final cached system block just before cwd, leaving its existing cache marker on the shared text. Keep the identity, tools and conversation markers unchanged, including on the separate request that files a reply. Other providers keep their native cache policy and session identifiers.

`instruction-files.ts` limits each AGENTS.md or AGENTS.override.md excerpt to 64 KiB after filtering. The notice says the omitted rules remain binding and directs the agent to read the rest before acting. Send the section whole rather than revoking rules when a path disappears or either version is an excerpt. The separate 512 KiB read safeguard for global instructions remains.

## Work and verification

`subagents.ts` keeps the existing research rule but recommends writing code in the parent unless asked or there are substantial independent parts. One or two workers is guidance, not a concurrency cap or a change to the user's model, account or payment settings. `base-prompt.ts` favors short edits, focused checks while work is in progress and required verification once the change is coherent.

## Bash output

`patches/pi-coding-agent@1.7.0.patch` lowers the bash accumulator limit to 32 KiB only after a successful exit, before `finish()` decides whether to save the log. Its public factory has no such option. Cutting the returned text afterwards would lose output between 32 and 50 KiB without a recovery file. Failures, timeouts and aborts keep pi's original 50 KiB / 2,000-line tail.

`bash-output.ts` reads bounded windows from the saved log, giving the start and middle up to a quarter each and the end everything left. Only the final answer to the model is sampled. Failed reads and invalid UTF-8 fall back to pi's bounded tail: replacement characters could otherwise triple the byte count.

## Risks

An oversized file needs a follow-up read. Old conversations can receive a one-time section update. Different tools, rules or providers can still prevent reuse; offline payload tests prove the common prefix, not a cache hit.

## Alternatives considered

Moving global rules after the project would change precedence. Sharing a session ID could mix provider session state across chats, and adding an extra cache marker risks exceeding the provider limit.
