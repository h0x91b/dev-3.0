Short: dev3 harness lists only your account's models

A dev3 harness account now offers only the models of providers it is signed in to. Provider keys exported in your shell (such as `GEMINI_API_KEY` or `OPENAI_API_KEY`) no longer reach the agent's model calls; the commands the agent runs still see them. A ChatGPT account's model list now comes from ChatGPT itself, so new models such as GPT-6.3 Astra appear and retired ones go, with dev3's own list as the fallback when ChatGPT cannot be reached.
