# A dev3 conversation goes on without an image its provider refused

## 1. Context

A Bedrock chat on `global.openai.gpt-6.3-astra` read a PNG with the `read` tool. Bedrock refused the next call ("This model doesn't support the image field for user messages"), and every later call refused too, because the image stays in the session: Retry, a new message and an account switch all failed before any model reply. pi already swaps images for a note when a model's catalog entry lacks `image` (`pi-ai` `transformMessages`), but pi's Bedrock catalog lists every `global.openai.gpt-*` model with `input: ["text", "image"]`, and dev3's floor entry for 6.3 Astra copies 6.2 Astra's (`bedrock-catalog.ts`).

## 2. Investigation

Three requests to Bedrock `converse` (us-west-2) on 2026-12-22, each with a synthetic 1x1 PNG and `maxTokens` 16: 6.3 Astra accepted the PNG in a plain user message (stopReason `max_tokens`), and refused the same PNG inside a `toolResult` block with the error above. 6.2 Astra is denied by the organisation, so it was not tested. So the catalog is right that the model reads images; Bedrock refuses them only where a tool returns one. The error is a 400 validation error, so `retry.ts` calls it permanent and `recovery.ts` records the run `blocked` with reason `rejected`.

## 3. Decision

`src/bun/harness/image-refusal.ts`: `imageInputRefused` knows the providers' wording; `imageRefusalContext`, registered on every turn in `turn.ts`, leaves every image out of a model call (the `IMAGE_LEFT_OUT` note in its place, in user, tool-result and extension messages) once the history holds an image refusal from that same provider and model. After the main prompt, a turn whose call was refused that way sends dev3's hidden retry message once, so the turn goes on by itself. That refusal leaves no `blocked`, `failed` or `partial` mark, the retry marks `attempt`, and `TurnRetries.forgive` clears its 400, so a network failure on the retry still gets the usual automatic retries and recovery. The session keeps the images, and another model of the same chat still gets them. The catalog stays as it is.

## 4. Risks

- After a refusal, that model also gets no image the user attaches later in the chat, though Bedrock takes those; the note tells the model, and another model still sees them.
- The first image of a chat still costs one refused call, and the transcript shows that error above the reply that follows.
- A provider wording a refusal in words the pattern lacks stays stuck as before.

## 5. Alternatives considered

- **Mark Bedrock OpenAI models text-only**: wrong, they read images in user messages, and it would hide every attachment.
- **Move a tool result's image into a plain user message**: keeps the image. pi already does it on Bedrock for Claude's error tool results (`splitErrorToolResultImages`), but it is untested for OpenAI models on Bedrock and would change pi's request layout from outside pi.
- **Make pi's own auto-retry take the refusal**: needs patching pi's private `_isRetryableError`.
