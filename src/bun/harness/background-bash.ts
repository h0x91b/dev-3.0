/**
 * The worker's side of the agents' commands. Every `bash` call runs on the host, so that one that takes long can go on in
 * the background as the same process; with `background: true` it starts there. `background_command` reads or stops one.
 * The command is resolved, and its output shaped, by pi's own `bash`, once the approval gate let the call through.
 * decisions/2026/12/24/background-bash-commands.md, decisions/2026/12/26/long-commands-move-to-the-background.md
 */
import { randomUUID } from "node:crypto";
import { BACKGROUND_COMMAND_TOOL } from "../../shared/harness-conversation";
import { BACKGROUND_EXTENSION } from "./approvals";
import type { CommandEndCause, CommandFeed, CommandShell } from "./command-process";
import type { ExtensionFactory, PiModule } from "./turn";

export { BACKGROUND_EXTENSION };

export type HarnessCommandCall =
	| { action: "start"; toolCallId: string; command: string; cwd: string; env: Record<string, string>; shell: CommandShell; timeoutMs?: number; service?: true }
	/** The call waits for its end, or until the host moves it to the background. */
	| { action: "run"; id: string; toolCallId: string; command: string; cwd: string; env: Record<string, string>; shell: CommandShell; feed: CommandFeed; timeoutMs?: number }
	| { action: "abort"; id: string }
	/** The host's own: the turn is over, and what it waited for goes with it. */
	| { action: "end" }
	/** A subagent's turn is about to end. */
	| { action: "next" }
	/** Without a handle: the list. */
	| { action: "look"; toolCallId: string; handle?: string; stop?: boolean; service?: true };

/** `end`: how the command a call waited for ended, and how much it wrote; without one it moved to the background. */
export type HarnessCommandReply = { ok: true; text: string; end?: { cause: CommandEndCause; exitCode: number | null; bytes: number } } | { ok: false; error: string };
export type HarnessCommandHost = (call: HarnessCommandCall) => Promise<HarnessCommandReply>;

type BashTool = ReturnType<PiModule["createBashTool"]>;
type BashOptions = NonNullable<Parameters<PiModule["createBashTool"]>[1]>;
type BashOperations = NonNullable<BashOptions["operations"]>;
interface BashParams { command: string; timeout?: number; background?: boolean; service?: boolean }

const DESCRIPTION = " With background: true it returns a handle at once and goes on beside your work, also after your turn; its end comes later in a [dev3] message.";
const MOVES = " A call that takes over 2 minutes moves to the background by itself.";

const GUIDELINES = [
	"Run a server, a watcher or anything long with bash background: true, never with nohup or &. Its end wakes you: never sleep or poll for it. If nothing is left to do until then, say what runs and end your turn: your task stays in progress until then. For what never ends by itself (a server, a watcher) add service: true: nobody waits for its end. Give a finite job that may run over 2 hours, or 30 minutes without output, a generous timeout of its own: that keeps your task in progress for it.",
	`Use ${BACKGROUND_COMMAND_TOOL} to see a background command's output so far or to stop it; stop a server once nobody needs it.`,
];

const plainEnv = (env: NodeJS.ProcessEnv) => Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined));

function shellOf(pi: PiModule): CommandShell {
	const { shell, args, commandTransport } = pi.getShellConfig();
	return { shell, args, ...(commandTransport ? { commandTransport } : {}) };
}

/** The output of a call's command, as it comes, on the thread and in the context of the call. */
class FeedReader {
	readonly feed: CommandFeed;
	private readonly channel: BroadcastChannel;
	private readonly chunks: Uint8Array[] = [];
	private got = 0;
	private wake = () => {};

	constructor(id: string) {
		this.feed = { channel: `dev3-command-${id}`, unread: new Int32Array(new SharedArrayBuffer(4)) };
		this.channel = new BroadcastChannel(this.feed.channel);
		this.channel.onmessage = ({ data }) => {
			this.chunks.push(data as Uint8Array);
			this.wake();
		};
	}

	/** Hands each chunk on until `total` bytes came; a total comes with the command's end, on another road than its output. */
	async read(onData: (data: Buffer) => void, total: Promise<number>): Promise<void> {
		let all = Number.POSITIVE_INFINITY;
		let late: ReturnType<typeof setTimeout> | undefined;
		let gaveUp = false;
		void total.then((bytes) => {
			all = bytes;
			late = setTimeout(() => {
				gaveUp = true;
				this.wake();
			}, LATE_OUTPUT_MS);
			this.wake();
		});
		while (this.got < all && !gaveUp) {
			const chunk = this.chunks.shift();
			if (!chunk) {
				await new Promise<void>((resolve) => (this.wake = resolve));
				continue;
			}
			this.got += chunk.length;
			Atomics.sub(this.feed.unread, 0, chunk.length);
			onData(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.length));
		}
		clearTimeout(late);
	}

	close(): void {
		this.channel.close();
	}
}
/** Its command has ended and the last output is not here: it is lost, and the call must not wait for ever. */
const LATE_OUTPUT_MS = 5_000;

/** Runs a call's command on the host. `moved` gets what the agent is told of one that goes on in the background. */
function hostOperations(pi: PiModule, host: HarnessCommandHost, toolCallId: string, moved: (text: string) => void): BashOperations {
	return {
		exec: async (command, cwd, { onData, signal, timeout, env }) => {
			if (signal?.aborted) throw new Error("aborted");
			const id = randomUUID();
			const reader = new FeedReader(id);
			const abort = () => void host({ action: "abort", id });
			signal?.addEventListener("abort", abort, { once: true });
			try {
				const total = Promise.withResolvers<number>();
				const output = reader.read(onData, total.promise);
				const reply = await host({ action: "run", id, toolCallId, command, cwd, env: plainEnv(env ?? process.env), shell: shellOf(pi), feed: reader.feed, ...(timeout ? { timeoutMs: timeout * 1000 } : {}) });
				total.resolve(reply.ok && reply.end ? reply.end.bytes : 0);
				await output;
				if (!reply.ok) throw new Error(signal?.aborted ? "aborted" : reply.error);
				if (!reply.end) {
					moved(reply.text);
					return { exitCode: 0 };
				}
				const { cause, exitCode } = reply.end;
				if (cause === "stopped") throw new Error("aborted");
				if (cause === "timed-out") throw new Error(`timeout:${timeout}`);
				if (cause === "lost") throw new Error("dev3 lost this command and stopped it: its exit code is unknown. Check what it did before you run it again");
				return { exitCode };
			} finally {
				signal?.removeEventListener("abort", abort);
				reader.close();
			}
		},
	};
}

function checkTimeout(timeout: number | undefined): void {
	if (timeout !== undefined && !(Number.isFinite(timeout) && timeout > 0 && timeout * 1000 <= 2_147_483_647)) throw new Error("Invalid timeout: must be a positive number of seconds");
}

/** pi's `bash` on the host; with `background`, also its flag. A subagent has none: a server of its own would never let it end. */
export function hostBash(pi: PiModule, cwd: string, options: BashOptions, host: HarnessCommandHost, { background: offered }: { background: boolean }): BashTool {
	const bash = pi.createBashTool(cwd, options);
	const parameters = bash.parameters as unknown as { properties: Record<string, unknown> };
	const execute: BashTool["execute"] = async (toolCallId, params, signal, onUpdate, ...rest) => {
		const { background, service, ...normal } = params as BashParams;
		const { command, timeout } = normal;
		checkTimeout(timeout);
		if ((!background && !service) || !offered) {
			let moved: string | undefined;
			const result = await pi.createBashTool(cwd, { ...options, operations: hostOperations(pi, host, toolCallId, (text) => (moved = text)) }).execute(toolCallId, normal, signal, onUpdate, ...rest);
			return moved === undefined ? result : { content: [{ type: "text", text: moved }], details: { background: true } as never };
		}
		let resolved: { command: string; cwd: string; env: NodeJS.ProcessEnv } | undefined;
		// pi's own tool prepares the command, its folder and its environment, and hands them here instead of running them.
		const prepare = pi.createBashTool(cwd, { ...options, operations: { exec: async (prepared, folder, { env }) => {
			resolved = { command: prepared, cwd: folder, env: env ?? process.env };
			return { exitCode: 0 };
		} } });
		await prepare.execute(toolCallId, { command }, signal, undefined, ...rest);
		if (!resolved || signal?.aborted) throw new Error("Command aborted");
		const reply = await host({ action: "start", toolCallId, command: resolved.command, cwd: resolved.cwd, env: plainEnv(resolved.env), shell: shellOf(pi), ...(timeout ? { timeoutMs: timeout * 1000 } : {}), ...(service ? { service } : {}) });
		if (!reply.ok) throw new Error(reply.error);
		return { content: [{ type: "text", text: reply.text }], details: { background: true } as never };
	};
	const promptGuidelines = [...((bash as { promptGuidelines?: string[] }).promptGuidelines ?? []), ...(offered ? GUIDELINES : [])];
	if (!offered) return { ...bash, description: `${bash.description}${MOVES}`, promptGuidelines, execute } as BashTool;
	return {
		...bash,
		description: `${bash.description}${DESCRIPTION}${MOVES}`,
		promptGuidelines,
		parameters: { ...parameters, properties: { ...parameters.properties, background: { type: "boolean", description: "true: run it in the background and return at once" }, service: { type: "boolean", description: "true, with background: a server or a watcher, which never ends by itself, so your task does not wait for it" } } } as never,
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
				properties: { handle: { type: "string", description: "The command's handle (cmd-…)" }, stop: { type: "boolean", description: "true: stop it and return the end of its output" }, service: { type: "boolean", description: "true: it is a server or a watcher, so your task does not wait for its end" } },
				additionalProperties: false,
			} as never,
			async execute(toolCallId: string, { handle, stop, service }: { handle?: string; stop?: boolean; service?: boolean }) {
				if ((stop || service) && !handle) throw new Error("Name the command by its handle");
				const reply = await host({ action: "look", toolCallId, ...(handle ? { handle } : {}), ...(stop ? { stop } : {}), ...(service ? { service } : {}) });
				if (!reply.ok) throw new Error(reply.error);
				return { content: [{ type: "text" as const, text: reply.text }], details: {} };
			},
		} as never);
	};
}
