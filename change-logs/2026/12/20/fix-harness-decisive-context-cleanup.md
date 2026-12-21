Short: Harness agent cleans context in one pass

Once the meter passes the soft limit, the dev3 harness agent is now told to make one large manual cleanup aiming well below it (30% used under the default 70% limit, the same share of any custom or token-based limit) instead of shaving a few percent every few messages, to keep active instructions and exact facts verbatim, to judge the result by the next meter rather than a tool's freed-token estimate, and to compact only as a last resort before pi's own compaction point.
