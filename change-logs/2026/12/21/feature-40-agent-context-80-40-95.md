Short: Agent context warns at 80%

dev3 Agent now warns at 80% of the context window, aims one selective cleanup at 40% (half the warning), and lets pi compact at 95%, kept below 95% on windows under ~328k so pi's 16,384-token reply reserve stays (94% on 272k, 87% on 128k). Accounts and models with their own limits, and pi's own reserveTokens, keep their values; existing chats switch at their next message without changing what was already sent.
