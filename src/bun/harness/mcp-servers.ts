/**
 * MCP servers for dev3 Agent chats, host side and free of disk: masking what the renderer sees, the definition hash
 * consent binds to, and the launch a turn hands the worker (`decisions/2026/12/21/harness-mcp-servers.md`).
 */
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
	harnessMcpProblems,
	harnessMcpRefs,
	isReferenceOnly,
	type HarnessMcpHttpDef,
	type HarnessMcpServerDef,
	type HarnessMcpServerView,
	type HarnessMcpSecretField,
	type HarnessMcpShown,
	type HarnessMcpStdioDef,
} from "../../shared/harness-mcp";

/** What a stdio server gets from dev3's environment besides its own variables: enough for a program to run. */
const POSIX_BASE_ENV = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TERM", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "TZ"];
// Windows: a process does not start without some of these.
const WINDOWS_BASE_ENV = ["PATH", "PATHEXT", "SystemRoot", "windir", "ComSpec", "USERPROFILE", "USERNAME", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "HOMEDRIVE", "HOMEPATH", "ProgramData", "ProgramFiles"];

export function mcpBaseEnvNames(platform: NodeJS.Platform = process.platform): string[] {
	return platform === "win32" ? WINDOWS_BASE_ENV : POSIX_BASE_ENV;
}

/** A launch the worker connects exactly as given: every value resolved, nothing for pi to expand or run. */
export type HarnessMcpLaunch = {
	name: string;
	description?: string;
	/** The consent this launch runs under, on a turn's launches: what a parked call of its tools is bound to. */
	approval?: string;
} & (
	| { transport: "stdio"; command: string; args: string[]; cwd: string; env: Record<string, string> }
	| { transport: "http"; url: string; headers: Record<string, string> }
);

export interface HarnessMcpLaunchSet {
	servers: HarnessMcpLaunch[];
	/** Every secret a launch carries, so errors and stderr are redacted before they leave the worker. */
	secrets: string[];
}

const SECRET_KEY_RE = /(token|secret|passw(or)?d|pwd|api[-_]?key|apikey|auth|bearer|credential|private[-_]?key|session|cookie|sig(nature)?)/i;
const TOKEN_PREFIX_RE = /^(gh[pousr]_|github_pat_|glpat-|sk-|sk_|pk_|rk_|xox[abposr]-|AKIA|ASIA|AIza|ya29\.|eyJ|shpat_|sq0|npm_|dop_v1_|hf_)/;

export function sha256(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

/** A mask that hides a value but changes with it, so a swapped secret never passes as the approved one. */
export function maskValue(value: string): string {
	return `•••• ${sha256(value).slice(0, 4)}`;
}

/** A long run of token characters with letters and digits, or a known token prefix. */
export function looksSecret(value: string): boolean {
	if (TOKEN_PREFIX_RE.test(value)) return value.length >= 8;
	if (value.length < 24 || !/^[A-Za-z0-9_\-+/=.~]+$/.test(value)) return false;
	if (value.startsWith("/") || value.startsWith("~") || value.startsWith(".")) return false;
	return /[0-9]/.test(value) && /[A-Za-z]/.test(value);
}

/** Arguments as the user sees them: a secret-looking value, or the value after a secret-named flag, is masked. */
export function shownArgs(args: readonly string[]): HarnessMcpShown[] {
	return args.map((arg, index) => {
		const flag = /^(--?[A-Za-z0-9_.-]+)=(.*)$/s.exec(arg);
		if (flag && (SECRET_KEY_RE.test(flag[1]) || looksSecret(flag[2])) && flag[2]) return { text: `${flag[1]}=${maskValue(flag[2])}`, masked: true };
		const previous = index > 0 ? args[index - 1] : "";
		if (/^--?[A-Za-z0-9_.-]+$/.test(previous) && SECRET_KEY_RE.test(previous) && !arg.startsWith("-")) return { text: maskValue(arg), masked: true };
		if (looksSecret(arg)) return { text: maskValue(arg), masked: true };
		return { text: arg, masked: false };
	});
}

/** The URL with its password, secret-named or secret-looking query values and token-like path parts masked. */
export function shownUrl(raw: string): HarnessMcpShown {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return looksSecret(raw) || raw.length > 0 ? { text: maskValue(raw), masked: true } : { text: raw, masked: false };
	}
	let masked = false;
	let userinfo = "";
	if (url.username || url.password) {
		masked = true;
		userinfo = `${url.username ? decodeURIComponent(url.username) : ""}${url.password ? `:${maskValue(decodeURIComponent(url.password))}` : ""}@`;
	}
	const path = url.pathname
		.split("/")
		.map((part) => {
			const decoded = safeDecode(part);
			if (!looksSecret(decoded)) return part;
			masked = true;
			return maskValue(decoded);
		})
		.join("/");
	const query = [...url.searchParams.entries()].map(([key, value]) => {
		if (value && (SECRET_KEY_RE.test(key) || looksSecret(value))) {
			masked = true;
			return `${key}=${maskValue(value)}`;
		}
		return value ? `${key}=${value}` : key;
	});
	const text = `${url.protocol}//${userinfo}${url.host}${path}${query.length ? `?${query.join("&")}` : ""}${url.hash ? "#…" : ""}`;
	return { text, masked: masked || url.hash.length > 0 };
}

function safeDecode(part: string): string {
	try {
		return decodeURIComponent(part);
	} catch {
		return part;
	}
}

/** The secret parts of a URL, for redaction: password, query values, token-like path parts. */
function urlSecrets(raw: string): string[] {
	try {
		const url = new URL(raw);
		const out: string[] = [];
		if (url.password) out.push(url.password, decodeURIComponent(url.password));
		for (const [key, value] of url.searchParams.entries()) if (value && (SECRET_KEY_RE.test(key) || looksSecret(value))) out.push(value);
		for (const part of url.pathname.split("/")) if (looksSecret(safeDecode(part))) out.push(part, safeDecode(part));
		if (url.hash.length > 1) out.push(url.hash.slice(1));
		return out;
	} catch {
		return [raw];
	}
}

export function secretField(name: string, value: string): HarnessMcpSecretField {
	const refs = harnessMcpRefs(value);
	if (isReferenceOnly(value)) return { name, refs, shown: value, masked: false };
	return { name, refs, shown: value ? maskValue(value) : "", masked: value.length > 0 };
}

function canonical(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonical);
	if (value && typeof value === "object") {
		return Object.fromEntries(
			Object.entries(value as Record<string, unknown>)
				.filter(([, v]) => v !== undefined)
				.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
				.map(([k, v]) => [k, canonical(v)]),
		);
	}
	return value;
}

/** Names the exact definition, secrets included: consent is bound to it, and any change asks again. */
export function definitionHash(def: HarnessMcpServerDef): string {
	return sha256(JSON.stringify(canonical(def)));
}

export function serverView(def: HarnessMcpServerDef): Omit<HarnessMcpServerView, "state" | "source" | "hash" | "apps"> {
	const common = { name: def.name, ...(def.description ? { description: def.description } : {}), problems: harnessMcpProblems(def) };
	if (def.transport === "stdio") {
		return {
			...common,
			transport: "stdio",
			command: looksSecret(def.command) ? maskValue(def.command) : def.command,
			args: shownArgs(def.args),
			...(def.cwd ? { cwd: def.cwd } : {}),
			env: Object.entries(def.env).map(([name, value]) => secretField(name, value)),
		};
	}
	return { ...common, transport: "http", url: shownUrl(def.url), headers: Object.entries(def.headers).map(([name, value]) => secretField(name, value)) };
}

/** The command line or address on one line, secret-looking parts masked. */
export function shownTarget(def: HarnessMcpServerDef): string {
	return def.transport === "http" ? shownUrl(def.url).text : [def.command, ...shownArgs(def.args).map((arg) => arg.text)].join(" ");
}

function expandHome(value: string, home: string): string {
	if (value === "~") return home;
	if (value.startsWith("~/") || (process.platform === "win32" && value.startsWith("~\\"))) return join(home, value.slice(2));
	return value;
}

/** Resolves `${NAME}` against dev3's environment; names a missing variable instead of sending an empty value. */
function resolveRefs(value: string, env: NodeJS.ProcessEnv, where: string, used: string[]): string {
	return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_match, name: string) => {
		const resolved = env[name];
		if (resolved === undefined || resolved === "") throw new Error(`${where} uses \${${name}}, which is not set in dev3's environment. Set it in your shell profile and restart dev3, or paste the value instead.`);
		used.push(resolved);
		return resolved;
	});
}

export function mcpBaseEnv(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): Record<string, string> {
	const out: Record<string, string> = {};
	for (const name of mcpBaseEnvNames(platform)) {
		const value = env[name];
		if (value !== undefined) out[name] = value;
	}
	return out;
}

/**
 * The launch for one approved definition, resolved against dev3's own environment (never the task's): a stdio server
 * starts in its own folder or home, with the OS basics plus exactly its own variables. Throws a user-facing reason.
 */
export function resolveLaunch(def: HarnessMcpServerDef, env: NodeJS.ProcessEnv = process.env, home: string = homedir()): { launch: HarnessMcpLaunch; secrets: string[] } {
	const problems = harnessMcpProblems(def);
	if (problems.length) throw new Error(problems[0]);
	const secrets: string[] = [];
	const describe = def.description ? { description: def.description } : {};
	if (def.transport === "stdio") {
		const stdio = def as HarnessMcpServerDef & HarnessMcpStdioDef;
		const own: Record<string, string> = {};
		for (const [name, value] of Object.entries(stdio.env)) {
			own[name] = resolveRefs(value, env, `Variable ${name}`, secrets);
			if (!isReferenceOnly(value)) secrets.push(value);
			secrets.push(own[name]);
		}
		const args = stdio.args.map((arg) => expandHome(arg, home));
		shownArgs(stdio.args).forEach((shown, index) => {
			if (!shown.masked) return;
			const flag = /^--?[A-Za-z0-9_.-]+=(.*)$/s.exec(stdio.args[index]);
			secrets.push(flag ? flag[1] : stdio.args[index]);
		});
		const cwd = stdio.cwd ? expandHome(stdio.cwd, home) : home;
		if (!isAbsolute(cwd) && !/^[A-Za-z]:[\\/]/.test(cwd)) throw new Error("Folder: use an absolute path or one starting with ~/.");
		return { launch: { name: def.name, ...describe, transport: "stdio", command: expandHome(stdio.command, home), args, cwd, env: { ...mcpBaseEnv(env), ...own } }, secrets: cleanSecrets(secrets) };
	}
	const http = def as HarnessMcpServerDef & HarnessMcpHttpDef;
	const headers: Record<string, string> = {};
	for (const [name, value] of Object.entries(http.headers)) {
		headers[name] = resolveRefs(value, env, `Header ${name}`, secrets);
		secrets.push(headers[name]);
		// `Bearer abc`: the token alone also gets redacted when a server echoes only it.
		const token = /^\S+\s+(\S{4,})$/.exec(headers[name]);
		if (token) secrets.push(token[1]);
	}
	secrets.push(...urlSecrets(http.url));
	return { launch: { name: def.name, ...describe, transport: "http", url: http.url, headers }, secrets: cleanSecrets(secrets) };
}

function cleanSecrets(values: string[]): string[] {
	// Short values would redact ordinary words out of every error message.
	return [...new Set(values.filter((value) => value.length >= 4))].sort((a, b) => b.length - a.length);
}

/** Replaces every secret in `text`, longest first, so a token inside a longer one never leaves a fragment. */
export function redactSecrets(text: string, secrets: readonly string[]): string {
	let out = text;
	for (const secret of secrets) if (secret.length >= 4) out = out.split(secret).join("••••");
	return out;
}
