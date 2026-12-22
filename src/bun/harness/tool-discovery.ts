/**
 * MCP tools on demand: `tool_search`, `tool_load` and `tool_unload` over pi's `deferred` tools. A tool costs nothing in
 * a request until it is loaded; pi then declares it at the next request and stores that in the session.
 *
 * - What is loaded is replayed from the chat's own branch, the agent's calls and the user's clicks alike, each load bound to the consent its
 *   server ran under: a server switched off and on, edited or replaced has another one, and its tools are not restored.
 * - Servers connect in the background. A search waits for all of them, bounded, and names each one it could not read.
 * - pi's MCP extension runs behind `watchMcp`, the only way to its readiness and reconnect without a copy of it.
 * `decisions/2026/12/22/harness-tool-discovery.md`. The pi module is never imported here: only types.
 */
import type { HarnessToolChoice } from "../../shared/harness-context-choices";
import { harnessMcpNamespace, type HarnessMcpProblem } from "../../shared/harness-mcp";
import { TOOL_LOAD_TOOL, TOOL_SEARCH_TOOL, TOOL_UNLOAD_TOOL } from "./approvals";
import { tokensOf } from "./context-tokens";
import { type HarnessMcpLaunch, redactSecrets, sha256 } from "./mcp-servers";
import type { McpStatusRecorder } from "./mcp-turn";
import type { ExtensionFactory, PiModule } from "./turn";

type ExtensionApi = Parameters<ExtensionFactory>[0];
type ToolInfo = ReturnType<ExtensionApi["getAllTools"]>[number];
type ToolCallHandler = (event: { toolName: string; input: Record<string, unknown> }, ctx: { signal?: AbortSignal }) => unknown;
type CommandHandler = (args: string, ctx: unknown) => Promise<void>;

export const DISCOVERY_TOOLS: readonly string[] = [TOOL_SEARCH_TOOL, TOOL_LOAD_TOOL, TOOL_UNLOAD_TOOL];
/** The hidden message that names tools the model had and this run does not declare. */
export const TOOLS_GONE_TYPE = "dev3.tools-gone";

/** The user's click on a tool in the Context tab, applied before the message it went out with. */
export const TOOL_CHOICE_TYPE = "dev3.tool-choice";

export const MAX_QUERIES = 8;
export const DEFAULT_RESULTS = 5;
export const MAX_RESULTS = 20;
/** Items one `tool_load` or `tool_unload` takes. */
export const MAX_IDS = 20;
/** One search result in all, whatever was asked: about 2k tokens. */
export const MAX_SEARCH_CHARS = 8_000;
const DESCRIPTION_CHARS = 160;
const REASON_CHARS = 200;
/** pi's name for the section that lists the servers, and its size limit. */
const SERVERS_SECTION = "mcp_servers";
const MAX_SECTION_CHARS = 4_096;
const SERVER_DESCRIPTION_CHARS = 200;
/** How long a search, a load or a turn with loaded tools waits for servers. */
export const DISCOVERY_WAIT_MS = 15_000;
/** A failed server is tried again by a later search, but not one that failed or was retried this recently. */
export const RECONNECT_AFTER_MS = 5_000;

export const NOT_LOADED_REASON = `Not run: this tool is not loaded. Load it with ${TOOL_LOAD_TOOL} first.`;
export const SCRIPT_MCP_REASON = "Not run: a script cannot call an MCP tool while the user approves calls. Call the tool yourself, so the user sees it.";

/** What a load or an unload leaves in its stored result: the loaded set is replayed from these alone. */
export interface ToolLoadRecord {
	loaded?: { id: string; server?: string; approval?: string }[];
	unloaded?: string[];
}

interface LoadedTool {
	server?: string;
	approval?: string;
}

/** What a {@link TOOLS_GONE_TYPE} message told the model, so a tool that returns by itself is announced too. */
interface GoneRecord {
	gone: string[];
	back: string[];
}

interface ToolChoiceRecord {
	id: string;
	tool: string;
	/** Null: the server was not on for that message, so the click changed nothing. */
	loaded: boolean | null;
	server: string;
	approval?: string;
}

interface BranchEntry {
	type: string;
	customType?: string;
	data?: unknown;
	details?: unknown;
	message?: { role?: string; toolName?: string; details?: unknown; toolsAdded?: { name: string }[]; toolsRemoved?: { name: string }[] };
}

function oneLine(text: string, max: number): string {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function choiceOf({ type, customType, data }: BranchEntry): ToolChoiceRecord | null {
	return type === "custom" && customType === TOOL_CHOICE_TYPE ? (data as ToolChoiceRecord) : null;
}

/** The tools whose newest click took them out. */
function unloadedByUser(branch: readonly BranchEntry[]): Set<string> {
	const last = new Map(branch.flatMap((entry) => {
		const choice = choiceOf(entry);
		return choice ? [[choice.tool, choice.loaded] as const] : [];
	}));
	return new Set([...last].filter(([, loaded]) => loaded === false).map(([tool]) => tool));
}

/** Every load on the branch that a later unload did not take back, with the consent it ran under. */
export function replayLoads(branch: readonly BranchEntry[]): Map<string, LoadedTool> {
	const loaded = new Map<string, LoadedTool>();
	for (const entry of branch) {
		const { type, message } = entry;
		const choice = choiceOf(entry);
		if (choice?.loaded) loaded.set(choice.tool, { server: choice.server, ...(choice.approval ? { approval: choice.approval } : {}) });
		else if (choice?.loaded === false) loaded.delete(choice.tool);
		if (type !== "message" || message?.role !== "toolResult") continue;
		if (message.toolName !== TOOL_LOAD_TOOL && message.toolName !== TOOL_UNLOAD_TOOL) continue;
		const record = (message.details as { tools?: ToolLoadRecord } | undefined)?.tools;
		for (const { id, server, approval } of record?.loaded ?? []) loaded.set(id, { ...(server ? { server } : {}), ...(approval ? { approval } : {}) });
		for (const id of record?.unloaded ?? []) loaded.delete(id);
	}
	return loaded;
}

/** The on-demand tools the branch last declared to the model. */
function declaredTools(branch: readonly BranchEntry[], ours: (name: string) => boolean): string[] {
	const declared = new Set<string>();
	for (const { type, message } of branch) {
		if (type !== "message" || message?.role !== "system") continue;
		for (const { name } of message.toolsRemoved ?? []) declared.delete(name);
		for (const { name } of message.toolsAdded ?? []) declared.add(name);
	}
	return [...declared].filter(ours);
}

/** The tools the model was last told are gone, and has not loaded since. */
function toldGone(branch: readonly BranchEntry[]): string[] {
	const told = new Set<string>();
	for (const { type, customType, details, message } of branch) {
		if (type === "custom_message" && customType === TOOLS_GONE_TYPE) {
			const { gone = [], back = [] } = (details ?? {}) as Partial<GoneRecord>;
			for (const name of gone) told.add(name);
			for (const name of back) told.delete(name);
		}
		if (type !== "message" || message?.role !== "toolResult" || message.toolName !== TOOL_LOAD_TOOL) continue;
		for (const { id } of (message.details as { tools?: ToolLoadRecord } | undefined)?.tools?.loaded ?? []) told.delete(id);
	}
	return [...told];
}

/** The approved servers, from the user's own list alone: the same text whatever has connected, so it never breaks the cache. */
export function serversSection(launches: readonly HarnessMcpLaunch[]): string {
	const intro = `MCP servers the user turned on for this chat. Their tools are not declared to you: find them with ${TOOL_SEARCH_TOOL}, then declare the ones you need with ${TOOL_LOAD_TOOL}.`;
	const lines = [...launches]
		.sort((a, b) => a.name.localeCompare(b.name))
		.map((launch) => `- ${launch.name}${launch.description ? `: ${oneLine(launch.description, SERVER_DESCRIPTION_CHARS)}` : ""}`);
	const kept: string[] = [intro];
	let size = intro.length;
	for (const [index, line] of lines.entries()) {
		size += line.length + 1;
		if (size > MAX_SECTION_CHARS - 80) return [...kept, `- … ${lines.length - index} more; ${TOOL_SEARCH_TOOL} covers them too`].join("\n");
		kept.push(line);
	}
	return kept.join("\n");
}

export interface ToolDiscoveryOptions {
	ranker: Pick<PiModule, "Bm25Ranker" | "createToolSearchDocument">;
	/** The turn's approved servers; empty for foreign code, a compaction or a subagent. */
	launches: readonly HarnessMcpLaunch[];
	recorder?: McpStatusRecorder;
	secrets?: readonly string[];
	/** Whether the user approves calls right now: a script then makes no MCP call. */
	asks: () => boolean;
	/** Every server connected or failed: what the turn listed as connecting is known now. */
	onSettled?: () => void;
	waitMs?: number;
	reconnectAfterMs?: number;
}

export class ToolDiscovery {
	/** The loaded set changed since the turn last listed its context. */
	changed = false;
	private readonly options: ToolDiscoveryOptions;
	private readonly waitMs: number;
	private api: ExtensionApi | null = null;
	private loaded = new Map<string, LoadedTool>();
	/** Names pi's MCP extension registered: its tools, and its resource tools once a server has resources. */
	private readonly mcpTools = new Set<string>();
	/** Told on every registration, so a wait for given tools ends as soon as they are there. */
	private readonly waiters = new Set<() => void>();
	private serversReady: ToolCallHandler | null = null;
	private mcpCommand: CommandHandler | null = null;
	private settled = false;
	/** Servers a search or a load gave up waiting for. */
	private timedOut = new Set<string>();
	private readonly retriedAt = new Map<string, number>();
	/** Definitions as the last search showed them, to say when one changed before its load. */
	private readonly seen = new Map<string, string>();
	private change: GoneRecord = { gone: [], back: [] };
	private byUser = new Set<string>();
	/** Loads and unloads run one at a time, in the order the model wrote them. */
	private queue: Promise<unknown> = Promise.resolve();

	constructor(options: ToolDiscoveryOptions) {
		this.options = options;
		this.waitMs = options.waitMs ?? DISCOVERY_WAIT_MS;
	}

	/** pi's MCP extension, with its registrations, its wait for servers and its reconnect in this object's hands. */
	watchMcp(factory: ExtensionFactory): ExtensionFactory {
		return (pi) => {
			const registerTool = (tool: Parameters<ExtensionApi["registerTool"]>[0]) => {
				this.mcpTools.add(tool.name);
				pi.registerTool(tool);
				this.syncOne(tool.name);
				for (const told of [...this.waiters]) told();
			};
			const on = (event: string, handler: (...args: never[]) => unknown) => {
				// It lists servers by what has connected so far; `serversSection` does not.
				if (event === "before_agent_start") return;
				if (event !== "tool_call") return (pi.on as (event: string, handler: unknown) => void)(event, handler);
				const wait = handler as unknown as ToolCallHandler;
				this.serversReady = wait;
				// Its own wait before a search has no limit: ours has.
				pi.on("tool_call", ((call: Parameters<ToolCallHandler>[0], ctx: Parameters<ToolCallHandler>[1]) => (DISCOVERY_TOOLS.includes(call.toolName) ? undefined : wait(call, ctx))) as never);
			};
			const registerCommand = (name: string, command: { handler: CommandHandler }) => {
				if (name === "mcp") this.mcpCommand = command.handler;
				(pi.registerCommand as (name: string, command: unknown) => void)(name, command);
			};
			const own: Record<PropertyKey, unknown> = { registerTool, on, registerCommand };
			return factory(
				new Proxy(pi, {
					get: (target, key) => {
						if (key in own) return own[key];
						const value = Reflect.get(target, key);
						return typeof value === "function" ? value.bind(target) : value;
					},
				}),
			);
		};
	}

	readonly factory: ExtensionFactory = (pi) => {
		this.api = pi;
		const ids = { type: "array", minItems: 1, maxItems: MAX_IDS, items: { type: "string", minLength: 1, maxLength: 200 } };
		pi.registerTool({
			name: TOOL_SEARCH_TOOL,
			label: TOOL_SEARCH_TOOL,
			description: `Find tools that are not declared to you yet, such as those of the user's MCP servers. Give every need of the task as its own query in one call: each gets its best matches as one line per tool, starting with the ID that ${TOOL_LOAD_TOOL} takes. A search loads nothing. It also names servers it could not search; their tools may still exist.`,
			promptSnippet: "Find on-demand tools (MCP servers) by what they do",
			promptGuidelines: [
				`When a task needs an outside service or data your declared tools do not cover, search with ${TOOL_SEARCH_TOOL} before you say it cannot be done or work around it in the shell. Load everything the task needs in one ${TOOL_LOAD_TOOL} call: each change of your tools can make the provider read the conversation again.`,
			],
			parameters: {
				type: "object",
				properties: {
					queries: { type: "array", minItems: 1, maxItems: MAX_QUERIES, items: { type: "string", minLength: 1, maxLength: 200 }, description: "One need each, in a few words: \"create github issue\", \"query metrics\". A server's or a tool's name works too." },
					limit: { type: "integer", minimum: 1, maximum: MAX_RESULTS, description: `Results per query, ${DEFAULT_RESULTS} by default` },
				},
				required: ["queries"],
				additionalProperties: false,
			} as never,
			defaultActive: false,
			exposure: "model-only",
			// pi's MCP extension waits for every server on behalf of a tool that reaches all of them.
			reachesTools: () => "all",
			execute: async (_id: string, params: { queries: string[]; limit?: number }, signal?: AbortSignal) => {
				await this.waitForServers(signal);
				signal?.throwIfAborted();
				return { content: [{ type: "text" as const, text: this.search(params.queries, params.limit ?? DEFAULT_RESULTS) }], details: {} };
			},
		} as never);
		pi.registerTool({
			name: TOOL_LOAD_TOOL,
			label: TOOL_LOAD_TOOL,
			description: `Declare on-demand tools to you by the IDs ${TOOL_SEARCH_TOOL} gave. Each ID gets its own outcome; one that fails does not stop the others. A loaded tool is callable under its ID from your next step, not in the same message, and stays loaded for the whole chat, restarts included.`,
			promptSnippet: "Load on-demand tools by ID, several at once",
			parameters: { type: "object", properties: { ids: { ...ids, description: `Exact IDs from ${TOOL_SEARCH_TOOL}` } }, required: ["ids"], additionalProperties: false } as never,
			defaultActive: false,
			exposure: "model-only",
			execute: (_id: string, params: { ids: string[] }, signal?: AbortSignal) => this.inOrder(() => this.load(params.ids, signal)),
		} as never);
		pi.registerTool({
			name: TOOL_UNLOAD_TOOL,
			label: TOOL_UNLOAD_TOOL,
			description: `Take loaded on-demand tools out of your declared tools, several at once. Earlier calls and their results stay in the conversation, and ${TOOL_LOAD_TOOL} brings a tool back. Worth it for a large set you are done with, not after every use.`,
			promptSnippet: "Unload on-demand tools you are done with",
			parameters: { type: "object", properties: { ids: { ...ids, description: "IDs of loaded tools" } }, required: ["ids"], additionalProperties: false } as never,
			defaultActive: false,
			exposure: "model-only",
			execute: (_id: string, params: { ids: string[] }) => this.inOrder(async () => this.unload(params.ids)),
		} as never);

		// pi lets a script call every deferred tool. Only a loaded one may be, and none while the user approves calls.
		pi.on("tool_call", (event) => {
			if (!event.parentToolCallId) return undefined;
			const tool = pi.getAllTools().find((each) => each.name === event.toolName);
			if (!tool || !onDemand(tool)) return undefined;
			if (!pi.getActiveTools().includes(tool.name)) return { block: true, reason: NOT_LOADED_REASON };
			return this.mcpTools.has(tool.name) && this.options.asks() ? { block: true, reason: SCRIPT_MCP_REASON } : undefined;
		});
		pi.on("before_agent_start", (event) => {
			Object.assign(event.systemPromptOptions.sections, this.sections());
			const message = this.changeMessage();
			return message ? { message } : undefined;
		});
		if (this.options.launches.length === 0) return;
		pi.on("session_start", (_event, ctx) => {
			void Promise.resolve(this.serversReady?.({ toolName: TOOL_SEARCH_TOOL, input: {} }, { signal: ctx.signal })).then(() => {
				this.settled = true;
				this.options.onSettled?.();
			}, () => undefined);
		});
	};

	/** The turn's system sections, also for a planned restart, which runs no `before_agent_start`. */
	sections(): Record<string, string> {
		return this.options.launches.length ? { [SERVERS_SECTION]: serversSection(this.options.launches) } : {};
	}

	/** The user's clicks since the last message, each written to the branch once; `start` then replays them. */
	applyChoices(session: { getBranch(): readonly unknown[]; appendCustomEntry(type: string, data: unknown): unknown }, choices: Readonly<Record<string, HarnessToolChoice>>): void {
		const done = new Set((session.getBranch() as readonly BranchEntry[]).flatMap((entry) => choiceOf(entry)?.id ?? []));
		for (const [tool, { id, loaded, server }] of Object.entries(choices)) {
			if (done.has(id)) continue;
			const launch = this.options.launches.find((each) => each.name === server);
			session.appendCustomEntry(TOOL_CHOICE_TYPE, { id, tool, server, loaded: loaded && !launch ? null : loaded, ...(launch?.approval ? { approval: launch.approval } : {}) } satisfies ToolChoiceRecord);
		}
	}

	/**
	 * Before the turn's first request: the loaded set as the branch has it, and a bounded wait for its servers, so a tool
	 * the model holds is not withdrawn and declared again each turn. `alsoNeeded`: tools of an approved parked batch.
	 */
	async start(branch: readonly BranchEntry[], signal: AbortSignal, alsoNeeded: readonly { name: string; approval?: string }[] = []): Promise<void> {
		const { launches } = this.options;
		const approvals = new Map(launches.map((launch) => [launch.name, launch.approval]));
		this.loaded = replayLoads(branch);
		for (const [id, { server, approval }] of this.loaded) if (server !== undefined && (!approvals.has(server) || approvals.get(server) !== approval)) this.loaded.delete(id);
		for (const { name, approval } of alsoNeeded) if (!this.loaded.has(name)) this.loaded.set(name, { ...(approval ? { approval } : {}) });
		this.syncAll();
		if (launches.length > 0 && !this.haveAll([...this.loaded.keys()])) {
			await this.waitForServers(signal, () => this.haveAll([...this.loaded.keys()]), false);
			this.syncAll();
		}
		const active = new Set(this.api?.getActiveTools() ?? []);
		this.byUser = unloadedByUser(branch);
		this.change = {
			gone: declaredTools(branch, (name) => name.startsWith("mcp__") || this.mcpTools.has(name)).filter((name) => !active.has(name)),
			back: toldGone(branch).filter((name) => active.has(name)),
		};
	}

	/** Servers this turn could not use. `listing`: for the context list, where one that has not answered yet shows too. */
	problems(listing = false): HarnessMcpProblem[] {
		return this.options.launches.flatMap((launch): HarnessMcpProblem[] => {
			if (this.offers(launch)) return [];
			const error = this.options.recorder?.failure(launch.name);
			if (error) return [{ name: launch.name, state: "failed", error: error.text }];
			return this.timedOut.has(launch.name) || (listing && !this.settled) ? [{ name: launch.name, state: "pending" }] : [];
		});
	}

	private inOrder<T>(work: () => Promise<T>): Promise<T> {
		const result = this.queue.then(work);
		this.queue = result.catch(() => undefined);
		return result;
	}

	private tools(): ToolInfo[] {
		return this.api?.getAllTools() ?? [];
	}

	private haveAll(ids: readonly string[]): boolean {
		const known = new Set(this.tools().filter((tool) => tool.exposure !== "hidden").map((tool) => tool.name));
		return ids.every((id) => known.has(id));
	}

	private offers(launch: HarnessMcpLaunch): boolean {
		return this.tools().some((tool) => tool.exposure !== "hidden" && serverOf(tool, [launch]) !== undefined);
	}

	/** Keeps "declared" and "loaded" one thing as pi registers an MCP tool: pi alone would restore what it last declared. */
	private syncOne(name: string): void {
		const active = this.api?.getActiveTools() ?? [];
		const wanted = this.loaded.has(name);
		if (wanted === active.includes(name)) return;
		this.api?.setActiveTools(wanted ? [...active, name] : active.filter((each) => each !== name));
	}

	private syncAll(): void {
		if (!this.api) return;
		const tools = this.tools();
		const active = this.api.getActiveTools();
		// pi never brings back a tool the session once dropped, so ours are named each turn. Without servers they stay
		// only where the account turned them on and there is something to find.
		const useful = this.options.launches.length > 0 || (active.includes(TOOL_SEARCH_TOOL) && tools.some(onDemand));
		const kept = active.filter((name) => !DISCOVERY_TOOLS.includes(name) && (!this.mcpTools.has(name) || this.loaded.has(name)));
		const next = [...new Set([...kept, ...(useful ? DISCOVERY_TOOLS : []), ...tools.filter((tool) => onDemand(tool) && this.loaded.has(tool.name)).map((tool) => tool.name)])];
		if (next.length !== active.length || next.some((name) => !active.includes(name))) this.api.setActiveTools(next);
	}

	/**
	 * Until every server connected or failed, `enough()` holds, the turn stops or the time is up. With `retry`, a server
	 * that failed a while ago is connected again first.
	 */
	private async waitForServers(signal?: AbortSignal, enough?: () => boolean, retry = true): Promise<void> {
		const { launches, recorder } = this.options;
		if (launches.length === 0 || enough?.()) return;
		let done = false;
		let finish: () => void = () => {};
		const over = new Promise<void>((resolve) => {
			finish = resolve;
		});
		const check = () => {
			if (enough?.()) finish();
		};
		const timer = setTimeout(finish, this.waitMs);
		signal?.addEventListener("abort", finish, { once: true });
		this.waiters.add(check);
		const ready = async () => {
			await this.serversReady?.({ toolName: TOOL_SEARCH_TOOL, input: {} }, { signal });
			const now = Date.now();
			const after = this.options.reconnectAfterMs ?? RECONNECT_AFTER_MS;
			const due = retry && !signal?.aborted && !done
				? launches.filter((launch) => !this.offers(launch) && now - (recorder?.failure(launch.name)?.at ?? now) >= after && now - (this.retriedAt.get(launch.name) ?? 0) >= after)
				: [];
			for (const { name } of due) this.retriedAt.set(name, now);
			await Promise.all(due.map(({ name }) => this.mcpCommand?.(`reconnect ${name}`, SILENT_CONTEXT)));
			done = true;
		};
		try {
			await Promise.race([ready().catch(() => undefined), over]);
		} finally {
			clearTimeout(timer);
			signal?.removeEventListener("abort", finish);
			this.waiters.delete(check);
		}
		this.timedOut = new Set(done || enough?.() || signal?.aborted ? [] : launches.filter((launch) => !this.offers(launch) && !recorder?.failure(launch.name)).map((launch) => launch.name));
		done = true;
	}

	/** One line per server a search did not cover, so a partial answer never reads as a complete one. */
	private notSearched(): string[] {
		const problems = this.problems().map(({ name, state, error }) => `- ${name}: ${state === "failed" ? `failed. ${oneLine(error ?? "", REASON_CHARS)}` : "still connecting, search again later"}`);
		const leftOut = this.options.launches.flatMap((launch) => {
			const names = this.options.recorder?.leftOut(launch.name) ?? [];
			return names.length ? [`- ${launch.name}: ${names.length} left out, named like another server's tools: ${oneLine(names.join(", "), REASON_CHARS)}`] : [];
		});
		return [...problems, ...leftOut];
	}

	private search(queries: readonly string[], limit: number): string {
		const tools = this.tools().filter(onDemand);
		const byName = new Map(tools.map((tool) => [tool.name, tool]));
		const documents = tools.map((tool) => this.options.ranker.createToolSearchDocument(tool as never, tool.namespace));
		const ranker = new this.options.ranker.Bm25Ranker();
		const active = new Set(this.api?.getActiveTools() ?? []);
		const shown = new Set<string>();
		const missed = this.notSearched();
		const tail = missed.length ? `Not searched:\n${missed.join("\n")}` : "";
		let room = MAX_SEARCH_CHARS - Math.min(tail.length, MAX_SEARCH_CHARS / 2);
		const blocks = [...new Set(queries.map((query) => query.trim()))].map((query) => {
			const matches = ranker.rank(query, documents, tools.length);
			const lines: string[] = [];
			for (const { name } of matches.slice(0, limit)) {
				const tool = byName.get(name) as ToolInfo;
				const line = shown.has(name) ? `- ${name} (above)` : `- ${name}${active.has(name) ? " [loaded]" : ""}: ${oneLine(redactSecrets(tool.description, this.options.secrets ?? []), DESCRIPTION_CHARS)}`;
				if (line.length > room) break;
				room -= line.length + 1;
				shown.add(name);
				this.seen.set(name, definitionOf(tool));
				lines.push(line);
			}
			const head = matches.length === 0 ? "no match" : lines.length < matches.length ? `${lines.length} of ${matches.length} matches` : `${matches.length} ${matches.length === 1 ? "match" : "matches"}`;
			room -= query.length + head.length + 5;
			return [`${JSON.stringify(query)}: ${head}`, ...lines].join("\n");
		});
		return [...blocks, clipped(tail, MAX_SEARCH_CHARS / 2), `${tools.length} on-demand ${tools.length === 1 ? "tool" : "tools"} searched.`].filter(Boolean).join("\n\n");
	}

	private async load(requested: readonly string[], signal?: AbortSignal) {
		const ids = [...new Set(requested.map((id) => id.trim()))];
		if (!this.haveAll(ids)) await this.waitForServers(signal, () => this.haveAll(ids));
		signal?.throwIfAborted();
		const known = new Map(this.tools().filter((tool) => tool.exposure !== "hidden").map((tool) => [tool.name, tool]));
		const before = new Set(this.api?.getActiveTools() ?? []);
		const fresh = ids.filter((id) => !before.has(id) && known.has(id) && onDemand(known.get(id) as ToolInfo));
		if (fresh.length) this.api?.setActiveTools([...before, ...fresh]);
		const active = new Set(this.api?.getActiveTools() ?? []);
		const record: NonNullable<ToolLoadRecord["loaded"]> = [];
		let held = 0;
		const lines = ids.map((id) => {
			const tool = known.get(id);
			if (!tool) return `- ${id}: not loaded. ${this.whyUnknown(id)}`;
			if (!onDemand(tool)) return `- ${id}: ${active.has(id) ? "always declared, nothing to load" : "not loaded. It is not an on-demand tool"}`;
			if (!active.has(id)) return `- ${id}: not loaded. The chat does not allow it`;
			held++;
			const launch = serverOf(tool, this.options.launches);
			const entry = { ...(launch ? { server: launch.name } : {}), ...(launch?.approval ? { approval: launch.approval } : {}) };
			this.loaded.set(id, entry);
			record.push({ id, ...entry });
			if (before.has(id)) return `- ${id}: already loaded`;
			const changed = this.seen.has(id) && this.seen.get(id) !== definitionOf(tool);
			return `- ${id}: loaded, ~${sizeOf(tool)} tokens${changed ? ". Its definition changed since you searched: read it before you call it" : ""}`;
		});
		this.changed ||= fresh.length > 0;
		const head = fresh.length ? `Loaded ${record.filter(({ id }) => !before.has(id)).length} of ${ids.length}. Callable from your next step.` : `Nothing new was loaded.`;
		return { content: [{ type: "text" as const, text: [head, ...lines, this.total()].join("\n") }], details: { tools: { loaded: record } satisfies ToolLoadRecord }, ...(held === 0 && lines.every((line) => line.includes(": not loaded")) ? { isError: true } : {}) };
	}

	private unload(requested: readonly string[]) {
		const ids = [...new Set(requested.map((id) => id.trim()))];
		const tools = new Map(this.tools().map((tool) => [tool.name, tool]));
		const before = this.api?.getActiveTools() ?? [];
		const taken = ids.filter((id) => this.loaded.has(id) || (before.includes(id) && tools.has(id) && onDemand(tools.get(id) as ToolInfo)));
		for (const id of taken) this.loaded.delete(id);
		const dropped = new Set(taken);
		if (before.some((name) => dropped.has(name))) this.api?.setActiveTools(before.filter((name) => !dropped.has(name)));
		this.changed ||= taken.length > 0;
		const lines = ids.map((id) => {
			if (dropped.has(id)) return `- ${id}: unloaded`;
			const tool = tools.get(id);
			return `- ${id}: ${tool && !onDemand(tool) && before.includes(id) ? "always declared, it cannot be unloaded" : "was not loaded"}`;
		});
		return { content: [{ type: "text" as const, text: [`Unloaded ${taken.length} of ${ids.length}.`, ...lines, this.total()].join("\n") }], details: { tools: { unloaded: taken } satisfies ToolLoadRecord } };
	}

	private whyUnknown(id: string): string {
		const owner = this.options.launches
			.filter((launch) => id.startsWith(`${namespaceOf(launch)}__`))
			.sort((a, b) => b.name.length - a.name.length)[0];
		const problem = owner && this.problems().find(({ name }) => name === owner.name);
		if (problem) return problem.state === "failed" ? `Server ${problem.name} failed: ${oneLine(problem.error ?? "", REASON_CHARS)}` : `Server ${problem.name} is still connecting; try again later`;
		return owner ? `Server ${owner.name} offers no such tool now; search again` : `No such ID; use one from ${TOOL_SEARCH_TOOL}`;
	}

	/** What the loaded definitions cost in every request. */
	private total(): string {
		const active = new Set(this.api?.getActiveTools() ?? []);
		const held = this.tools().filter((tool) => onDemand(tool) && active.has(tool.name));
		return `On-demand tools loaded now: ${held.length}${held.length ? `, ~${held.reduce((sum, tool) => sum + sizeOf(tool), 0)} tokens in every request` : ""}.`;
	}

	private changeMessage(): { customType: string; content: string; display: false; details: GoneRecord } | undefined {
		const change = this.change;
		const { gone, back } = change;
		if (gone.length + back.length === 0) return undefined;
		this.change = { gone: [], back: [] };
		const listed = (names: string[]) => names.slice(0, 10).join(", ") + (names.length > 10 ? ` and ${names.length - 10} more` : "");
		const why = this.options.launches.length
			? `Their server is unavailable, was turned off or approved anew, or its tools now load on demand. If you still need them, use ${TOOL_SEARCH_TOOL} and ${TOOL_LOAD_TOOL}.`
			: "No MCP server is on for this chat now.";
		const [taken, lost] = [gone.filter((name) => this.byUser.has(name)), gone.filter((name) => !this.byUser.has(name))];
		const lines = [
			...(taken.length ? [`The user unloaded these tools to save context: ${listed(taken)}. ${TOOL_LOAD_TOOL} brings one back if you need it.`] : []),
			...(lost.length ? [`No longer declared to you: ${listed(lost)}. ${why}`] : []), ...(back.length ? [`Declared to you again: ${listed(back)}.`] : []),
		];
		return { customType: TOOLS_GONE_TYPE, content: `[dev3] ${lines.join("\n")}`, display: false, details: change };
	}
}

/** What pi's `/mcp reconnect` needs of a command context when nobody watches. */
const SILENT_CONTEXT = { mode: "print", hasUI: false, ui: { notify: () => {} } };

/** Registered, but declared to the model only once activated. */
function onDemand(tool: Pick<ToolInfo, "exposure">): boolean {
	return tool.exposure === "deferred" || tool.exposure === "codemode";
}

function namespaceOf(launch: Pick<HarnessMcpLaunch, "name">): string {
	return `mcp__${harnessMcpNamespace(launch.name)}`;
}

/** By pi's namespace, not by the name: a long name is cut, and one server's name can start with another's. */
function serverOf(tool: Pick<ToolInfo, "namespace">, launches: readonly HarnessMcpLaunch[]): HarnessMcpLaunch | undefined {
	return launches.find((launch) => namespaceOf(launch) === tool.namespace?.name);
}

function definitionOf(tool: Pick<ToolInfo, "description" | "parameters">): string {
	return sha256(JSON.stringify([tool.description, tool.parameters]));
}

function sizeOf({ name, description, parameters }: Pick<ToolInfo, "name" | "description" | "parameters">): number {
	return tokensOf(JSON.stringify({ name, description, parameters }));
}

function clipped(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
