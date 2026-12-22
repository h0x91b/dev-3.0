/**
 * Pilot: a few dev3 commands as tools of a Claude Code session, for dev3's one generated mod (`claude-mod.ts`).
 * Off unless asked for, and only reading the task can be asked for; see `claudeToolsFor`.
 *
 * Each call runs the existing `dev3` CLI by argument list, free text on stdin, so no shell reads it and the app applies
 * its usual rules. A tool must never do what the same command in Bash may not: it runs only while Claude's own check
 * allows that Bash command. See decisions/2026/12/22/claude-tools-pilot-reads-only.md.
 */
import { mergeClaudeHooks, type MatcherGroup } from "./agent-hooks";
import { CLI_EXIT_CODE_DELIVERY_UNCONFIRMED } from "./cli-exit-codes";
import { hookCliDialect } from "./dev3-cli-path";

export const CLAUDE_TOOLS = ["read_task", "add_note", "send_message"] as const;
export type ClaudeTool = (typeof CLAUDE_TOOLS)[number];

/**
 * The tools a launch gets. The writing ones are never offered: `$.tool.check` runs no PreToolUse hook, so nothing a mod
 * can see proves that Bash would have been allowed. A foreign-code task gets none: its settings are not the user's.
 */
export function claudeToolsFor(launch: { pilot?: boolean; foreignCode?: boolean }): ClaudeTool[] {
	return launch.pilot === true && !launch.foreignCode ? ["read_task"] : [];
}

interface ToolSpec {
	name: ClaudeTool;
	description: string;
	isReadOnly?: true;
	isDeferred: false;
	inputSchema: { type: "object"; properties: Record<string, { type: string; description: string }>; required?: string[]; additionalProperties: false };
}

const text = (description: string) => ({ type: "string", description });

/** What the model reads. Every word is paid for in each request of the session, so keep it short. */
export const CLAUDE_TOOL_SPECS: Record<ClaudeTool, ToolSpec> = {
	read_task: {
		name: "read_task",
		description: "Read this session's dev3 task: title, status, branch, overview. Same as `dev3 current`.",
		isReadOnly: true,
		isDeferred: false,
		inputSchema: { type: "object", properties: { full: { type: "boolean", description: "Include the description." } }, additionalProperties: false },
	},
	add_note: {
		name: "add_note",
		description: "Add a durable note to this session's dev3 task. Same as `dev3 note add`.",
		isDeferred: false,
		inputSchema: { type: "object", properties: { text: text("The note, verbatim.") }, required: ["text"], additionalProperties: false },
	},
	send_message: {
		name: "send_message",
		description: "Send a message now to another dev3 task's agent. Same as `dev3 message`; use that to schedule or cancel.",
		isDeferred: false,
		inputSchema: {
			type: "object",
			properties: {
				task: text("seq:<N> or a task id."),
				subject: text("About 6 words, at most 80 characters."),
				text: text("The message, verbatim."),
				remind_me_in: text("30m, 1h or never. A coordinator must choose."),
				agent: text("One agent's handle, if not the main one."),
				project: text("Project id, for another board."),
			},
			required: ["task", "subject", "text"],
			additionalProperties: false,
		},
	},
};

/** The PreToolUse commands dev3 itself installs: they report status and judge no `dev3` command. */
function ownPreToolCommands(): string[] {
	const variants = [false, true].map((requireTaskEnv) => mergeClaudeHooks({}, { fileLeases: true, requireTaskEnv }) as { hooks?: { PreToolUse?: MatcherGroup[] } });
	return [...new Set(variants.flatMap((settings) => settings.hooks?.PreToolUse ?? []).flatMap((group) => group.hooks).map((hook) => hook.command))];
}

export interface ClaudeToolsOptions {
	/** The mod's plugin name: Claude calls the tool `mcp__<modName>__<tool>`. */
	modName: string;
	/** Absolute path of the dev3 CLI. */
	cli: string;
	dev3Home: string;
	tools: readonly ClaudeTool[];
}

export interface ClaudeToolsSource { functions: string; hooks: string; atStart: string }
const NO_TOOLS: ClaudeToolsSource = { functions: "", hooks: "", atStart: "" };

/**
 * The parts the mod's module needs: `functions` at its top level, `hooks` inside `register`, `atStart` inside its one
 * `session.start` hook. Claude refuses to load a module that passes `$` to a nested function, passes `on` to any, or
 * hooks an event twice. All are empty without tools: the mod is then the same file as without the pilot.
 */
export function claudeToolsSource(options: ClaudeToolsOptions): ClaudeToolsSource {
	if (options.tools.length === 0) return NO_TOOLS;
	const spellings = [...new Set(["dev3", hookCliDialect().cli])];
	const specs = options.tools.map((tool) => CLAUDE_TOOL_SPECS[tool]);
	return {
		functions: `
const TOOLS_CLI = ${JSON.stringify(options.cli)};
const TOOLS_HOME = ${JSON.stringify(options.dev3Home)};
const DEV3_SPELLINGS = ${JSON.stringify(spellings)};
const OWN_HOOKS = new Set(${JSON.stringify(ownPreToolCommands())});
const UNCONFIRMED = ${CLI_EXIT_CODE_DELIVERY_UNCONFIRMED};
const TOOL_SPECS = ${JSON.stringify(Object.fromEntries(specs.map((spec) => [spec.name, spec])))};
${RUNTIME}`,
		hooks: `${specs.map((spec) => `
	on("tool.run", { tool: ${JSON.stringify(`mcp__${options.modName}__${spec.name}`)} }, ($, e) => serveTool($, TOOL_SPECS.${spec.name}, e)).catch(() => ({ deny: ${spec.isReadOnly ? '"The dev3 tool failed."' : "UNKNOWN_OUTCOME"} }));`).join("")}
`,
		atStart: "\n\t\tif (e.isInteractive) await offerTools($);",
	};
}

const RUNTIME = String.raw`const TOOL_OUTPUT_LIMIT = 30000;
const CALL_FIELDS = new Set(["tool", "tool_use_id", "agentId", "requestMeta", "consent"]);
const unsettledCalls = new Set();

const shellWord = (word) => (/^[\w@%+=:,./-]+$/.test(word) ? word : "'" + word.replaceAll("'", "'\\''") + "'");
// The CLI reads "@path" as a file; "@@" is its escape for a literal "@".
const cliLiteral = (value) => (value.startsWith("@") ? "@" + value : value);

// The arguments the CLI gets, what goes on stdin, and the same command as the agent would type it in Bash.
const TOOL_COMMANDS = {
	read_task: (e) => ({ args: e.full === true ? ["current"] : ["current", "--brief"] }),
	add_note: (e) => ({ args: ["note", "add", "--content=-"], stdin: e.text, typed: ["note", "add", cliLiteral(e.text)] }),
	send_message: (e) => {
		const flags = [["task", e.task], ["project", e.project], ["agent", e.agent], ["remind-me-in", e.remind_me_in], ["subject", e.subject]].filter(([, value]) => value !== undefined);
		return {
			args: ["message", ...flags.map(([flag, value]) => "--" + flag + "=" + cliLiteral(value)), "--message=-", "--json"],
			stdin: e.text,
			typed: ["message", ...flags.flatMap(([flag, value]) => ["--" + flag, cliLiteral(value)]), cliLiteral(e.text)],
		};
	},
};

const inputProblem = (spec, e) => {
	const { properties, required = [] } = spec.inputSchema;
	for (const key of Object.keys(e)) if (!CALL_FIELDS.has(key) && !(key in properties)) return "unknown field " + key;
	for (const key of required) if (typeof e[key] !== "string" || !e[key].trim()) return key + " is required";
	for (const [key, { type }] of Object.entries(properties)) if (e[key] !== undefined && typeof e[key] !== type) return key + " must be a " + type;
	return Object.entries(e).some(([key, value]) => key !== "text" && typeof value === "string" && value.includes("\0")) ? "a NUL character" : null;
};

const coversBash = (matcher) => {
	if (!matcher || matcher === "*") return true;
	try {
		return new RegExp(matcher).test("Bash");
	} catch {
		return true;
	}
};
// Somebody's hook judges Bash commands and would not see this call.
const hasBashGate = async ($) => {
	const hooks = await $.settings.read({ key: "hooks" });
	return ((hooks && hooks.PreToolUse) || []).some((group) => coversBash(group.matcher) && (group.hooks || []).some((hook) => !OWN_HOOKS.has(hook.command)));
};

// Why the same command in Bash might not run, or null. Anything but a plain yes is a reason.
const bashObjection = async ($, typed) => {
	if (!(await $.tool.list()).some((tool) => tool.name === "Bash")) return "Bash is not available in this session";
	if (await hasBashGate($)) return "a PreToolUse hook checks Bash commands here";
	for (const cli of DEV3_SPELLINGS) {
		const verdict = await $.tool.check({ tool: "Bash", input: { command: [cli, ...typed.map(shellWord)].join(" ") } });
		if (verdict.decision !== "allow") return "the permission check for this command says " + verdict.decision;
	}
	return null;
};

const offerTools = async ($) => {
	try {
		if (!(await hasBashGate($))) for (const spec of Object.values(TOOL_SPECS)) await $.tool.register(spec);
	} catch {
		// The agent still has the dev3 command in Bash.
	}
};

const clipOutput = (output) => (output.length > TOOL_OUTPUT_LIMIT ? output.slice(0, TOOL_OUTPUT_LIMIT) + "\n[cut: use the dev3 command in Bash for the rest]" : output);
const UNKNOWN_OUTCOME = "The outcome is unknown: it may have gone through. Do not send it again; check first.";

const serveTool = async ($, spec, e) => {
	if (e.agentId) return { deny: "Only the main conversation can use this tool. Nothing was done." };
	const problem = inputProblem(spec, e);
	if (problem) return { deny: "Invalid input: " + problem + ". Nothing was done." };
	const { args, stdin, typed = args } = TOOL_COMMANDS[spec.name](e);
	const reason = await bashObjection($, typed).catch(() => "the permission check failed");
	if (reason) return { deny: "Nothing was done: " + reason + ". Use the dev3 command in Bash instead." };
	const sandbox = await $.settings.read({ key: "sandbox" });
	const writes = !spec.isReadOnly;
	const key = JSON.stringify([args, stdin]);
	if (writes && unsettledCalls.has(key)) return { deny: UNKNOWN_OUTCOME };
	if (writes) unsettledCalls.add(key);
	let run;
	try {
		run = await $.process.run([TOOLS_CLI, ...args], {
			env: { DEV3_HOME: TOOLS_HOME, BUN_OPTIONS: "", BUN_BE_BUN: "", NODE_OPTIONS: "" },
			...(stdin === undefined ? {} : { stdin }),
			timeoutMs: 60000,
			// A mod's child runs outside Claude's sandbox unless it asks to be inside.
			...(sandbox && sandbox.enabled ? { sandbox: true } : {}),
		});
	} catch (error) {
		return { deny: writes ? UNKNOWN_OUTCOME : "dev3 could not be run: " + String(error && error.message).slice(0, 300) };
	}
	const output = clipOutput([run.stdout, run.stderr].map((part) => part.trim()).filter(Boolean).join("\n"));
	// Sent, but the answer was lost. A child killed by a signal may have sent it too.
	if (writes && (run.exitCode === UNCONFIRMED || run.exitCode === null || run.exitCode > 128)) return { deny: [output, UNKNOWN_OUTCOME].filter(Boolean).join("\n") };
	unsettledCalls.delete(key);
	return run.exitCode === 0 ? { result: output } : { deny: "dev3 exited with code " + run.exitCode + "\n" + output };
};
`;
