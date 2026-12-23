/**
 * The MCP server list of dev3 Agent chats: `~/.dev3.0/harness-mcp-servers.json`, a file of its own that older
 * versions never read. A server loads in a turn only while it is enabled and its definition still hashes to what the
 * user approved (`decisions/2026/12/21/harness-mcp-servers.md`).
 */
import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
	freeHarnessMcpName,
	harnessMcpNameClash,
	harnessMcpProblems,
	type HarnessMcpDiscovery,
	type HarnessMcpFieldInput,
	type HarnessMcpImportApp,
	type HarnessMcpImportCandidate,
	type HarnessMcpImportListing,
	type HarnessMcpOverview,
	type HarnessMcpProblem,
	type HarnessMcpServerDef,
	type HarnessMcpServerInput,
	type HarnessMcpServerView,
	type HarnessMcpSource,
} from "../../shared/harness-mcp";
import { atomicWriteFile } from "../atomic-write";
import { withFileLock } from "../file-lock";
import { createLogger } from "../logger";
import { DEV3_HOME } from "../paths";
import { definitionHash, mcpBaseEnvNames, resolveLaunch, serverView, type HarnessMcpLaunch } from "./mcp-servers";

const log = createLogger("harness-mcp");

export const MCP_SERVERS_FILE = "harness-mcp-servers.json";

export interface StoredMcpServer {
	def: HarnessMcpServerDef;
	enabled: boolean;
	/** `definitionHash` of the definition the user approved; anything else does not load. */
	approvedHash?: string;
	/** A fresh id per consent: a call parked under one approval never runs under another (`staleMcpCall`). */
	approvalId?: string;
	source: HarnessMcpSource;
	addedAt: string;
}

export interface McpServersFile {
	version: 1;
	servers: StoredMcpServer[];
}

export class McpStore {
	constructor(
		private readonly dev3Home: string,
		private readonly env: NodeJS.ProcessEnv = process.env,
		private readonly home: string = homedir(),
		private readonly sources: () => ImportSource[] = () => importSources(home),
	) {}

	get path(): string {
		return join(this.dev3Home, MCP_SERVERS_FILE);
	}

	async read(): Promise<McpServersFile> {
		let text: string;
		try {
			text = await readFile(this.path, "utf8");
		} catch {
			return { version: 1, servers: [] };
		}
		try {
			return normalizeFile(JSON.parse(text));
		} catch {
			// A torn file loads nothing: no server runs from a definition nobody can read back.
			log.warn("MCP server list does not parse; no server loads until it is fixed", { file: MCP_SERVERS_FILE });
			return { version: 1, servers: [] };
		}
	}

	private async update<T>(change: (file: McpServersFile) => T): Promise<T> {
		return withFileLock(this.path, async () => {
			const file = await this.read();
			const result = change(file);
			await mkdir(this.dev3Home, { recursive: true });
			await atomicWriteFile(this.path, JSON.stringify(file, null, 2));
			// Literal tokens live here: only the user may read it.
			await chmod(this.path, 0o600).catch(() => {});
			return result;
		});
	}

	async overview(): Promise<HarnessMcpOverview> {
		const file = await this.read();
		return { servers: file.servers.map(viewOf), baseEnv: mcpBaseEnvNames() };
	}

	/** Adds or edits a server. An edit keeps the user's earlier approval only when the definition is byte-identical. */
	async save(input: HarnessMcpServerInput, previousName?: string): Promise<HarnessMcpServerView> {
		return this.update((file) => {
			const existing = previousName === undefined ? undefined : file.servers.find((server) => server.def.name === previousName);
			if (previousName !== undefined && !existing) throw new Error(`No MCP server named "${previousName}"`);
			const def = definitionFromInput(input, existing?.def);
			const problems = harnessMcpProblems(def);
			if (problems.length) throw new Error(problems.join(" "));
			const clash = harnessMcpNameClash(
				def.name,
				file.servers.filter((server) => server !== existing).map((server) => server.def.name),
			);
			if (clash) throw new Error(`A server named "${clash}" already exists; pick another name.`);
			if (existing) {
				existing.def = def;
				return viewOf(existing);
			}
			const added: StoredMcpServer = { def, enabled: false, source: { kind: "manual" }, addedAt: new Date().toISOString() };
			file.servers.push(added);
			return viewOf(added);
		});
	}

	async remove(name: string): Promise<void> {
		await this.update((file) => {
			file.servers = file.servers.filter((server) => server.def.name !== name);
		});
	}

	async disable(name: string): Promise<void> {
		await this.update((file) => {
			const server = file.servers.find((entry) => entry.def.name === name);
			if (!server) return;
			server.enabled = false;
			delete server.approvalId;
		});
	}

	/** The user's consent, for the definition the dialog showed: a different one by now is refused. */
	async approve(name: string, hash: string): Promise<HarnessMcpServerView> {
		return this.update((file) => {
			const server = file.servers.find((entry) => entry.def.name === name);
			if (!server) throw new Error(`No MCP server named "${name}"`);
			if (definitionHash(server.def) !== hash) throw new Error(`"${name}" changed after this dialog opened. Review it again.`);
			const problems = harnessMcpProblems(server.def);
			if (problems.length) throw new Error(problems.join(" "));
			server.enabled = true;
			server.approvedHash = hash;
			server.approvalId = randomUUID();
			return viewOf(server);
		});
	}

	/** The approved definition of one server, for its Test connection; throws when it is not on and approved. */
	async approvedLaunch(name: string): Promise<{ launch: HarnessMcpLaunch; secrets: string[] }> {
		const server = (await this.read()).servers.find((entry) => entry.def.name === name);
		if (!server) throw new Error(`No MCP server named "${name}"`);
		if (stateOf(server) !== "on") throw new Error(`Turn "${name}" on first: a server is tested only after you approve it.`);
		return resolveLaunch(server.def, this.env, this.home);
	}

	/**
	 * What a turn connects. Only a main chat turn on the user's own code gets any: never someone else's code, never a
	 * `/compact`, never a subagent. A server that cannot be resolved (a missing variable) comes back as a problem.
	 */
	async forTurn(turn: { foreignCode: boolean; compact?: boolean; subagent?: boolean }): Promise<{ servers: HarnessMcpLaunch[]; secrets: string[]; problems: HarnessMcpProblem[] }> {
		if (turn.foreignCode || turn.compact || turn.subagent) return { servers: [], secrets: [], problems: [] };
		const servers: HarnessMcpLaunch[] = [];
		const secrets = new Set<string>();
		const problems: HarnessMcpProblem[] = [];
		for (const server of (await this.read()).servers) {
			if (stateOf(server) !== "on") continue;
			try {
				const resolved = resolveLaunch(server.def, this.env, this.home);
				servers.push({ ...resolved.launch, approval: server.approvalId ?? `hash:${server.approvedHash}` });
				for (const secret of resolved.secrets) secrets.add(secret);
			} catch (error) {
				problems.push({ name: server.def.name, state: "failed", error: (error as Error).message });
			}
		}
		return { servers, secrets: [...secrets].sort((a, b) => b.length - a.length), problems };
	}

	/** Reads the other clients' user-level configs: no process, no network. */
	async importCandidates(): Promise<HarnessMcpImportListing> {
		const taken = (await this.read()).servers.map((server) => server.def.name);
		return listImportCandidates(taken, this.sources());
	}

	/** The same configs as names only, for a list that shows itself unasked: no command, address, path or value leaves here. */
	async discover(): Promise<HarnessMcpDiscovery> {
		const sources = this.sources();
		const { candidates, unreadable } = await listImportCandidates((await this.read()).servers.map((server) => server.def.name), sources);
		return {
			found: candidates.map(({ name, app, view, clash, unsupported }) => ({ name: shownName(name), app, added: clash, ...(unsupported ? { unsupported: true as const } : { transport: view.transport }) })),
			unreadable: sources.filter((source) => unreadable.some((file) => file.path === source.path)).map((source) => source.app),
		};
	}

	/** Adds the chosen candidates as they are now, off: each still needs its own review to turn on. */
	async importServers(keys: readonly string[]): Promise<HarnessMcpServerView[]> {
		const sources = this.sources();
		const listing = await listImportCandidates([], sources);
		const wanted = listing.candidates.filter((candidate) => keys.includes(candidate.key) && !candidate.unsupported);
		const defs = await Promise.all(wanted.map((candidate) => candidateDef(sources, candidate)));
		return this.update((file) => {
			const added: HarnessMcpServerView[] = [];
			wanted.forEach((candidate, index) => {
				const def = defs[index];
				if (!def) return;
				def.name = freeHarnessMcpName(def.name, file.servers.map((server) => server.def.name));
				if (harnessMcpProblems(def).some((problem) => problem.startsWith("Name:"))) return;
				const server: StoredMcpServer = { def, enabled: false, source: { kind: "import", app: candidate.app, path: candidate.path }, addedAt: new Date().toISOString() };
				file.servers.push(server);
				added.push(viewOf(server));
			});
			return added;
		});
	}
}

/** Another app's file is outside input: its key is cut to a line of plain text. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are exactly what is removed
const shownName = (name: string): string => name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").slice(0, 80) || "?";

function stateOf(server: StoredMcpServer): HarnessMcpServerView["state"] {
	if (!server.enabled) return "off";
	return server.approvedHash === definitionHash(server.def) && harnessMcpProblems(server.def).length === 0 ? "on" : "changed";
}

function viewOf(server: StoredMcpServer): HarnessMcpServerView {
	return { ...serverView(server.def), hash: definitionHash(server.def), state: stateOf(server), source: server.source };
}

function fields(inputs: readonly HarnessMcpFieldInput[], previous: Record<string, string> | undefined): Record<string, string> {
	const out: Record<string, string> = {};
	for (const input of inputs) {
		const name = input.name.trim();
		if (!name) continue;
		if ("keep" in input) {
			if (previous?.[name] === undefined) throw new Error(`${name}: there is no saved value to keep; enter one.`);
			out[name] = previous[name];
		} else out[name] = input.value;
	}
	return out;
}

export function definitionFromInput(input: HarnessMcpServerInput, previous?: HarnessMcpServerDef): HarnessMcpServerDef {
	const base = { name: input.name.trim(), ...(input.description?.trim() ? { description: input.description.trim() } : {}) };
	if (input.transport === "stdio") {
		const cwd = input.cwd?.trim();
		return {
			...base,
			transport: "stdio",
			command: input.command.trim(),
			args: input.args.map((arg) => (typeof arg === "string" ? arg : keptArg(arg.keep, previous))),
			...(cwd ? { cwd } : {}),
			env: fields(input.env, previous?.transport === "stdio" ? previous.env : undefined),
		};
	}
	const url = typeof input.url === "string" ? input.url.trim() : previous?.transport === "http" ? previous.url : "";
	return { ...base, transport: "http", url, headers: fields(input.headers, previous?.transport === "http" ? previous.headers : undefined) };
}

function keptArg(index: number, previous: HarnessMcpServerDef | undefined): string {
	const kept = previous?.transport === "stdio" ? previous.args[index] : undefined;
	if (kept === undefined) throw new Error("A hidden argument no longer exists; type it again.");
	return kept;
}

function stringRecord(value: unknown): Record<string, string> {
	if (!value || typeof value !== "object" || Array.isArray(value)) return {};
	return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([, v]) => typeof v === "string")) as Record<string, string>;
}

function normalizeDef(raw: unknown): HarnessMcpServerDef | null {
	if (!raw || typeof raw !== "object") return null;
	const value = raw as Record<string, unknown>;
	if (typeof value.name !== "string") return null;
	const base = { name: value.name, ...(typeof value.description === "string" ? { description: value.description } : {}) };
	if (value.transport === "stdio" && typeof value.command === "string") {
		return {
			...base,
			transport: "stdio",
			command: value.command,
			args: Array.isArray(value.args) ? value.args.filter((arg): arg is string => typeof arg === "string") : [],
			...(typeof value.cwd === "string" ? { cwd: value.cwd } : {}),
			env: stringRecord(value.env),
		};
	}
	if (value.transport === "http" && typeof value.url === "string") return { ...base, transport: "http", url: value.url, headers: stringRecord(value.headers) };
	return null;
}

function normalizeFile(raw: unknown): McpServersFile {
	const servers: StoredMcpServer[] = [];
	const list = (raw as { servers?: unknown })?.servers;
	for (const entry of Array.isArray(list) ? list : []) {
		const def = normalizeDef((entry as { def?: unknown })?.def);
		if (!def) continue;
		const e = entry as Record<string, unknown>;
		const source = e.source as HarnessMcpSource | undefined;
		servers.push({
			def,
			enabled: e.enabled === true,
			...(typeof e.approvedHash === "string" ? { approvedHash: e.approvedHash } : {}),
			...(typeof e.approvalId === "string" ? { approvalId: e.approvalId } : {}),
			source: source?.kind === "import" && typeof source.path === "string" ? source : { kind: "manual" },
			addedAt: typeof e.addedAt === "string" ? e.addedAt : new Date(0).toISOString(),
		});
	}
	return { version: 1, servers };
}

// ── Import ──────────────────────────────────────────────────────────────────

export interface ImportSource {
	app: HarnessMcpImportApp;
	path: string;
	format: "json" | "toml";
	/** Where the `name → entry` map sits in the parsed file. */
	pick: (parsed: unknown) => unknown;
}

export function importSources(home: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): ImportSource[] {
	const mcpServers = (parsed: unknown) => (parsed as { mcpServers?: unknown })?.mcpServers;
	const desktop =
		platform === "darwin"
			? join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json")
			: platform === "win32"
				? join(env.APPDATA ?? join(home, "AppData", "Roaming"), "Claude", "claude_desktop_config.json")
				: join(home, ".config", "Claude", "claude_desktop_config.json");
	return [
		// User scope only: the per-project entries of this file belong to those projects, not to every chat.
		{ app: "claude-code", path: join(home, ".claude.json"), format: "json", pick: mcpServers },
		{ app: "claude-desktop", path: desktop, format: "json", pick: mcpServers },
		{ app: "cursor", path: join(home, ".cursor", "mcp.json"), format: "json", pick: mcpServers },
		{ app: "codex", path: join(home, ".codex", "config.toml"), format: "toml", pick: (parsed) => (parsed as { mcp_servers?: unknown })?.mcp_servers },
		{ app: "pi", path: join(home, ".pi", "agent", "mcp.json"), format: "json", pick: mcpServers },
	];
}

function parseToml(text: string): unknown {
	const toml = (globalThis as { Bun?: { TOML?: { parse(text: string): unknown } } }).Bun?.TOML;
	if (!toml) throw new Error("TOML is not readable here");
	return toml.parse(text);
}

/** One foreign entry as a dev3 definition, or why it cannot be one. */
export function foreignEntryDef(name: string, raw: unknown): { def: HarnessMcpServerDef } | { unsupported: string } {
	if (!raw || typeof raw !== "object") return { unsupported: "Not a server entry." };
	const entry = raw as Record<string, unknown>;
	const type = typeof entry.type === "string" ? entry.type.toLowerCase() : undefined;
	if (type === "sse") return { unsupported: "Uses SSE, which dev3 does not support." };
	const description = typeof entry.description === "string" ? { description: entry.description } : {};
	if (typeof entry.url === "string" || typeof entry.httpUrl === "string" || typeof entry.serverUrl === "string") {
		const url = (entry.url ?? entry.httpUrl ?? entry.serverUrl) as string;
		const headers = stringRecord(entry.headers ?? entry.http_headers);
		// Codex: `bearer_token_env_var = "NAME"` sends `Authorization: Bearer $NAME`.
		if (typeof entry.bearer_token_env_var === "string") headers.Authorization = `Bearer \${${entry.bearer_token_env_var}}`;
		return { def: { name, ...description, transport: "http", url, headers } };
	}
	if (typeof entry.command === "string") {
		if (type === "local" || Array.isArray(entry.command)) return { unsupported: "Command format not recognized." };
		return {
			def: {
				name,
				...description,
				transport: "stdio",
				command: entry.command,
				args: Array.isArray(entry.args) ? entry.args.filter((arg): arg is string => typeof arg === "string") : [],
				...(typeof entry.cwd === "string" ? { cwd: entry.cwd } : {}),
				env: stringRecord(entry.env),
			},
		};
	}
	return { unsupported: "Has neither a command nor a URL." };
}

async function readSource(source: ImportSource): Promise<{ entries: [string, unknown][] } | { missing: true } | { error: string }> {
	let text: string;
	try {
		text = await readFile(source.path, "utf8");
	} catch (error) {
		return (error as NodeJS.ErrnoException)?.code === "ENOENT" ? { missing: true } : { error: "Could not be read." };
	}
	let parsed: unknown;
	try {
		parsed = source.format === "toml" ? parseToml(text) : JSON.parse(text);
	} catch {
		return { error: source.format === "toml" ? "Not valid TOML." : "Not valid JSON." };
	}
	const map = source.pick(parsed);
	if (!map || typeof map !== "object" || Array.isArray(map)) return { entries: [] };
	return { entries: Object.entries(map as Record<string, unknown>) };
}

export async function listImportCandidates(taken: readonly string[], sources: readonly ImportSource[]): Promise<HarnessMcpImportListing> {
	const candidates: HarnessMcpImportCandidate[] = [];
	const unreadable: HarnessMcpImportListing["unreadable"] = [];
	for (const source of sources) {
		const read = await readSource(source);
		if ("missing" in read) continue;
		if ("error" in read) {
			unreadable.push({ path: source.path, reason: read.error });
			continue;
		}
		for (const [name, raw] of read.entries) {
			const converted = foreignEntryDef(name, raw);
			const key = `${source.app}:${name}`;
			const clash = harnessMcpNameClash(name, taken) !== undefined;
			const suggestedName = freeHarnessMcpName(name, taken);
			if ("unsupported" in converted) {
				candidates.push({ key, app: source.app, path: source.path, name, view: { name, transport: "stdio", problems: [] }, clash, suggestedName, unsupported: converted.unsupported });
				continue;
			}
			candidates.push({ key, app: source.app, path: source.path, name, view: serverView(converted.def), clash, suggestedName });
		}
	}
	return { candidates, unreadable };
}

async function candidateDef(sources: readonly ImportSource[], candidate: HarnessMcpImportCandidate): Promise<HarnessMcpServerDef | null> {
	const source = sources.find((entry) => entry.app === candidate.app && entry.path === candidate.path);
	if (!source) return null;
	const read = await readSource(source);
	if (!("entries" in read)) return null;
	const raw = read.entries.find(([name]) => name === candidate.name)?.[1];
	const converted = raw === undefined ? null : foreignEntryDef(candidate.name, raw);
	return converted && "def" in converted ? converted.def : null;
}

let store: McpStore | null = null;
/** The app's one list, under `~/.dev3.0/`. */
export function harnessMcpStore(): McpStore {
	store ??= new McpStore(DEV3_HOME);
	return store;
}
