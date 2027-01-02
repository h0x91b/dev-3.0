/**
 * The MCP server list of dev3 Agent chats: `~/.dev3.0/harness-mcp-servers.json`, a file of its own that older
 * versions never read. A server loads in a turn only while it is enabled and its definition still hashes to what the
 * user approved (`decisions/2026/12/21/harness-mcp-servers.md`).
 */
import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import {
	freeHarnessMcpName,
	harnessMcpNameClash,
	harnessMcpProblems,
	type HarnessMcpFieldInput,
	type HarnessMcpImportApp,
	type HarnessMcpOverview,
	type HarnessMcpPick,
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
import { definitionHash, mcpBaseEnvNames, resolveLaunch, serverView, shownTarget, type HarnessMcpLaunch } from "./mcp-servers";

const log = createLogger("harness-mcp");

export const MCP_SERVERS_FILE = "harness-mcp-servers.json";

export interface StoredMcpServer {
	def: HarnessMcpServerDef;
	/** On in every chat. A server loaded in single chats only is approved but not enabled. */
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

	/**
	 * Every server the user has: dev3's list, and with `others` what their other apps have set up (user level only).
	 * Reads files; nothing starts.
	 */
	async overview({ others }: { others: boolean }): Promise<HarnessMcpOverview> {
		const [file, foreign] = await Promise.all([this.read(), others ? readForeign(this.sources()) : NO_FOREIGN]);
		const files = [...new Map(foreign.entries.map(({ app, path }) => [path, { app, path: shortenHome(path, this.home) }])).values()];
		return { servers: catalog(file, foreign.entries, (app) => others && !foreign.unreadable.includes(app)).map((row) => row.view), baseEnv: mcpBaseEnvNames(), ...(files.length ? { files } : {}), ...(foreign.unreadable.length ? { unreadable: foreign.unreadable } : {}) };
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
				if (existing.source.kind === "import" && bodyHash(existing.def) !== bodyHash(def)) existing.source = { ...existing.source, name: existing.source.name ?? existing.def.name, edited: true };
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

	/** The user's consent for every chat. */
	async approve(pick: HarnessMcpPick): Promise<HarnessMcpServerView> {
		return viewOf(await this.consent(pick, true));
	}

	/** The user's consent for one chat: the server stays off everywhere else. The chat keeps the returned approval. */
	async approveForChat(pick: HarnessMcpPick): Promise<{ name: string; approval: string }> {
		const server = await this.consent(pick, false);
		return { name: server.def.name, approval: approvalOf(server) as string };
	}

	/**
	 * Binds the consent to the definition that was on screen: another one by now is refused, and so is one the user has not
	 * reviewed, unless it is exactly what their own app settings say. A server found there is added on the way.
	 */
	private async consent(pick: HarnessMcpPick, everyChat: boolean): Promise<StoredMcpServer> {
		const foreign = await readForeign(this.sources());
		return this.update((file) => {
			const row = catalog(file, foreign.entries).find(({ view }) => (pick.found ? view.found === pick.found : !view.found && view.name === pick.name));
			if (!row) throw new Error(`No MCP server named "${pick.name}"`);
			const def = [row.def, row.newer].find((each) => each && definitionHash(each) === pick.hash);
			if (!def) throw new Error(`"${pick.name}" changed since it was shown. Check it and try again.`);
			const current = row.stored && approvalOf(row.stored);
			const known = !!current && definitionHash(row.stored!.def) === pick.hash;
			if (!pick.reviewed && !row.view.trusted && !(known && !everyChat)) throw new Error(`"${pick.name}" needs a review first.`);
			if (!everyChat && row.stored?.enabled && !known) throw new Error(`"${pick.name}" is on in every chat: review it for every chat.`);
			const problems = harnessMcpProblems(def);
			if (problems.length) throw new Error(problems.join(" "));
			const server: StoredMcpServer = row.stored ?? { def, enabled: false, source: row.view.source, addedAt: new Date().toISOString() };
			if (!row.stored) file.servers.push(server);
			server.def = def;
			if (row.view.trusted && server.source.kind === "import") server.source = { kind: "import", app: server.source.app, path: server.source.path, name: server.source.name ?? def.name };
			server.approvedHash = pick.hash;
			// The same definition keeps its approval, so the chats that hold it do not lose the server.
			if (!known || !server.approvalId) server.approvalId = randomUUID();
			if (everyChat) server.enabled = true;
			return server;
		});
	}

	/** The approved definition of one server, for its Test connection; throws when it is not on and approved. */
	async approvedLaunch(name: string): Promise<{ launch: HarnessMcpLaunch; secrets: string[] }> {
		const server = (await this.read()).servers.find((entry) => entry.def.name === name);
		if (!server) throw new Error(`No MCP server named "${name}"`);
		if (!approvalOf(server)) throw new Error(`Turn "${name}" on first: a server is tested only after you approve it.`);
		return resolveLaunch(server.def, this.env, this.home);
	}

	/**
	 * What a turn connects: the servers on in every chat, and those this chat loaded under an approval that still stands
	 * (`chatServers`, name to approval). Only a main chat turn on the user's own code gets any: never someone else's code, never a
	 * `/compact`, never a subagent. A server that cannot be resolved (a missing variable) comes back as a problem.
	 */
	async forTurn(turn: { foreignCode: boolean; compact?: boolean; subagent?: boolean; chatServers?: Readonly<Record<string, string>> }): Promise<{ servers: HarnessMcpLaunch[]; secrets: string[]; problems: HarnessMcpProblem[] }> {
		if (turn.foreignCode || turn.compact || turn.subagent) return { servers: [], secrets: [], problems: [] };
		const servers: HarnessMcpLaunch[] = [];
		const secrets = new Set<string>();
		const problems: HarnessMcpProblem[] = [];
		for (const server of (await this.read()).servers) {
			const approval = approvalOf(server);
			if (!approval || !(server.enabled || turn.chatServers?.[server.def.name] === approval)) continue;
			try {
				const resolved = resolveLaunch(server.def, this.env, this.home);
				servers.push({ ...resolved.launch, approval });
				for (const secret of resolved.secrets) secrets.add(secret);
			} catch (error) {
				problems.push({ name: server.def.name, state: "failed", error: (error as Error).message });
			}
		}
		return { servers, secrets: [...secrets].sort((a, b) => b.length - a.length), problems };
	}
}

const shortenHome = (path: string, home: string): string => (path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path);

function stateOf(server: StoredMcpServer): HarnessMcpServerView["state"] {
	if (!server.enabled) return "off";
	return approvalOf(server) ? "on" : "changed";
}

/** The consent this server stands under, for the definition as it is now. */
function approvalOf(server: StoredMcpServer): string | undefined {
	if (server.approvedHash !== definitionHash(server.def) || harnessMcpProblems(server.def).length > 0) return undefined;
	return server.approvalId ?? (server.enabled ? `hash:${server.approvedHash}` : undefined);
}

function viewOf(server: StoredMcpServer): HarnessMcpServerView {
	const approval = approvalOf(server);
	return { ...serverView(server.def), hash: definitionHash(server.def), state: stateOf(server), source: server.source, apps: server.source.kind === "import" ? [server.source.app] : [], ...(approval ? { approval } : {}) };
}

/** What a server runs or where it connects, whatever it is called. */
const bodyHash = (def: HarnessMcpServerDef): string => definitionHash({ ...def, name: "", description: undefined });

interface CatalogRow {
	view: HarnessMcpServerView;
	/** What one click accepts; missing for one dev3 cannot run. */
	def?: HarnessMcpServerDef;
	newer?: HarnessMcpServerDef;
	stored?: StoredMcpServer;
}

/** dev3's list with the other apps' servers in it: one that two apps have, or that dev3 has already, shows once. */
function catalog(file: McpServersFile, foreign: readonly ForeignEntry[], wasRead: (app: HarnessMcpImportApp) => boolean = () => false): CatalogRow[] {
	const claimed = new Set<ForeignEntry>();
	const alike = (def: HarnessMcpServerDef) => foreign.filter((entry) => entry.def && bodyHash(entry.def) === bodyHash(def));
	const appsOf = (entries: readonly ForeignEntry[]) => [...new Set(entries.map((entry) => entry.app))];
	const rows = file.servers.map((stored): CatalogRow => {
		const { source } = stored;
		const own = source.kind === "import" ? foreign.find((entry) => entry.app === source.app && entry.path === source.path && entry.name === (source.name ?? stored.def.name)) : undefined;
		if (own) claimed.add(own);
		const theirs = own?.def && { ...own.def, name: stored.def.name };
		const same = !!theirs && bodyHash(theirs) === bodyHash(stored.def);
		// Without `name` an older dev3 stored it: a difference may then be the user's own edit.
		const follows = !!theirs && source.kind === "import" && (same || (!source.edited && source.name !== undefined));
		const approval = approvalOf(stored);
		const replaced = follows && !same && !approval && !stored.enabled;
		const def = replaced && theirs ? theirs : stored.def;
		const twins = [...alike(stored.def), ...alike(def)];
		for (const entry of twins) claimed.add(entry);
		const newer = follows && !replaced && !same ? theirs : undefined;
		// Gone from its app: no entry of that name is left there, wherever its file is now. An older dev3 did not store the name, so there only an app with no servers left proves it.
		const kept = source.kind === "import" && wasRead(source.app) && !foreign.some((entry) => entry.app === source.app && (source.name === undefined || source.edited || entry.name === source.name));
		const suppliers = alike(def);
		const apps = source.kind === "import" ? [...new Set([...(kept ? [] : [source.app]), ...appsOf(suppliers)])] : [];
		const sourcePath = source.kind === "import" ? suppliers.find((entry) => entry.app === source.app)?.path : undefined;
		return {
			stored,
			def,
			...(newer ? { newer } : {}),
			view: { ...viewOf(stored), ...(replaced ? { ...serverView(def), hash: definitionHash(def) } : {}), apps, ...(sourcePath ? { sourcePath } : {}), ...(follows ? { trusted: true as const } : {}), ...(newer ? { newer: { target: shownTarget(newer), hash: definitionHash(newer) } } : {}) },
		};
	});
	const taken = file.servers.map((server) => server.def.name);
	for (const entry of foreign) {
		if (claimed.has(entry)) continue;
		const twins = (entry.def ? alike(entry.def) : foreign.filter((other) => !other.def && other.name === entry.name)).filter((twin) => !claimed.has(twin));
		for (const twin of twins) claimed.add(twin);
		const name = freeHarnessMcpName(entry.name, taken);
		taken.push(name);
		const base = { state: "off" as const, source: { kind: "import" as const, app: entry.app, path: entry.path, name: entry.name }, apps: appsOf(twins), sourcePath: entry.path, found: `${entry.app}:${entry.name}` };
		if (entry.def) {
			const def = { ...entry.def, name };
			rows.push({ def, view: { ...serverView(def), hash: definitionHash(def), ...base, trusted: true } });
		} else rows.push({ view: { name, transport: "stdio", hash: "", problems: [entry.unsupported ?? ""], ...base } });
	}
	return rows;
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

// ── Other apps ──────────────────────────────────────────────────────────────────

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

async function readSource(source: ImportSource): Promise<{ entries: [string, unknown][] } | { missing: true } | { error: true }> {
	let text: string;
	try {
		text = await readFile(source.path, "utf8");
	} catch (error) {
		return (error as NodeJS.ErrnoException)?.code === "ENOENT" ? { missing: true } : { error: true };
	}
	let parsed: unknown;
	try {
		parsed = source.format === "toml" ? parseToml(text) : JSON.parse(text);
	} catch {
		return { error: true };
	}
	const map = source.pick(parsed);
	if (!map || typeof map !== "object" || Array.isArray(map)) return { entries: [] };
	return { entries: Object.entries(map as Record<string, unknown>) };
}

/** One server of another app's settings file. */
interface ForeignEntry {
	app: HarnessMcpImportApp;
	path: string;
	name: string;
	def?: HarnessMcpServerDef;
	unsupported?: string;
}

const NO_FOREIGN: { entries: ForeignEntry[]; unreadable: HarnessMcpImportApp[] } = { entries: [], unreadable: [] };

async function readForeign(sources: readonly ImportSource[]): Promise<typeof NO_FOREIGN> {
	const read = await Promise.all(sources.map(async (source) => ({ source, result: await readSource(source) })));
	return {
		entries: read.flatMap(({ source: { app, path }, result }) => ("entries" in result ? result.entries.map(([name, raw]) => ({ app, path, name, ...foreignEntryDef(name, raw) })) : [])),
		unreadable: read.filter(({ result }) => "error" in result).map(({ source }) => source.app),
	};
}

let store: McpStore | null = null;
/** The app's one list, under `~/.dev3.0/`. */
export function harnessMcpStore(): McpStore {
	store ??= new McpStore(DEV3_HOME);
	return store;
}
