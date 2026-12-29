/**
 * The proxy sidecar behind the model catalog: one Bifrost process per app, on a
 * loopback port dev3 picks, brought up with the app and dying with it. Upstream
 * keys reach it only through its child environment. The binary is pinned and
 * bundled (bundled-tmux precedent, decisions/2026/07/16) — never downloaded.
 */

import { createServer } from "node:net";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
	ENCRYPTION_KEY_ENV,
	SESSION_KEY_ENV,
	buildSidecarConfig,
	catalogModelWireName,
	modelRolesForAgent,
	providerCannotListModels,
	providerKeyEnvName,
	sidecarProviderKey,
	type ModelCatalog,
	type ModelRoleBindings,
} from "../shared/model-catalog";
import { BIFROST_VERSION } from "../shared/bifrost-release";
import type { ModelSidecarStatus, ModelCatalogPreflight } from "../shared/types";
import { createLogger } from "./logger";
import { loadModelCatalog, loadOrCreateEncryptionKey, loadProviderKeys } from "./model-catalog-store";
import { DEV3_HOME } from "./paths";
import { findPortHolders, getDescendantPids } from "./port-scanner";
import { terminatePidsVerified } from "./process-reaper";
import { spawn } from "./spawn";

const log = createLogger("model-sidecar");

/** Runtime dir: 0700, holds the generated config and nothing the user edits. */
export const RUNTIME_DIR = `${DEV3_HOME}/model-catalog-runtime`;
const CONFIG_PATH = `${RUNTIME_DIR}/config.json`;
/** Where the port and session key of the last start are remembered, so a
 *  restarted proxy keeps the address the running agents were launched with. */
const ENDPOINT_PATH = `${RUNTIME_DIR}/endpoint.json`;

const BINARY_NAME = process.platform === "win32" ? "bifrost-http.exe" : "bifrost-http";

/** The address dev3 wants every time. Below 32768, so no OS on any platform
 *  hands it out as an ephemeral port behind our back, and far from the ports a
 *  dev machine actually runs things on. Taken? Fall back rather than refuse. */
export const DEFAULT_SIDECAR_PORT = 32123;

/** How long a start may take before dev3 gives up and shows the process output.
 *  A fresh data dir downloads the catalog datasheets first: 17-29s measured on an
 *  Intel Mac runner, so 20s failed slow-but-healthy starts. */
const READY_TIMEOUT_MS = 45_000;
/** How long a stop waits for the port to come back. A restart picks its port
 *  immediately after, so without this the old process still holds the fixed
 *  address and the new one silently lands on a random one — stranding every
 *  agent already launched against the old URL. */
const PORT_RELEASE_TIMEOUT_MS = 3000;
/** Port collisions are a race, not a state — a couple of retries settle it. */
const START_ATTEMPTS = 4;
/** Last lines of the process output kept for a diagnosable failure message. */
const OUTPUT_LINES = 40;
/** A start that failed is tried again on its own, backing off from the first
 *  delay to the cap: an upstream outage (the sidecar cannot boot on a fresh data
 *  dir without its datasheets) ends by itself, and nobody should have to click. */
export const RESTART_BACKOFF_FIRST_MS = 5_000;
export const RESTART_BACKOFF_MAX_MS = 120_000;
/** A proxy that lived this long before it died starts its backoff over; one that keeps dying sooner backs off further. */
export const RESTART_STABLE_MS = 60_000;

interface RunningSidecar {
	pid: number;
	port: number;
	baseUrl: string;
	sessionKey: string;
	kill: () => void;
	output: () => string;
	/** True once the process is gone — including in the window between passing
	 *  the health check and being published as the running one. */
	hasExited: () => boolean;
}

let running: RunningSidecar | null = null;
let starting: Promise<RunningSidecar> | null = null;
let startingPid: number | undefined;
let startingKill: (() => void) | undefined;
/** Set while a stop waits out a start: the start gives up instead of finishing. */
let startAborted = false;
let stoppingPid: number | undefined;
let shuttingDown = false;
let lastError: string | undefined;
let diedAt: number | null = null;
let restartTimer: ReturnType<typeof setTimeout> | null = null;
let restartAttempt = 0;
let nextRestartAt: number | undefined;

/** Where the bundled binary may sit, mirroring the bundled-tmux layout: inside
 *  the app bundle's Resources, beside the executable in a tarball, or beside the
 *  UI `dev3 remote` serves: the desktop app keeps a copy of the CLI outside its bundle. */
export function bundledSidecarCandidates(realExecDir: string | undefined, binaryName = BINARY_NAME, viewsDir = process.env.DEV3_VIEWS_DIR): string[] {
	const besideExecutable = realExecDir
		? [
				resolve(realExecDir, "..", "Resources", "app", "bifrost", binaryName),
				join(realExecDir, "bifrost", binaryName),
				// Windows / Linux packaging keeps resources beside the executable tree.
				resolve(realExecDir, "..", "Resources", "bifrost", binaryName),
			]
		: [];
	return viewsDir ? [...besideExecutable, resolve(viewsDir, "..", "bifrost", binaryName)] : besideExecutable;
}

function realExecDir(): string | undefined {
	try {
		return dirname(realpathSync(process.execPath));
	} catch {
		return undefined;
	}
}

/** The binary to run: a development override, else the bundled copy. Never
 *  PATH — a stray unpinned build would change behaviour between machines. */
export function resolveSidecarBinary(): string | undefined {
	const override = process.env.DEV3_BIFROST_BINARY?.trim();
	if (override) return existsSync(override) ? override : undefined;
	return bundledSidecarCandidates(realExecDir()).find((p) => existsSync(p));
}

/** Ask the OS for a free loopback port, then release it. The gap before the
 *  sidecar binds is a real race — handled by retrying, not by pretending. */
export async function chooseCandidatePort(): Promise<number> {
	return await new Promise<number>((resolvePort, reject) => {
		const server = createServer();
		server.unref();
		server.once("error", reject);
		server.listen({ host: "127.0.0.1", port: 0 }, () => {
			const address = server.address();
			if (!address || typeof address === "string") {
				server.close();
				reject(new Error("Failed to resolve an ephemeral TCP port"));
				return;
			}
			const port = address.port;
			server.close((err) => (err ? reject(err) : resolvePort(port)));
		});
	});
}

/** True when the port can be bound right now. Advisory: the gap before the
 *  sidecar binds is the same race `chooseCandidatePort` lives with. */
export async function isPortFree(port: number): Promise<boolean> {
	return await new Promise<boolean>((resolveFree) => {
		const server = createServer();
		server.unref();
		server.once("error", () => resolveFree(false));
		server.listen({ host: "127.0.0.1", port }, () => server.close(() => resolveFree(true)));
	});
}

export interface SidecarEndpoint {
	port: number;
	sessionKey: string;
	pid?: number;
	ownerPid?: number;
}

function validPid(pid: unknown): pid is number {
	return typeof pid === "number" && Number.isSafeInteger(pid) && pid > 1;
}

/** The remembered endpoint, or null when there is none / it is unreadable. */
export function loadSidecarEndpoint(path = ENDPOINT_PATH): SidecarEndpoint | null {
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<SidecarEndpoint>;
		const port = parsed.port;
		const sessionKey = parsed.sessionKey;
		if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) return null;
		if (typeof sessionKey !== "string" || !sessionKey.startsWith("sk-bf-")) return null;
		return {
			port, sessionKey,
			...(validPid(parsed.pid) ? { pid: parsed.pid } : {}),
			...(validPid(parsed.ownerPid) ? { ownerPid: parsed.ownerPid } : {}),
		};
	} catch {
		return null;
	}
}

// A permission error is not evidence that an owner died. Only ESRCH permits reclaim.
function pidMayBeAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code !== "ESRCH";
	}
}

async function inspectText(cmd: string[]): Promise<string> {
	const proc = spawn(cmd, { stdout: "pipe", stderr: "ignore" });
	const [text, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
	if (code !== 0) throw new Error("Process inspection failed");
	return text;
}

async function isLeakedSidecar(pid: number, remembered: SidecarEndpoint | null): Promise<boolean> {
	if (!validPid(pid) || !pidMayBeAlive(pid)) return false;
	if (remembered?.pid === pid && remembered.ownerPid && pidMayBeAlive(remembered.ownerPid)) return false;
	try {
		if (process.platform === "win32") throw new Error("Proxy identity inspection is unavailable on Windows");
		// The shared process tree is cached and reads args. Reaping requires a fresh
		// comm snapshot: argv inspection is restricted in the packaged app.
		const table = await inspectText(["ps", "-eo", "pid=,ppid=,comm="]);
		const row = table.split("\n")
			.map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/))
			.find((match) => match && Number(match[1]) === pid);
		if (!row) throw new Error("Proxy process identity could not be read");
		if (basename(row[3]) !== "bifrost-http") return false;
		const parentPid = Number(row[2]);
		// Protect every live non-init parent, including unfamiliar dev builds and
		// subreapers. An unreadable parent is not proof of an orphan.
		if (parentPid !== 1 && (!validPid(parentPid) || pidMayBeAlive(parentPid))) return false;
		const files = await inspectText(["lsof", "-a", "-p", String(pid), "-Fn"]);
		const names = new Set(files.split("\n").filter((line) => line.startsWith("n")).map((line) => line.slice(1)));
		const runtime = realpathSync(RUNTIME_DIR);
		return names.has(join(runtime, "config.db")) && names.has(join(runtime, "logs.db"));
	} catch (err) {
		log.warn("Could not confirm model proxy ownership; leaving the process alone", { pid, error: String(err) });
		return false;
	}
}

/** Reclaim only the first usable address. Other orphans may still serve agents. */
async function reclaimLeakedSidecar(remembered: SidecarEndpoint | null): Promise<number | undefined> {
	const ports = [...new Set([DEFAULT_SIDECAR_PORT, ...(remembered ? [remembered.port] : [])])];
	for (const port of ports) {
		if (shuttingDown || await isPortFree(port)) return undefined;
		try {
			const recorded = remembered?.port === port ? remembered : null;
			let pid = recorded?.ownerPid ? recorded.pid : undefined;
			if (!pid || !await isLeakedSidecar(pid, recorded)) {
				if (process.platform === "win32") {
					log.warn("Could not confirm model proxy ownership on Windows; leaving the occupied port alone", { port });
					continue;
				}
				const holders = await findPortHolders([port]);
				const legacyPid = holders[0]?.pid;
				if (!legacyPid || legacyPid === pid || !await isLeakedSidecar(legacyPid, null)) continue;
				pid = legacyPid;
			}
			// Recheck owner liveness after asynchronous inspection, before signalling.
			if (shuttingDown || (recorded?.pid === pid && recorded.ownerPid && pidMayBeAlive(recorded.ownerPid))) return undefined;
			const survivors = await terminatePidsVerified([pid]);
			if (survivors.length > 0) {
				log.warn("Leaked model proxy did not exit", { pid, port });
				return undefined;
			}
			await waitForPortRelease(port);
			log.info("Reclaimed leaked model proxy endpoint", { pid, port });
			return port;
		} catch (err) {
			log.warn("Could not reclaim model proxy endpoint", { port, error: String(err) });
			return undefined;
		}
	}
	return undefined;
}

function saveSidecarEndpoint(endpoint: SidecarEndpoint): void {
	try {
		mkdirSync(RUNTIME_DIR, { recursive: true, mode: 0o700 });
		writeFileSync(ENDPOINT_PATH, JSON.stringify(endpoint), { mode: 0o600 });
		chmodSync(ENDPOINT_PATH, 0o600);
	} catch (err) {
		// A forgotten endpoint costs the next restart its running agents, nothing more.
		log.warn("Could not remember the model proxy endpoint", { error: String(err) });
	}
}

function randomSecret(bytes: number): string {
	const buf = new Uint8Array(bytes);
	crypto.getRandomValues(buf);
	return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Stand-in credential for a local endpoint that authenticates nobody (Ollama,
 * LM Studio, a private gateway). The sidecar treats an absent key value as "this
 * provider has no usable key" and refuses every request against it locally —
 * `no keys found that support model: <name>` — without ever dialing the
 * endpoint. A non-empty value is all it needs; the endpoint ignores it.
 */
const NO_UPSTREAM_KEY = "dev3-no-key";

/** Env the sidecar's child process gets: every credential, and nothing else new. */
export function buildSidecarEnv(
	catalog: ModelCatalog,
	keys: Record<string, string>,
	secrets: { sessionKey: string; encryptionKey: string },
): Record<string, string> {
	const env: Record<string, string> = {
		[SESSION_KEY_ENV]: secrets.sessionKey,
		[ENCRYPTION_KEY_ENV]: secrets.encryptionKey,
	};
	for (const provider of catalog.providers) {
		// A keyless custom endpoint is a supported setup — the connect flow offers
		// Ollama with no key field at all — so it gets a placeholder rather than
		// nothing. A known cloud kind keeps failing fast: it cannot work without a
		// real key, and a placeholder would only move the refusal upstream.
		const key = keys[provider.id] || (provider.kind === "custom" ? NO_UPSTREAM_KEY : "");
		if (!key) continue;
		const providerKey = sidecarProviderKey(provider);
		env[providerKeyEnvName(providerKey)] = key;
	}
	return env;
}

function writeConfig(catalog: ModelCatalog): void {
	mkdirSync(RUNTIME_DIR, { recursive: true, mode: 0o700 });
	writeFileSync(CONFIG_PATH, `${JSON.stringify(buildSidecarConfig(catalog, RUNTIME_DIR), null, 2)}\n`, { mode: 0o600 });
	try {
		chmodSync(RUNTIME_DIR, 0o700);
	} catch {
		/* best-effort on filesystems without POSIX modes */
	}
}

async function waitForHealth(baseUrl: string, alive: () => boolean, output: () => string): Promise<void> {
	const deadline = Date.now() + READY_TIMEOUT_MS;
	while (Date.now() < deadline) {
		if (!alive()) throw new Error(`The model proxy exited before it was ready.\n${output()}`);
		try {
			const res = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(1000) });
			if (res.ok) return;
		} catch {
			/* not up yet */
		}
		await new Promise((r) => setTimeout(r, 150));
	}
	throw new Error(`The model proxy did not become ready in ${READY_TIMEOUT_MS / 1000}s.\n${output()}`);
}

/** Keep only the tail of the process output, so a failure message is useful and bounded. */
function makeOutputBuffer(): { push: (chunk: string) => void; text: () => string } {
	let lines: string[] = [];
	return {
		push: (chunk) => {
			lines.push(...chunk.split("\n"));
			if (lines.length > OUTPUT_LINES) lines = lines.slice(-OUTPUT_LINES);
		},
		text: () => lines.join("\n").trim(),
	};
}

async function launchOnce(binary: string, env: Record<string, string>, sessionKey: string, port: number): Promise<RunningSidecar> {
	const baseUrl = `http://127.0.0.1:${port}`;
	const buffer = makeOutputBuffer();

	const proc = spawn(
		[binary, "-host", "127.0.0.1", "-port", String(port), "-app-dir", RUNTIME_DIR, "-log-level", "warn", "-log-style", "json"],
		{ env, stdout: "pipe", stderr: "pipe", stdin: "ignore" },
	);
	startingPid = proc.pid;
	startingKill = () => proc.kill();

	let exited = false;
	let self: RunningSidecar | undefined;
	const launchedAt = Date.now();
	void proc.exited.then((code) => {
		exited = true;
		if (startingPid === proc.pid) {
			startingPid = undefined;
			startingKill = undefined;
		}
		if (stoppingPid === proc.pid) stoppingPid = undefined;
		// A proxy that dies on its own must stop being the one we hand out: without
		// this every later launch is routed at a dead port and the panel keeps
		// saying "running", with the Start button hidden behind a Stop.
		if (self && running === self) {
			running = null;
			lastError = `The model proxy exited on its own (code ${code}).\n${buffer.text()}`.trim();
			log.warn("Model proxy exited", { pid: proc.pid, code });
			diedAt = Date.now();
			if (Date.now() - launchedAt >= RESTART_STABLE_MS) restartAttempt = 0;
			scheduleRestart();
		}
	});
	void pumpStream(proc.stdout, buffer.push);
	void pumpStream(proc.stderr, buffer.push);

	try {
		await waitForHealth(baseUrl, () => !exited && !startAborted, buffer.text);
	} catch (err) {
		try {
			proc.kill();
		} catch {
			/* already gone */
		}
		throw err;
	}

	self = {
		pid: proc.pid ?? 0,
		port,
		baseUrl,
		sessionKey,
		kill: () => proc.kill(),
		output: buffer.text,
		hasExited: () => exited,
	};
	return self;
}

async function pumpStream(stream: unknown, push: (chunk: string) => void): Promise<void> {
	const readable = stream as ReadableStream<Uint8Array> | undefined | null;
	if (!readable || typeof readable.getReader !== "function") return;
	const reader = readable.getReader();
	const decoder = new TextDecoder();
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (value) push(decoder.decode(value, { stream: true }));
		}
	} catch {
		/* the process died; the buffer already holds what it said */
	}
}

/** Delay before the nth automatic restart: doubling from the first, capped. */
export function restartBackoffMs(attempt: number): number {
	return Math.min(RESTART_BACKOFF_MAX_MS, RESTART_BACKOFF_FIRST_MS * 2 ** Math.max(0, attempt - 1));
}

function clearRestartTimer(): void {
	if (restartTimer) clearTimeout(restartTimer);
	restartTimer = null;
	nextRestartAt = undefined;
}

/** Drop a queued automatic restart. Stop and quit call it; so do tests. */
export function cancelScheduledRestart(): void {
	clearRestartTimer();
	restartAttempt = 0;
}

/** Try again later, for as long as the app runs — unless there is nothing a
 *  retry could fix (no binary, no provider) or the app is quitting. Stop and
 *  quit cancel it. */
function scheduleRestart(): void {
	if (shuttingDown || startAborted || running || restartTimer || !resolveSidecarBinary()) return;
	if (loadModelCatalog().providers.length === 0) return;
	restartAttempt += 1;
	const delay = restartBackoffMs(restartAttempt);
	nextRestartAt = Date.now() + delay;
	log.warn("Model proxy is down — restarting with backoff", { attempt: restartAttempt, delayMs: delay });
	restartTimer = setTimeout(() => {
		restartTimer = null;
		nextRestartAt = undefined;
		// The catalog may have been emptied while this waited: nothing to serve.
		if (loadModelCatalog().providers.length === 0) {
			cancelScheduledRestart();
			return;
		}
		ensureModelSidecar().catch(() => undefined);
	}, delay);
	restartTimer.unref?.();
}

/** Start the sidecar if it is not up and return its runtime. Concurrent callers
 *  share one start, so two launches cannot race two processes onto two ports. */
export async function ensureModelSidecar(): Promise<{ baseUrl: string; sessionKey: string }> {
	if (shuttingDown) throw new Error("The model proxy is shutting down.");
	if (running) return { baseUrl: running.baseUrl, sessionKey: running.sessionKey };
	if (!starting) {
		starting = startSidecar()
			.then(
				(instance) => {
					// The attempt count stays: a proxy that dies right after every start must keep backing off.
					clearRestartTimer();
					return instance;
				},
				(err: unknown) => {
					scheduleRestart();
					throw err;
				},
			)
			.finally(() => (starting = null));
	}
	const instance = await starting;
	return { baseUrl: instance.baseUrl, sessionKey: instance.sessionKey };
}

/** Which port this attempt tries. The fixed one first, so the proxy normally
 *  lives at one predictable address; then the port the last run actually used,
 *  because agents already running were launched against it; then anything free. */
export async function choosePort(
	attempt: number,
	remembered: SidecarEndpoint | null,
	free: (port: number) => Promise<boolean> = isPortFree,
): Promise<number> {
	if (attempt === 1 && (await free(DEFAULT_SIDECAR_PORT))) return DEFAULT_SIDECAR_PORT;
	if (attempt <= 2 && remembered && remembered.port !== DEFAULT_SIDECAR_PORT && (await free(remembered.port))) {
		return remembered.port;
	}
	return await chooseCandidatePort();
}

function throwIfStartCancelled(): void {
	if (shuttingDown) throw new Error("The model proxy is shutting down.");
	if (startAborted) throw new Error("The model proxy start was stopped.");
}

async function startSidecar(): Promise<RunningSidecar> {
	const binary = resolveSidecarBinary();
	if (!binary) {
		lastError = "The bundled model proxy is missing from this build.";
		throw new Error(lastError);
	}

	const catalog = loadModelCatalog();
	writeConfig(catalog);

	// Reuse the last endpoint: an agent's base URL and token are baked into its
	// launch env, so a fresh port or key would strand every running session.
	const remembered = loadSidecarEndpoint();
	const reclaimedPort = await reclaimLeakedSidecar(remembered);
	const sessionKey = remembered?.sessionKey ?? `sk-bf-${randomSecret(24)}`;
	const env = buildSidecarEnv(catalog, loadProviderKeys(), {
		sessionKey,
		encryptionKey: loadOrCreateEncryptionKey(),
	});

	let failure: unknown;
	for (let attempt = 1; attempt <= START_ATTEMPTS; attempt += 1) {
		try {
			throwIfStartCancelled();
			const port = attempt === 1 && reclaimedPort !== undefined ? reclaimedPort : await choosePort(attempt, remembered);
			throwIfStartCancelled();
			const instance = await launchOnce(binary, env, sessionKey, port);
			if (shuttingDown || startAborted) instance.kill();
			throwIfStartCancelled();
			// It can die between answering /health and getting here (a bad provider
			// config it only notices on the first request, a stolen port, an OOM).
			// Its own exit handler cannot clean that up — it never saw this instance
			// published — so publishing it would leave the panel saying "running"
			// forever with every launch routed at a dead port.
			if (instance.hasExited()) throw new Error(`The model proxy exited right after starting.\n${instance.output()}`.trim());
			running = instance;
			if (startingPid === instance.pid) {
				startingPid = undefined;
				startingKill = undefined;
			}
			saveSidecarEndpoint({ port: instance.port, sessionKey, pid: instance.pid, ownerPid: process.pid });
			lastError = undefined;
			log.info("Model proxy started", { pid: instance.pid, port: instance.port, attempt });
			return instance;
		} catch (err) {
			failure = err;
			if (shuttingDown || startAborted) break;
			log.warn("Model proxy start attempt failed", { attempt, error: String(err) });
		}
	}
	lastError = String(failure instanceof Error ? failure.message : failure);
	throw new Error(lastError);
}

/** Quit cannot await imports, health checks or descendant scans. */
export function killModelSidecarNow(): void {
	shuttingDown = true;
	cancelScheduledRestart();
	for (const pid of new Set([running?.pid, startingPid, stoppingPid])) {
		if (!validPid(pid)) continue;
		try {
			process.kill(pid, "SIGTERM");
		} catch {
			/* already gone or not permitted; shutdown must not throw */
		}
	}
}

/** Bring the proxy up at app start, so the catalog is a place you configure
 *  rather than a machine you operate. Skipped when there is no provider to
 *  serve — an empty catalog has nothing to answer with. A failure here is not
 *  fatal: it lands in the status panel, and a launch retries on its own. */
export async function autostartModelSidecar(): Promise<void> {
	if (!resolveSidecarBinary()) return;
	if (loadModelCatalog().providers.length === 0) {
		log.info("Model proxy autostart skipped — the catalog has no providers");
		return;
	}
	try {
		const { baseUrl } = await ensureModelSidecar();
		log.info("Model proxy autostarted", { baseUrl });
	} catch (err) {
		log.warn("Model proxy autostart failed", { error: String(err) });
	}
}

/** Wait for a stopped sidecar to actually let go of its port. SIGTERM returns
 *  long before the process finishes shutting down, and the next start checks the
 *  port straight away. */
async function waitForPortRelease(port: number): Promise<void> {
	const deadline = Date.now() + PORT_RELEASE_TIMEOUT_MS;
	while (Date.now() < deadline) {
		if (await isPortFree(port)) return;
		await new Promise((r) => setTimeout(r, 50));
	}
	log.warn("The model proxy's port was still held after it was stopped", { port });
}

/** Stop the sidecar and its children. Safe to call when nothing is running. */
export async function stopModelSidecar(): Promise<void> {
	// A start in flight has not published its instance yet, so stopping now would
	// kill nothing and leave the finished process orphaned on the port. Nothing in
	// the start path calls stop, so waiting here cannot deadlock.
	cancelScheduledRestart();
	if (starting) {
		// Cut the start short — an automatic retry can otherwise run for half a minute.
		startAborted = true;
		try {
			startingKill?.();
		} catch {
			/* already gone */
		}
		await starting.catch(() => undefined);
		startAborted = false;
	}
	// The start awaited above may have failed and queued a restart of its own.
	cancelScheduledRestart();
	const instance = running;
	stoppingPid = instance?.pid ?? stoppingPid;
	running = null;
	// Stopping on purpose dismisses whatever went wrong before — otherwise a proxy
	// that died on its own keeps showing its exit message after the user turned it
	// off, as if it had just failed again.
	lastError = undefined;
	if (!instance) return;
	const pids = instance.pid ? [instance.pid, ...(await getDescendantPids(instance.pid))] : [];
	// Children first, then the parent — an orphan holding the port outlives the app.
	for (const pid of pids.reverse()) {
		try {
			process.kill(pid, "SIGTERM");
		} catch {
			/* already gone */
		}
	}
	try {
		instance.kill();
	} catch {
		/* already gone */
	}
	await waitForPortRelease(instance.port);
	log.info("Model proxy stopped", { pid: instance.pid });
}

/** Apply catalog edits: the config is read once at startup, so a change needs a
 *  fresh process. Announced in the UI — running sessions lose their route. */
export async function restartModelSidecar(): Promise<ModelSidecarStatus> {
	await stopModelSidecar();
	try {
		await ensureModelSidecar();
	} catch (err) {
		log.warn("Model proxy restart failed", { error: String(err) });
	}
	return getModelSidecarStatus();
}

/** When a running proxy last ended without dev3 stopping it: agents ended in the same moment share its cause. */
export function modelSidecarDiedAt(): number | null {
	return diedAt;
}

export function getModelSidecarStatus(): ModelSidecarStatus {
	const catalog = loadModelCatalog();
	return {
		running: running != null,
		starting: starting != null,
		port: running?.port,
		baseUrl: running?.baseUrl,
		binaryAvailable: resolveSidecarBinary() != null,
		version: BIFROST_VERSION,
		providerCount: catalog.providers.length,
		modelCount: catalog.models.length,
		lastError,
		...(nextRestartAt !== undefined
			? { restart: { attempt: restartAttempt, inMs: Math.max(0, nextRestartAt - Date.now()) } }
			: starting && restartAttempt > 0
				? { restart: { attempt: restartAttempt } }
				: {}),
	};
}

/** Model ids the sidecar can actually serve right now, for the id combobox.
 *  Starts the sidecar on demand — the list is only real once it is up. */
export async function listSidecarModels(providerKey?: string): Promise<string[]> {
	const { baseUrl, sessionKey } = await ensureModelSidecar();
	const url = providerKey ? `${baseUrl}/v1/models?provider=${encodeURIComponent(providerKey)}` : `${baseUrl}/v1/models`;
	const res = await fetch(url, {
		headers: { Authorization: `Bearer ${sessionKey}` },
		signal: AbortSignal.timeout(10_000),
	});
	if (!res.ok) throw new Error(`The model proxy answered ${res.status} when listing models.`);
	const body = (await res.json()) as { data?: { id?: string }[] };
	return (body.data ?? []).map((m) => m.id).filter((id): id is string => typeof id === "string");
}

/** Check a preset's roles before spawning, so a broken setup fails with the
 *  offending role named instead of as a dead terminal. */
export async function preflightModelRoles(
	baseCommand: string,
	bindings: ModelRoleBindings | undefined,
	catalog: ModelCatalog = loadModelCatalog(),
): Promise<ModelCatalogPreflight> {
	const roles = modelRolesForAgent(baseCommand);
	const bound = Object.entries(bindings ?? {}).filter(([role]) => roles.some((r) => r.id === role));
	if (bound.length === 0) return { ok: true, problems: [] };

	const problems: ModelCatalogPreflight["problems"] = [];
	for (const [roleId, modelId] of bound) {
		const wire = catalogModelWireName(catalog, modelId);
		if (!wire) problems.push({ roleId, code: "missing-model" });
	}
	if (problems.length > 0) return { ok: false, problems };

	let available: string[] = [];
	try {
		available = await listSidecarModels();
	} catch (err) {
		// The proxy answered its health check, so it is up; one provider refusing to
		// enumerate is not a reason to block a launch that may not even use it.
		log.warn("Model listing failed during preflight", { error: String(err) });
		if (!running) {
			return { ok: false, problems: [{ roleId: "", code: "proxy-unreachable", detail: String(err instanceof Error ? err.message : err) }] };
		}
	}

	// An empty listing means the sidecar could not enumerate anything; treating it
	// as "all models missing" would block every launch on a provider that simply
	// does not list. Only a non-empty listing is evidence.
	if (available.length > 0) {
		for (const [roleId, modelId] of bound) {
			// A provider dev3 declared unlistable is missing from every listing by
			// construction — blocking on that would fail a launch that works.
			if (providerCannotListModels(catalog, modelId)) continue;
			const wire = catalogModelWireName(catalog, modelId);
			if (wire && !available.includes(wire)) problems.push({ roleId, code: "model-unreachable", detail: wire });
		}
	}
	return { ok: problems.length === 0, problems };
}
