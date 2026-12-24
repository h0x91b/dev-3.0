/**
 * The worker's side of background commands: `bash` with `background: true` hands the command to the host and returns,
 * and `background_command` reads or stops one. The command is resolved exactly as a normal call's is, by pi's own `bash`,
 * and only once the approval gate let the call through. decisions/2026/12/24/background-bash-commands.md
 */
import { BACKGROUND_COMMAND_TOOL } from "../../shared/harness-conversation";
import { BACKGROUND_EXTENSION } from "./approvals";
import type { CommandShell } from "./command-process";
import type { ExtensionFactory, PiModule } from "./turn";

export { BACKGROUND_EXTENSION };

export type HarnessCommandCall =
	| { action: "start"; toolCallId: string; command: string; cwd: string; env: Record<string, string>; shell: CommandShell; timeoutMs?: number }
	/** Without a handle: the list. */
	| { action: "look"; toolCallId: string; handle?: string; stop?: boolean };

export type HarnessCommandReply = { ok: true; text: string } | { ok: false; error: string };
export type HarnessCommandHost = (call: HarnessCommandCall) => Promise<HarnessCommandReply>;

type BashTool = ReturnType<PiModule["createBashTool"]>;
type BashOptions = NonNullable<Parameters<PiModule["createBashTool"]>[1]>;
interface BashParams { command: string; timeout?: number; background?: boolean }

const DESCRIPTION = " With background: true it returns a handle at once and goes on beside your work, also after your turn; its exit code and output come later in a [dev3] message.";

export const BACKGROUND_GUIDELINES = [
	"Run a server, a watcher or anything long with bash background: true, never with nohup or &. Its end wakes you: never sleep or poll for it. If nothing is left to do until then, say what runs and end your turn.",
	`Use ${BACKGROUND_COMMAND_TOOL} to see a background command's output so far or to stop it; stop a server once nobody needs it.`,
];

/** pi's `bash` with the `background` flag. */
export function withBackground(pi: PiModule, cwd: string, options: BashOptions, host: HarnessCommandHost): BashTool {
	const bash = pi.createBashTool(cwd, options);
	const parameters = bash.parameters as unknown as { properties: Record<string, unknown> };
	const execute: BashTool["execute"] = async (toolCallId, params, signal, onUpdate, ...rest) => {
		const { background, ...normal } = params as BashParams;
		if (!background) return bash.execute(toolCallId, normal, signal, onUpdate, ...rest);
		const { command, timeout } = normal;
		if (timeout !== undefined && !(Number.isFinite(timeout) && timeout > 0 && timeout * 1000 <= 2_147_483_647)) throw new Error("Invalid timeout: must be a positive number of seconds");
		let resolved: { command: string; cwd: string; env: NodeJS.ProcessEnv } | undefined;
		// pi's own tool prepares the command, its folder and its environment, and hands them here instead of running them.
		const prepare = pi.createBashTool(cwd, { ...options, operations: { exec: async (prepared, folder, { env }) => {
			resolved = { command: prepared, cwd: folder, env: env ?? process.env };
			return { exitCode: 0 };
		} } });
		await prepare.execute(toolCallId, { command }, signal, undefined, ...rest);
		if (!resolved || signal?.aborted) throw new Error("Command aborted");
		const env = Object.fromEntries(Object.entries(resolved.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
		const { shell, args, commandTransport } = pi.getShellConfig();
		const reply = await host({ action: "start", toolCallId, command: resolved.command, cwd: resolved.cwd, env, shell: { shell, args, ...(commandTransport ? { commandTransport } : {}) }, ...(timeout ? { timeoutMs: timeout * 1000 } : {}) });
		if (!reply.ok) throw new Error(reply.error);
		return { content: [{ type: "text", text: reply.text }], details: { background: true } as never };
	};
	return {
		...bash,
		description: `${bash.description}${DESCRIPTION}`,
		promptGuidelines: [...((bash as { promptGuidelines?: string[] }).promptGuidelines ?? []), ...BACKGROUND_GUIDELINES],
		parameters: { ...parameters, properties: { ...parameters.properties, background: { type: "boolean", description: "true: run it in the background and return at once" } } } as never,
		execute,
	} as BashTool;
}

export function backgroundExtension(host: HarnessCommandHost): ExtensionFactory {
	return (pi) => {
		pi.registerTool({
			name: BACKGROUND_COMMAND_TOOL,
			label: "Background command",
			exposure: "model-only",
			description: "Read the output so far of a background bash command, or stop it. Without a handle: list the running ones.",
			parameters: {
				type: "object",
				properties: { handle: { type: "string", description: "The command's handle (cmd-…)" }, stop: { type: "boolean", description: "true: stop it and return the end of its output" } },
				additionalProperties: false,
			} as never,
			async execute(toolCallId: string, { handle, stop }: { handle?: string; stop?: boolean }) {
				if (stop && !handle) throw new Error("Name the command to stop by its handle");
				const reply = await host({ action: "look", toolCallId, ...(handle ? { handle } : {}), ...(stop ? { stop } : {}) });
				if (!reply.ok) throw new Error(reply.error);
				return { content: [{ type: "text" as const, text: reply.text }], details: {} };
			},
		} as never);
	};
}
