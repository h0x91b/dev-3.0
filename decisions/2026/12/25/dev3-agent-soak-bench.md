# The soak bench asks what one week-long chat costs, and what dev3 keeps afterwards

## Context

`bench:agents` plays many chats at once. Nothing measured one chat that lives for weeks: a coordinator's session was 77 MB, and the installed app's footprint went from 393 MB to about 1,000 MB in a night. An audit estimated from the code that opening such a session blocks its worker for 0.3-1 s and takes 5-6 times its size in heap.

## Decision

`bun run bench:soak` (`src/bun/harness/__tests__/load-bench/soak.ts`) plays one chat after another at 0.2, 77 and 150 MB through the shipped send handler, then lets dev3 idle, collects, and ends and restarts workers. It shares the sandbox, the fake model, the seeding and the two-minute limit of `bench:agents`. macOS only, by hand only.

- **Memory is read by `footprint`, by kind.** RSS counts gigabytes of pages dev3 has given back but macOS has not taken. Bun's objects, native buffers and JSON all land in `app-specific tag 1`; compiled JavaScript has a kind of its own.
- **A reading comes before a collection and again after it.** The difference is garbage nobody has collected yet. Reading only after a forced collection would hide exactly what the user sees.
- **Seeded text is mixed-script and escaped.** Plain ASCII parsed 1.5 times faster than a real session of that size.
- **The history has no recent compaction**: 60 % of the real one came after its last compaction, because dev3 cleans by edits.

## Findings, 25 December, load 50-100

- Reading a 77 MB session takes 170 ms at the median and a 150 MB one 570 ms; the real 78 MB one took 120-170 ms and 121 MB of heap. The audit had estimated 300-1,000 ms and 360-480 MB. The first model request leaves after 0.5 s and 1.8 s, against 0.1 s in a short chat.
- No session stays in memory after its turn, and 40 workers ended one after another leave the footprint where it was (132 -> 134 MB).
- After the last turn of a 150 MB chat dev3 held 400-850 MB of garbage in the idle worker. It went by itself, within 8 s in one run and 70 s in another.
- So chats alone do not explain 1,016 MB with no turn running. The `app-memory` log line was added to tell the rest.

## Risks

The machine is shared; every result carries its load. The renderer, real tools and MCP servers are absent.

## Alternatives considered

Extending `bench:agents` with a mode: its report judges many chats at a constant pace, and none of its limits mean anything for one chat.
