# Keep the host's stderr and report the previous run's crash

## Context
The packaged app's bun process has stdin, stdout and stderr on /dev/null, so Bun's panic line and its bun.report link were lost when the host crashed. Every Worker was also named "Worker" (Electrobun runs the whole dev3 app inside one), so macOS crash reports could not say which thread failed. The first crash found this way was the Bun 1.3.14 threadsafe JSCallback bug oven-sh/bun#33840; the Bun upgrade is tracked in h0x91b/dev-3.0#2538.

## Decision
- `src/bun/host-crash-capture.ts` `redirectHostStderr()` runs after the launch handoff, so a relaunch that hands off to a running instance leaves no file and prunes nothing. It points fd 2 at `<logs>/crash/host-<UTC time>-<pid>.stderr.log` with `dup2` through `bun:ffi`, on macOS and Linux, and only when fd 2 is `/dev/null` (compared by device and inode): a terminal or a pipe, such as a dev run under an agent shell, keeps its stderr. The newest 10 runs are kept; a run whose pid is still alive is never pruned.
- `reportPreviousHostCrashes()` runs 2 minutes after startup. For each earlier run without a `.crash.json` sidecar it looks for a matching `bun-*.ips` report in `~/Library/Logs/DiagnosticReports` (macOS) and for a Bun panic in the stderr tail, logs `Previous dev3 run crashed` and writes the sidecar. Panic detection matches only Bun's own lines at the start of a line, so the host's own log echo of that summary, which lands in the next run's stderr file, is never taken for a new crash.
- Every dev3 Worker gets a `dev3-*` name at its `new Worker(` call (at most 15 characters, the Linux thread-name limit), checked by `worker-names.test.ts`; an unnamed "Worker" in a crash report is the dev3 app thread.
- The bun.report link is built locally in `src/bun/host-crash-report.ts` (port of Bun's own encoder). It is never fetched.

## Risks
- Children spawned with inherited stderr now write into the launch file. It is bounded by per-launch files and the keep-10 rule.
- The link uses the Bun version and revision from the header line of the crashed run's own stderr file, and falls back to the running Bun only when that header is missing or unknown. The crashed binary uuid is logged so the link can be checked.
- Once fd 2 is the file, the logger's own `console.warn`/`console.error` lines land there too, so the stderr tail is mostly copies of app-log warnings with the colours stripped.
- A pid left by a run before a reboot can belong to an unrelated live process. A run counts as alive only if its process started no later than the run's file was created (plus a 60 s slack), read with `ps -o lstart=`; if `ps` fails the pid counts as alive, so a run is never pruned on a guess. The same check keeps this host's own file out of the report and still lets an older file whose pid this host reused be reported. A `.ips` matches a run by pid and also by its `procLaunch` time (no later than the file's creation plus 60 s), so a later Bun that reused the pid does not turn a clean run into a crash; a missing or unreadable `procLaunch` is accepted.
- ReportCrash writes the `.ips` about 30 s after the crash, so the check runs 2 minutes after startup. On macOS a run with no match whose stderr file changed less than 10 minutes ago is left unmarked and checked again at the next launch; on Linux there is no `.ips`, so it is closed at once.

## Alternatives considered
- Fetching the crash from bun.report over the network: breaks the telemetry rule that nothing leaves the machine unasked.
- Reading only the `.ips` files: misses Linux and crashes ReportCrash does not record.
