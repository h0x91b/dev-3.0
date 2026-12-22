Short: Chats continue after a refused image

A dev3 Agent chat no longer gets stuck when the provider refuses an image the model was said to read, as Bedrock does for a screenshot that GPT-6.3 Astra opens with the read tool: the turn retries once with a short note in the image's place, and later turns and Retry on that model do the same, while other models of the chat still see the image.

Contributed by @fallenfuzz (h0x91b/dev-3.0#2864)
