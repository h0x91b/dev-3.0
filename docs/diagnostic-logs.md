# Local diagnostic logs

The Bun backend and CLI write daily diagnostic files under `~/.dev3.0/logs/YYYY/MM/YYYY-MM-DD.log`. These files are local troubleshooting data; they are not a task-history store and are not uploaded by the logger.

## Retention

The logger keeps the current day's file and the previous 13 calendar days (14 days total). On the first successful write of each day, it removes dated `.log` and `.log.tgz` files older than that window. Missing, unreadable, or concurrently removed files do not interrupt application work.

Today's file and the two days before it stay plain text. Older day files are packed into `YYYY-MM-DD.log.tgz` next to the original, five minutes after the app starts and then once a day; the plain file is removed only after the archive has been read back and matches it byte for byte. Read one without unpacking with `tar -xOzf 2026-11-01.log.tgz | grep …` (`tar` ships with macOS, Linux and Windows 10+; 7-Zip and Finder open it too).

## Payload policy

Log entries keep structural diagnostics such as event names, task and project IDs, counts, timings, exit codes, error messages, stacks, and command output. Prompt-bearing fields (`description`, `prompt`, `title`, and related nested values), URLs, credentials, environment values, and command arguments are replaced with redaction markers; recognized command fields retain only the executable name and argument count. New diagnostics should keep event messages static and put commands in `command`, `cmd`, or another recognized command field.

File writes, serialization, and retention cleanup are best-effort. A diagnostic failure must never change the success or failure of the operation being diagnosed.

## Local desktop freeze capture (macOS)

Turn on **Settings → System → Advanced Experience → Record app freezes (macOS)**. The switch is stored in `~/.dev3.0/settings.json` as `freezeDiagnosticsEnabled`, so it survives a restart and behaves the same however the app was started — Finder, Dock, terminal or the in-app updater. No environment variable takes part: `DEV3_DEBUG` no longer activates this, and the `DEV3_*` shell-import block has no carve-out any more.

The change applies immediately, in both directions: turning it on starts the collector in the running app, and turning it off stops it before the next second's heartbeat. Files already written are not deleted — they stay until the five-session rotation below drops them. Turning it off and on again starts a fresh session, which also resets the per-run sample budget.

This switch is opt-in on every channel, including canary. It starts a macOS-only worker outside the host JavaScript loop; on Linux and Windows the row says so and the switch does nothing. In remote/browser mode the row still describes the **host** machine, because that is the one that freezes. The daily app log confirms activation with `[freeze-diagnostics] Local freeze diagnostics enabled`. Without the switch this collector does not run; the stall log below is separate and always on. The switch does not enable general debug logging or send anything to a telemetry service.

Records are under `~/.dev3.0/logs/freeze/` (or `DEV3_LOG_DIR/freeze`):

- `freeze-<timestamp>-<host-pid>.jsonl`: snapshots every 30 seconds and immediate suspected-stall records. Includes host/renderer heartbeat age, last visibility, native focus, viewport, sparse animation-frame age, terminal counts, artifact presence, and a bounded event history. A `.previous.jsonl` holds the preceding journal chunk.
- `freeze-<timestamp>-<host-pid>.<capture>-host.txt`: a three-second native host sample.
- `freeze-<timestamp>-<host-pid>.<capture>-renderer-<pid>.txt`: samples of attributed live WebContent/GPU processes when native logs identify them. The journal reports failed/skipped samples; absence of a renderer sample is not evidence that it was healthy.
- `freeze-<timestamp>-<host-pid>.<capture>-pty.json`: written only when a capture's reasons include a window heartbeat going missing. For each PTY WebSocket client (most recently written first): its task id prefix and pane, the newest ~64K characters it was sent as timestamped chunks, and a `pinned` copy of that ring taken when any desktop window's heartbeat first went six seconds stale — a renderer stuck in a terminal write keeps being sent output it never processes, and the pin keeps that later output from evicting what it choked on. Chunks are exactly the text sent on the socket (native sessions include their framing). Capped at 4 MiB per file by dropping the least recently written clients; the journal's `pty-output` record reports the result. The recorder exists only while the switch is on and is cleared when it turns off.

The observer triggers on five seconds without host progress, ten seconds without a visible or natively focused window's heartbeat, or ten seconds without an animation-frame callback while visible. Its own scheduling gap gives a 20-second grace period and is explicitly recorded as **sleep or scheduling unknown**; the original timestamps are retained. Native focus can therefore expose a missing beat even when the renderer last reported hidden. A closed window is removed, and remote browser tabs are not registered.

Sampling is capped at three incidents per collector run, at least five minutes apart. Each command has a deadline; each journal chunk/sample is limited to 2 MiB, each terminal-output dump to 4 MiB, and the collector retains five sessions (at most about 230 MiB). Turn the switch off to stop collection — that takes effect at once and needs no restart. Startup failure, missing assets, and unavailable OS tools leave the app running.

These files stay local. Native stacks may contain private paths, and the `-pty.json` dumps contain recent terminal output — whatever the terminals showed, secrets included. They contain no intentionally collected task text, document contents or environment dump. The recorded output may not include the exact bytes that triggered a hang (the trigger can be older than the ring, or depend on terminal state), so a replay is a lead, not a guaranteed reproduction. Review captures locally before choosing to share them. A suspected stall is not a causal verdict: a lost RPC channel, debugger pause or OS scheduling problem can trigger the same record. Native stacks may still contain unnamed JIT frames. No automatic restart or preference change is performed.

Verification uses a disposable process, never the user's running app:

```sh
bun src/bun/__tests__/freeze-diagnostics.bun-e2e.ts
```

The fixture copies the packaged worker resources into a temporary directory, blocks its own host loop for nine seconds, and requires a detection timestamp inside that interval plus a real native stack sample.

## Event loop stalls

One thread serves every click, terminal byte and CLI call of the desktop app. When it is stuck for 0.2 seconds or more, the daily log gets a `[loop] Event loop stall detected` line, written once the thread moves again. Three of its fields say what dev3 was doing:

- `blocking`: synchronous work that held the thread, with its total time in the stall and how often it ran. `start git status` is the time macOS took to start that process, `sync tmux` a call that waited for a process, `log write` appending to this log, `board parse` / `board encode` the JSON of `tasks.json`, `rpc getTasks` / `cli task.show` a request up to its first wait, `push taskUpdated` telling every window, `harness event` one step of a chat with Bobr, dev3's built-in agent.
- `inFlight`: asynchronous jobs open during the stall, such as `worktree clone`, `board write`, `git worktree` or `rate-limit poll`, with how long the longest had been going. They ran beside the stall; that alone does not make them its cause.
- `answered`: requests that were answered around the stall, newest first. Packing a large answer for the window has no name of its own, so a stall with an empty `blocking` right after `rpc getTasks` is a lead.

Names are fixed words from the code. A program that is not on a short list is `other`, and no path, argument, project or title is written.

On macOS a worker also saves the native stack of the stuck thread. It watches a counter the thread increments four times a second; after 750 ms without a change it runs `/usr/bin/sample` on dev3's own process for one second. That gives one stack per stall and at most one every two minutes, in `~/.dev3.0/logs/stalls/` (or `DEV3_LOG_DIR/stalls`): the newest 30 files, at most 1 MiB each. `[stall-watch] Saved the stack of an event loop stall` in the daily log names the file.

The file starts with the thread that runs dev3's JavaScript. Bun is stripped, so its frames and the JavaScript show as `???`; the last named frame is the system call or lock the thread waits in, and the log line of the same moment names the work. The files stay on this machine and dev3 sends them nowhere. They can contain paths of loaded libraries, so look one over before sharing it.

A stall shorter than about a second is over before `sample` is attached and gets only the log line. Linux and Windows get the log line only, and `dev3 remote` has neither.

Verification blocks a disposable process, never the running app. The second form runs it under another Bun binary, such as a copy of the signed one from a release:

```sh
bun src/bun/__tests__/stall-watch.bun-e2e.ts
bun src/bun/__tests__/stall-watch.bun-e2e.ts /tmp/copy-of/bun
```

## Page memory log (macOS)

The desktop app writes a `[page-memory]` line to the daily log every five minutes, starting a minute after launch. It exists to find what makes the app's page grow to gigabytes ([h0x91b/dev-3.0#2370](https://github.com/h0x91b/dev-3.0/issues/2370)). It is always on, costs a few system calls, and does nothing on Linux, on Windows or in remote/browser mode.

Each `sample` line has two parts:

- `processes`: this app's WebKit page (`kind: "page"`) and GPU (`kind: "gpu"`) processes, with their current physical footprint (`mb`) and lifetime peak (`peakMb`). This is the number Activity Monitor shows as Memory, and it includes the GPU memory a page owns. Other apps are not included. macOS groups processes by the app responsible for them, so a dev3 build started from a terminal inside dev3 belongs to that terminal's tmux server, and two such builds may see each other's processes.
- `pages`: what each window's page reports about itself: the screen it shows, mounted terminals, glyph atlas pages, native glyph canvases, canvases, images, videos, iframes, DOM nodes and the image cache, as counts and megabytes.

When a page or GPU process disappears between two samples, a `WebKit process gone` warning gives its last size and peak. That is what WebKit killing an oversized page looks like.

The lines hold counts, sizes, process ids and a screen name such as `task` or `project`. They contain no project, task, path or account. To share them, collect the lines from the days the memory grew and attach the file to the issue:

```sh
grep -h '\[page-memory\]' ~/.dev3.0/logs/*/*/*.log > page-memory.txt
# Older days are archived: for f in ~/.dev3.0/logs/*/*/*.log.tgz; do tar -xOzf "$f" | grep '\[page-memory\]'; done >> page-memory.txt
```

Look the file over before you attach it. Nothing in it is sent anywhere by dev3.

## App memory log

Every five minutes, starting a minute after launch, dev3 (the desktop app and `dev3 remote`) writes an `[app-memory] sample` line to the daily log. It exists to read a night afterwards: what grew, and in which part of the process.

- `footprintMb`: the process's physical footprint, the number Activity Monitor shows. macOS only; elsewhere `rssMb` stands in, which also counts pages already given back.
- `heapMb`, `externalMb`: the JavaScript heap of the thread that serves the UI, and the buffers it owns. Growing night after night means dev3 itself keeps something.
- `workers`, `workerHeapMb`, `largestWorkerHeapMb`: the live Bobr workers and their heaps, uncollected garbage included.
- `otherMb`: the footprint without those heaps: native memory, compiled code, freed pages not given back. It can be negative: macOS does not charge a page that Bun gave back and then used again.
- `allocatorLiveMb`: the bytes in use in Bun's own allocator, all threads. Far below `footprintMb`: the memory was freed and not given back. As high as it: something still holds it.

Between samples dev3 checks the footprint every ten seconds and writes an `[app-memory] jump` line, with `fromMb` and the same fields, when it grew by 100 MB or more. The lines around it say what was running (macOS only).

Each turn of a stored chat also writes `[harness-worker] Opened a Bobr session` with the file's size, its number of entries, the milliseconds it took to read and the worker's heap after it. Both lines hold sizes, counts and shortened task and run ids, never a title, a path or text.
