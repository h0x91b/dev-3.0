import { closeSync, constants as fsConstants, fchmodSync, fstatSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { win32 as windowsPath } from "node:path";
import type { OpenCodeLaunchSpec } from "../shared/agent-adapters/opencode";
import { buildOpenCodeTuiCommand, openCodeBinary, validateOpenCodeTuiArgs } from "../shared/agent-adapters/opencode";
import { unregisterPreparationSpawn } from "./preparation-runtime";
import { isPidAlive, terminatePidsVerified, waitForPidsGone } from "./process-reaper";
import { writeLaunchScript } from "./rpc-handlers/shared-pure";
import { createLogger } from "./logger";
import { spawn } from "./spawn";
import { runBounded } from "./tmux/bounded-spawn";
import { DEV3_TEMP_ROOT, dev3TaskTempPath } from "./temp-paths";
import { whichSync } from "./which";

const STARTUP_TIMEOUT_MS = 12_000;
const HTTP_REQUEST_TIMEOUT_MS = 15_000;
const SERVER_TERM_GRACE_MS = 1_500;
const SERVER_KILL_WAIT_MS = 2_000;
const WINDOWS_PROCESS_QUERY_TIMEOUT_MS = 5_000;
const WINDOWS_ENDPOINT_CLOSE_WAIT_MS = 1_000;

const log = createLogger("opencode-server");

interface OpenCodeServer {
	url: string;
	password: string;
}

interface WindowsProcessIdentity {
	createdAt: string;
	executablePath: string;
	commandLineHash: string;
}

interface InspectedWindowsProcess extends WindowsProcessIdentity {
	commandLine: string;
}

/** One task/session-scoped `opencode serve`, owned until its termination is verified. */
interface ServerOwner {
	taskId: string;
	sessionId?: string;
	pid?: number;
	controller: AbortController;
	ready: Promise<OpenCodeServer>;
	server?: OpenCodeServer;
	child?: ReturnType<typeof spawn>;
	windowsIdentity?: WindowsProcessIdentity;
	prompt?: Promise<void>;
	scripts: Set<string>;
	recordPath?: string;
	stopping?: Promise<void>;
}

interface PersistedServerOwner {
	version: 1;
	taskId: string;
	sessionId: string;
	pid: number;
	url: string;
	password: string;
	scripts: string[];
	windowsIdentity?: WindowsProcessIdentity;
}

const owners = new Map<string, ServerOwner>();
const ownerAdoptions = new Map<string, Promise<ServerOwner | null>>();
const stoppingTasks = new Set<string>();

export interface PreparedOpenCodeLaunch {
	command: string;
	sessionId: string;
	/** For the TUI: OpenCode reads OPENCODE_PASSWORD first, so an inherited one must not win. */
	passwordEnv: { OPENCODE_PASSWORD: string; OPENCODE_SERVER_PASSWORD: string };
}

function ownerKey(taskId: string, sessionId: string): string {
	return `${taskId}\0${sessionId}`;
}

function ownerRecordPath(taskId: string, sessionId: string): string {
	const digest = createHash("sha256").update(sessionId).digest("hex");
	return dev3TaskTempPath(taskId, `opencode-${digest}.json`);
}

function resolveWindowsOpenCodeShim(binary: string): string {
	if (process.platform !== "win32" || windowsPath.extname(binary).toLowerCase() !== ".cmd") return binary;
	const shim = readFileSync(binary, "utf8");
	const target = shim.match(/^\s*"(%dp0%[\\/][^"\r\n]*[\\/]opencode\.exe)"\s+%\*/im)?.[1];
	if (!target) return binary;
	const relativeTarget = target.replace(/^%dp0%[\\/]/i, "");
	return windowsPath.resolve(windowsPath.dirname(binary), relativeTarget);
}

function writeOwnerRecord(owner: ServerOwner): void {
	if (!owner.sessionId || !owner.pid || !owner.server) return;
	const path = ownerRecordPath(owner.taskId, owner.sessionId);
	const tempPath = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`;
	const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0);
	const fd = openSync(tempPath, flags, 0o600);
	try {
		fchmodSync(fd, 0o600);
		writeFileSync(fd, JSON.stringify({
			version: 1,
			taskId: owner.taskId,
			sessionId: owner.sessionId,
			pid: owner.pid,
			url: owner.server.url,
			password: owner.server.password,
			scripts: [...owner.scripts],
			...(owner.windowsIdentity ? { windowsIdentity: owner.windowsIdentity } : {}),
		} satisfies PersistedServerOwner));
	} catch (error) {
		rmSync(tempPath, { force: true });
		throw error;
	} finally {
		closeSync(fd);
	}
	try {
		renameSync(tempPath, path);
		owner.recordPath = path;
	} catch (error) {
		rmSync(tempPath, { force: true });
		throw error;
	}
}

function readOwnerRecord(path: string, taskId: string, expectedSessionId?: string): PersistedServerOwner | null {
	let fd: number;
	try {
		fd = openSync(path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw error;
	}
	let raw: unknown;
	try {
		const stat = fstatSync(fd);
		// NTFS permissions are ACL-based; POSIX group/other mode bits do not apply there.
		if (!stat.isFile() || (process.platform !== "win32" && (stat.mode & 0o077) !== 0)) {
			throw new Error("OpenCode owner record is not a private regular file.");
		}
		raw = JSON.parse(readFileSync(fd, "utf8")) as unknown;
	} finally {
		closeSync(fd);
	}
	if (!raw || typeof raw !== "object") throw new Error("OpenCode owner record is invalid.");
	const record = raw as Partial<PersistedServerOwner>;
	if (record.version !== 1 || record.taskId !== taskId || typeof record.sessionId !== "string"
		|| (expectedSessionId && record.sessionId !== expectedSessionId)
		|| !Number.isSafeInteger(record.pid) || (record.pid ?? 0) <= 0
		|| typeof record.url !== "string" || typeof record.password !== "string" || !record.password
		|| !Array.isArray(record.scripts) || !record.scripts.every((script) => typeof script === "string")
		|| (record.windowsIdentity !== undefined && !isWindowsProcessIdentity(record.windowsIdentity))) {
		throw new Error("OpenCode owner record does not match its task and session.");
	}
	const url = new URL(record.url);
	if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port
		|| path !== ownerRecordPath(taskId, record.sessionId)
		|| record.scripts.some((script) => !script.startsWith(`${DEV3_TEMP_ROOT}/dev3-${taskId}-`))) {
		throw new Error("OpenCode owner record contains an unsafe endpoint or script path.");
	}
	return record as PersistedServerOwner;
}

function removeOwnerRecord(path: string, record: PersistedServerOwner): void {
	rmSync(path, { force: true });
	for (const script of record.scripts) rmSync(script, { force: true });
}

async function adoptStoredOwner(taskId: string, sessionId: string): Promise<ServerOwner | null> {
	const key = ownerKey(taskId, sessionId);
	const current = owners.get(key);
	if (current) return current;
	const pending = ownerAdoptions.get(key);
	if (pending) return pending;
	const path = ownerRecordPath(taskId, sessionId);
	const adoption = (async () => {
		const record = readOwnerRecord(path, taskId, sessionId);
		if (!record) return null;
		const server = { url: record.url, password: record.password };
		let windowsIdentity = record.windowsIdentity;
		if (process.platform === "win32") {
			const inspected = await inspectWindowsProcess(record.pid);
			if (!inspected) {
				if (await windowsEndpointResponds(server)) {
					throw new Error(`Saved OpenCode endpoint for process ${record.pid} is still responding after its root exited.`);
				}
				removeOwnerRecord(path, record);
				return null;
			}
			if (!isExpectedOpenCodeProcess(inspected, server.url)
				|| (windowsIdentity && !sameWindowsProcess(windowsIdentity, inspected))) {
				if (!await windowsEndpointResponds(server)) {
					removeOwnerRecord(path, record);
					return null;
				}
				throw new Error(`Saved OpenCode process ${record.pid} no longer matches its recorded identity.`);
			}
			windowsIdentity = identityOf(inspected);
		} else if (!isPidAlive(record.pid)) {
			removeOwnerRecord(path, record);
			return null;
		}
		let response: Response;
		try {
			response = await request(server, "/api/info", new AbortController().signal, {}, 1_000);
		} catch (error) {
			if (process.platform === "win32") throw error;
			log.warn("Saved OpenCode endpoint is unreachable; discarding stale ownership", {
				taskId: taskId.slice(0, 8),
				sessionId,
			});
			removeOwnerRecord(path, record);
			return null;
		}
		if (response.status === 401 || response.status === 403) {
			throw new Error(`Saved OpenCode server ${sessionId} rejected its recorded credentials (${response.status}).`);
		}
		if (!response.ok) {
			if (process.platform === "win32") {
				throw new Error(`Saved OpenCode server ${sessionId} returned an unexpected status (${response.status}).`);
			}
			log.warn("Saved OpenCode endpoint returned an unexpected status; discarding stale ownership", {
				taskId: taskId.slice(0, 8),
				sessionId,
				status: response.status,
			});
			removeOwnerRecord(path, record);
			return null;
		}
		const owner: ServerOwner = {
			taskId,
			sessionId,
			pid: record.pid,
			controller: new AbortController(),
			ready: Promise.resolve(server),
			server,
			...(windowsIdentity ? { windowsIdentity } : {}),
			scripts: new Set(record.scripts),
			recordPath: path,
		};
		owners.set(key, owner);
		if (windowsIdentity && !record.windowsIdentity) writeOwnerRecord(owner);
		return owner;
	})().finally(() => ownerAdoptions.delete(key));
	ownerAdoptions.set(key, adoption);
	return adoption;
}

/** Reclaims the detached servers of live panes after dev3 itself has restarted. */
export async function adoptOpenCodeServers(taskId: string, sessionIds?: readonly (string | null | undefined)[]): Promise<void> {
	const paths = sessionIds
		? [...new Set(sessionIds.filter((sessionId): sessionId is string => !!sessionId))].map((sessionId) => ({ path: ownerRecordPath(taskId, sessionId), sessionId }))
		: (() => {
			let names: string[];
			try { names = readdirSync(DEV3_TEMP_ROOT); }
			catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
				throw error;
			}
			const prefix = dev3TaskTempPath(taskId, "opencode-");
			return names.filter((name) => `${DEV3_TEMP_ROOT}/${name}`.startsWith(prefix) && name.endsWith(".json"))
				.map((name) => ({ path: `${DEV3_TEMP_ROOT}/${name}`, sessionId: undefined }));
		})();
	// One record that cannot be verified must not hide the task's other servers:
	// every entry is tried, and the first failure is raised once the sweep is done.
	let failure: unknown;
	for (const entry of paths) {
		try {
			if (entry.sessionId) await adoptStoredOwner(taskId, entry.sessionId);
			else {
				const record = readOwnerRecord(entry.path, taskId);
				if (record) await adoptStoredOwner(taskId, record.sessionId);
			}
		} catch (error) {
			failure ??= error;
			log.warn("Could not adopt a saved OpenCode server", { taskId: taskId.slice(0, 8), error: String(error) });
		}
	}
	if (failure) throw failure;
}

function assertLive(owner: ServerOwner): void {
	if (owner.controller.signal.aborted) throw new Error("OpenCode server operation was cancelled because its owner is stopping.");
}

async function request(server: OpenCodeServer, path: string, signal: AbortSignal, init: RequestInit = {}, timeoutMs = HTTP_REQUEST_TIMEOUT_MS): Promise<Response> {
	const deadline = new AbortController();
	const timer = setTimeout(() => deadline.abort(new Error(`OpenCode HTTP request to ${path} exceeded its deadline.`)), timeoutMs);
	try {
		return await fetch(`${server.url}${path}`, {
			...init,
			headers: {
				Authorization: `Basic ${Buffer.from(`opencode:${server.password}`).toString("base64")}`,
				"Content-Type": "application/json",
			},
			signal: AbortSignal.any([signal, deadline.signal]),
		});
	} finally {
		clearTimeout(timer);
	}
}

async function requestJson<T>(server: OpenCodeServer, path: string, signal: AbortSignal, init: RequestInit): Promise<T> {
	const response = await request(server, path, signal, init);
	if (!response.ok) throw new Error(`OpenCode V2 request failed (${response.status}) at ${path}.`);
	return await response.json() as T;
}

async function terminate(owner: ServerOwner): Promise<void> {
	const pid = owner.pid!;
	if (process.platform === "win32") return terminateWindows(owner);
	const survivors = await terminatePidsVerified([-pid], { termGraceMs: SERVER_TERM_GRACE_MS, killWaitMs: SERVER_KILL_WAIT_MS });
	if (survivors.length > 0) throw new Error(`OpenCode process group ${pid} survived SIGKILL; ownership is retained.`);
}

function isWindowsProcessIdentity(value: unknown): value is WindowsProcessIdentity {
	if (!value || typeof value !== "object") return false;
	const identity = value as Partial<WindowsProcessIdentity>;
	return typeof identity.createdAt === "string" && !!identity.createdAt
		&& typeof identity.executablePath === "string" && !!identity.executablePath
		&& typeof identity.commandLineHash === "string" && /^[a-f0-9]{64}$/.test(identity.commandLineHash);
}

function identityOf(processInfo: InspectedWindowsProcess): WindowsProcessIdentity {
	return {
		createdAt: processInfo.createdAt,
		executablePath: processInfo.executablePath,
		commandLineHash: processInfo.commandLineHash,
	};
}

function sameWindowsProcess(identity: WindowsProcessIdentity, processInfo: InspectedWindowsProcess): boolean {
	return identity.createdAt === processInfo.createdAt
		&& windowsPath.normalize(identity.executablePath).toLowerCase() === windowsPath.normalize(processInfo.executablePath).toLowerCase()
		&& identity.commandLineHash === processInfo.commandLineHash;
}

function isExpectedOpenCodeProcess(processInfo: InspectedWindowsProcess, url: string, executablePath?: string): boolean {
	const port = new URL(url).port;
	const normalizedCommand = processInfo.commandLine.replaceAll('"', "").replaceAll("'", "").replace(/\s+/g, " ").toLowerCase();
	const expectedArgs = ` serve --hostname 127.0.0.1 --port ${port}`;
	return windowsPath.basename(processInfo.executablePath).toLowerCase() === "opencode.exe"
		&& (!executablePath || windowsPath.normalize(processInfo.executablePath).toLowerCase() === windowsPath.normalize(executablePath).toLowerCase())
		&& normalizedCommand.includes(expectedArgs);
}

async function inspectWindowsProcess(pid: number): Promise<InspectedWindowsProcess | null> {
	const systemRoot = process.env.SystemRoot ?? process.env.WINDIR;
	const powershell = systemRoot ? `${systemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe` : "powershell.exe";
	const command = [
		`$process = Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId = ${pid}' -ErrorAction Stop`,
		`if ($null -eq $process) { Write-Output '{\"missing\":true}'; exit 0 }`,
		"[ordered]@{ createdAt = $process.CreationDate.ToUniversalTime().ToString('o'); executablePath = $process.ExecutablePath; commandLine = $process.CommandLine } | ConvertTo-Json -Compress",
	].join("; ");
	const child = spawn([powershell, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command], {
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
		windowsHide: true,
	});
	const result = await runBounded(child, { timeoutMs: WINDOWS_PROCESS_QUERY_TIMEOUT_MS });
	if (result.kind !== "done") throw new Error(`Windows process identity query timed out for OpenCode PID ${pid}.`);
	if (result.value.exitCode !== 0) {
		throw new Error(`Windows process identity query failed for OpenCode PID ${pid} (exit ${result.value.exitCode}): ${safeProcessDiagnostic(result.value.stderr)}.`);
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(result.value.stdout.trim().replace(/^\uFEFF/, "")) as unknown;
	} catch {
		throw new Error(`Windows process identity query returned invalid data for OpenCode PID ${pid}.`);
	}
	if (parsed && typeof parsed === "object" && (parsed as { missing?: unknown }).missing === true) return null;
	if (!parsed || typeof parsed !== "object") throw new Error(`Windows process identity query returned invalid data for OpenCode PID ${pid}.`);
	const value = parsed as { createdAt?: unknown; executablePath?: unknown; commandLine?: unknown };
	if (typeof value.createdAt !== "string" || typeof value.executablePath !== "string" || typeof value.commandLine !== "string") {
		throw new Error(`Windows process identity query omitted required fields for OpenCode PID ${pid}.`);
	}
	return {
		createdAt: value.createdAt,
		executablePath: value.executablePath,
		commandLine: value.commandLine,
		commandLineHash: createHash("sha256").update(value.commandLine).digest("hex"),
	};
}

function safeProcessDiagnostic(output: string, owner?: ServerOwner): string {
	let sanitized = output;
	if (owner?.server?.password) sanitized = sanitized.replaceAll(owner.server.password, "[redacted]");
	return sanitized
		.replace(/\b(password|token|secret|authorization)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]")
		.replace(/[\r\n\t]+/g, " ")
		.trim()
		.slice(0, 500);
}

async function windowsEndpointResponds(server?: OpenCodeServer): Promise<boolean> {
	if (!server) return false;
	try {
		await request(server, "/api/info", new AbortController().signal, {}, 250);
		return true;
	} catch {
		return false;
	}
}

async function verifyWindowsEndpointClosed(owner: ServerOwner, pid: number): Promise<void> {
	const deadline = Date.now() + WINDOWS_ENDPOINT_CLOSE_WAIT_MS;
	while (Date.now() < deadline) {
		if (!await windowsEndpointResponds(owner.server)) return;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw new Error(`OpenCode server endpoint for process ${pid} is still responding after termination.`);
}

async function terminateWindows(owner: ServerOwner): Promise<void> {
	const pid = owner.pid!;
	let identity = owner.windowsIdentity;
	const inspectOwnedProcess = async (allowInitialAdoption = false): Promise<InspectedWindowsProcess | null> => {
		const current = await inspectWindowsProcess(pid);
		if (!current) return null;
		if (!identity && allowInitialAdoption) {
			if (!owner.server || !isExpectedOpenCodeProcess(current, owner.server.url)) {
				throw new Error(`Cannot verify the identity of OpenCode process ${pid} before termination.`);
			}
			identity = owner.windowsIdentity = identityOf(current);
		}
		if (!identity || !sameWindowsProcess(identity, current)) return null;
		if (!owner.server || !isExpectedOpenCodeProcess(current, owner.server.url, identity.executablePath)) {
			throw new Error(`OpenCode process ${pid} no longer has its expected server command line.`);
		}
		return current;
	};
	const initial = await inspectOwnedProcess(true);
	if (!initial) {
		await verifyWindowsEndpointClosed(owner, pid);
		return;
	}

	const systemRoot = process.env.SystemRoot ?? process.env.WINDIR;
	const taskkill = systemRoot ? `${systemRoot}\\System32\\taskkill.exe` : "taskkill.exe";
	const runTaskkill = async (force: boolean): Promise<void> => {
		const current = await inspectOwnedProcess();
		if (!current) return;
		const child = spawn([taskkill, "/T", "/PID", String(pid), ...(force ? ["/F"] : [])], {
			stdin: "ignore",
			stdout: "pipe",
			stderr: "pipe",
			windowsHide: true,
		});
		const outcome = await runBounded(child, { timeoutMs: 5_000 });
		if (outcome.kind !== "done") {
			log.warn("Windows OpenCode taskkill did not exit before its deadline", { pid, force, output: "[unavailable: timed out]" });
			return;
		}
		if (outcome.value.exitCode !== 0) {
			log.warn("Windows OpenCode taskkill returned a nonzero exit code", {
				pid,
				force,
				exitCode: outcome.value.exitCode,
				stdout: safeProcessDiagnostic(outcome.value.stdout, owner),
				stderr: safeProcessDiagnostic(outcome.value.stderr, owner),
			});
		}
	};

	await runTaskkill(false);
	await new Promise((resolve) => setTimeout(resolve, SERVER_TERM_GRACE_MS));
	if (!await inspectOwnedProcess()) {
		await verifyWindowsEndpointClosed(owner, pid);
		return;
	}
	await runTaskkill(true);
	await waitForPidsGone([pid], SERVER_KILL_WAIT_MS, 100);
	if (await inspectOwnedProcess()) throw new Error(`OpenCode process tree ${pid} survived forced termination.`);
	await verifyWindowsEndpointClosed(owner, pid);
}

async function reservePort(): Promise<number> {
	const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
	const port = probe.port;
	await probe.stop(true);
	if (!port) throw new Error("Could not reserve a loopback port for the OpenCode V2 server.");
	return port;
}

async function startServer(owner: ServerOwner, binary: string, cwd: string, env: Record<string, string>): Promise<OpenCodeServer> {
	const port = await reservePort();
	assertLive(owner);
	const server = { url: `http://127.0.0.1:${port}`, password: crypto.randomUUID() };
	const child = spawn([binary, "serve", "--hostname", "127.0.0.1", "--port", String(port)], {
		cwd,
		env: { ...env, OPENCODE_PASSWORD: server.password },
		stdin: "ignore",
		stdout: "ignore",
		stderr: "ignore",
		detached: true,
		windowsHide: true,
	});
	owner.child = child;
	owner.pid = child.pid;
	owner.server = server;
	if (process.platform === "win32") {
		let inspected: InspectedWindowsProcess | null = null;
		for (let attempt = 0; attempt < 5 && !inspected; attempt++) {
			inspected = await inspectWindowsProcess(child.pid);
			if (!inspected && attempt < 4) await new Promise((resolve) => setTimeout(resolve, 100));
		}
		if (!inspected || !isExpectedOpenCodeProcess(inspected, server.url, binary)) {
			throw new Error(`Could not verify the identity of the OpenCode server process ${child.pid}.`);
		}
		owner.windowsIdentity = identityOf(inspected);
	}
	const exited = child.exited.then((code) => ({ code }));
	const deadline = Date.now() + STARTUP_TIMEOUT_MS;
	while (Date.now() < deadline) {
		assertLive(owner);
		const probe = request(server, "/api/info", owner.controller.signal, {}, Math.min(1_000, deadline - Date.now()))
			.then((response) => response.ok, () => false);
		const result = await Promise.race([probe, exited]);
		if (typeof result === "object") throw new Error(`OpenCode server exited during startup (code ${result.code ?? "unknown"}).`);
		if (result) {
			assertLive(owner);
			// A long-lived server must not hold the task's preparation open.
			unregisterPreparationSpawn(owner.taskId, child.pid);
			child.unref();
			return server;
		}
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw new Error("OpenCode V2 server did not become ready within 12 seconds.");
}

function stopOwner(owner: ServerOwner): Promise<void> {
	owner.stopping ??= (async () => {
		owner.controller.abort();
		await Promise.allSettled([owner.ready, owner.prompt]);
		try {
			if (owner.pid) await terminate(owner);
		} catch (error) {
			if (process.platform === "win32") {
				owner.controller = new AbortController();
				if (owner.server) owner.ready = Promise.resolve(owner.server);
			}
			throw error;
		}
		for (const [key, entry] of owners) if (entry === owner) owners.delete(key);
		for (const path of owner.scripts) rmSync(path, { force: true });
		if (owner.recordPath) rmSync(owner.recordPath, { force: true });
		else if (owner.sessionId) rmSync(ownerRecordPath(owner.taskId, owner.sessionId), { force: true });
	})().finally(() => { owner.stopping = undefined; });
	return owner.stopping;
}

/**
 * Starts (or reuses) the server for one pane and creates its session, or checks the
 * saved one on resume. The prompt is not sent here: see `startOpenCodePrompt`.
 */
export async function prepareOpenCodeLaunch(input: {
	taskId: string;
	baseCommand: string;
	cwd: string;
	env: Record<string, string>;
	spec: OpenCodeLaunchSpec;
}): Promise<PreparedOpenCodeLaunch> {
	const configuredBinary = openCodeBinary(input.baseCommand);
	const binary = whichSync(configuredBinary) ?? configuredBinary;
	validateOpenCodeTuiArgs(input.spec.additionalArgs);
	if (stoppingTasks.has(input.taskId)) throw new Error("OpenCode server owner is stopping; refusing a new launch.");
	const saved = input.spec.sessionId;
	if (saved) await adoptStoredOwner(input.taskId, saved);
	const key = ownerKey(input.taskId, saved ?? `pending-${crypto.randomUUID()}`);
	let owner = owners.get(key);
	const createdHere = !owner;
	if (!owner) {
		owner = { taskId: input.taskId, ...(saved ? { sessionId: saved } : {}), controller: new AbortController(), scripts: new Set() } as ServerOwner;
		const serverBinary = resolveWindowsOpenCodeShim(binary);
		owner.ready = startServer(owner, serverBinary, input.cwd, input.env);
		owners.set(key, owner);
	}
	try {
		const server = await owner.ready;
		assertLive(owner);
		let sessionId: string;
		if (saved) {
			const response = await request(server, `/api/session/${encodeURIComponent(saved)}`, owner.controller.signal);
			if (!response.ok) throw new Error(`Saved OpenCode session ${saved} is unavailable (${response.status}); no other session was selected.`);
			sessionId = saved;
		} else {
			const created = await requestJson<{ data?: { id?: string } }>(server, "/api/session", owner.controller.signal, {
				method: "POST",
				body: JSON.stringify({
					location: { directory: input.cwd },
					...(input.spec.agent ? { agent: input.spec.agent } : {}),
					...(input.spec.model ? { model: input.spec.model } : {}),
				}),
			});
			if (!created.data?.id) throw new Error("OpenCode V2 created a session without returning its session ID.");
			sessionId = created.data.id;
		}
		assertLive(owner);
		if (!saved) {
			owners.delete(key);
			owners.set(ownerKey(input.taskId, sessionId), owner);
		}
		owner.sessionId = sessionId;
		writeOwnerRecord(owner);
		return {
			command: buildOpenCodeTuiCommand(binary, input.spec.additionalArgs, server.url, sessionId),
			sessionId,
			passwordEnv: { OPENCODE_PASSWORD: server.password, OPENCODE_SERVER_PASSWORD: server.password },
		};
	} catch (error) {
		if (createdHere) await stopOwner(owner);
		throw error;
	}
}

/** Sends a session's brief exactly once — call it only after setup and pane registration succeed. */
export function startOpenCodePrompt(taskId: string, sessionId: string, prompt: string): Promise<void> {
	if (!prompt) return Promise.resolve();
	const owner = owners.get(ownerKey(taskId, sessionId));
	if (!owner) return Promise.reject(new Error("OpenCode prompt cannot start because its managed session owner is missing."));
	// Claimed before yielding: even a lost response must not let a second call resend the brief.
	owner.prompt ??= owner.ready.then(async (server) => {
		assertLive(owner);
		await requestJson(server, `/api/session/${encodeURIComponent(sessionId)}/prompt`, owner.controller.signal, {
			method: "POST",
			body: JSON.stringify({ id: `msg_${crypto.randomUUID().replaceAll("-", "")}`, text: prompt }),
		});
	});
	return owner.prompt;
}

/** A V2 launch script carries the server password: it is private and removed with its server. */
export async function writeOpenCodeLaunchScript(taskId: string, sessionId: string, scriptPath: string, body: string): Promise<void> {
	await writeLaunchScript(scriptPath, body, { private: true });
	for (const owner of owners.values()) owner.scripts.delete(scriptPath);
	const owner = owners.get(ownerKey(taskId, sessionId));
	if (!owner) {
		rmSync(scriptPath, { force: true });
		throw new Error("OpenCode launch script cannot be owned because its server owner is missing.");
	}
	owner.scripts.add(scriptPath);
	try {
		writeOwnerRecord(owner);
	} catch (error) {
		owner.scripts.delete(scriptPath);
		rmSync(scriptPath, { force: true });
		throw error;
	}
}

export async function stopOpenCodeServer(taskId: string, sessionId: string): Promise<void> {
	await adoptStoredOwner(taskId, sessionId);
	const owner = owners.get(ownerKey(taskId, sessionId));
	if (owner) await stopOwner(owner);
}

/** Cancels pending starts and verifies every server owned by a task is gone. */
export async function stopOpenCodeServers(taskId: string): Promise<void> {
	stoppingTasks.add(taskId);
	try {
		// An unverifiable record still fails the stop, but only after every owner it
		// DID reclaim has been torn down — otherwise one bad record leaks the rest.
		let adoption: unknown;
		try { await adoptOpenCodeServers(taskId); }
		catch (error) { adoption = error; }
		await Promise.all([...owners.values()].filter((owner) => owner.taskId === taskId).map(stopOwner));
		if (adoption) throw adoption;
	} finally {
		stoppingTasks.delete(taskId);
	}
}
export function resetOpenCodeServerStateForTests(preserveRecords = false): void {
	stoppingTasks.clear();
	ownerAdoptions.clear();
	if (!preserveRecords) {
		for (const owner of owners.values()) {
			for (const path of owner.scripts) rmSync(path, { force: true });
			if (owner.recordPath) rmSync(owner.recordPath, { force: true });
			else if (owner.sessionId) rmSync(ownerRecordPath(owner.taskId, owner.sessionId), { force: true });
		}
	}
	owners.clear();
}
