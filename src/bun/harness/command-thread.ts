/**
 * The host's side of the thread that runs the agents' commands (`command-process.ts`): one for all of dev3, started with
 * the first command and kept from then on. Two small messages per command reach the main thread: started and ended.
 */
import { existsSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { createLogger } from "../logger";
import { forgetStartedProcess, noteStartedProcess } from "../started-processes";
import { type CommandEnd, CommandEngine, type CommandOutput, type CommandPulse, type CommandSpec, NO_OUTPUT } from "./command-process";

const log = createLogger("harness-commands");

export type CommandThreadRequest = { op: "start"; spec: CommandSpec } | { op: "stop"; id: string } | { op: "read"; id: string; request: number } | { op: "check"; id: string; request: number } | { op: "detach"; id: string; request: number };
export type CommandThreadReply =
	| { type: "started"; id: string; pid: number }
	| { type: "failed"; id: string; error: string }
	| { type: "ended"; id: string; end: CommandEnd }
	| { type: "output"; request: number; output: CommandRead | null }
	| { type: "pulse"; request: number; pulse: CommandPulse | null };

/** The output so far, with its pulse when the runner can tell. */
export type CommandRead = CommandOutput & Partial<CommandPulse>;

/** What runs commands for the desk: the thread, or a stand-in in tests. */
export interface CommandRunner {
	/** Resolves once the process exists; `onEnd` is called once, later, and never when this rejects. */
	start(spec: CommandSpec, onEnd: (end: CommandEnd) => void): Promise<void>;
	stop(id: string): void;
	/** Null once it has ended. */
	read(id: string): Promise<CommandRead | null>;
	/** Null once it has ended: its end was told, or comes. */
	check(id: string): Promise<CommandPulse | null>;
	/** Turns a command a call waits for into a background one. `moved` runs before anything of its end is told, and never when it had ended. */
	detach(id: string, moved: (output: CommandOutput) => void): void;
}

interface Watched {
	taskId?: string;
	onEnd: (end: CommandEnd) => void;
	startedAt: number;
	pid?: number;
	starting?: { resolve: () => void; reject: (error: Error) => void };
}

/** Its watcher is gone, so the group is ended from here; on Windows the job went with the thread's process only. */
async function endOrphan(pid: number): Promise<void> {
	const { killProcessTree } = await import("../process-reaper");
	await killProcessTree(pid).catch(() => {});
}

export class CommandThread implements CommandRunner {
	private worker: Worker | null = null;
	private inline: CommandEngine | null = null;
	private readonly commands = new Map<string, Watched>();
	private readonly reads = new Map<number, (output: CommandRead | null) => void>();
	private readonly checks = new Map<number, (pulse: CommandPulse | null) => void>();
	private nextRead = 0;

	/** Without its bundle (a test, a build that lacks it) the commands run on this thread. */
	constructor(private readonly path: () => string | null) {}

	private post(request: CommandThreadRequest): void {
		const path = this.path();
		if (!this.worker && (!path || !existsSync(path))) return this.runInline(request);
		this.worker ??= this.launch(path as string);
		this.worker.postMessage(request);
	}

	private launch(path: string): Worker {
		const worker = new Worker(path, { name: "dev3-commands" });
		worker.on("message", (reply: CommandThreadReply) => this.heard(reply));
		const died = (reason: string) => {
			if (this.worker !== worker) return;
			this.worker = null;
			this.lost(reason);
		};
		worker.on("error", (error) => died(String(error)));
		worker.on("exit", (code) => died(`exit ${code}`));
		worker.unref?.();
		return worker;
	}

	private runInline(request: CommandThreadRequest): void {
		this.inline ??= new CommandEngine((id, end) => this.heard({ type: "ended", id, end }));
		answerCommandRequest(this.inline, request, (reply) => this.heard(reply));
	}

	private heard(reply: CommandThreadReply): void {
		if (reply.type === "output") {
			this.reads.get(reply.request)?.(reply.output);
			this.reads.delete(reply.request);
			return;
		}
		if (reply.type === "pulse") {
			this.checks.get(reply.request)?.(reply.pulse);
			this.checks.delete(reply.request);
			return;
		}
		const command = this.commands.get(reply.id);
		if (!command) return;
		const { starting } = command;
		command.starting = undefined;
		if (reply.type === "started") {
			command.pid = reply.pid;
			noteStartedProcess(reply.pid, command.taskId);
			starting?.resolve();
			return;
		}
		this.commands.delete(reply.id);
		forgetStartedProcess(command.pid);
		if (reply.type === "failed") starting?.reject(new Error(reply.error));
		else command.onEnd(reply.end);
	}

	/** The thread died: its commands are ended, and each says that nobody saw how it went. */
	private lost(reason: string): void {
		const commands = [...this.commands.values()];
		this.commands.clear();
		log.error("The background command thread stopped", { reason, commands: commands.length });
		for (const resolve of this.reads.values()) resolve(null);
		this.reads.clear();
		for (const resolve of this.checks.values()) resolve(null);
		this.checks.clear();
		for (const { pid, starting, onEnd, startedAt } of commands) {
			if (pid) void endOrphan(pid);
			if (starting) starting.reject(new Error("dev3's command thread stopped"));
			else onEnd({ cause: "lost", exitCode: null, durationMs: Math.round(performance.now() - startedAt), output: NO_OUTPUT });
		}
	}

	start(spec: CommandSpec, onEnd: (end: CommandEnd) => void): Promise<void> {
		return new Promise((resolve, reject) => {
			this.commands.set(spec.id, { taskId: spec.env.DEV3_TASK_ID, onEnd, startedAt: performance.now(), starting: { resolve, reject } });
			this.post({ op: "start", spec });
		});
	}

	stop(id: string): void {
		if (this.commands.has(id)) this.post({ op: "stop", id });
	}

	read(id: string): Promise<CommandRead | null> {
		if (!this.commands.has(id)) return Promise.resolve(null);
		const request = ++this.nextRead;
		return new Promise((resolve) => {
			this.reads.set(request, resolve);
			this.post({ op: "read", id, request });
		});
	}

	check(id: string): Promise<CommandPulse | null> {
		if (!this.commands.has(id)) return Promise.resolve(null);
		const request = ++this.nextRead;
		return new Promise((resolve) => {
			this.checks.set(request, resolve);
			this.post({ op: "check", id, request });
		});
	}

	detach(id: string, moved: (output: CommandOutput) => void): void {
		if (!this.commands.has(id)) return;
		const request = ++this.nextRead;
		this.reads.set(request, (output) => output && moved(output));
		this.post({ op: "detach", id, request });
	}
}

/** One request, wherever the engine runs. */
export function answerCommandRequest(engine: CommandEngine, request: CommandThreadRequest, reply: (reply: CommandThreadReply) => void): void {
	if (request.op === "stop") engine.stop(request.id);
	else if (request.op === "detach") reply({ type: "output", request: request.request, output: engine.detach(request.id) });
	else if (request.op === "check") void engine.check(request.id).then((pulse) => reply({ type: "pulse", request: request.request, pulse }));
	else if (request.op === "read") reply({ type: "output", request: request.request, output: engine.read(request.id) });
	else {
		const { id } = request.spec;
		engine.start(request.spec).then(({ pid }) => reply({ type: "started", id, pid }), (error) => reply({ type: "failed", id, error: String((error as Error)?.message ?? error) }));
	}
}

let threadPath: string | null = null;
export function configureCommandThread(path: string | null): void {
	threadPath = path;
}

export const commandThread = new CommandThread(() => threadPath);
