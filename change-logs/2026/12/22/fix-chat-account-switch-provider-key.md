Short: Account switch keeps the same model

Switching a dev3 chat between accounts that name the same model under different provider keys (ChatGPT's `openai` and Codex's `openai-codex`) now keeps that model and its effort, and the next message runs on the new account without picking the model again. An added or migrated chat no longer stores the new account beside the old account's model, a chat already left in that state runs the model as the account keys it, and a message sent right after the switch waits for it instead of going out on the old account.
