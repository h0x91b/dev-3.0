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

This switch is opt-in on every channel, including canary. It starts a macOS-only worker outside the host JavaScript loop; on Linux and Windows the row says so and the switch does nothing. In remote/browser mode the row still describes the **host** machine, because that is the one that freezes. The daily app log confirms activation with `[freeze-diagnostics] Local freeze diagnostics enabled`. Without the switch there is no worker, process inspection, or stack sampling. The switch does not enable general debug logging or send anything to a telemetry service.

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
