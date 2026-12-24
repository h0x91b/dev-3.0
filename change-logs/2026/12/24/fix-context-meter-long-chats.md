Short: Long dev3 Agent chats think between steps far faster

Before every request to the model, dev3 works out how full the context is. In a chat that has run for days that went through the whole history again each time, about a quarter of a second per step. Now it reads only what was added since the last request, and what the model is sent stays exactly the same.
