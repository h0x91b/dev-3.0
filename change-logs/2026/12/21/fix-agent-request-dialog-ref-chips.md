Short: Reference chips in agent request dialogs

Agent request dialogs (completion, launch, batch and the other approval asks) now render `<pr:N>`, `<seq:N>` and `owner/repo#N` in the task overview, the agent's reason and the spawn prompt as the app's clickable reference chips with their hover previews, instead of raw tokens. Escape with a hover preview open now closes the preview instead of answering the dialog behind it.
