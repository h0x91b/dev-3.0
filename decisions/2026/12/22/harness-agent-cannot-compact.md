# The dev3 Agent cannot compact its own conversation

## Context

The dev3 Agent had a `compact` tool: it asked, dev3 summarised the whole conversation when the reply settled, and resumed it. Wording, a guard that declined early calls and a resume message were all added to keep the agent from using it badly. The user ruled that full compaction is no longer the agent's call. Selective cleanup (`context_fold` for finished topics, `context_edit`, `context_list`, `context_read`) stays the agent's; full compaction stays the user's `/compact` and pi's own, past the hard limit or after an overflow.

## Investigation

- pi stores the prompt and tool list in the session and records later changes as deltas. Whether an open chat's sent prefix survives a removed tool depends on the model. One that takes system messages in place keeps the prefix and gets the new list after it; any other gets one rebuilt leading prompt (`resolveTranscript` in pi-ai). So rewording meter lines already sent would break a prompt cache that the tool's removal alone leaves intact.
- A model that still calls `compact` gets pi's `Tool compact not found` and works on.
- An app update restarts dev3 between tool batches. A restart point an older build wrote can hold a pending compact request, whose result told the agent to finish its reply and be resumed.

## Decision

- `compact-tool.ts` is deleted with everything only it used: registration, approval pass, guard, notice and resume messages, the pending request in the restart point, and the queue callback of `contextExtension`. No alias.
- The standing cleanup policy lived in that tool's description. It is now `CLEANUP_POLICY` in the description of `context_list`, where a cleanup starts. It puts `context_fold` first for finished topics, and says that pi compacts by itself and that a user who asks for it should send `/compact`.
- Meter words version 6 are version 5 without "compact only as last resort". Versions 1 to 5 keep their bytes; an open chat takes version 6 from its next turn, and a cleanup that is on stays on.
- `dropOldCompactRequest` (`planned-restart.ts`) tells an agent resumed from such an old restart point, once, that the request will not run and to go on. The field is read, never written: on-disk state must stay readable across versions.
- Unchanged: `/compact` (`request.compact` calls `session.compact`), pi's threshold and overflow recovery, Luna summaries, the response style sent again after a compaction, and old transcripts.

## Risks

- An open chat's history still holds old compact calls, results, notices and meter lines that name the tool. History is append-only, so an agent may try it once and get the error.
- An agent whose context is full of things it needs can no longer choose its moment: pi compacts at the hard limit, without the agent's own summary instructions.

## Alternatives considered

- **Keep the tool and always refuse:** the schema still invites the call, and a refusal costs a round trip each time.
- **Hide it only from new chats:** two behaviours to maintain, and long-running coordinators would keep it for weeks.
- **Rewrite old meter lines too:** breaks the prompt cache of open chats for words the newest line already corrects.
