# Scope remote clipboard offers to the terminal task

The host sends OSC 52 clipboard messages to all connected browsers without identifying which viewer initiated the copy. An automatic clipboard write may fail in a passive viewer. A blocking sheet needs a stronger signal than a task ID, since another device can have the same task open.

The visible terminal task owns one offer above its panes. A failed write can open the sheet only in a focused remote page that saw terminal input or a pointer press in that task within 30 seconds. This covers the delay between sending a copy command and receiving the payload without prompting a passive viewer. The gesture is local evidence of interaction, since the host message has no initiating viewer ID. Desktop tasks use the clipboard write from the host.

An open sheet keeps the payload it showed. Dismissing it remembers that payload for the current task view so repeated output cannot immediately reopen it. The preview reports the full length and line count and discloses when Copy will include unseen text.
