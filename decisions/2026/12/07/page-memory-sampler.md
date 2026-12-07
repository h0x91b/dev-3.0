# Page memory sampler

## Context

h0x91b/dev-3.0#2370: the desktop page grows to 4–5 GB, almost all of it GPU memory the page owns, and WebKit kills it. A lab investigation could not reproduce the growth: terminal mount and unmount, screen switches, resizes and colour-heavy output all released their memory, and every allocation measured was bounded. The cause depends on usage the lab does not have, so the users who see it need to be able to record it.

## Investigation

`proc_pid_rusage(RUSAGE_INFO_V4)` returns `phys_footprint` and `lifetime_max_phys_footprint` for a same-user process without elevated rights. Both match `footprint -p` on the page process, owned GPU memory included. WebKit's WebContent and GPU services run under launchd rather than as children of the app, but `responsibility_get_pid_responsible_for_pid` returns the app's responsible pid for them (the launcher, which is also the bun process's responsible pid). For an app started through its bundle that identifies exactly this app's processes, even with Safari and other WebKit apps running. A build started from a dev3 terminal is attributed to that terminal's tmux server instead, which every process in it shares, so two such builds may see each other's WebKit processes; this was not verified.

## Decision

`src/bun/page-memory.ts` samples this app's page and GPU processes every five minutes on macOS and logs them with the latest counters each desktop page reports (`src/mainview/page-memory-report.ts`): screen, terminals, atlas pages, native glyph canvases, canvases, images, video, iframes, DOM nodes and the image cache. A process that disappears is logged with its last size and peak. Counters are re-validated on the host (`sanitizePageMemoryCounters`), because the RPC is reachable by any authenticated client and the log is meant to be shared publicly. Always on, local log only.

## Risks

`responsibility_get_pid_responsible_for_pid` is not public API; if it disappears, the probe fails to load and the sampler stays off without affecting the app. The renderer counters estimate bytes from pixel dimensions, and the measured WebKit cost per canvas is higher (about 38 KB of overhead for a small one), so they show trends, not exact attributions. Windows are reported as a list, not matched to process ids.

## Alternatives considered

Running `footprint` or `vmmap` periodically gives more detail but suspends the target briefly and costs far more. Discovering pids from `log show`, as freeze diagnostics do, takes seconds and only finds processes that logged recently. An opt-in switch like freeze diagnostics would leave the users who hit the leak without data until they find it, and this sampler costs a few system calls every five minutes.
