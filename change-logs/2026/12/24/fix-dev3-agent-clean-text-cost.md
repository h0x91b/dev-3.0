Short: dev3 Agent requests cost less CPU

dev3 Agent no longer runs a slow clean-up over the whole conversation before each model request when the text has no broken characters, which took about a fifth of the CPU with 100 chats at work. Broken characters are still removed, and what is sent to the model does not change.
