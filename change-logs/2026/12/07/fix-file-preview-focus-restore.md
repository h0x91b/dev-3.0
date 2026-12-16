Short: Restore terminal focus after file preview

Closing the file preview now returns typing to the task terminal, the same way the image viewer does, instead of leaving focus on the page body; a preview opened from the pinned file explorer gives the keyboard back to the file tree. Neither viewer pulls focus to the terminal while another dialog is still open under it.

Contributed by @diverru (h0x91b/dev-3.0#2523)
