# Read oversized transcripts as head + tail

## Context

Opening + Agent on a Codex task crashed the whole app every time. The task's newest rollout was 2.48 GB. The handoff worker called `readFileSync(path, "utf-8")` on it. Past JSC's 2^31-1 character limit, Bun 1.3.14 does not throw. It trips a release assertion in `WTF::ExternalStringImpl::create`, raising SIGTRAP, and a native trap in a Worker kills the process. The same read runs on the host when a task goes terminal (`dumpTerminalTaskConversations`), when its conversation view opens, during conversation search, and during import.

## Investigation

The crash reports were symbolicated against the official `bun-darwin-aarch64-profile` v1.3.14, whose binary UUID matches the bundled bun. Each report shows `readFileSync` → `transcodeFromOwnedSlice` → `ExternalStringImpl::create`. Synthetic files reproduced it. Above 2^31 characters, `readFileSync(…,"utf-8")`, `TextDecoder.decode` and `Bun.file().text()` all trap, even on pure ASCII. A 2.0 GB file reads fine. `readFileSync(path)` followed by `buf.toString("utf8")` throws `ERR_STRING_TOO_LONG` cleanly. The handoff worker and `parseWorktreeConversations` both killed the host on a fake 2.2 GB rollout.

## Decision

`readTranscriptWindow` (`src/bun/transcript-window.ts`) is the only way a whole transcript is read: `parseTranscriptFile` and the `readFileSafe` helpers in `conversation-search.ts` and `conversation-import.ts` all go through it. Files up to `TRANSCRIPT_READ_BUDGET_BYTES` (256 MiB) are read whole, as before. Above that, it reads the first 20% and the last 80% of the budget, each trimmed to whole JSONL lines. The head carries the session metadata and the first request. The tail carries where the work stands. Those are exactly what the handoff retelling renders, since it already drops middle turns. A windowed parse is marked `partial` with a warning stating how much was skipped, and that warning reaches the retelling's footer.

## Risks

The middle of a huge session is invisible to the handoff, the archive dump, search and the conversation view. Turn and tool-call counts cover only the window. A tool output whose call fell into the gap loses its pairing. One windowed parse still peaks at about 1.6 GB RSS (measured on a 2.15 GB rollout; a 512 MiB budget measured 3.2 GB). Files just under the budget behave as before and were never the problem. Other code that might one day read a transcript with `readFileSync(…,"utf-8")` would bring the crash back; the window is the convention to use.

## Alternatives considered

A plain size cap that refuses the file would cost the handoff entirely, and only for the sessions that need it most. Decoding through `Buffer.toString` relies on which Bun API happens to throw rather than trap, and it still allocates gigabytes. A tail-only read loses the first request and the session header (id, cwd, model). Moving the parse into a child process would survive any native crash, but it adds packaging and headless work, and it still parses gigabytes.
