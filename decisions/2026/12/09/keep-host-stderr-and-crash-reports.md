# Keep the host's stderr and report the previous run's crash

## Context
The packaged app's bun process has stdin, stdout and stderr on /dev/null, so Bun's panic line and its bun.report link were lost when the host crashed. Every Worker was also named "Worker" (Electrobun runs the whole dev3 app inside one), so macOS crash reports could not say which thread failed. The first crash found this way was the Bun 1.3.14 threadsafe JSCallback bug oven-sh/bun#33840; the Bun upgrade is tracked in h0x91b/dev-3.0#2538.

## Decision
- `src/bun/host-crash-capture.ts` `redirectHostStderr()` points fd 2 at `<logs>/crash/host-<UTC time>-<pid>.stderr.log` with `dup2` through `bun:ffi`, on macOS and Linux, unless stderr is a terminal. The newest 10 runs are kept; a run whose pid is still alive is never pruned.
- `reportPreviousHostCrashes()` runs 5 s after startup. For each earlier run without a `.crash.json` sidecar it looks for a matching `bun-*.ips` report in `~/Library/Logs/DiagnosticReports` (macOS) and for a Bun panic in the stderr tail, logs `Previous dev3 run crashed` and writes the sidecar.
- Every dev3 Worker gets a name from `src/bun/worker-names.ts`; an unnamed "Worker" in a crash report is the dev3 app thread.
- The bun.report link is built locally in `src/bun/host-crash-report.ts` (port of Bun's own encoder). It is never fetched.

## Risks
- Children spawned with inherited stderr now write into the launch file. It is bounded by per-launch files and the keep-10 rule.
- The link uses the running Bun version; an in-app update between the crash and the restart can make it wrong. The crashed binary uuid is logged so this can be checked.
- ReportCrash writes the `.ips` about 30 s after the crash, so the check runs 2 minutes after startup. A run with no match whose stderr file changed less than 10 minutes ago is left unmarked and checked again at the next launch.

## Alternatives considered
- Fetching the crash from bun.report over the network: breaks the telemetry rule that nothing leaves the machine unasked.
- Reading only the `.ips` files: misses Linux and crashes ReportCrash does not record.
