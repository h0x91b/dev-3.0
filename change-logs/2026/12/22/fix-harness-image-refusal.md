Short: Chats continue after a refused image

A dev3 Agent chat no longer gets stuck when the provider refuses an image, as Bedrock does for a screenshot that GPT-6.3 Astra opens with the read tool: the turn goes on by itself without the refused image and a line in the chat says which image the model did not see. Only what was refused stays out: images you attach later are still sent, and other models of the chat still see every image.

Contributed by @fallenfuzz (h0x91b/dev-3.0#2864)
