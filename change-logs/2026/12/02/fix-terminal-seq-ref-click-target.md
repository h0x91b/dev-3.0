Short: Task links in the terminal open the right task

Cmd/Ctrl+clicking a `<seq:…>` or `<pr:…>` reference in an agent's terminal now opens the reference under the cursor; before, every such link on screen could open whichever one was scanned first, because Claude Code prints them as OSC 8 links that share one cached hyperlink id.

Contributed by @nadavsheinbein (h0x91b/dev-3.0#2491)
