/**
 * MCP servers for dev3 Agent chats (the own harness): definitions the user adds or imports, and enables one by one
 * through a consent bound to the exact definition. Pure: the host and the Settings form share it.
 * Design: `decisions/2026/12/21/harness-mcp-servers.md`.
 */

export type HarnessMcpTransport = "stdio" | "http";

export interface HarnessMcpStdioDef {
	transport: "stdio";
	/** One executable, never a shell line. A bare name resolves through dev3's own PATH. */
	command: string;
	args: string[];
	/** Absolute or `~/…`; omitted: the home folder. Never the task's worktree. */
	cwd?: string;
	/** Values may reference dev3's environment as `${NAME}`. */
	env: Record<string, string>;
}

export interface HarnessMcpHttpDef {
	transport: "http";
	url: string;
	headers: Record<string, string>;
}

export type HarnessMcpServerDef = { name: string; description?: string } & (HarnessMcpStdioDef | HarnessMcpHttpDef);

/** Other MCP clients whose user-level config dev3 reads. */
export type HarnessMcpImportApp = "claude-code" | "claude-desktop" | "cursor" | "codex" | "pi";

export type HarnessMcpSource =
	| { kind: "manual" }
	/** `name`: the entry's own key in that app's file. `edited`: the user changed it here, so it is no longer that app's. */
	| { kind: "import"; app: HarnessMcpImportApp; path: string; name?: string; edited?: true };

/** Off; on and approved for exactly this definition; or on but the definition changed since it was approved. */
export type HarnessMcpState = "off" | "on" | "changed";

/** A value shown to the user: verbatim, or masked with a short fingerprint that changes when the value does. */
export interface HarnessMcpShown {
	text: string;
	masked: boolean;
}

/** An env variable or header as the renderer sees it: never its literal value. */
export interface HarnessMcpSecretField {
	name: string;
	/** `${NAME}` references in the value, read from dev3's environment when the server starts. */
	refs: string[];
	/** What the row and the consent dialog print: the value itself when it is only references, else a mask. */
	shown: string;
	masked: boolean;
}

export interface HarnessMcpServerView {
	name: string;
	description?: string;
	transport: HarnessMcpTransport;
	command?: string;
	args?: HarnessMcpShown[];
	/** The folder it starts in, as stored (`~` kept); omitted: home. */
	cwd?: string;
	/** The URL with secret-looking parts masked. */
	url?: HarnessMcpShown;
	env?: HarnessMcpSecretField[];
	headers?: HarnessMcpSecretField[];
	/** Names the exact stored definition; consent sends it back, and a different one is refused. */
	hash: string;
	/** Whether it runs in every chat. */
	state: HarnessMcpState;
	/** The consent it stands under now, for every chat or for the chats that loaded it; absent: none. */
	approval?: string;
	source: HarnessMcpSource;
	/** Every app that has this very server; empty for one added here or gone from the app it came from. */
	apps: HarnessMcpImportApp[];
	/** The `source` app's settings file as read now, when it has exactly this definition; `source.path` may be long gone. */
	sourcePath?: string;
	/** Not in dev3's list yet: names the entry of the other app's file. Loading it or turning it on adds it. */
	found?: string;
	/** It is what the user's own app settings say now, so one click is enough; anything else is reviewed first. */
	trusted?: true;
	/** The app it came from has other settings for it by now; `hash` accepts them. */
	newer?: { target: string; hash: string };
	/** Why it cannot be enabled as it is (a `!command` value, say); empty when it can. */
	problems: string[];
}

export interface HarnessMcpOverview {
	servers: HarnessMcpServerView[];
	/** The other apps' settings files that hold servers now, home shortened to `~`. */
	files?: { app: HarnessMcpImportApp; path: string }[];
	/** OS variables every stdio server gets besides its own, so the consent dialog can name them. */
	baseEnv: string[];
	/** Apps whose settings file is there but does not read. */
	unreadable?: HarnessMcpImportApp[];
}

/** One server as a list showed it: `hash` binds the click to what was on screen. */
export interface HarnessMcpPick {
	name: string;
	found?: string;
	hash: string;
	/** The user confirmed the dialog that shows the whole definition; a server that is not `trusted` needs it. */
	reviewed?: true;
}

/** An env or header entry from the form: a new value, or the stored one kept as it is. */
export type HarnessMcpFieldInput = { name: string; value: string } | { name: string; keep: true };

/** An argument from the form: a new value, or the stored one at that index, which the form only ever saw masked. */
export type HarnessMcpArgInput = string | { keep: number };

export type HarnessMcpServerInput = { name: string; description?: string } & (
	| { transport: "stdio"; command: string; args: HarnessMcpArgInput[]; cwd?: string; env: HarnessMcpFieldInput[] }
	| { transport: "http"; url: string | { keep: true }; headers: HarnessMcpFieldInput[] }
);

export interface HarnessMcpTool {
	name: string;
	description?: string;
}

export type HarnessMcpTestResult =
	| { ok: true; tools: HarnessMcpTool[]; durationMs: number }
	| { ok: false; error: string; /** Nothing listens at that address of this computer: the server is not running. */ offline?: true; durationMs: number };

/** A server that was not usable in a turn, as recorded in its run-end and shown as a note under that turn. */
export interface HarnessMcpProblem {
	name: string;
	/** `failed`: it refused or crashed; `pending`: it had not connected when the turn ended. */
	state: "failed" | "pending";
	error?: string;
}

export const HARNESS_MCP_NAME_MAX = 64;
const NAME_RE = /^[A-Za-z0-9_-]+$/;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEADER_NAME_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const REF_RE = /\$\{([^}]*)\}/g;

/** pi's namespace for a server: names differing only in `-` and `_` are one server. */
export function harnessMcpNamespace(name: string): string {
	return name.replace(/[^A-Za-z0-9_]/g, "_");
}

/** The `${NAME}` references of a value; a malformed one comes back as is, so validation can name it. */
export function harnessMcpRefs(value: string): string[] {
	return [...value.matchAll(REF_RE)].map((match) => match[1]);
}

/** Whether a value is only references and plain separators (`Bearer ${TOKEN}`): nothing secret in it. */
export function isReferenceOnly(value: string): boolean {
	if (harnessMcpRefs(value).length === 0) return false;
	const rest = value.replace(REF_RE, "");
	return /^[A-Za-z :=-]{0,16}$/.test(rest);
}

function hasControl(value: string): boolean {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are exactly what is refused
	return /[\u0000-\u001f\u007f]/.test(value);
}

export function isLoopbackHost(host: string): boolean {
	const bare = host.replace(/^\[|\]$/g, "").toLowerCase();
	return bare === "localhost" || bare === "::1" || /^127(\.\d{1,3}){3}$/.test(bare);
}

function valueProblems(kind: "env" | "header", name: string, value: string): string[] {
	const problems: string[] = [];
	if (value.trimStart().startsWith("!")) {
		problems.push(`${kind === "env" ? "Variable" : "Header"} ${name}: values that run a command (!…) are not supported. Put the value in a variable and write \${NAME}.`);
	}
	for (const ref of harnessMcpRefs(value)) {
		if (!ENV_NAME_RE.test(ref)) problems.push(`${kind === "env" ? "Variable" : "Header"} ${name}: \${${ref}} is not a variable name.`);
	}
	if (kind === "header" && /[\r\n\u0000]/.test(value)) problems.push(`Header ${name}: the value has a line break.`);
	return problems;
}

/** Everything wrong with a definition, in plain words; empty when it can be saved and enabled. */
export function harnessMcpProblems(def: HarnessMcpServerDef): string[] {
	const problems: string[] = [];
	if (!def.name || def.name.length > HARNESS_MCP_NAME_MAX || !NAME_RE.test(def.name)) {
		problems.push(`Name: use 1–${HARNESS_MCP_NAME_MAX} letters, digits, - or _.`);
	}
	if (def.transport === "stdio") {
		if (!def.command.trim()) problems.push("Command: required.");
		else if (hasControl(def.command)) problems.push("Command: has a control character.");
		else if (/\s/.test(def.command.trim()) && !/[\\/]/.test(def.command)) {
			problems.push("Command: one program, not a shell line. Put its arguments in Arguments.");
		}
		if (def.args.some((arg) => arg.includes("\u0000"))) problems.push("Arguments: one has a NUL character.");
		if (def.cwd !== undefined && def.cwd !== "") {
			const cwd = def.cwd;
			const absolute = cwd.startsWith("/") || cwd === "~" || cwd.startsWith("~/") || /^[A-Za-z]:[\\/]/.test(cwd) || cwd.startsWith("\\\\");
			if (!absolute) problems.push("Folder: use an absolute path or one starting with ~/.");
		}
		for (const [name, value] of Object.entries(def.env)) {
			if (!ENV_NAME_RE.test(name)) problems.push(`Variable ${name}: not a valid name.`);
			problems.push(...valueProblems("env", name, value));
		}
	} else {
		let url: URL | null = null;
		try {
			url = new URL(def.url);
		} catch {
			problems.push("URL: not a valid URL.");
		}
		if (url) {
			if (url.protocol !== "https:" && url.protocol !== "http:") problems.push("URL: use https:// (or http:// on this computer).");
			else if (url.protocol === "http:" && !isLoopbackHost(url.hostname)) problems.push("URL: plain http:// is only allowed on this computer (localhost); use https://.");
			if (/\/sse\/?$/.test(url.pathname)) problems.push("URL: SSE endpoints are not supported; most servers also serve streamable HTTP at /mcp.");
		}
		for (const [name, value] of Object.entries(def.headers)) {
			if (!HEADER_NAME_RE.test(name)) problems.push(`Header ${name}: not a valid header name.`);
			problems.push(...valueProblems("header", name, value));
		}
	}
	return problems;
}

/** A second server whose namespace collides with `name` (pi treats them as one). */
export function harnessMcpNameClash(name: string, taken: readonly string[]): string | undefined {
	const ns = harnessMcpNamespace(name).toLowerCase();
	return taken.find((other) => harnessMcpNamespace(other).toLowerCase() === ns);
}

/** `name`, or `name-2`, `name-3`… until it clashes with nothing in `taken`. */
export function freeHarnessMcpName(name: string, taken: readonly string[]): string {
	const base = (name.replace(/[^A-Za-z0-9_-]/g, "-").replace(/^-+|-+$/g, "") || "server").slice(0, HARNESS_MCP_NAME_MAX - 4);
	if (!harnessMcpNameClash(base, taken)) return base;
	for (let n = 2; ; n++) {
		const next = `${base}-${n}`;
		if (!harnessMcpNameClash(next, taken)) return next;
	}
}
