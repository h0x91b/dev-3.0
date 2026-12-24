/**
 * A synthetic Claude Code session for delivery tests: runs dev3's real generated mod against a stand-in for `$`, wired
 * to the app's real inbox. No Claude, no process, no network. It models what the real one was seen to do
 * (`scripts/probe-claude-peer-channel.py`): a submit waits for idle, a tool hook's context enters before the next request,
 * an open dialog holds everything, Stop drops what is queued and refuses more until the person types.
 */
import { rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CLAUDE_INBOX_PROTOCOL, type ClaudeInboxState, writeClaudeInboxLink } from "../../../shared/claude-inbox";
import { buildClaudeMod } from "../../../shared/claude-mod";
import { ackFromClaude, takeForClaude } from "../../claude-inbox";
import { DEV3_HOME } from "../../paths";

/** The mod's clock runs this much faster than real time. */
const SPEED = 100;

type Submission = { text: string; [option: string]: unknown };
type SubmitAnswer = { text: string; drop?: undefined } | { drop: string; text?: undefined };
type Hook = (api: unknown, event: Record<string, unknown>, next: (event: Record<string, unknown>) => Promise<unknown>) => Promise<unknown>;

export class FakeClaudeSession {
	/** Texts that entered the conversation, in order. */
	readonly read: string[] = [];
	readonly submissions: Submission[] = [];
	/** What the person is typing. The mod has no business with it. */
	draft = "";
	/** Another mod in the session rewrites prompts. */
	rewrite: ((text: string) => string) | null = null;
	/** The CLI cannot reach dev3 with this kind of request. */
	broken = new Set<"hello" | "take" | "ack">();
	/** What the turn runs on. An older model never takes a message in the middle of a turn. */
	model = "claude-opus-5-6";
	private turns = 0;
	private state: "idle" | "busy" | "dialog" | "stopped" = "idle";
	private queue: { submission: Submission; answer: (result: SubmitAnswer) => void }[] = [];
	private readonly hooks = new Map<string, Hook>();
	private readonly timers: ReturnType<typeof setInterval>[] = [];

	constructor(readonly taskId: string, readonly paneId: string, public sessionId: string) {}

	async start(dir: string): Promise<this> {
		const path = join(dir, `register-${this.sessionId}.mjs`);
		writeFileSync(path, buildClaudeMod({ dev3Home: DEV3_HOME, cli: "/fake/dev3" })["hooks/register.js"]!);
		const { register } = (await import(/* @vite-ignore */ path)) as { register: (on: (event: string, hook: Hook) => void) => void };
		rmSync(path);
		register((event, hook) => this.hooks.set(event, hook));
		await this.hooks.get("session.start")!(this.api, { isInteractive: true }, async () => ({}));
		return this;
	}

	/** Also cuts off a poll still under way, which could otherwise take the next session's message. */
	end(): void {
		for (const request of ["hello", "take", "ack"] as const) this.broken.add(request);
		for (const timer of this.timers) clearInterval(timer);
	}

	work(): void {
		this.state = "busy";
		void this.hooks.get("turn.start")!(this.api, { turnId: `t${++this.turns}` }, async (e) => e);
		void this.request();
	}
	openDialog(): void {
		this.work();
		this.state = "dialog";
	}

	/** The running turn finishes a tool call and sends its next request. A dialog is answered by the person first. */
	async nextStep(): Promise<void> {
		this.state = "busy";
		const next = Object.assign(async () => ({ result: "ok" }), { signal: new AbortController().signal });
		const got = (await this.hooks.get("tool.call")!(this.api, { tool: "Bash" }, next)) as { context?: string[] };
		for (const text of got.context ?? []) this.read.push(text);
		await this.request();
	}

	/** The turn ends by itself, and Claude takes what waits for that. */
	async endTurn(): Promise<void> {
		this.complete(false);
		this.state = "idle";
		for (const { submission, answer } of this.queue.splice(0)) answer(await this.enter(submission.text));
	}

	pressEsc(): void {
		this.complete(true);
		this.state = "stopped";
		for (const { answer } of this.queue.splice(0)) answer({ drop: "a Stop stands" });
	}

	/** The person's prompt runs as a turn of its own, without a tool call. */
	async personTypes(): Promise<void> {
		this.work();
		await this.endTurn();
	}

	private complete(isAborted: boolean): void {
		void this.hooks.get("turn.complete")!(this.api, { turnId: `t${this.turns}`, isAborted }, async (e) => e);
	}

	private async request(): Promise<void> {
		const step = this.hooks.get("turn.step") as unknown as (api: unknown, event: object, next: () => AsyncGenerator) => AsyncGenerator;
		for await (const _chunk of step(this.api, { model: this.model }, async function* () {})) { /* nothing streams */ }
	}

	private async enter(text: string): Promise<SubmitAnswer> {
		const hook = this.hooks.get("prompt.submit");
		const event = { text, origin: { kind: "plugin", name: "dev3" } };
		const passed = (hook ? await hook(this.api, event, async (e) => ({ text: e.text })) : { text }) as SubmitAnswer;
		if (passed.drop !== undefined) return passed;
		const entered = this.rewrite ? this.rewrite(text) : text;
		this.read.push(entered);
		return { text: entered };
	}

	private async submit(submission: Submission): Promise<SubmitAnswer> {
		this.submissions.push(submission);
		if (this.state === "stopped") return { drop: "a Stop stands" };
		if (this.state === "idle") {
			this.work();
			return this.enter(submission.text);
		}
		return new Promise((answer) => this.queue.push({ submission, answer }));
	}

	private async cli(request: { op: "hello" | "take" | "ack"; id?: string; state?: ClaudeInboxState; detail?: string; sessionId: string }): Promise<unknown> {
		if (this.broken.has(request.op)) throw new Error("dev3 is closed");
		const at = { taskId: this.taskId, sessionId: request.sessionId, paneId: this.paneId };
		if (request.op === "hello") writeClaudeInboxLink(request.sessionId, { protocol: CLAUDE_INBOX_PROTOCOL, taskId: this.taskId, paneId: this.paneId }, DEV3_HOME);
		else if (request.op === "take") return takeForClaude(at);
		else await ackFromClaude(at, request.id!, request.state!, request.detail);
		return null;
	}

	/** Only what the mod may use: touching the prompt box, or anything else, throws. */
	private readonly api = {
		session: { id: async () => this.sessionId, messages: async () => this.read.map((text) => ({ role: "user", content: text })) },
		prompt: { submit: (submission: Submission) => this.submit(submission) },
		clock: {
			sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms / SPEED)),
			every: (ms: number, run: () => void) => { this.timers.push(setInterval(run, ms / SPEED)); },
		},
		fs: { stat: async (path: string) => ({ mtimeMs: statSync(path).mtimeMs }) },
		process: {
			run: async (_argv: string[], options: { stdin: string }) => {
				const reply = await this.cli(JSON.parse(options.stdin));
				const stdout = reply ? JSON.stringify(reply) : "";
				// The engine keeps the first 4 MiB of a stream (claude-code.d.ts, `$.process.run`).
				return { exitCode: 0, stdout: Buffer.from(stdout).subarray(0, 4 * 1024 * 1024).toString("utf8"), stderr: "" };
			},
		},
	};
}
