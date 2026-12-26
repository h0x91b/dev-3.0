/**
 * Launch-boundary check: is the harness binary a launch would exec present on
 * THIS machine — the one running the bun process, which is the execution host
 * in desktop and remote/browser mode alike.
 *
 * The picker's "Not installed" pill is advisory and can be stale; every path that
 * starts an agent (modal, CLI, scheduled fire, extra pane) asks here before any
 * task is moved or worktree created, so a missing binary refuses the launch
 * instead of starting a dead pane under "Agent is Working".
 */
import type { AgentConfiguration, CodingAgent, GlobalSettings } from "../shared/types";
import { agentAlternativeInstallCommand, agentInstallCommand, agentNotInstalledMessage } from "../shared/agent-install";
import { findConfig, getAllAgents } from "./agents";
import { agentBinaryPathOverride, brokenCustomPath, customExecutableMessage, enforcedCustomBinaryPaths, isExecutableFile } from "./executable";
import { createLogger } from "./logger";
import { resolveBinaryPath } from "./rpc-handlers/shared-pure";
import { loadSettings } from "./settings";
import { agentKey } from "../shared/agent-adapters/families";
import { agentCommandExecutable } from "../shared/agent-command-executable";
import { isRoutableAccountKind, type RoutableAccountKind } from "../shared/agent-accounts";
import { DEV3_AGENT_ID, DEV3_LAUNCH_OFF_ERROR } from "../shared/dev3-agent";
import { agentAwsProvider } from "../shared/llm-provider";
import { isQaScope, assertQaScopeAgent } from "../shared/qa-scope";
import { isOwnHarnessEnabled } from "./harness-visibility";

const log = createLogger("agent-launch-availability");

export interface MissingAgentBinary {
	agentId: string;
	agentName: string;
	binaryName: string;
	installCommand?: string;
	alternativeInstallCommand?: string;
	/** The configured custom executable that is missing or not executable. */
	customPath?: string;
}

export class AgentNotInstalledError extends Error {
	constructor(readonly missing: MissingAgentBinary) {
		super(missing.customPath ? customExecutableMessage(missing.agentName, missing.customPath) : agentNotInstalledMessage(missing));
		this.name = "AgentNotInstalledError";
	}
}

export interface AgentLaunchBinary {
	/** The executable's own name, without wrapper, env assignments or arguments. */
	binaryName: string;
	resolvedPath?: string;
	customPath?: string;
	/** Only the launch shell can tell what this command runs: there is no path, and
	 *  no proof of absence either — never treat it as a missing binary. */
	unverifiable?: true;
}

/** Same resolution `launchTaskPty` uses to decide a binary is missing, keyed by
 *  the agent actually launched (its custom path is stored under its own id). */
export function resolveAgentLaunchBinary(
	agentId: string,
	baseCmd: string,
	settings: Pick<GlobalSettings, "agentBinaryPaths" | "agentCustomBinaryPaths" | "strictAgentCustomBinaryPaths">,
): AgentLaunchBinary {
	const executable = agentCommandExecutable(baseCmd);
	const binaryName = executable.kind === "unknown"
		? baseCmd.trim()
		: lastPathSegment(executable.kind === "path" ? executable.path : executable.name);
	const customPath = brokenCustomPath(agentId, enforcedCustomBinaryPaths(settings));
	if (customPath) return { binaryName, customPath };
	if (executable.kind === "unknown") return { binaryName, unverifiable: true };
	const overridePath = agentBinaryPathOverride(agentId, binaryName, settings.agentBinaryPaths, enforcedCustomBinaryPaths(settings));
	// A command given as a path is exec'd as that path: a same-named binary
	// elsewhere on PATH does not make it launchable.
	if (executable.kind === "path") {
		const resolvedPath = [overridePath, executable.path].find((p): p is string => !!p && isExecutableFile(p))
			// Windows runs `C:\tools\claude` as claude.exe; only the PATH lookup knows PATHEXT.
			?? (process.platform === "win32" ? resolveBinaryPath(executable.path).resolvedPath : undefined);
		return { binaryName, resolvedPath };
	}
	return { binaryName, resolvedPath: resolveBinaryPath(executable.name, overridePath).resolvedPath };
}

/** The binary a launch of `agentId` execs, or `baseCmd` itself when it cannot
 *  be resolved: what a version check must ask, not the bare PATH name. */
export function launchBinaryFor(
	agentId: string,
	baseCmd: string,
	settings: Pick<GlobalSettings, "agentBinaryPaths" | "agentCustomBinaryPaths" | "strictAgentCustomBinaryPaths">,
): string {
	return resolveAgentLaunchBinary(agentId, baseCmd, settings).resolvedPath ?? baseCmd;
}

function lastPathSegment(path: string): string {
	return path.split(/[\\/]/).pop() || path;
}

function launchedAgent(
	allAgents: CodingAgent[],
	settings: GlobalSettings,
	agentId: string | null | undefined,
	configId: string | null | undefined,
): { agent: CodingAgent; config: AgentConfiguration | undefined; baseCmd: string } | null {
	// A null agent means the default, exactly as resolveCommandForProject picks it.
	const agent = allAgents.find((a) => a.id === (agentId ?? settings.defaultAgentId));
	if (!agent) return null;
	const config = findConfig(agent, configId ?? (agentId ? null : settings.defaultConfigId));
	return { agent, config, baseCmd: config?.baseCommandOverride || agent.baseCommand };
}

/**
 * The first launch whose binary is known missing, or null. Null also covers
 * "could not tell": a probe that fails is not proof of absence, so it never
 * blocks — the launch path keeps its own handling for that case.
 */
export async function findMissingLaunchAgent(
	launches: ReadonlyArray<{ agentId?: string | null; configId?: string | null }>,
): Promise<MissingAgentBinary | null> {
	let allAgents: CodingAgent[];
	let settings: GlobalSettings;
	try {
		// Both started inside promise chains: a synchronous throw from one must not
		// leave the other's rejection unhandled.
		[allAgents, settings] = await Promise.all([
			Promise.resolve().then(() => getAllAgents()),
			Promise.resolve().then(() => loadSettings()),
		]);
	} catch (err) {
		log.warn("Agent availability unknown — launch not blocked", { error: String(err) });
		return null;
	}
	for (const launch of launches) {
		const target = launchedAgent(allAgents, settings, launch.agentId, launch.configId);
		if (!target || !target.baseCmd || target.baseCmd === "bash") continue;
		let probe: ReturnType<typeof resolveAgentLaunchBinary>;
		try {
			probe = resolveAgentLaunchBinary(target.agent.id, target.baseCmd, settings);
		} catch (err) {
			log.warn("Agent binary probe failed — launch not blocked", { agentId: target.agent.id, error: String(err) });
			continue;
		}
		const { binaryName, resolvedPath, customPath, unverifiable } = probe;
		if (resolvedPath || unverifiable) continue;
		log.warn("Launch refused: agent binary missing", { agentId: target.agent.id, binaryName });
		return {
			agentId: target.agent.id,
			agentName: target.agent.name,
			binaryName,
			customPath,
			installCommand: agentInstallCommand(target.agent, process.platform),
			alternativeInstallCommand: agentAlternativeInstallCommand(target.agent, process.platform),
		};
	}
	return null;
}

/** A QA scope refuses a real agent program here, before a task is moved or a worktree is made. */
async function assertSyntheticAgents(launches: ReadonlyArray<{ agentId?: string | null; configId?: string | null }>): Promise<void> {
	const [allAgents, settings] = await Promise.all([getAllAgents(), loadSettings()]);
	for (const { agentId, configId } of launches) {
		if (agentId === DEV3_AGENT_ID) continue;
		const target = launchedAgent(allAgents, settings, agentId, configId);
		if (target) assertQaScopeAgent(target.baseCmd);
	}
}

export async function assertLaunchAgentsInstalled(
	launches: ReadonlyArray<{ agentId?: string | null; configId?: string | null }>,
): Promise<void> {
	// dev3 has no binary to find: it runs in this process, and only while the switch is on.
	if (!isOwnHarnessEnabled() && launches.some((launch) => launch.agentId === DEV3_AGENT_ID)) throw new Error(DEV3_LAUNCH_OFF_ERROR);
	if (isQaScope()) await assertSyntheticAgents(launches);
	const missing = await findMissingLaunchAgent(launches);
	if (missing) throw new AgentNotInstalledError(missing);
}

/** A launch's harness and preset model: what Auto needs to route it (agy limits are read per model family). */
export interface AutoLaunchRoute {
	kind: RoutableAccountKind;
	model: string | undefined;
}

/** Whether AWS pays for a launch choice, so that no subscription limit applies to it. */
export async function launchPaidByAws(launch: { agentId?: string | null; configId?: string | null }): Promise<boolean> {
	const [allAgents, settings] = await Promise.all([getAllAgents(), loadSettings()]);
	const launched = launchedAgent(allAgents, settings, launch.agentId, launch.configId);
	return !!launched && !!agentAwsProvider(launched.agent, launched.config?.baseCommandOverride);
}

/** The harness a launch choice runs when Auto can balance its accounts, with the
 *  preset's model (agy Auto reads the limits of the model's family). None when AWS pays:
 *  a subscription without room must not hold that launch back. */
export async function routableLaunch(
	launch: { agentId?: string | null; configId?: string | null },
): Promise<AutoLaunchRoute | null> {
	const [allAgents, settings] = await Promise.all([getAllAgents(), loadSettings()]);
	const launched = launchedAgent(allAgents, settings, launch.agentId, launch.configId);
	if (!launched || agentAwsProvider(launched.agent, launched.config?.baseCommandOverride)) return null;
	const key = agentKey(launched.baseCmd, launched.agent.agentFamily);
	return isRoutableAccountKind(key) ? { kind: key, model: launched.config?.model } : null;
}
