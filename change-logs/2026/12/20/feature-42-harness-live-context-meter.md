Short: Context meter moves while the agent works

The composer's context meter now updates after every model call of a running turn, instead of only once the turn ends, so a long turn shows how full the context really is as it fills; the number beside "context left" is now that fill, with the session's total in the panel. Each turn also keeps its own time, model and tool calls, tokens and cost for the upcoming turn footer.
