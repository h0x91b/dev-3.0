# The dev3 composer takes about 1 MB, refused by the model's context window instead

## Context

The composer refused messages over 100,000 characters (`MAX_MESSAGE_CHARS`), so a large log could reach a dev3
conversation only through a file or a tool. Once the agent can fold a pasted block into its summary and read it back
by lines (`harness-context-folds`), the user asked for about 1 MB.

## Investigation

- **Transport.**
  - Electrobun's RPC socket takes 500 MB a frame.
  - The remote server's websocket keeps Bun's 16 MB default.
  - A stored message reaches the view with its typed text only; each paste is read on demand.
  - The live push clips the prompt to 8,000 characters.
- **Composer.** In a browser, a 940,000-character paste became a chip in 10 ms. A keystroke after it took one frame
  (about 8 ms): the recount runs on every keystroke and costs about 0.5 ms.
- **Context windows.** At four characters a token, 1 MB is about 250,000 tokens; a log tokenizes nearer
  3–4 characters a token, so 250k–330k. pi's catalog gives these windows:
  - Claude Opus, Sonnet and Haiku 5.5 and Fable 5.2: 1,000,000 tokens;
  - `gpt-5.5` and `gpt-6.2-*` on the OpenAI API: 272,000;
  - `gpt-6.2-sol` on a ChatGPT sign-in: 500,000.
- **Hypothesis, not verified on a real provider.** A message past the window is not recovered. pi's overflow path
  compacts once and retries, but the oversized message is the newest one, so compaction keeps it and the retry
  overflows again. The message stays in the session as the newest user message, so every later turn would overflow
  too, until the user edits it away. Read from `agent-session.js` (`_overflowRecoveryAttempted`). The fake provider
  enforces no window, so this is not tested.

## Decision

- **The limit.** `MAX_MESSAGE_CHARS` is 1,000,000 (`src/shared/harness-conversation.ts`). The composer, the host's
  `send` and `checkPromptPastes` keep using it, through the same `composedPromptLength`.
- **The inbox stays at 100,000.** What `dev3 message`, a hand-off or a description delivers is held against its own
  `MAX_INBOX_MESSAGE_CHARS` (`src/bun/harness/inbox.ts`), and so is the batch one turn takes. Traffic nobody typed
  cannot fill a turn with a megabyte.
- **The model's window refuses instead.** A message estimated (characters / 4, the context tools' estimate) past 80%
  of the chosen model's context window is refused (`overContextWindow`).
  - **Composer:** Send is disabled, and the tray names the estimate and the limit actually crossed: the most one message
    may take on that model, as 80% of its window, so a draft under the window still reads as refused for a reason. It
    offers removing a paste only when there is one. The check runs again on every model switch, so the same draft
    goes through on a model that holds it.
  - **Host:** `send` refuses the same message with `HarnessWindowRefusalError`, in the same words. The model list it
    reads now also gives the window and the model's name (`turnModel`).
  - **Inbox:** `drain` goes through `send` too. On that refusal it splits the batch to the window
    (`windowMessageChars`), so several messages go out in turns that fit. A single message past the window even alone
    is dropped (`onDrop`, reason `overWindow`) and the card says it was not delivered and to pick a larger model, so it
    never blocks the queue behind it, a task's description included.
  - An unknown window passes.
- **What the first request costs.** At a 1 MB paste, before the agent folds it:
  - pi marks the newest message for Anthropic's prompt cache, so the first call writes about 250k–330k tokens at the
    cache-write rate: Sonnet 5.5 $0.63–0.83, Opus 5.5 $1.25–1.65, Fable 5.2 $2.50–3.30, and Haiku 5.5 $0.16–0.21 at
    its above-100k tier.
  - Each further call of that turn reads it from the cache at a tenth of that or less.
  - The fold re-sends the message, now short, once.
  - A subscription sign-in pays in quota instead.

## Risks

- Characters / 4 undercounts a log. The 20% headroom covers about 3.3 characters a token, so a dense paste near the
  limit can still overflow a 272k window.
- The overflow behaviour above is read from pi's code, not seen on a provider.
- A 1 MB paste opened in the attachment preview renders as one `<pre>`; it has not been measured on a slow machine.
- Images are not counted in the estimate, on either side. A message with screenshots can pass the check and still
  crowd the window.
- The remote websocket keeps Bun's 16 MB frame. A send of 16 MB of images is about 21 MB base64-encoded and could
  already exceed it; 1 MB of text adds to that frame. This was true before the change and is not fixed here.
- A dropped inbox message is gone: its sender is not told, only the card and the log say so. It can only happen on a
  model whose window is under about 31k tokens, since the inbox holds a message to 100,000 characters.

## Alternatives considered

- **Raise the limit with no window check.** On a 272k model, a 1 MB paste would overflow and, per the hypothesis,
  leave every later turn overflowing.
- **Warn but allow.** The user would learn the cost only from a failed turn.
- **Raise the inbox too.** It would let another agent's message fill a turn, and `dev3 message` already sends long
  text as a file path.
