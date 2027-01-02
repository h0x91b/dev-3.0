# Remote access

dev-3.0 can run headless and serve its full UI to any browser — a laptop on the same LAN, a
phone anywhere in the world, or your desktop over an SSH tunnel. Same board, same terminals,
same live previews.

```sh
dev3 remote
```

That's the whole thing. It prints an ASCII QR code, a public URL, and an SSH-forward hint.

<p align="center">
  <img src="screenshots/remote-access.jpg" width="800" alt="Remote access modal with QR code and connection URLs">
</p>

## How the connection works

The access URL is signed with a short-lived JWT — **65 seconds, single use** — and the QR
auto-refreshes every 60 seconds. Once you scan it, the browser keeps a trusted session for 24
hours after its last use and reconnects on reload without rescanning.

Three ways in, printed on every start:

| | Route | When to use it |
|---|---|---|
| ① | **Cloudflare quick tunnel** (default) | From anywhere, no SSH setup. `cloudflared` ships as a brew dependency |
| ② | **LAN** | Scan the QR from any device on the same network |
| ③ | **SSH port-forward** | Most private — nothing is publicly exposed: `ssh -L <port>:localhost:<port> user@<server>` |

Pass `--no-tunnel` to skip the public tunnel entirely (LAN + SSH only). Add `--host 127.0.0.1`
as well and the server accepts connections from this machine only: no LAN, no public URL, and the
banner and `dev3 remote url` print the URL without a QR, since no phone could open it (a tunnel URL
keeps its QR).

`dev3 local` is a shorthand for `dev3 remote --no-tunnel --host 127.0.0.1`. It takes every
`dev3 remote` subcommand. `start`, `restart` and `install-service` get the two flags added; the
others pass through unchanged. Flags you pass come after the added ones and win, so
`dev3 local --host localhost` binds `localhost`; any other `--host` is refused, since that would put
the server on the LAN. For example, `dev3 local install-service --port 8090` writes a loopback-only
systemd unit. There is still one server: `dev3 local stop`, `status` and `restart` act on whichever one
is running, including a tunnelled server started with plain `dev3 remote`.

## Keep the desktop app off the network

The desktop app listens on the local network from launch, with sign-in required. Settings → System →
**Local network access** turns that off: the app then listens on `127.0.0.1` only, at once, and devices on
the network are disconnected. The public link is separate and does not change: it reaches the app
through this computer, opens with the Remote Access window as before, and its sessions reconnect. `dev3 remote` and `dev3 local` ignore the switch and
follow their own flags.

## Background lifecycle (for SSH boxes)

`dev3 remote` backgrounds the server by default, so it survives your SSH session. From any
later session:

```sh
dev3 remote status          # running? PID, port, uptime
dev3 remote url             # fresh QR + URL to re-scan from your phone
dev3 remote logs --follow   # tail ~/.dev3.0/remote/remote.log live
dev3 remote restart         # relaunch (accepts start flags, e.g. --port 3000)
dev3 remote stop            # SIGTERM, then SIGKILL fallback
```

In a terminal, `restart` and `stop` first name the background commands of your Bobr chats that would be cut
off, and offer to wait for them. Without a terminal (a script, a service manager) they act at once.

Add `--no-detach` to keep it in the foreground instead — required when a supervisor owns the
process (systemd `Type=simple`, a Docker `CMD`, …).

## Keeping the box up to date

A remote box is the one place where "there is an update, press restart" never gets pressed —
nobody opens a terminal on it. So it updates itself.

**By hand, from anywhere:**

```sh
dev3 update --check     # is there anything newer?
dev3 update --dry-run   # which install method was detected, and what would it run
dev3 update             # do it, after the chats' background commands
dev3 update --now       # do it without waiting for them
```

`dev3 update` works out how this dev3 was installed — Homebrew formula, Homebrew cask, or a
plain CLI tarball — and does the right thing for it. On the **canary** channel it always uses
the tarball, because the brew tap only ever carries stable. It refuses, with the reason
printed, when it cannot safely touch the install: running from source, Windows (no CLI
tarball yet), a macOS `.app` Homebrew does not manage, or a cask whose recorded version has
drifted behind the running app. Refusals exit `15`.

**By itself, once the box is quiet.** The server checks every 30 minutes and installs the
update on its own after terminal output has stopped and no browser has been connected for
10 minutes. A detached helper restart can proceed around running agents because their
terminal processes survive. Under systemd or a container supervisor, dev3 also waits until
no agent session is at risk because the supervisor can tear down the whole cgroup or
container.

Past **72 hours** of waiting, browser and observable terminal activity stop delaying the
update, but the supervisor safety gate still applies. A working chat with **Bobr**, dev3's built-in agent,
holds the restart only until it finishes its current step: it then pauses, new messages queue, dev3
restarts once nobody has typed in the app for 30 seconds, and the chats go on by themselves. An
automatic update first waits up to 10 minutes for the chats' background commands. If it still cannot
restart after the chats stood paused for 15 minutes, they work on and it tries again later; **Restart Now** in the
Update popover makes it yours. The Update button and `dev3 update` wait for the
background commands of the chats without that limit and pause the chats after them. The button first names
the commands and offers to cut them off instead (**Restart Now**); so does `dev3 update --now`. Servers and
watchers marked as services are neither listed nor waited for. They stop and stay stopped.

Bobr can mark a read-only background wait `restartable: true`. It normally holds up neither updates nor quitting.
If you switch the chat to another account, a wait bound to the previous account appears in the ordinary command list. Choose **Restart When Done** to let it finish or **Restart Now** to interrupt it.
After a clean shutdown, dev3 starts it from the beginning in the same task folder with the remaining timeout,
keeping its handle and log. This requires the same account and Never Ask mode on your own code. A stopped command, a crash,
a closed or hibernated task, or a changed folder does not qualify. An interrupted command is reported to Bobr.

Unsent text is saved and comes back after the restart. Only text dev3
could not save holds it: the Update chip then says "Waiting for unsaved text", its popover lists the
chats of that window, and **Restart Anyway…** restarts after you confirm the text is lost. Turn the whole thing off in
**Settings → System → "Update a remote box on its own"** to hold a box on one build while
you investigate something.

**The restart keeps your link.** With a detached helper, the dying server hands its port and
its *live* `cloudflared` process to the replacement, so the `*.trycloudflare.com` URL does
not change, the host-bound session cookie still matches, and the browser reconnects on its
own. Detached tmux agents survive that restart too; native agents keep the unattended
updater waiting because their output age cannot be observed after a server restart.

Two caveats worth knowing:

- **Under systemd** the unit's cgroup is torn down when the unit stops. Silent updates wait
  for running agents, but a manual restart can still interrupt them (a `--no-tunnel` service can
  opt out, see [Keep agents alive across restarts](#run-it-as-a-service-linux)). The update also
  loses `cloudflared`, so the public URL changes — re-run `dev3 remote url`.
- **There is no "updating…" screen.** A silent overnight restart looks exactly like the box
  falling over. `dev3 remote status` prints a `Last update:` line that explains it.

## Run it as a service (Linux)

```sh
dev3 remote install-service --port 3017   # systemd --user unit, enabled on boot
dev3 remote uninstall-service
```

Tip: `sudo loginctl enable-linger $USER` keeps user services running while you are logged out.
Under systemd the log goes to the journal: `journalctl --user -u dev3-remote.service -f`.

Stop any foreground or backgrounded `dev3 remote` on the same port first (`dev3 remote stop`).
Otherwise the unit cannot bind, and systemd restarts it in a loop, logging `Is port <n> in use?`
each time.

systemd starts the unit with an empty environment, so `install-service` writes these variables
from your shell into the unit as `Environment=` lines and prints what it carried:
`DEV3_TELEMETRY`, `DO_NOT_TRACK`, `DEV3_HOME`, `DEV3_LOG_LEVEL`, `DEV3_CLOUDFLARED_PROTOCOL`,
`DEV3_CLOUDFLARED_EDGE_BIND`. To opt the service out of telemetry, install it like this:

```sh
DEV3_TELEMETRY=off dev3 remote install-service --port 3017
```

To change a carried value later, set it and run `install-service` again. A variable this shell
does not set keeps the value the previous unit carried, so re-running it from a fresh shell (to
change the port, say) does not drop a telemetry opt-out. To remove a carried variable, run
`dev3 remote uninstall-service` first.

**Keep agents alive across restarts (optional, `--no-tunnel` only).** Agent terminals run in a
tmux server that dev3 starts, so they belong to the unit's cgroup, and systemd's default
`KillMode=control-group` kills them all whenever the unit stops or restarts. A service started
with `--no-tunnel` can opt out with a drop-in (`systemctl --user edit dev3-remote.service`):

```ini
[Service]
KillMode=process
```

Then `systemctl --user restart dev3-remote`. The drop-in survives a later `install-service`, which
rewrites the unit itself. Do not use it with the tunnel on: a silent update exits without stopping
`cloudflared` (under systemd it counts on the unit taking it down), so the old one keeps serving the
old public URL while the new server starts another. systemd also logs the surviving processes as
"left-over" on every start; that is expected.

The flip side: `systemctl --user stop`, `dev3 remote stop` and `uninstall-service` now stop only
the server, and the agents keep running. To take everything down, run
`systemctl --user kill dev3-remote` while the unit is up: it signals every process in the unit's
cgroup, agents included.

### WSL: the UI in a Windows browser

Run the server inside WSL2 with `dev3 local --port <n>` and open
`http://localhost:<n>` in a Windows browser: WSL forwards Windows `localhost` into the distro, and
`http://localhost` is a secure context, so notifications and clipboard work without HTTPS. Full
walkthrough, including where projects should live and per-project Claude Code logins:
[Install: Windows via WSL](install.md#windows-via-wsl-with-the-ui-in-a-windows-browser).

## Useful start flags

| Flag | What it does |
|---|---|
| `--port <n>` | Bind a fixed TCP port instead of a random one (ideal for `docker -p 3000:3000` or a preconfigured `ssh -L`) |
| `--no-tunnel` | No Cloudflare tunnel — LAN + SSH forward only |
| `--host <addr>` | Listen address, default `0.0.0.0`. `127.0.0.1` (or `localhost`) keeps the server off the LAN; a local browser, `ssh -L` and the tunnel still reach it. Only these three values. Env: `DEV3_REMOTE_HOST` |
| `--expose-ports=3000,5173` | Also publish your dev-server ports through their own quick tunnels (one URL per port). Retries for 60 s until each port is actually listening |
| `--no-detach` | Stay in the foreground; Ctrl-C stops it |
| `--views-dir <path>` | Serve static assets from a different directory |

### The static access code

`--static-code=<value>` sets a **permanent, multi-use sign-in code**. It is typed on the
browser's sign-in screen; it never appears in the URL or the QR code, both of which keep
carrying a rotating one-time token. It is never rotated, expired or voided, and it works
from any number of browsers and machines — reuse is the point.

The same code can be set without the flag, in **Settings → System → Remote access code**
(stored in plain text in the settings file). `DEV3_REMOTE_STATIC_CODE` wins over that
field where it is set, which is what headless boxes and Docker images use.

Three things worth knowing:

- The code coexists with the QR flow. A new device may scan a QR **or** type the code.
- Changing the code does not sign out devices that are already signed in — a new code
  applies to new sign-ins only.
- A code shorter than the minimum length is **ignored**, and remote access falls back to
  one-time QR links. The Settings field refuses to save one; a hand-edited settings file
  gets a warning in the log instead.

#### The bookmarkable sign-in link

Typing 30 characters on a phone every time the 24-hour session lapses gets old, so
`dev3 remote url` also prints a link that signs you in with nothing typed:

```
https://something.trycloudflare.com/?token=<one-time>#code=<your-code>
```

The code rides the **fragment** (`#…`). Browsers resolve fragments locally and never put
them on the wire, so the code reaches no server log, no tunnel log and no `Referer` header.
The app strips it from the address bar on the first paint. In the desktop app the same link
is behind **Copy sign-in link** in the Remote Access modal — copied to the clipboard, never
shown on screen, because that modal is the one people screenshot.

What the fragment does **not** do: it is still part of the URL, so it enters the browser's
own history, and a bookmark holds the code for as long as the bookmark lives. Anyone who
reaches that bookmark is signed in. That is the trade — a bookmark is your own store, a
proxy log is not.

Anyone holding the code can sign in from anywhere the server is reachable, including over
the public tunnel, so make it long. The CLI prints a warning when a code and a public
tunnel are on together; it does not refuse to start.

## Notifications that reach you when nothing is open

The desktop banner needs the app in front of you and the in-browser notification needs a
tab that is open and connected. Neither survives a shut laptop, which is the moment a
blocked agent costs the most. Two destinations do.

### A command or webhook

Create `~/.dev3.0/notifications.json`. Absent or malformed, nothing is sent — dev-3.0
never picks a destination for you.

```json
{
  "transports": [
    { "kind": "exec", "command": ["/Users/you/.dev3.0/notify-hook.sh"] },
    { "kind": "webhook", "url": "https://your-host/notify", "headers": { "authorization": "Bearer …" } }
  ],
  "includeContent": true,
  "levels": ["info", "error"]
}
```

| Key | Default | Meaning |
|---|---|---|
| `transports` | — | `exec` runs a command with the event as JSON on **stdin**; `webhook` POSTs the same JSON |
| `includeContent` | `true` | Include task titles and project names. Also settable per transport |
| `levels` | all | Allowlist of `info` / `success` / `error` |
| `timeoutMs` | `5000` | Per transport |

`chmod 600` it if a transport carries a token. Commands are argv-only and the payload
arrives on stdin, so a task title can never reach a shell. A hook that hangs or fails is
logged and dropped; it cannot fail the task transition that triggered it.

Set `"includeContent": false` on a transport whose operator you would not show a client's
repo name to — a public ntfy topic is readable by anyone who guesses its name. It leaves
the task ids, so the hook can still link back.

### Web Push, including an iPhone

Open dev-3.0 in a browser over HTTPS. The first time a browser could accept push, a toast
offers it — tapping that takes you to the setting, where you allow notifications and turn
push on. It is offered once; if you dismiss it, the same controls are under **Settings →
Notifications → Push to this device**.

The payload is encrypted end to end (RFC 8291), so Apple's and Google's push services relay
it without being able to read it, and dev-3.0 needs no account with either. The keypair is
generated on this machine, at `~/.dev3.0/web-push-keys.json`.

Two requirements, and both fail quietly if you miss them:

1. **A valid certificate.** A plain `http://` LAN address is not a secure context and
   cannot register a service worker at all.
2. **On iPhone and iPad, install it first** — Share → Add to Home Screen, then open it
   from that icon. A Safari tab has no notification API whatsoever, so the button will
   tell you so rather than appearing to work.

**Use an origin that does not change.** A quick tunnel gets a new
`*.trycloudflare.com` hostname on every `cloudflared` process, and a subscription is
bound to its origin: after a restart the old registration keeps firing notifications for
an address that no longer loads, and you have to install again. Any of these give you a
stable one:

```sh
# Tailscale — free, private to your tailnet, no domain needed
tailscale serve --bg --https=443 http://127.0.0.1:<port>

# A named Cloudflare tunnel — needs a Cloudflare account and your own domain
cloudflared tunnel create dev3
cloudflared tunnel route dns dev3 dev3.yourdomain.com
cloudflared tunnel run dev3

# or any reverse proxy you already run, terminating TLS in front of dev3 remote
```

Pass `--port` as well, so the port is stable too: the origin is scheme, host **and** port.
Serving the **desktop app** rather than `dev3 remote`? Pin it in Settings → System →
**Remote access port**; `DEV3_REMOTE_PORT` never reaches the app, because every `DEV3_*`
variable is stripped out of the imported shell environment.

> **If that node also has Tailscale Funnel enabled, serve on 443, not another port.** Funnel
> publishes public DNS records for the machine's `ts.net` name, and those point at Tailscale's
> ingress servers, which only terminate TLS for 443. A phone that resolves the name from public
> DNS then fails the handshake on any other port — Safari reports "could not establish a secure
> connection" and the request never reaches your machine at all. Plain HTTP straight to the
> tailnet IP still works, which is a quick way to confirm the tunnel itself is healthy.

**Enabled it and nothing arrives?** Check in this order.

1. **Confirm the device registered.** `~/.dev3.0/web-push-subscriptions.json` should list it.
   Empty means enrolment never completed — the toggle in Settings reports which requirement
   is missing.
2. **Confirm something is actually notifying.** This is the usual answer. dev-3.0 does not
   notify on every task event: a status change only notifies for a task you marked
   **watched**. To prove the path end to end regardless, run
   `dev3 notify "test" --desktop --task <id>` — it goes through the same delivery as
   everything else.
3. **Check the log.** An accepted push logs `Push accepted` with the push service's host; a
   rejection logs the status. A device the service reports as gone (404/410) is dropped from
   the store automatically, so a phone that was reinstalled simply stops appearing.

Each registered browser is its own device. Enrolling a laptop and a phone notifies both;
turning it off in Settings removes only the device you are on.

## Security notes

- The rotating token is the only credential; treat a live tunnel URL as a live session.
- Terminal streams come from an internal server that listens on `127.0.0.1` only and requires a
  per-launch token. A browser never talks to it: LAN, tunnel and SSH sessions reach terminals
  through the signed-in `/pty` route of the remote server.
- Diagnostic logs are kept for 14 days locally and redact prompt-bearing payloads and command
  arguments — see [Local diagnostic logs](diagnostic-logs.md).
- SSH port-forwarding exposes nothing publicly and reuses your existing SSH credentials. It is
  the right default for anything sensitive.
- External senders (`dev3 message --as-sender`, `dev3 sender inbox`) speak only over the local
  CLI socket, never through the remote server or its tunnel; see the glossary.

`dev3 remote --help` prints the complete flag reference.
