# A broken extension is paused, and the chat goes on

## Context

An agent part that did not load failed every turn of every dev3 Agent chat until it was switched off, and the record of 13 December
gave no reason for that. Hooks failed without a word, could empty the system prompt or drop the user's message, and could hang a turn
for 10 minutes. The user's rule: an extension never kills a conversation, in development or in production.

## Decision

- **Everything an agent part registers passes `src/bun/harness/extension-guard.ts`.** Registrations wait until the factory has
  returned, so a part that throws halfway leaves nothing behind. Tools wait until dev3's own names are known: a clash costs the
  extension that tool, not the turn. A schema no provider takes is refused here, because it would fail every request of the chat.
- **Limits:** 30 s to load, 30 s for a hook, none for a tool. Tools are long on purpose; after 10 quiet minutes the card says so, and
  after Stop the turn waits 2 s for a tool that does not answer.
- **A hook adds, it does not replace.** A prompt without dev3's text, or messages without the user's newest one, are refused.
- **Pause:** at once for a load fault, at the third fault of a hook. It holds for that very code in that chat, in the chat's ledger, so
  an edited extension runs at the next message. A paused part is not in the worker's extension set: the chat moves to a clean worker.
- **A guard that fails does not protect.** The user chose this on 29 December ("go on as usual and just show a warning"), over a
  manifest flag that would make calls wait for a click. A `tool_call` handler that throws still blocks that call, as before.
- The hash and consent checks stay as they were. Code that does not match is not run; only the turn no longer fails for it.

## What `agent.js` can still break

It runs in the thread of the harness worker, beside the chats of the same account and extension set. A process of its own for it was
considered and put off by the user on 29 December.

- **An endless synchronous loop** stops that worker. dev3 ends it after 60 s and resumes the turns, but does not know whose code it was,
  so the same loop can come again until the user switches the extension off.
- **`process.kill`, a native crash or running out of memory** ends the harness process with every chat in it. They resume by themselves.
- **Replaced globals** (`JSON`, `fetch`) break the turns of that worker until it is recycled.
- **A tool's effect in the world** (a file written, a payment made) stays, also after Stop.
- **Bad intent is not covered at all**: installed code has the user's rights, and the consent dialog says so.
- An extension that wants to rewrite the system prompt as a whole cannot: that is the price of the "adds, not replaces" rule.

## Alternatives considered

- **Leave a part that failed out for every chat:** a file missing in one worktree would switch it off where it works.
- **A time limit for tools:** renders, builds and paid jobs run for longer than any limit we would dare to set.
