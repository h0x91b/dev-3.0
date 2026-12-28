# Handlers that rewrite a request leave the system messages where they stand

## Context
A user suspected that dev3 Agent uses more tokens than Claude Code. The usage records of 21-28 December showed calls that read only the tool list from the prompt cache (8-10k tokens) and sent everything else again, up to 507k, whenever the text of the task notes changed.

## Investigation
- pi's runner puts all system text in one message at the front as soon as a handler of its `context` event returns any message other than the one it was given (`restoreSystemMessages` in `core/extensions/runner.js`). A later change of any section then changes the start of the request.
- Three handlers of dev3 did that: replies of another account without their signatures (`account-replay.ts`, since #2841), the name before an attached image (`chat-images.ts`, since #2953) and images a provider refused (`image-refusal.ts`). The first two change messages on every call for the rest of the chat; an image in a message the agent folded counts too.
- So `system-cut.ts` and `system-changes.ts`, which keep a request append-only, were bypassed in exactly those chats.
- Of 1,246 calls that followed a system-text change inside the cache lifetime, 1 of 612 lost the cache without such a handler at work, and 523 of 634 with one. 68 of the other 111 are older than the image handler; 43, nearly all of one chat on one day, are not explained.
- Cost at list prices in those days: about 10% of what main chats spent on Claude and 16% on GPT, almost all in three coordinators, whose notes change often.

## Decision
- `rewriteContext` (`context-rewrite.ts`) is the only way dev3 changes messages of a request. It uses `context_with_system`, whose handlers see the system messages and leave them in place. No handler of ours uses `context`.
- **The first call after the update** misses the cache once in such a chat, as its system text moves back. It also leaves out the outdated versions, which would else return to the request (32-58k tokens in three stored chats). The call's stamp says `placed`, so this happens once.
- The in-memory scenario `resent-text` changes a rule in a chat with an image and after an account switch, and compares the requests. It fails when either handler goes back to `context`.

## Measured
Stored chats replayed offline through pi's runner, pairs of neighbouring calls around a system-text change: the earlier request stayed a byte-equal prefix in 247 of 249 pairs, against 101 of 249 before. The two others are of 22 December, from a build whose stamps lacked today's marks. Four calls added to each chat as after an update: every one extends the one before.

## Risks
- An agent part of a user's extension gets pi's own API. If it changes messages in `context`, pi moves the system text to the front again for that chat.
- dev3's handlers now run after such a part, no longer before it: the part sees an attached image without its name.

## Alternatives considered
- **Patching pi's runner** to keep system messages in place: also covers extensions, but a handler that drops messages has no right place for them, and the patch must follow every pi upgrade.
- **Putting the note text elsewhere**: hides one section; skills, rules and project files would still break the cache.
