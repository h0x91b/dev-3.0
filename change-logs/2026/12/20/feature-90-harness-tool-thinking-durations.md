Short: Tool and thinking times in harness data

dev3 harness conversations now carry how long each tool call took and a bash call's exit code, from what pi records, and how long each thinking block took, timed live by dev3 and kept beside the session; old sessions without that data simply show none. Thinking is timed on a monotonic clock, so a system clock change mid-thought cannot skew it.
