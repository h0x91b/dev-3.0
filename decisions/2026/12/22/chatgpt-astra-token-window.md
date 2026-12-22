# GPT-6.3 Astra on a ChatGPT sign-in runs a 600k window with fixed token limits

> Superseded in part on 2026-12-22 by `decisions/2026/12/22/context-limits-in-tokens-for-every-chat.md`: these numbers are now defaults the user can change in the chat, and pi's `reserveTokens` can then only compact earlier.

## Context

The user set absolute numbers for GPT-6.3 Astra in dev3 Agent through ChatGPT OAuth: cleanup from 350,000 tokens down to 160,000, automatic compaction at 400,000, and a separate local ceiling of 600,000. Before, the route ran the 272k the backend's list suggests, and a larger window alone would have fallen into the 220k / 300k limits of the GPT Astra family.

## Investigation

- 272,000 is a default, not a proven maximum: the Codex model catalog (openai/codex 219674a394) lists `context_window` 272000 beside `max_context_window` 872000. What the ChatGPT route on `api.openai.com` really accepts for each plan is unpublished. No live request was made.
- pi checks the history before a new message joins it, so 390k of context plus a 100k message went out together. When a provider refuses for size, pi's one summary request holds the same history and is refused too: the chat is stuck.
- After a refusal pi also summarizes a long newest message, so the retry answers a summary of what the user wrote.

## Decision

- **One route.** `isChatgptAstra` (`src/shared/harness-context-limits.ts`): that model id, provider `openai` or `openai-codex`, OAuth credential. `CHATGPT_ASTRA_LIMITS` holds the numbers. The other Astra family never applies to it; a user's per-model override comes first, and the account's own pi `reserveTokens` still decides the compaction point.
- **Reaching 400,000 counts.** pi compacts only past its point, so `atHard` adds one token to the reserve for this default. A user's own hard limit keeps pi's comparison.
- **Window.** `windowFor` (`chatgpt-catalog.ts`) gives 600k, or the list's `max_context_window` when lower, for the live list, the floor and a future built-in. Under 416,384 tokens (400k plus pi's reserve) the account's percent limits apply.
- **Before sending.** `guardRequestSize` (`context-guard.ts`) measures history plus new message at pi's `prepareRequest`: past the compaction point it compacts, and past window minus 16,384 (583,616 on 600k) it refuses with a clear error, sending nothing.
- **When the server takes less.** `learnCap` (`turn.ts`) lowers the window to the number in the refusal, or to 272k (never under what a reply already used). `context-cap.ts` keeps it in the account's agent dir for 7 days; another account never reads it, and a sign-in or sign-out of the provider clears it. pi's own recovery follows: one compaction, one retry, no tool run again.
- **Summaries in parts.** `summary-parts.ts` splits a history over 200k tokens and feeds each part into the summary so far, halving at most twice. It keeps the unanswered user message whole. It runs only for this model and for a chat that ran on it before switching.
- **Meter.** The limits entry stores `target` and `window`, so the agent's line, the usage panel and pi's settings read the same numbers.

## Risks

- Counts are estimates. The part covered by the last reply's usage is exact; what came since is characters / 4, which undercounts non-Latin text, digits and base64. The 583,616 ceiling is checked against that estimate, so a request can really be larger.
- A plan that takes only 272k costs one refused request per account every 7 days. An unnamed refusal below 272k teaches nothing, so each such chat may be refused once per overflow, then recovers.
- A size refusal worded unlike any pi knows is shown as the provider's error, with no recovery.
- Input above 272k is priced 2x on the OpenAI API; how it counts against a ChatGPT plan is undocumented for Go, Plus, Pro and Business.
- `_runAutoCompaction` is private in pi's types. The `astra-chatgpt` contract scenario fails if an upgrade changes it.

## Alternatives considered

- **80 / 40 / 95 % of the new window.** Rejected by the user: the points are absolute.
- **The list's 872k maximum as the window.** Rejected: unproven for this route, and past the user's ceiling.
- **Keep 272k until a request proves more.** Nothing would ever probe it, and chats would compact early for good.
- **Drop the oldest messages on a refusal.** Loses data silently; a summary in parts does not.
