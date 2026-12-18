Short: dev3 harness agents see their meter

An agent on the dev3 harness now sees a one-line meter before every model call: which user message and which model call of that run it is on, how much of the context window is used, and, on an API-key account where the model has a price, what the session has cost so far. The line is never stored in the conversation, and each request extends the previous one byte for byte, so a provider's prompt cache keeps working.
