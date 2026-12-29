/**
 * MCP inside the harness worker: pi's MCP extension over the servers the user approved, with dev3's own transports.
 *
 * - Transports are built from the host's resolved launch: a stdio server never inherits the worker's env (it holds
 *   the account's keys), and no value reaches pi's `${VAR}`/`!command` expansion.
 * - No OAuth: an in-memory credential store, so the account dir's `mcp-auth.json` is never read; a 401 is reported.
 * - pi's own reports go to a UI this headless turn does not have, so dev3 records each server's failures itself.
 * - Tools register as `deferred`: the model gets them through `tool-discovery.ts`, never all at once.
 * `decisions/2026/12/21/harness-mcp-servers.md`.
 */
import { devNull } from "node:os";
import { harnessMcpNamespace, isLoopbackHost, type HarnessMcpTestResult, type HarnessMcpTool } from "../../shared/harness-mcp";
import type { HarnessParkedCall } from "../../shared/harness-conversation";
import type { HarnessMcpLaunch } from "./mcp-servers";
import { redactSecrets } from "./mcp-servers";
import type { PiModule } from "./turn";
import { OWN_AGENT_NAME } from "../../shared/own-agent-name";

type McpExtensionOptions = NonNullable<Parameters<PiModule["createMcpExtension"]>[0]>;
type McpTransportFactory = NonNullable<McpExtensionOptions["createTransport"]>;
type McpTransport = ReturnType<McpTransportFactory>;

/** How long an approved parked call waits for its server's tools. */
export const MCP_STARTUP_WAIT_MS = 15_000;
export const MCP_PROBE_TIMEOUT_MS = 20_000;
const STDERR_TAIL_CHARS = 600;
/** Per-request timeout, seconds (pi's default is 60). */
const MCP_REQUEST_TIMEOUT_S = 60;

interface ErrorLike {
	name?: string;
	message?: string;
	code?: string;
	status?: number;
	timeoutMs?: number;
	cause?: unknown;
}

function tail(text: string): string {
	const trimmed = text.trim();
	return trimmed.length > STDERR_TAIL_CHARS ? `…${trimmed.slice(-STDERR_TAIL_CHARS)}` : trimmed;
}

/** Nothing listens at the address: the server is not running. */
function refusedConnection(error: unknown): boolean {
	const e = (error ?? {}) as ErrorLike;
	return (e.code ?? ((e.cause ?? {}) as ErrorLike).code) === "ECONNREFUSED" || /ECONNREFUSED|Unable to connect|ConnectionRefused/i.test(String(e.message ?? error ?? ""));
}

/** One failure in words a user can act on: what happened and what to change. Never redacted here. */
export function describeMcpError(error: unknown, launch: HarnessMcpLaunch, stderr?: string): string {
	const e = (error ?? {}) as ErrorLike;
	const cause = (e.cause ?? {}) as ErrorLike;
	const code = e.code ?? cause.code;
	const message = String(e.message ?? error ?? "");
	let text: string;
	if (launch.transport === "stdio" && (code === "ENOENT" || /ENOENT|not found|No such file/i.test(message)) && !/cwd|chdir/i.test(message)) {
		text = `Command not found: ${launch.command}. dev3 starts it with your login shell's PATH, not a project's; use its full path (\`which ${launch.command}\` in a terminal prints it).`;
	} else if (code === "EACCES") {
		text = `dev3 is not allowed to run ${launch.transport === "stdio" ? launch.command : "it"} (permission denied).`;
	} else if (typeof e.status === "number") {
		const status = e.status;
		if (status === 401 || status === 403) {
			text = `The server refused the credentials (HTTP ${status}). Add or update a token header, for example Authorization: Bearer \${TOKEN_NAME}. Browser sign-in is not supported in ${OWN_AGENT_NAME} chats yet.`;
		} else if (status === 404) {
			text = "Nothing answers MCP at this URL (HTTP 404). Check the path; many servers use /mcp.";
		} else if (status === 405 || status === 406 || status === 415) {
			text = `This URL does not speak streamable HTTP (HTTP ${status}). dev3 does not support SSE endpoints.`;
		} else if (status === 429) {
			text = "The server is rate limiting requests (HTTP 429). Try again later.";
		} else {
			text = `The server answered HTTP ${status}.`;
		}
	} else if (refusedConnection(error)) {
		text = `Could not reach ${launch.transport === "http" ? hostOf(launch.url) : "the server"}: nothing is listening. Is the server running?`;
	} else if (code === "ENOTFOUND" || /ENOTFOUND|getaddrinfo/i.test(message)) {
		text = `Unknown host ${launch.transport === "http" ? hostOf(launch.url) : ""}. Check the URL.`.replace(/ \./, ".");
	} else if (typeof e.timeoutMs === "number" || /timed out|timeout/i.test(message)) {
		text = "The server did not answer in time.";
	} else if (launch.transport === "stdio" && /closed|exited|EOF/i.test(message)) {
		text = "The server exited before it was ready.";
	} else {
		text = message || "The server could not be reached.";
	}
	const output = stderr ? tail(stderr) : "";
	return output ? `${text}\nIts output: ${output}` : text;
}

function hostOf(url: string): string {
	try {
		return new URL(url).host;
	} catch {
		return "the server";
	}
}

function onThisComputer(url: string): boolean {
	try {
		return isLoopbackHost(new URL(url).hostname);
	} catch {
		return false;
	}
}

/** Remembers why each server failed this turn, redacted at the moment it is written down. */
export class McpStatusRecorder {
	private readonly failures = new Map<string, { text: string; at: number }>();
	private readonly omitted = new Map<string, string[]>();
	private closed = false;

	constructor(private readonly secrets: readonly string[]) {}

	fail(launch: HarnessMcpLaunch, error: unknown, stderr?: string, options: { keepEarlier?: boolean } = {}): void {
		if (this.closed || (options.keepEarlier && this.failures.has(launch.name))) return;
		this.failures.set(launch.name, { text: redactSecrets(describeMcpError(error, launch, stderr), this.secrets), at: Date.now() });
	}

	/** The session is closing: an exit from now on is dev3 stopping the server, not a failure. */
	close(): void {
		this.closed = true;
	}

	/** It answers: an earlier failed attempt no longer says anything about it. */
	answered(launch: HarnessMcpLaunch): void {
		this.failures.delete(launch.name);
	}

	/** Why it last failed and when; undefined while it connects or works. */
	failure(name: string): { text: string; at: number } | undefined {
		return this.failures.get(name);
	}

	leaveOut(launch: HarnessMcpLaunch, tools: string[]): void {
		this.omitted.set(launch.name, tools);
	}

	/** Its tools dev3 never registered, because their names read as another server's. */
	leftOut(name: string): readonly string[] {
		return this.omitted.get(name) ?? [];
	}
}

/** The transport for one launch, exactly as resolved on the host. */
export function createLaunchTransport(pi: Pick<PiModule, "StdioTransport" | "StreamableHttpTransport">, launch: HarnessMcpLaunch): McpTransport {
	if (launch.transport === "stdio") {
		return new pi.StdioTransport({ command: launch.command, args: launch.args, cwd: launch.cwd, env: launch.env, inheritEnv: false, stderr: "pipe" }) as unknown as McpTransport;
	}
	// No authProvider: no OAuth discovery or sign-in, a 401 is an error the user fixes with a header.
	return new pi.StreamableHttpTransport({ url: launch.url, headers: launch.headers }) as unknown as McpTransport;
}

function stderrOf(transport: McpTransport): string | undefined {
	const value = (transport as { stderr?: unknown }).stderr;
	return typeof value === "string" ? value : undefined;
}

/**
 * Whether pi's name for `tool` would read as a tool of another approved server: `a` with `b__c` beside a server `a__b`.
 * Which of the two got the plain name would depend on who connected first, so an ID could change hands between turns.
 */
export function namedLikeAnother(launch: Pick<HarnessMcpLaunch, "name">, tool: string, launches: readonly Pick<HarnessMcpLaunch, "name">[]): boolean {
	const own = `${harnessMcpNamespace(launch.name)}__`;
	const name = `${own}${harnessMcpNamespace(tool)}`;
	return launches.some((other) => other.name !== launch.name && harnessMcpNamespace(other.name).startsWith(own) && name.startsWith(`${harnessMcpNamespace(other.name)}__`));
}

/** Wraps a transport so every way it can fail lands in `recorder`, and tools named like another server's never arrive. */
function watched(transport: McpTransport, launch: HarnessMcpLaunch, recorder: McpStatusRecorder, launches: readonly HarnessMcpLaunch[]): McpTransport {
	const onMessage = transport.onMessage.bind(transport);
	const start = transport.start.bind(transport);
	const send = transport.send.bind(transport);
	let ready = false;
	transport.start = async () => {
		try {
			await start();
		} catch (error) {
			recorder.fail(launch, error, stderrOf(transport));
			throw error;
		}
	};
	transport.send = async (message, options) => {
		try {
			await send(message, options);
		} catch (error) {
			recorder.fail(launch, error, stderrOf(transport));
			throw error;
		}
	};
	onMessage(() => {
		ready = true;
		recorder.answered(launch);
	});
	transport.onMessage = (listener) =>
		onMessage((message) => {
			const result = (message as { result?: { tools?: unknown } }).result;
			if (!Array.isArray(result?.tools)) return listener(message);
			const tools = result.tools as { name?: unknown }[];
			const foreign = tools.filter((tool) => typeof tool.name === "string" && namedLikeAnother(launch, tool.name, launches));
			recorder.leaveOut(launch, foreign.map((tool) => String(tool.name)));
			listener(foreign.length ? ({ ...message, result: { ...result, tools: tools.filter((tool) => !foreign.includes(tool)) } } as typeof message) : message);
		});
	transport.onError((error) => recorder.fail(launch, error, stderrOf(transport)));
	transport.onClose(() => {
		// A send that failed already said why; the close that follows it says less.
		if (!ready) recorder.fail(launch, new Error("closed"), stderrOf(transport), { keepEarlier: true });
	});
	return transport;
}

/** pi's config shape for a launch: only what pi decides on. Values, args and secrets stay in the launch. */
function piServerConfig(launch: HarnessMcpLaunch): Record<string, unknown> {
	const common = { exposure: "deferred", timeout: MCP_REQUEST_TIMEOUT_S, ...(launch.description ? { description: launch.description } : {}) };
	if (launch.transport === "stdio") return { ...common, command: launch.command };
	// The header marks it as not OAuth for pi; the transport sends the launch's real headers only.
	let url = launch.url;
	try {
		const parsed = new URL(launch.url);
		url = `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
	} catch {
		// validated on the host already
	}
	return { ...common, url, headers: { Authorization: "dev3" } };
}

/** Options for `pi.createMcpExtension` over exactly these launches. */
export function mcpExtensionOptions(pi: PiModule, launches: readonly HarnessMcpLaunch[], recorder: McpStatusRecorder): McpExtensionOptions {
	const byName = new Map(launches.map((launch) => [launch.name, launch]));
	return {
		loadConfig: () => ({
			servers: launches.map((launch) => ({ name: launch.name, config: piServerConfig(launch) as never, source: "dev3 settings", scope: "extension" as const })),
			errors: [],
			autoEnableCodemode: false,
		}),
		createTransport: (entry) => {
			const launch = byName.get(entry.name);
			if (!launch) throw new Error(`MCP server "${entry.name}" is not one dev3 approved`);
			return watched(createLaunchTransport(pi, launch), launch, recorder, launches);
		},
		credentials: new pi.McpOAuthCredentialStore(new pi.InMemoryAuthStorageBackend()) as never,
		// Server log notifications are the server's own words: they are not kept.
		logPath: devNull,
		openUrl: () => {},
		updateConfig: () => {},
	};
}

/** The user's Test connection: connect once, list the tools, close. Errors come back redacted. */
export async function probeMcpServer(pi: PiModule, launch: HarnessMcpLaunch, secrets: readonly string[], timeoutMs = MCP_PROBE_TIMEOUT_MS): Promise<HarnessMcpTestResult> {
	const started = performance.now();
	const elapsed = () => Math.round(performance.now() - started);
	let transport: McpTransport | undefined;
	const client = new pi.McpClient({ name: "dev3", version: "1", requestTimeoutMs: timeoutMs });
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		transport = createLaunchTransport(pi, launch);
		const work = (async () => {
			await client.connect(transport as never);
			const tools = client.serverCapabilities?.tools ? await client.listTools() : [];
			return tools.map((tool): HarnessMcpTool => ({ name: tool.name, ...(tool.description ? { description: redactSecrets(tool.description.slice(0, 300), secrets) } : {}) }));
		})();
		const timeout = new Promise<never>((_resolve, reject) => {
			timer = setTimeout(() => reject(Object.assign(new Error("timed out"), { timeoutMs })), timeoutMs);
		});
		const tools = await Promise.race([work, timeout]);
		return { ok: true, tools, durationMs: elapsed() };
	} catch (error) {
		return { ok: false, error: redactSecrets(describeMcpError(error, launch, transport ? stderrOf(transport) : undefined), secrets), ...(launch.transport === "http" && onThisComputer(launch.url) && typeof (error as ErrorLike)?.status !== "number" && refusedConnection(error) ? { offline: true as const } : {}), durationMs: elapsed() };
	} finally {
		clearTimeout(timer);
		await client.close().catch(() => undefined);
		await transport?.close().catch(() => undefined);
	}
}

/** The loaded server a tool name belongs to; the longest namespace wins, so `a__b`'s tools never land on `a`. */
export function mcpLaunchOfTool(toolName: string, launches: readonly HarnessMcpLaunch[]): HarnessMcpLaunch | undefined {
	const owners = launches.filter((launch) => toolName.startsWith(`mcp__${harnessMcpNamespace(launch.name)}__`));
	return owners.sort((a, b) => harnessMcpNamespace(b.name).length - harnessMcpNamespace(a.name).length)[0];
}

/** A parked batch with each MCP call bound to the consent its server ran under. */
export function bindParkedMcp(calls: HarnessParkedCall[], launches: readonly HarnessMcpLaunch[]): HarnessParkedCall[] {
	return calls.map((call) => {
		const approval = call.name.startsWith("mcp__") ? mcpLaunchOfTool(call.name, launches)?.approval : undefined;
		return approval ? { ...call, mcpApproval: approval } : call;
	});
}

export const STALE_MCP_CALL_TEXT =
	"Not run: the MCP server behind this call was turned off, removed or replaced after the call was approved. Ask the user before calling it again.";

/**
 * Whether an approved parked MCP call may still run: only on the very approval it parked under. A server switched
 * off, removed, edited or added again under the same name has another one (or none), and the call does not run.
 */
export function staleMcpCall(call: Pick<HarnessParkedCall, "name" | "mcpApproval">, launches: readonly HarnessMcpLaunch[]): boolean {
	if (!call.name.startsWith("mcp__")) return false;
	const approval = mcpLaunchOfTool(call.name, launches)?.approval;
	return !approval || approval !== call.mcpApproval;
}
