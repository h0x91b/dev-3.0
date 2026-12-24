# A failed reply is tried again until the service answers

## Context
A turn had three retries, 1, 2 and 4 s apart, and then stayed dead until someone wrote. On 2026-12-24 at 12:31 local time a chat woken by a peer spent all four requests in about 8 s on `getaddrinfo ENOTFOUND chatgpt.com`. A lost network lasts minutes, a sleeping Mac hours.

## Investigation
- dev3's own list of passing errors had no `ENOTFOUND`, so such a run counted as "failed", not as a lost connection.
- Another run died on `ECONNRESET` after 31 minutes with no retry at all. pi had answered a 404 itself (Anthropic no longer had the thread), and dev3 took that status for the refusal of the request that followed. An error with no answer now clears it.
- A `Retry-After` of any length was waited out inside the worker, for hours.
- pi stores the prompt before it asks and an empty failed reply after, so the session alone says where to go on.

## Decision
- **The turn ends, then waits.** `harness/long-retry.ts` decides whether the failure passes by itself and when to try: 30 s, 1 min, 2 min, then every 5 min, up to 10 % later at random, never before the provider's own time. The wait is a `retry-wait` line in `runs.jsonl`, written with the turn already over, so it holds no worker, lock or restart lease. Boot, a wake from hibernation and an opened chat put the clock on it again.
- **One clock per process.** `LongRetryClock` starts one waiting chat at a time, at least 400 ms apart. A late tick means the computer slept and a new network address means the network is back: all waits are then due and begin at 30 s again. It reads the local interfaces and asks no one.
- **A try is a run with no message.** `continuation.ts` moves the session back to before the requests that got nothing, then adds one hidden note: answer the last message, or go on because every result is recorded, or `CONTINUATION_MESSAGE` when one is not. No tool is replayed. A night offline leaves nothing for the model to read.
- **It goes where the chat points now**, unlike the short retry, which keeps its run's route. The rule about paid keys runs as for any message; a refusal ends the wait and asks the user.
- **Left to the user as before:** a sign-in, access, a bad request, a used-up plan, a 429 with no time to come back, Stop, and a turn whose worker died after doing work.
- The card stays in Agent is Working while dev3 waits.

## Risks
- An outage behind a router that keeps its address is noticed only at the next step, within about 5 minutes.
- It also goes on in chats on someone else's code. Any message from a peer already does the same there, under the same approval rules.
- Subagents have no long retry: their failure goes back to the parent.

## Alternatives considered
- **Raise the retry count in pi:** the wait would hold a worker and the lock, block restarts, and die with the process.
- **Ask a server whether the network is back:** more traffic and one more thing that can be wrong; the next try is that question.
- **Leave failed tries on the session's branch:** 5 minutes apart they add over a hundred notes to the context in one night.
