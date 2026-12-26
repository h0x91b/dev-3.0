# Superseded system text leaves the request where the provider re-reads it anyway

> **Extended on 2026-12-26** (`decisions/2026/12/26/send-changes-not-whole-text.md`): a changed section goes out by its parts, and a cache that ran out by time now also lets outdated text go.

## Context

A dev3 Agent chat of about 350k tokens held about 323k of "fixed system instructions", so a cleanup aiming at 160k could free about 20k and kept asking. Another chat with the same instructions held 32k.

## Investigation

- pi 1.7 stores a changed part of the system prompt as a new system message holding that whole *section*. dev3's protocol, profile, task notes and the user's `~/.agents/AGENTS.md` all went through `appendSystemPrompt`, which is one section, `addendum`: one new task note sent all of them again.
- Models with `supportsMidConvoSystemMessages` are sent every version on every call. For the others pi collapses them into one prompt: no growth, but the whole cache is lost on each change.
- pi refuses a `context_edit` on a system message, so only a compaction took old versions out.
- `countRequest` summed every version whatever the route. Where pi collapses, `context_list` claimed 157k of system text in a request of 37k and showed the rest as "overcounted".
- pi reads instruction files of the chat's folder and the folders above it only. 266 folders below with their own `AGENTS.md` or links added nothing.

## Decision

- **Own sections** (`system-sections.ts`): the profile is `dev3_profile` and the notes are `dev3_notes`, set in `before_agent_start`. The protocol and the user's global rules stay in `addendum`, ahead of the project's files, so precedence holds. `resumeBatch` skips that event, so it sets them itself.
- **Superseded versions leave** (`system-cut.ts`), by code and never by the model, in three places:
  - after an edit or fold, those behind the earliest changed entry; the prefix before it keeps its bytes;
  - on a model switch, all of them, and the current text leads the request;
  - when they alone pass 10 % of the window (and 2,000 tokens), all of them, at the cost of one uncached read.
- The call's stamp pins the cut (`system: { from, tokens }`), as `meter-cut.ts` does, so a retry, later calls and a restart send the same. The session file keeps every version. Free text (`content`) in a system message is additive: it always stays, in order. A removal stays as long as an older version is ahead of it.
- **A withdrawn profile leaves at once**, cache or not. When the profile in force records nothing (turned off or erased) and an older section still tells it, the next request is cut whole. `holdsProfileRecords` finds it by dev3's own heading, in the `addendum` of older builds too, and reads system sections only, never a user's message. A run already going asks before each call (`withdrawnProfileExtension`), so its later calls and retries drop it as well.
- **Counts follow the route**: `appendsSystemText` mirrors pi's rule. `context_list` shows each section's size in force and outdated, never its text, and `limit` holds for finished turns too.
- **A target under the fixed text**: the stamp keeps `fixed` when the system text in force and the tool schemas alone reach the target. A count larger than the window concludes nothing. The cleanup then pauses at once, says so once and again after 5 points of growth. The soft limit stays on every line, and pi still compacts. Lines without `fixed` keep their bytes, so the words version did not change.

## Measured

`system-context` contract scenario, fake providers, 400k window, tokens as the fake counts them (bytes / 3.6). Same script on `main` and on this change:

| Request | Before | Now |
|---|---|---|
| 10 turns, a new note each | 180k | 45k |
| 10 turns, a changed project file each | 161k | 51k (peak 79k, 2 cache breaks) |
| 121 note versions, a restart and an edit, largest request | 391k | 88k |
| 30 note versions, Anthropic Messages, system text | 491k | 57k |
| a session filled earlier with 30 addendum versions | 312k | 41k, no compaction |
| the same session: system text left after one edit | 302k | 31k |
| the same session: system text left after `/compact` | 40k | 40k |

## Risks

- `appendsSystemText` repeats pi's rule and may drift with a pi upgrade; the contract scenario covers both routes.
- A cut from the first message makes OpenAI models that drop thinking after an edited prefix drop it for the whole conversation once. The estimate allows for it.
- Existing chats send one more `addendum` after the upgrade. An older build opening such a session ignores `system` and sends every version again.
- A cache that expired by time alone is not noticed: the versions wait for the next edit or the 10 %.
- Tool schemas redefined mid-chat are still sent in every version and counted once.
- A withdrawn profile leaves requests, not the session file, and what the agent or the user wrote about it in the conversation stays. A profile that only changed, a deleted topic included, keeps its old version until the next cut. An older build opening the chat sends it again.

## Alternatives considered

- **Cut on every change**: smallest request, but loses the whole cache each time.
- **Only with an edit**: a chat nobody edits grows until pi compacts it.
- **Notes as user messages**: append-only and cheap, but turns system text into conversation and leaves old notes standing as current.
- **Rewriting the session file**: breaks the history and older builds.
