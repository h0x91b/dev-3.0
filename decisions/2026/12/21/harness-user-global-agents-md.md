Partly superseded on 2026-12-21 by `decisions/2026/12/21/harness-loads-claude-code-files.md`: a checkout `CLAUDE.md` beside an `AGENTS.md` now loads, and the user block also carries `~/.claude/CLAUDE.md` and its rules.

# The harness reads the user's ~/.agents/AGENTS.md itself

## Context

A native dev3 Agent got the project's `AGENTS.md` and skills but never the user's global `~/.agents/AGENTS.md`. pi's only "global" context file is `<agentDir>/AGENTS.md` (`loadProjectContextFiles`), and a harness turn's agent dir is dev3's account dir under `~/.dev3.0/harness-accounts/`, so the user's file was never discovered. pi also follows any symlink a checkout's `AGENTS.md` is, so a branch could point it at a host file and have that file sent to the model, and it de-duplicates context files by path string only.

## Decision

`src/bun/harness/instruction-files.ts`, wired in `startHarnessTurn` (`turn.ts`), the one entry for every harness turn: task conversations, coordinators, added agent tabs, resumes and subagents.
- `readUserGlobalInstructions` reads `$HOME/.agents/AGENTS.md` every turn through `realpath` (relative, absolute and directory links), opened `O_NONBLOCK` and checked with `fstat` on the descriptor: missing, broken, cyclic, unreadable, oversized (512 KiB), directory, FIFO and device files are skipped, never awaited. dev3's own `<!-- dev3:start -->` block (written by `installAgentsMd` for terminal agents) is cut, since it sends the agent to the terminal skill the harness deliberately leaves out.
- The text goes in as its own `<user_global_instructions path=…>` element of pi's `appendSystemPrompt`: after dev3's protocol, before pi's `project_context`. It is system text, not a message, so pi's section diff replaces it on a resume or an edit instead of repeating it.
- `harnessContextFiles` replaces `contextFilesFor`: foreign code still drops every checkout file. A checkout file whose real path leaves the checkout is dropped, however many links (one in `~/.agents` included) lead there, and that directory's next pi candidate is tried under the same rule. Any path resolving to the user's global file is dropped, since the global block already carries it, and a checkout link to it ends its directory's search exactly where pi stopped, so a `CLAUDE.md` beside it stays unloaded. Every other file loads once by real path.
- `installAgentsMd` writes its block through a symlinked `~/.agents/AGENTS.md` into the target and never replaces the link (`agent-skills-install.test.ts`); edits to the target reach the next turn.

## Risks

- A legitimate project `AGENTS.md` linking out of its checkout to anything but the global file (a dotfile, another file in `~/.agents`) no longer loads. The host never sends `projectTrusted`, so there is no per-project signal to allow it; allowing all of `~/.agents` would let a branch pull any file kept there.
- pi still reads a dropped file's text into memory while discovering it; it is never sent. Skipped global files are not reported anywhere visible.
- Providers that accept mid-conversation system messages receive a changed block as a patch after the old one, as with every change to dev3's protocol text.

## Alternatives considered

- Prepending the file to pi's context files: ordered right, but rendered as `project_instructions` under "Project-specific instructions", indistinguishable from the repo's.
- A custom system-prompt section from a `before_agent_start` extension: pi orders custom sections after `project_context`, so the global file would land after the project's rules.
- Reading it on the host in `harness-turn-context.ts`: subagents build their own request in the worker and would miss it.
- `noContextFiles` plus a loader of our own: full control of reads, but a second copy of pi's ancestor walk and worktree-shadow logic to keep in step.
