Short: Long dev3 Agent chats stay smaller

A changed task note, profile or instruction file no longer piles up old copies of the whole system text in a dev3 Agent chat: outdated copies leave the request with the next context edit, on a model switch, or once they pass a tenth of the window, and chats that already grew recover without a compaction. `context_list` shows the system text by section, and a cleanup whose target cannot be reached says so once instead of asking for more edits. A user profile that was turned off or erased is gone from the very next request.
