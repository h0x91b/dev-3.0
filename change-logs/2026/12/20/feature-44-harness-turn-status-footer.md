Short: Live turn status and turn footers

A running dev3 conversation turn now keeps one status line for the whole turn, saying what the agent does, how long it has worked (time spent waiting on you left out) and its tool calls, tokens, cache share and cost so far; each ended turn keeps those figures in a footer under its last message, shown at rest on the newest turn and on hover for older ones (always on touch), and a stopped turn says "Stopped after 0:42" in that one line. Its tokens and cost are counted as `/usage` counts them, compactions and subagents included.
