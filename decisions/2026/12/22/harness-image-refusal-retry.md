# A dev3 conversation goes on without an image its provider refused

## 1. Context

A Bedrock chat on `global.openai.gpt-6.3-astra` read a PNG with the `read` tool. Bedrock refused the next call ("This model doesn't support the image field for user messages"), and every later call refused too, because the image stays in the session: Retry, a new message and an account switch all failed before any model reply. pi already swaps images for a note when a model's catalog entry lacks `image` (`pi-ai` `transformMessages`), but pi's Bedrock catalog lists every `global.openai.gpt-*` model with `input: ["text", "image"]`, and dev3's floor entry for 6.3 Astra copies 6.2 Astra's (`bedrock-catalog.ts`).

## 2. Investigation

Three requests to Bedrock `converse` (us-west-2) on 2026-12-22, each with a synthetic 1x1 PNG and `maxTokens` 16: 6.3 Astra accepted the PNG in a plain user message (stopReason `max_tokens`), and refused the same PNG inside a `toolResult` block with the error above. 6.2 Astra is denied by the organisation, so it was not tested. So the catalog is right that the model reads images; Bedrock refuses them only where a tool returns one. The error is a 400 validation error, so `retry.ts` calls it permanent and `recovery.ts` records the run `blocked` with reason `rejected`.

## 3. Decision

`src/bun/harness/image-refusal.ts` replays the chat's history per provider and model. `imageRefusal` tells a refusal of images as such (`every`) from one about a single image's format, size or bytes (`one`) and one about their number (`many`); a wording it cannot place counts as `one`. Refusals with no notice between them count once: an older build sent the same images every time. What a refusal takes out:

- Only images the model had not answered before, a tool's first. If the request without them is refused too, the user's go next. Images it answered before go only when nothing newer explains the refusal.
- After an `every` refusal of a tool's image, later tool images stay out too, unless the model took one before.
- After a `many` refusal, the older half of the images; the newest is always sent.
- An image the user attaches later is always sent once, whatever was refused before it.

Each refusal that takes something out adds a `dev3-images-left-out` message: the chat shows it to the user (role `images-left-out`), its text tells the model, and its details hold the images' hashes, so a later context edit cannot shift the blame to another image. The notices are read from the session branch, each at its own place in the chat, so they stand after a fold or a compaction too. `turn.ts` queues that message as the refusal lands, so it sends the turn on together with any waiting steer, up to `MAX_IMAGE_RETRIES` times. Another model never reads it. Those refusals leave no `blocked`, `failed` or `partial` mark, and `TurnRetries.hold` keeps pi from retrying the refusal itself until the notice goes out (`forgive`), so a network failure afterwards still gets the automatic retries and recovery, and a crash later in the turn still continues (`canContinue`). The session keeps the images, and another model of the chat still gets them. The catalog stays as it is.

## 4. Risks

- On a model that takes no images at all, each new attachment costs one refused call before the turn goes on. That is the price of never dropping a valid one on a misread wording.
- Several new images in one refused request go out together, since the error does not say which one it is about; the notice tells the user.
- A tool's image taken out beside an unsuitable attachment stays out for that model even when the agent reads the file again, since a repeat read must not loop. After a model switch, images only the other model saw count as new.
- A provider wording a refusal in words neither pattern knows stays stuck as before.

## 5. Alternatives considered

- **Leave out every image after one refusal** (this record's first version): simpler, but a valid attachment then never reached the model and nobody told the user.
- **Mark Bedrock OpenAI models text-only**: wrong, they read images in user messages, and it would hide every attachment.
- **Move a tool result's image into a plain user message**: keeps the image. pi already does it on Bedrock for Claude's error tool results (`splitErrorToolResultImages`), but it is untested for OpenAI models on Bedrock and would change pi's request layout from outside pi.
- **Make pi's own auto-retry take the refusal**: needs patching pi's private `_isRetryableError`.
