/**
 * What a running app must do inside a QA scope (`DEV3_QA_SCOPE`, set up by `scripts/qa-scope.ts`):
 * no agent program but a synthetic one, and no path that leads back to the user's own home.
 * See `decisions/2026/12/24/qa-scope-disposable-home.md`.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { agentCommandExecutable } from "./agent-command-executable";
import { KNOWN_AGENT_COMMANDS } from "./agent-adapters/families";

type Env = Record<string, string | undefined>;

/** The generated folder that comes first on PATH: a refusal or a synthetic program per agent name. */
export const QA_AGENTS_BIN_ENV = "DEV3_QA_AGENTS_BIN";
/** The caller's folder of synthetic agent programs. */
export const QA_AGENTS_DIR_ENV = "DEV3_QA_AGENTS_DIR";
/** Marks a generated refusal, so a launch can tell it from a synthetic program. */
export const QA_REFUSAL_MARKER = "dev3-qa-refused";

export const QA_AGENT_PROGRAMS: readonly string[] = [...KNOWN_AGENT_COMMANDS, "cursor-agent"];

export function isQaScope(env: Env = process.env): boolean {
	const scope = env.DEV3_QA_SCOPE?.trim();
	return !!scope && scope !== "0";
}

export function qaRefusalMessage(program: string): string {
	return `QA scope: "${program}" was not started, because a QA scope never runs a real agent program. ` +
		`Put an executable stand-in named "${program}" in a folder of its own and start with ${QA_AGENTS_DIR_ENV}=<that folder>.`;
}

function programName(path: string): string {
	return (path.split(/[\\/]/).pop() ?? path).replace(/\.(exe|cmd|bat|ps1)$/i, "");
}

export function qaAgentFile(bin: string, program: string, platform: NodeJS.Platform = process.platform): string {
	return join(bin, platform === "win32" ? `${program}.cmd` : program);
}

/** `path` with the generated agent folder first, wherever a login shell or a fallback put it. */
export function qaAgentsFirst(path: string | undefined, env: Env = process.env): string | undefined {
	const bin = isQaScope(env) ? env[QA_AGENTS_BIN_ENV] : undefined;
	if (!bin) return path;
	return [bin, ...(path ?? "").split(delimiter).filter((entry) => entry && entry !== bin)].join(delimiter);
}

/**
 * The argv to spawn. In a QA scope an agent program is replaced by its generated file, which runs the
 * synthetic program or refuses, so neither an absolute path nor a caller's own PATH reaches the real one.
 */
export function qaScopedCommand(cmd: string[], env: Env = process.env): string[] {
	if (!isQaScope(env) || !cmd[0]) return cmd;
	const program = programName(cmd[0]);
	if (!QA_AGENT_PROGRAMS.includes(program) || insideSyntheticFolder(cmd[0], env)) return cmd;
	const bin = env[QA_AGENTS_BIN_ENV];
	if (!bin) throw new Error(qaRefusalMessage(program));
	return [qaAgentFile(bin, program), ...cmd.slice(1)];
}

/** Resolved on both sides: a link in the folder that leads to an installed agent is not inside it. */
function insideSyntheticFolder(path: string, env: Env): boolean {
	const dir = env[QA_AGENTS_DIR_ENV];
	if (!dir || !isAbsolute(path)) return false;
	try {
		const inner = relative(realpathSync(dir), realpathSync(path));
		return !!inner && !inner.startsWith("..") && !isAbsolute(inner);
	} catch {
		return false;
	}
}

function isSyntheticFile(path: string, env: Env): boolean {
	const bin = env[QA_AGENTS_BIN_ENV];
	if (!bin || resolve(dirname(path)) !== resolve(bin) || !existsSync(path)) return insideSyntheticFolder(path, env);
	return !readFileSync(path, "utf-8").includes(QA_REFUSAL_MARKER);
}

/**
 * Throws unless an agent's base command runs a synthetic program. An allowlist: a wrapper, `npx`, a renamed
 * binary or shell text nobody can check is refused too. A bare `bash` is a shell, not an agent.
 */
export function assertQaScopeAgent(baseCommand: string, env: Env = process.env): void {
	const command = baseCommand.trim();
	if (!isQaScope(env) || !command || command === "bash") return;
	const executable = agentCommandExecutable(command);
	const bin = env[QA_AGENTS_BIN_ENV];
	const path = executable.kind === "path"
		? executable.path
		: executable.kind === "name" && bin ? qaAgentFile(bin, executable.name) : null;
	if (path && isSyntheticFile(path, env)) return;
	throw new Error(qaRefusalMessage(executable.kind === "name" ? executable.name : path ? programName(path) : command));
}
