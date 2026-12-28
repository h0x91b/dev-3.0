# One-hour prompt cache for chats, five minutes for subagents

**Context.** A chat pauses: a coordinator waits for its tasks, an ordinary chat for the user. After five minutes
Anthropic's cache was gone and the whole context was written again. An hour's write costs 2x input instead of 1.25x;
reads cost the same. Recomputed from the records of 20-28 December, without a cache defect fixed the same day, one hour
saves coordinators 33% and ordinary tasks 6%, and costs subagents 18% more: they work without a pause.

**Decision.** Every chat asks for one hour, whatever its task's type. Every subagent keeps pi's five minutes.
`hour-cache.ts` wraps the session's stream and sets pi's own `cacheRetention: "long"`.

- **In the stream, not by `PI_CACHE_RETENTION` or in the payload.** pi's cache warmer reads the same options, so it
  plans by the hour by itself (at 54 minutes, and never in an idle chat). pi also prices the write from the reply's
  `cacheWrite1h`. The variable would hold for a whole worker, its subagents included.
- **Only where it is known to work.** Anthropic's own API (subscription or key), and Bedrock for the models AWS lists
  with one hour: Claude 4.5 and later. pi sends the hour to any Bedrock Claude, and AWS lists five minutes alone for an
  older one. For OpenAI `long` means a different option, so it is never set there, nor for a proxy that speaks
  Anthropic's API.
- **Summaries stay uncached.** They name no session, which is how pi's warmer tells them apart too.

**Records.** `cacheWrite1h` is the part of `cacheWrite` kept for an hour. pi stores it on each reply; dev3 now carries it
through a chat's totals, a turn's numbers and the spend of an edited branch.

**Rejected.** One hour for subagents: dearer. One hour up to the turn's start and five minutes inside it: cheaper on
paper for ordinary tasks (14% instead of 6%), but on an assumption only a real call can prove.
