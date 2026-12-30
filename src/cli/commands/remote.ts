import { existsSync, mkdirSync, openSync } from "node:fs";
import { spawn } from "node:child_process";
import QRCode from "qrcode";
import type { ParsedArgs } from "../args";
import type { RemoteAccessInfo } from "../../shared/types";
import { exitError, exitUsage, printDetail } from "../output";
import { clearToStop } from "./remote-stop-gate";
import { rejectUnknownFlags } from "../flag-validation";
import { sendRequest } from "../socket-client";
import { installRemoteService, parseHostFlag, uninstallRemoteService } from "./remote-service";
import { STATIC_CODE_PUBLIC_TUNNEL_WARNING, shouldWarnAboutPublicTunnel } from "../remote-static-code-notice";
import { CLI_EXIT_CODE_APP_NOT_RUNNING, CLI_EXIT_CODE_COMMAND_FAILED } from "../../shared/cli-exit-codes";
import { HTTP_REQUEST_LIMIT, HTTP_REQUEST_LIMIT_ENV } from "../../shared/http-request-limit";
import { restartWithHttpRequestLimit } from "../http-request-limit";
import { CARD_MOVE_WAIT_MS } from "../../shared/card-move-wait";
import { readLogTail } from "../log-tail";
import { defaultLaunchShellPath, powerShellQuote } from "../../shared/platform-launch";
import { MIN_REMOTE_STATIC_CODE_LENGTH, remoteStaticCodeError } from "../../shared/remote-static-code";
import {
	REMOTE_DIR,
	REMOTE_LOG_FILE,
	acquireStartLock,
	clearRemoteState,
	isProcessAlive,
	readRemoteState,
	releaseStartLock,
} from "../../bun/remote-state";
import { listenHostError, isScannableAccessUrl } from "../../shared/remote-listen-host";

/** The server may use all of the card-move wait before it exits; past this it is stuck. */
const STOP_GRACE_MS = CARD_MOVE_WAIT_MS + 5_000;

const REMOTE_HELP = `dev3 remote — run dev-3.0 in headless mode with a browser UI.

Usage:
  dev3 remote [start] [--no-detach] [--no-tunnel] [--expose-ports=<ports>] [--port <n>] [--host <addr>] [--views-dir <path>]
  dev3 remote status
  dev3 remote url
  dev3 remote restart [<start flags>]
  dev3 remote logs [--follow] [--lines <n>]
  dev3 remote stop
  dev3 remote install-service [--port <n>] [--host <addr>] [--no-tunnel] [--no-start]
  dev3 remote uninstall-service

  (default subcommand is "start"; bare "dev3 remote" starts the server in the
   BACKGROUND and returns to your shell — add --no-detach to keep it foreground)

What it does:
  Starts a Bun-only dev-3.0 server (no GUI window) and serves the full web UI
  to any browser over HTTP + WebSocket. Prints an ASCII QR code and an access
  URL signed with a short-lived (65s, single-use) JWT token — the QR is
  auto-refreshed every 60 seconds, matching the GUI modal's behavior.

  By default a Cloudflare quick tunnel (trycloudflare.com) is started and its
  public URL is included in the QR, so you can connect from any device without
  setting up SSH port-forwarding. \`cloudflared\` is installed as a brew
  dependency. A custom tunnel command (Settings → System → Tunnel provider)
  replaces the quick tunnel for every tunnel dev3 starts, this one included.
  Pass --no-tunnel for local-only mode (LAN + SSH forward only).

Subcommands:
  start (default)     Start the headless server in the BACKGROUND (survives the
                      current shell), wait until the Cloudflare tunnel is actually
                      reachable (so the link resolves the instant you click it),
                      print the public access link, and return. Add --no-detach
                      to keep it in the foreground instead.
  status              Show whether a server is running, its PID, port, and uptime.
  url                 Print a fresh access URL + QR for the running server. Handy
                      from a new SSH session to re-scan without rerunning start.
  restart             Stop the running background server, then start a fresh one.
                      Pass any start flags (--port, --no-tunnel, …) for the new server.
  logs                Tail the background server's log (~/.dev3.0/remote/remote.log).
                      Add --follow to stream live, --lines <n> to choose how many to show.
                      (Under systemd: \`journalctl --user -u dev3-remote.service -f\`.)
  stop                Stop the background server (SIGTERM, then SIGKILL fallback).

  In a terminal, stop and restart first name the background commands of your
  agents that would be cut off, and offer to wait for them. Without a terminal
  (a script, a service manager) they act at once.

  install-service     (Linux) Install + enable a systemd --user unit so the
                      server survives logout and starts on boot. Accepts the
                      same start flags (e.g. --port, --no-tunnel). The unit runs
                      in the foreground under systemd — do NOT pass --detach.
                      Carries DEV3_TELEMETRY, DO_NOT_TRACK, DEV3_HOME and a few
                      other DEV3_* settings from this shell into the unit.
  uninstall-service   (Linux) Stop, disable, and remove the systemd --user unit.

Flags (start):
  --no-detach
      Keep the server in the FOREGROUND (don't background it). The live banner +
      QR stay on screen and Ctrl-C stops it. Required when a supervisor owns the
      process — systemd (Type=simple), a Docker CMD, etc. The default (no flag)
      backgrounds the server, redirects stdout/stderr to ${REMOTE_LOG_FILE},
      and returns to your shell — then use \`dev3 remote url\` for the link and
      \`dev3 remote stop\` to shut it down. (\`--detach\` is accepted too, but it
      is already the default.)

  --no-tunnel
      Skip the Cloudflare quick tunnel — only LAN + SSH-forward URLs are
      shown. Use this when the machine is already on a trusted network and
      you don't want to expose anything to the public internet, or when
      \`cloudflared\` is unavailable.

  --expose-ports=<csv>
      Comma-separated list of dev-server ports to expose at startup through
      the configured tunnel provider (Cloudflare quick tunnels by default, one
      tunnel per port with its own URL). Retries every 2 s for 60 s until the port
      is actually listening. Useful for headless boxes where you can't click
      the GUI \`Expose\` button.
      Example: --expose-ports=3000,5173

  --port <n>
      Bind to a fixed TCP port instead of a random one. Useful when running
      inside Docker (so you can publish \`-p <n>:<n>\`) or when you want to
      preconfigure an SSH \`-L\` forward without scraping the banner line.
      Valid range: 1-65535. Defaults to a random free port.

  --host <addr>
      Address to listen on. Defaults to 0.0.0.0 (every interface, so LAN
      devices can scan the QR). Pass 127.0.0.1 (or localhost) to accept
      connections from this machine only: a local browser, an SSH -L forward
      and the tunnel still work, the LAN does not. Combine with --no-tunnel
      for a fully local server. Accepts 127.0.0.1, localhost or 0.0.0.0.

  --views-dir <path>
      Override the directory served as static assets (defaults to the
      dist/ next to the binary, or the current working directory's ./dist).

  --static-code=<value>
      Set a permanent sign-in code. It is typed on the browser's sign-in
      screen — it never appears in the URL or the QR, both of which keep
      carrying a rotating one-time token. \`dev3 remote url\` prints a
      bookmarkable link that carries it in the #fragment, so a saved bookmark
      signs in with nothing typed; a fragment is never sent to a server.
      Reusable from any number of devices, and it is never rotated or voided.
      Anyone holding it can sign in, so make it long, and failed attempts are
      throttled. Minimum length: ${MIN_REMOTE_STATIC_CODE_LENGTH} characters.

Connection options shown on startup:
  ① Public tunnel URL (Cloudflare quick tunnel, unless --no-tunnel)
  ② LAN — scan the QR from any device on the same network
  ③ SSH port-forward — \`ssh -L <port>:localhost:<port> user@<server>\`

  Tunnel is the easiest to use from anywhere. SSH is the most private — no
  public exposure, uses your existing SSH credentials, browser points at
  http://localhost.

Examples:
  dev3 remote                              # background + tunnel + LAN + SSH forwarding (returns to shell)
  dev3 remote --no-detach                  # stay in the foreground (watch the QR, Ctrl-C to stop)
  dev3 remote url                          # print a fresh QR/URL for the running server
  dev3 remote restart --port 3000          # restart the background server on a fixed port
  dev3 remote logs --follow                # follow the background server log live
  dev3 remote stop                         # shut the background server down
  dev3 remote install-service --port 3017  # (Linux) run as a systemd --user service
  dev3 remote uninstall-service            # (Linux) remove the systemd --user service
  dev3 remote --no-tunnel                  # LAN + SSH only (no public URL)
  dev3 remote --no-tunnel --host 127.0.0.1 # this machine only (no LAN, no public URL)
  dev3 local                               # same as the line above (alias)
  dev3 remote --port 3000                  # fixed port (ideal for Docker -p 3000:3000)
  dev3 remote --expose-ports=3000,5173     # also expose dev-server ports publicly
`;

export async function handleRemote(subcommand: string | undefined, args: ParsedArgs): Promise<void> {
	if (args.flags.help === "true" || args.flags.h === "true") {
		process.stdout.write(REMOTE_HELP);
		return;
	}

	switch (subcommand) {
		case undefined:
		case "start":
			return startRemote(args);
		case "status":
			return statusRemote(args);
		case "url":
			return urlRemote(args);
		case "restart":
			return restartRemote(args);
		case "logs":
			return logsRemote(args);
		case "stop":
			return stopRemote(args);
		case "install-service":
			return installRemoteService(args);
		case "uninstall-service":
			return uninstallRemoteService(args);
		default:
			exitUsage(
				`Unknown subcommand: remote ${subcommand}\n` +
				"Available: dev3 remote [start], dev3 remote status, dev3 remote url, dev3 remote restart,\n" +
				"           dev3 remote logs, dev3 remote stop, dev3 remote install-service, dev3 remote uninstall-service\n" +
				'Run "dev3 remote --help" for usage.',
			);
	}
}

/**
 * Validate `dev3 remote` start flags and collect the DEV3_REMOTE_* env the
 * headless server reads at boot. Exits (exitUsage) on the first invalid flag
 * BEFORE returning, so a bad flag never pollutes process.env (foreground path)
 * nor detaches a child that would immediately die (--detach path).
 */
function collectRemoteEnv(args: ParsedArgs): Record<string, string> {
	const remoteEnv: Record<string, string> = {};
	if (args.flags["no-tunnel"] === "true") {
		remoteEnv.DEV3_REMOTE_NO_TUNNEL = "1";
	}
	const host = parseHostFlag(args);
	if (host !== undefined) {
		remoteEnv.DEV3_REMOTE_HOST = host;
	} else {
		// An inherited value reaches the server too, so a typo must not slip past the CLI.
		const inherited = process.env.DEV3_REMOTE_HOST?.trim();
		const problem = inherited ? listenHostError(inherited) : null;
		if (problem) {
			exitUsage(`DEV3_REMOTE_HOST ${problem}`);
		}
	}
	if (args.flags["views-dir"] && args.flags["views-dir"] !== "true") {
		remoteEnv.DEV3_VIEWS_DIR = args.flags["views-dir"];
	}
	if (args.flags.port !== undefined) {
		if (args.flags.port === "true") {
			exitUsage(`--port requires a value: --port <1-65535>`);
		}
		const n = Number.parseInt(args.flags.port, 10);
		if (!Number.isFinite(n) || n < 1 || n > 65535 || String(n) !== args.flags.port.trim()) {
			exitUsage(`--port must be an integer in 1-65535 (got "${args.flags.port}")`);
		}
		remoteEnv.DEV3_REMOTE_PORT = String(n);
	}
	if (args.flags["static-code"] && args.flags["static-code"] !== "true") {
		const code = args.flags["static-code"];
		const problem = remoteStaticCodeError(code);
		if (problem) {
			exitUsage(`--static-code ${problem}`);
		}
		remoteEnv.DEV3_REMOTE_STATIC_CODE = code;
	} else if (args.flags["static-code"] === "true") {
		exitUsage(`--static-code requires a value: --static-code=<your-code>`);
	}
	if (args.flags["expose-ports"] !== undefined) {
		if (args.flags["expose-ports"] === "true") {
			exitUsage(`--expose-ports requires a value: --expose-ports=3000,5173`);
		}
		const raw = args.flags["expose-ports"];
		const ports: number[] = [];
		for (const part of raw.split(",")) {
			const trimmed = part.trim();
			const n = Number.parseInt(trimmed, 10);
			if (!Number.isFinite(n) || n < 1 || n > 65535 || String(n) !== trimmed) {
				exitUsage(`--expose-ports: invalid port "${trimmed}" (must be integer in 1-65535)`);
			}
			ports.push(n);
		}
		if (ports.length === 0) {
			exitUsage(`--expose-ports: at least one port required`);
		}
		remoteEnv.DEV3_REMOTE_EXPOSE_PORTS = ports.join(",");
	}
	// A static code on a public tunnel is a warning, never a refusal — see
	// remote-static-code-notice.ts. The env is read alongside the flag so an
	// exported DEV3_REMOTE_STATIC_CODE gets the same line instead of sneaking past.
	if (shouldWarnAboutPublicTunnel({
		flagCode: remoteEnv.DEV3_REMOTE_STATIC_CODE,
		envCode: process.env.DEV3_REMOTE_STATIC_CODE,
		tunnelDisabled: remoteEnv.DEV3_REMOTE_NO_TUNNEL === "1",
	})) {
		process.stderr.write(`${STATIC_CODE_PUBLIC_TUNNEL_WARNING}\n`);
	}
	return remoteEnv;
}

function delay(ms: number): Promise<void> {
	return new Promise((r) => setTimeout(r, ms));
}

export interface TunnelWaitTimings {
	pollIntervalMs: number;
	connectTimeoutMs: number;
	probeIntervalMs: number;
	probeTimeoutMs: number;
	settleMs: number;
}

// Tunable so unit tests can shrink the waits without patching timers.
export const REMOTE_TUNNEL_WAIT: TunnelWaitTimings = {
	pollIntervalMs: 750,
	connectTimeoutMs: 30_000,
	probeIntervalMs: 1_000,
	// Cloudflare's edge usually starts routing 2-3s after cloudflared reports the
	// hostname, occasionally up to ~10s — probe until it actually answers.
	probeTimeoutMs: 20_000,
	// A small margin so a fresh browser click never races the just-live edge.
	settleMs: 1_000,
};

/**
 * End-to-end reachability probe for a Cloudflare quick-tunnel URL. Returns true
 * only once a request travels the whole path (DNS → Cloudflare edge → our origin
 * through the tunnel): the record must exist AND the tunnel must be registered.
 * A thrown fetch (NXDOMAIN/connection refused/TLS not ready) or a Cloudflare
 * edge error (HTTP 520-530, e.g. 1033 "tunnel not ready") means "not live yet".
 * Any other status — 200/301/401/404 — proves the request reached our server.
 * Exported for unit tests. `redirect: manual` + HEAD keep it a single hop.
 */
export async function isTunnelLive(url: string): Promise<boolean> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 5_000);
	try {
		const resp = await fetch(url, { method: "HEAD", redirect: "manual", signal: controller.signal });
		return resp.status < 520 || resp.status > 530;
	} catch {
		return false;
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Block until the running server's Cloudflare tunnel is actually reachable, so
 * the QR/link we print resolves the instant the user clicks it. Two phases:
 *   1. Poll the server's CLI socket until cloudflared reports a tunnel hostname.
 *   2. Actively probe that URL until Cloudflare's edge routes it end-to-end.
 * Phase 2 is what prevents the DNS_PROBE_FINISHED_NXDOMAIN trap: cloudflared
 * announces the hostname a few seconds before the edge serves it, and a browser
 * that clicks too early caches the negative DNS lookup and then hangs. Progress
 * dots make the wait visible. APP_NOT_RUNNING means the socket is still booting —
 * keep waiting, don't fail. Returns false (best-effort) if either phase times
 * out; the caller falls back to printing the link with a caveat. Exported for
 * unit tests — `probe` is injectable so they need no real network.
 */
export async function awaitTunnelReady(
	socketPath: string,
	timings: TunnelWaitTimings,
	probe: (url: string) => Promise<boolean> = isTunnelLive,
): Promise<boolean> {
	// Phase 1 — wait for cloudflared to report a hostname.
	const urlDeadline = Date.now() + timings.connectTimeoutMs;
	let tunnelUrl: string | null = null;
	let announced = false;
	while (Date.now() < urlDeadline) {
		try {
			const resp = await sendRequest(socketPath, "remote.accessUrl", {});
			if (resp.ok) tunnelUrl = (resp.data as RemoteAccessInfo).tunnelUrl;
		} catch (err) {
			if (!(err instanceof Error && err.message === "APP_NOT_RUNNING")) throw err;
		}
		if (tunnelUrl) break;
		if (!announced) {
			process.stdout.write("Waiting for the Cloudflare tunnel to come up (this takes a few seconds)…\n");
			announced = true;
		}
		await delay(timings.pollIntervalMs);
	}
	if (!tunnelUrl) return false;

	// Phase 2 — the hostname exists, but the edge needs a moment to start routing
	// it. Probe until a request reaches our origin so we never hand the user a
	// link that resolves to NXDOMAIN (which the browser would then cache).
	process.stdout.write("Tunnel registered — verifying it's reachable ");
	const probeDeadline = Date.now() + timings.probeTimeoutMs;
	let live = false;
	while (Date.now() < probeDeadline) {
		if (await probe(tunnelUrl)) {
			live = true;
			break;
		}
		process.stdout.write(".");
		await delay(timings.probeIntervalMs);
	}
	process.stdout.write(live ? " reachable!\n" : " still not reachable\n");
	if (live && timings.settleMs > 0) await delay(timings.settleMs);
	return live;
}

/**
 * Compute the argv to hand `spawn(execPath, …)` when backgrounding ourselves.
 *
 * The detached child re-runs THIS `remote` invocation in the foreground. The
 * correct child args are the *user-facing* args only — `argv.slice(2)` ("remote"
 * + the user's flags), which is exactly what `main()` parses as `rawArgs`. Two
 * runtimes, two argv shapes:
 *
 *   • Compiled binary  argv = [binPath, "/$bunfs/root/dev3", "remote", …]
 *     `execPath` IS the binary, and bun re-injects the "/$bunfs/root/dev3" entry
 *     as the child's argv[1] on its own — so we must pass ONLY the user args.
 *     The original bug passed `slice(1)`, re-sending "/$bunfs/root/dev3" as a
 *     positional; bun's re-injection then shoved it to the child's argv[2], where
 *     `main()` parsed it as the command ("Unknown command: /$bunfs/root/dev3")
 *     and the background server died on startup.
 *
 *   • Dev (bun run)    argv = [bunPath, "<abs>/main.ts", "remote", …]
 *     `execPath` is `bun`, which needs the entry script as its first arg, so we
 *     prepend argv[1] (the script path) ahead of the user args.
 *
 * Always strips any --detach/--no-detach the user passed and appends a single
 * --no-detach so the child runs in the foreground (it IS the server) and does
 * not recursively background itself. Exported for unit tests.
 */
export function computeDetachedChildArgs(argv: string[], execPath: string): string[] {
	const userArgs = argv.slice(2).filter((a) => a !== "--detach" && a !== "--no-detach");
	const runningViaBun = execPath.endsWith("/bun") || execPath.endsWith("\\bun.exe");
	const childArgs = runningViaBun ? [argv[1], ...userArgs] : userArgs;
	childArgs.push("--no-detach");
	return childArgs;
}

// ── start ────────────────────────────────────────────────────────────────────

async function startRemote(args: ParsedArgs): Promise<void> {
	if (args.positional.length > 0) {
		exitUsage(`Unknown positional argument: "${args.positional[0]}"\nRun "dev3 remote --help" for usage.`);
	}
	rejectUnknownFlags(args, [
		"no-tunnel", "views-dir", "static-code", "port", "host", "expose-ports", "detach", "no-detach", "help", "h",
	]);

	const remoteEnv = collectRemoteEnv(args); // validates; exits on a bad flag

	// Detached is the DEFAULT. `dev3 remote` is a human-typed command, so the
	// lazy/expected outcome is "start it in the background and give me my shell
	// back" — you then manage it with status/url/stop. Pass --no-detach to stay
	// in the foreground; that's required by supervised contexts that OWN the
	// process (systemd Type=simple, Docker CMD, the debug-ui skill) and by the
	// interactive "watch the live QR, Ctrl-C to quit" flow — all of which pass
	// --no-detach explicitly. `--detach` is still accepted as a no-op (it just
	// names the default), and --no-detach wins if both are given.
	const foreground = args.flags["no-detach"] === "true";
	if (!foreground) {
		await startDetached();
		return;
	}

	restartWithHttpRequestLimit([...process.execArgv, ...computeDetachedChildArgs(process.argv, process.execPath)]);

	// Foreground: boot the headless server IN-PROCESS (single-binary model, #744).
	// `dev3` and the old standalone `dev3-server` are one binary now; the server
	// lives behind this dynamic import so it stays out of the CLI's static startup
	// graph (a guard test enforces this — see __tests__/cli-startup-graph.test.ts).
	// DEV3_HEADLESS must be set BEFORE the import so the electrobun-platform shim
	// short-circuits to no-op stubs; `await import()` is a statement, so it never
	// hoists above these assignments. headless-entry boots on import and keeps the
	// process alive via its own handles, so this import never resolves until the
	// server stops.
	Object.assign(process.env, remoteEnv);
	process.env.DEV3_HEADLESS = "1";
	await import("../../bun/headless-entry");
}

async function startDetached(): Promise<void> {
	// Hold an exclusive start lock across the whole check → spawn → readiness-wait
	// window. The lifecycle state file is a singleton, so without this two
	// simultaneous `--detach` launches could both pass the "already running?"
	// check and orphan each other's server (F4). The lock is held until the child
	// has recorded its state — at which point the state file itself enforces
	// uniqueness — then released.
	const lockFd = acquireStartLock();
	if (lockFd === null) {
		exitError(
			"Another `dev3 remote --detach` is already starting up.",
			"Wait a moment and retry, or check `dev3 remote status`.",
		);
		return;
	}
	let lockReleased = false;
	const releaseLock = (): void => {
		if (lockReleased) return;
		lockReleased = true;
		releaseStartLock(lockFd);
	};

	try {
		// Refuse to launch a second managed server — see the lock comment above.
		const existing = readRemoteState();
		if (existing && isProcessAlive(existing.pid)) {
			releaseLock();
			exitError(
				`A dev3 remote server is already running (pid ${existing.pid}, port ${existing.port}).`,
				"Use `dev3 remote url` to get its link, or `dev3 remote stop` to shut it down first.",
			);
		}
		if (existing) clearRemoteState(); // stale record from a dead server

		mkdirSync(REMOTE_DIR, { recursive: true });
		const logFd = openSync(REMOTE_LOG_FILE, "a");

		// Single-binary model: re-run THIS invocation's `remote` command, detached,
		// so the child boots the server in-process and survives the shell. The argv
		// reshaping — and the compiled-binary "/$bunfs/root/dev3" footgun it avoids
		// — lives in computeDetachedChildArgs so it can be unit-tested for both the
		// `bun run` (dev) and compiled-binary (prod) argv shapes.
		const childArgs = computeDetachedChildArgs(process.argv, process.execPath);
		const childEnv: NodeJS.ProcessEnv = {
			...process.env,
			DEV3_REMOTE_LOG_FILE: REMOTE_LOG_FILE,
			[HTTP_REQUEST_LIMIT_ENV]: String(HTTP_REQUEST_LIMIT),
		};
		const child = spawn(process.execPath, childArgs, {
			stdio: ["ignore", logFd, logFd],
			env: childEnv,
			detached: true,
		});

		// A ChildProcess emits "error" (not "exit") when the binary can't be
		// executed at all — ENOENT, EACCES, wrong arch (EBADARCH), AV quarantine.
		// Without a listener Node re-throws it as an uncaught exception, crashing
		// the CLI with a raw stack trace instead of our friendly message (F2).
		let childExited = false;
		let startupErrorMessage: string | null = null;
		child.on("error", (err) => { childExited = true; startupErrorMessage = err.message; });
		child.on("exit", (code) => { childExited = true; void code; });
		child.unref();

		const pid = child.pid;
		process.stdout.write(`Starting dev3 remote in the background (pid ${pid ?? "?"})…\n`);

		// Wait for the server to write its lifecycle state.
		const deadlineMs = Date.now() + 20_000;
		let recorded: ReturnType<typeof readRemoteState> = null;
		while (Date.now() < deadlineMs) {
			if (childExited) {
				releaseLock();
				exitError(
					"The background server exited during startup.",
					startupErrorMessage
						? `Could not start it: ${startupErrorMessage}`
						: `Check the log for details:\n  ${REMOTE_LOG_FILE}`,
				);
			}
			const state = readRemoteState();
			if (state && state.pid === pid && state.port > 0) {
				recorded = state;
				break;
			}
			await delay(250);
		}

		// State is recorded (or we timed out) — the state file now guards
		// uniqueness, so we can drop the lock before the slower URL fetch.
		releaseLock();

		if (!recorded) {
			// Started but never reported in — likely slow startup. Don't fail;
			// point the user at status/log so we don't hang forever.
			process.stdout.write(
				`Server started (pid ${pid ?? "?"}) but did not report readiness within 20s.\n` +
				`Check \`dev3 remote status\` or the log at ${REMOTE_LOG_FILE}.\n`,
			);
			process.exit(0);
		}

		// A public tunnel was requested (default): the server starts it AFTER
		// recording its state, and Cloudflare's edge only begins routing a few
		// seconds after cloudflared reports the hostname. Wait for it to be
		// reachable end-to-end before printing — otherwise the QR/link is either a
		// useless LAN address or a public URL that resolves to NXDOMAIN if clicked
		// too early (the browser then caches the miss and hangs).
		if (recorded.tunnelRequested) {
			const tunnelUp = await awaitTunnelReady(recorded.socketPath, REMOTE_TUNNEL_WAIT);
			if (!tunnelUp) {
				process.stdout.write(
					"\nThe Cloudflare tunnel didn't come up in time — the link below may not resolve yet.\n" +
					"Wait a few seconds and refresh (clicking too early can cache a DNS miss), or run\n" +
					"`dev3 remote url` again for a fresh link.\n",
				);
			}
		}

		try {
			await printAccessForState(recorded.socketPath, {
				header: `dev3 remote is running in the background (pid ${pid}, port ${recorded.port}).`,
				withQr: true,
				notRunningIsFatal: false, // server IS alive (state recorded) — a lagging socket is "booting", not "dead"
			});
		} catch (err) {
			if (err instanceof Error && err.message === "APP_NOT_RUNNING") {
				// The server recorded its state but its CLI socket isn't accepting
				// yet. It's booting, not dead — don't clear state or fail hard.
				process.stdout.write(
					`Server is running (pid ${pid}, port ${recorded.port}) but the link isn't ready yet.\n` +
					`Run \`dev3 remote url\` in a moment for the QR + URL.\n`,
				);
				process.exit(0);
			}
			throw err;
		}
		process.stdout.write(
			`\nManage it with:  dev3 remote url   (fresh link)\n` +
			`                 dev3 remote status\n` +
			`                 dev3 remote stop\n` +
			`Logs:  ${REMOTE_LOG_FILE}\n`,
		);
		process.exit(0);
	} finally {
		// Backstop: process.exit() above skips finally in production, but exitError
		// throws under test — make sure the lock never leaks there.
		releaseLock();
	}
}

// ── status ─────────────────────────────────────────────────────────────────

async function statusRemote(args: ParsedArgs): Promise<void> {
	rejectUnknownFlags(args, ["help", "h"]);

	const state = readRemoteState();
	if (!state) {
		process.stdout.write("No dev3 remote server is running.\n");
		process.exit(0);
	}
	if (!isProcessAlive(state.pid)) {
		clearRemoteState();
		process.stdout.write("No dev3 remote server is running (cleared a stale record).\n");
		process.exit(0);
	}

	const uptime = state.startedAt ? formatUptime(state.startedAt) : "unknown";
	const fields: Array<[string, string]> = [
		["State:", "running"],
		["PID:", String(state.pid)],
		["Port:", String(state.port)],
		["Uptime:", uptime],
		["Tunnel:", state.tunnelRequested ? "requested" : "disabled (--no-tunnel)"],
		["Static code:", state.staticCode ? "yes (permanent, reusable)" : "no (QR token only)"],
		["Version:", state.version || "unknown"],
	];
	if (state.logFile) fields.push(["Log:", state.logFile]);
	// A self-update restarts the server with no visible "updating…" state anywhere,
	// so without this line an overnight restart is indistinguishable from a crash.
	if (state.lastUpdate) {
		fields.push([
			"Last update:",
			`${state.lastUpdate.fromVersion} → ${state.lastUpdate.toVersion}` +
			(state.lastUpdate.startedAt ? ` (started ${state.lastUpdate.startedAt})` : ""),
		]);
	}
	printDetail(fields);

	// Best-effort: append a fresh access URL if the server's socket answers.
	try {
		const resp = await sendRequest(state.socketPath, "remote.accessUrl", {});
		if (resp.ok) {
			const info = resp.data as RemoteAccessInfo;
			process.stdout.write(`\nAccess URL (fresh token):\n  ${info.url}\n`);
			if (info.tunnelUrl) process.stdout.write(`Public tunnel:\n  ${info.tunnelUrl}\n`);
		}
	} catch {
		// Socket unreachable but PID alive — server may still be booting. The
		// PID/port above are enough; `dev3 remote url` retries the link.
	}
	process.exit(0);
}

// ── url ──────────────────────────────────────────────────────────────────────

async function urlRemote(args: ParsedArgs): Promise<void> {
	rejectUnknownFlags(args, ["help", "h"]);

	const state = readRemoteState();
	if (!state || !isProcessAlive(state.pid)) {
		if (state) clearRemoteState();
		exitError(
			"No dev3 remote server is running.",
			"Start one with `dev3 remote` — it runs in the background by default; then `dev3 remote url` re-prints the link.",
			CLI_EXIT_CODE_APP_NOT_RUNNING,
		);
	}

	await printAccessForState(state.socketPath, {
		header: `dev3 remote (pid ${state.pid}, port ${state.port}):`,
		withQr: true,
		notRunningIsFatal: true,
	});
	process.exit(0);
}

// ── stop ─────────────────────────────────────────────────────────────────────

async function stopRemote(args: ParsedArgs): Promise<void> {
	rejectUnknownFlags(args, ["help", "h"]);

	const state = readRemoteState();
	if (!state) {
		process.stdout.write("No dev3 remote server is running.\n");
		process.exit(0);
	}
	if (!isProcessAlive(state.pid)) {
		clearRemoteState();
		process.stdout.write("No dev3 remote server is running (cleared a stale record).\n");
		process.exit(0);
	}

	const cleared = await clearToStop(state, "stop", STOP_GRACE_MS);
	if (cleared === "kept") process.exit(CLI_EXIT_CODE_COMMAND_FAILED);
	if (cleared === "gone") {
		clearRemoteState();
		process.stdout.write(`Stopped dev3 remote server (pid ${state.pid}).\n`);
		process.exit(0);
	}

	try {
		process.kill(state.pid, "SIGTERM");
	} catch (err) {
		const code = (err as NodeJS.ErrnoException).code;
		if (code === "EPERM") {
			exitError(`Cannot stop server (pid ${state.pid}) — it is owned by another user.`);
		}
		// ESRCH: it died between our liveness check and the signal — treat as stopped.
		clearRemoteState();
		process.stdout.write(`dev3 remote server (pid ${state.pid}) was already stopped.\n`);
		process.exit(0);
	}

	// Wait for graceful exit, then escalate to SIGKILL.
	const graceMs = Date.now() + STOP_GRACE_MS;
	while (Date.now() < graceMs) {
		if (!isProcessAlive(state.pid)) {
			clearRemoteState();
			process.stdout.write(`Stopped dev3 remote server (pid ${state.pid}).\n`);
			process.exit(0);
		}
		await delay(200);
	}

	try {
		process.kill(state.pid, "SIGKILL");
	} catch { /* already gone */ }
	clearRemoteState();
	process.stdout.write(`Force-stopped dev3 remote server (pid ${state.pid}) after it ignored SIGTERM.\n`);
	process.exit(0);
}

// ── restart ────────────────────────────────────────────────────────────────

async function restartRemote(args: ParsedArgs): Promise<void> {
	// Stop the running background server (if any), then start a fresh one with the
	// flags passed to THIS command. Flag validation and the actual (re)launch are
	// delegated to startRemote → startDetached, so restart inherits exactly the
	// same flag surface as start; we only own the "kill the current one first" step.
	const state = readRemoteState();
	const cleared = state && isProcessAlive(state.pid) ? await clearToStop(state, "restart", STOP_GRACE_MS) : "gone";
	if (cleared === "kept") process.exit(CLI_EXIT_CODE_COMMAND_FAILED);
	if (state && cleared === "signal") {
		process.stdout.write(`Stopping dev3 remote server (pid ${state.pid})…\n`);
		try {
			process.kill(state.pid, "SIGTERM");
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "EPERM") {
				exitError(`Cannot restart server (pid ${state.pid}) — it is owned by another user.`);
			}
			// ESRCH: it died between the liveness check and the signal — fall through.
		}
		const graceMs = Date.now() + STOP_GRACE_MS;
		while (Date.now() < graceMs && isProcessAlive(state.pid)) {
			await delay(200);
		}
		if (isProcessAlive(state.pid)) {
			try { process.kill(state.pid, "SIGKILL"); } catch { /* already gone */ }
		}
	}
	// Drop any stale record so startDetached's "already running?" guard sees a clean
	// slate — a server we just SIGKILLed never got to run its own state cleanup.
	clearRemoteState();
	await startRemote(args);
}

// ── logs ─────────────────────────────────────────────────────────────────────

async function logsRemote(args: ParsedArgs): Promise<void> {
	rejectUnknownFlags(args, ["follow", "lines", "help", "h"]);
	const follow = args.flags.follow === "true";
	const lines = resolveLogLines(args); // validates --lines before touching the fs

	// The background launcher records its log path in the state file; fall back to
	// the conventional path so `logs` still works if the state file is gone.
	const state = readRemoteState();
	const logFile = state?.logFile || REMOTE_LOG_FILE;

	if (!existsSync(logFile)) {
		exitError(
			`No remote log file at ${logFile}.`,
			"If the server runs under systemd (`dev3 remote install-service`), its output goes\n" +
			"to the journal instead:\n  journalctl --user -u dev3-remote.service -f",
			CLI_EXIT_CODE_APP_NOT_RUNNING,
		);
	}

	if (follow) {
		// Stream live until the user hits Ctrl-C, which also stops us.
		const [command, followArgs] = followLogCommand(logFile, lines);
		const child = spawn(command, followArgs, { stdio: "inherit" });
		await new Promise<void>((resolve) => {
			child.on("exit", () => resolve());
			child.on("error", (err) => { exitError(`Failed to tail ${logFile}: ${err.message}`); });
		});
		return;
	}

	// Read in-process: Windows has no `tail`.
	let tail: string;
	try {
		tail = readLogTail(logFile, lines);
	} catch (err) {
		exitError(`Failed to read ${logFile}: ${err instanceof Error ? err.message : String(err)}`);
	}
	if (tail) process.stdout.write(`${tail}\n`);
}

/** The process that follows the log live: `tail -f`, or PowerShell where there is no `tail`. */
export function followLogCommand(
	logFile: string,
	lines: number,
	platform: NodeJS.Platform = process.platform,
): [string, string[]] {
	if (platform !== "win32") return ["tail", ["-n", String(lines), "-f", logFile]];
	const script = `Get-Content -LiteralPath ${powerShellQuote(logFile)} -Tail ${lines} -Wait`;
	return [defaultLaunchShellPath("win32"), ["-NoProfile", "-NonInteractive", "-Command", script]];
}

/** Parse `--lines` for `logs`; default 200, must be a positive integer. */
function resolveLogLines(args: ParsedArgs): number {
	const raw = args.flags.lines;
	if (raw === undefined || raw === "true") return 200;
	const n = Number.parseInt(raw, 10);
	if (!Number.isFinite(n) || n < 1 || String(n) !== raw.trim()) {
		exitUsage(`--lines must be a positive integer (got "${raw}")`);
	}
	return n;
}

// ── helpers ──────────────────────────────────────────────────────────────────

/**
 * Ask a running server (over its CLI socket) for a fresh access URL and print it.
 * Exported for unit tests (F6: notRunningIsFatal contract).
 */
export async function printAccessForState(
	socketPath: string,
	opts: { header: string; withQr: boolean; notRunningIsFatal?: boolean },
): Promise<void> {
	let info: RemoteAccessInfo;
	try {
		const resp = await sendRequest(socketPath, "remote.accessUrl", {});
		if (!resp.ok) {
			exitError(resp.error || "Failed to get the access URL from the running server.");
		}
		info = resp.data as RemoteAccessInfo;
	} catch (err) {
		if (err instanceof Error && err.message === "APP_NOT_RUNNING") {
			// Honor notRunningIsFatal (F6): only the fatal callers (e.g. `url`) want
			// us to clear the state and exit. A non-fatal caller (e.g. the --detach
			// readiness path, where the server is provably alive) gets the error
			// rethrown so it can decide — clearing state there would orphan a live
			// server whose socket simply hasn't come up yet.
			if (opts.notRunningIsFatal) {
				clearRemoteState();
				exitError(
					"The dev3 remote server is no longer reachable (cleared a stale record).",
					"Start one with `dev3 remote`.",
					CLI_EXIT_CODE_APP_NOT_RUNNING,
				);
			}
			throw err;
		}
		throw err;
	}

	process.stdout.write(`${opts.header}\n\n`);
	if (opts.withQr && isScannableAccessUrl(info.url)) {
		try {
			const qr = await QRCode.toString(info.url, { type: "terminal", small: true });
			process.stdout.write(qr + "\n");
		} catch {
			// QR render failed — the URL alone is still usable.
		}
	}
	process.stdout.write(`  ${info.url}\n`);
	if (info.tunnelUrl) {
		process.stdout.write(`\n  Public tunnel: ${info.tunnelUrl}\n`);
	}
	process.stdout.write(`  (the token is single-use — rerun \`dev3 remote url\` for a fresh one)\n`);
	if (info.staticCode) {
		process.stdout.write(`\n  Static access code: ${info.staticCode}\n`);
	}
	// The code sits in the fragment, so this link never puts it on the wire — but
	// a bookmark holds it for as long as the bookmark lives. Say both.
	if (info.signInLink) {
		process.stdout.write(`\n  Bookmark this to sign in with nothing typed:\n  ${info.signInLink}\n`);
		process.stdout.write(`  (the code is in the #fragment — never sent to a server, but it does live in the bookmark)\n`);
	}
}

function formatUptime(startedAtIso: string): string {
	const start = Date.parse(startedAtIso);
	if (Number.isNaN(start)) return "unknown";
	let secs = Math.max(0, Math.floor((Date.now() - start) / 1000));
	const days = Math.floor(secs / 86400); secs -= days * 86400;
	const hours = Math.floor(secs / 3600); secs -= hours * 3600;
	const mins = Math.floor(secs / 60); secs -= mins * 60;
	const parts: string[] = [];
	if (days) parts.push(`${days}d`);
	if (hours) parts.push(`${hours}h`);
	if (mins) parts.push(`${mins}m`);
	parts.push(`${secs}s`);
	return parts.join(" ");
}
