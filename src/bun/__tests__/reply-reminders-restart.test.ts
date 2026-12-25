import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ScheduledMessage, Task } from "../../shared/types";

/**
 * Reply reminders across a real process restart: each app here is its own `bun` process over one isolated home, and
 * only what is on disk passes from one to the next. See fixtures/reminder-process.ts for what is synthetic.
 *
 * DEV3_TEST_OLD_REV=<commit> makes the process before the restart run that commit's code (needs git history).
 */

const BUN = /(?:^|\/)bun$/.test(process.execPath) ? process.execPath : "bun";
const APP = resolve(import.meta.dirname, "fixtures/reminder-process.ts");
const COORD = "a0000000-0000-4000-8000-0000000000aa";
const WORKER = "b0000000-0000-4000-8000-0000000000b1";
const OTHER = "c0000000-0000-4000-8000-0000000000c1";
const boss = { task: COORD, pane: "%1" };
const second = { task: COORD, pane: "%8" };
const worker = { task: WORKER, pane: "%2" };
const other = { task: OTHER, pane: "%3" };
// A dev3 Agent coordinator with a second chat, and a terminal coordinator whose primary is a chat.
const NATIVE = "d0000000-0000-4000-8000-0000000000d1";
const MIXED = "e0000000-0000-4000-8000-0000000000e1";
const DEV3_WORKER = "f0000000-0000-4000-8000-0000000000f1";
const SIDE = "11111111-1111-4111-8111-111111111111";
const MAIN = "22222222-2222-4222-8222-222222222222";
const at = (time: string) => `2026-12-22T${time}Z`;

let root: string;
let tasksFile: string;
let running: App[];

type Step = "before-text" | "after-text" | "after-enter" | "before-file" | "after-file";
/** `chat`: an added chat, or "own" for a dev3 task's own conversation. */
type From = { task: string; pane?: string; chat?: string };
type Reply = Record<string, unknown> & { ok: boolean; error?: string; code: number; out: string; err: string; held: number; toasts: string[] };

class App {
	readonly child: ChildProcessWithoutNullStreams;
	private readonly waiting: Array<{ done: (reply: Reply) => void; died: (why: Error) => void }> = [];
	private readonly exited: Promise<void>;
	private noise = "";

	constructor(rev = "") {
		this.child = spawn(BUN, [APP], {
			env: { PATH: process.env.PATH, HOME: join(root, "home"), TMPDIR: root, WORLD: join(root, "world.json"), PANES: join(root, "panes.jsonl"), SOURCE_REV: rev },
		});
		this.child.stderr.on("data", (chunk) => { this.noise += String(chunk); });
		createInterface({ input: this.child.stdout }).on("line", (line) => {
			if (!line.startsWith('{"ok"')) return;
			const reply = JSON.parse(line) as Reply;
			const next = this.waiting.shift();
			if (reply.ok) next?.done(reply);
			else next?.died(new Error(reply.error));
		});
		this.exited = new Promise((done) => this.child.on("exit", (code, signal) => {
			for (const { died } of this.waiting.splice(0)) died(new Error(`the app exited (${signal ?? code}) ${this.noise}`));
			done();
		}));
		running.push(this);
	}
	do(command: object): Promise<Reply> {
		return new Promise((done, died) => {
			this.waiting.push({ done, died });
			this.child.stdin.write(`${JSON.stringify(command)}\n`);
		});
	}
	async tick(time: string): Promise<Reply> {
		await this.do({ op: "clock", at: at(time) });
		return this.do({ op: "tick" });
	}
	quiet = () => this.do({ op: "quiet" });
	/** Set a one-hour reminder at `time`, so its deadline is that time an hour later. */
	async ask(time: string, subject: string, from: From = boss, note?: string, to = "seq:2"): Promise<void> {
		await this.do({ op: "clock", at: at(time) });
		const sent = await this.do({ op: "cli", from, argv: ["--task", to, "--subject", subject, "--remind-me-in", "1h", ...(note ? ["--remind-me-text", note] : []), "please"] });
		expect(sent).toMatchObject({ code: 0 });
		await this.quiet();
	}
	cli = (from: From, argv: string[]) => this.do({ op: "cli", from, argv });
	resolveReminder = (id: string, to = "seq:1", from: From = worker) => this.cli(from, ["--task", to, "--subject", "done", "--resolve", id, "the result"]);
	/** The app is closed for an update. */
	async quit(): Promise<void> {
		await this.do({ op: "quit" });
		await this.exited;
	}
	/** Power cut: nothing gets to run any more. */
	async kill(): Promise<void> {
		this.child.kill("SIGKILL");
		await this.exited;
	}
	/** dev3 asks to restart for an update at that step of a delivery `during` makes, and does it as soon as its gate allows. */
	async updateDuring(during: object[], step: Step, text: string): Promise<void> {
		await this.do({ op: "cut", how: "restart", at: step, text });
		for (const command of during) void this.do(command).catch(() => {});
		await this.exited;
		expect(this.child.exitCode).toBe(0);
	}
	/** An update restart asked for now, with nothing to wait for. */
	async updateNow(): Promise<void> {
		void this.do({ op: "restart" }).catch(() => {});
		await this.exited;
		expect(this.child.exitCode).toBe(0);
	}
	/** Go quiet and die at the given step of typing the text that contains `text`. */
	async crashWhileTyping(step: Step, text: string): Promise<void> {
		await this.do({ op: "cut", how: "crash", at: step, text });
		await expect(this.quiet()).rejects.toThrow("SIGKILL");
		await this.exited;
	}
}

const disk = () => readFileSync(tasksFile, "utf8");
const reminders = () => (JSON.parse(disk()) as Task[]).flatMap((t) => t.scheduledMessages ?? []).filter((m) => m.replyReminder);
/** What must survive: which reminder, when, set by whom, waiting for whom, with which note. */
const identity = (m: ScheduledMessage) => ({ id: m.id, at: m.at, author: m.author, recipient: m.replyReminder!.recipient, sentAt: m.replyReminder!.sentAt, subject: m.replyReminder!.subject, note: m.replyReminder!.note });
const typedRows = () => (existsSync(join(root, "panes.jsonl")) ? readFileSync(join(root, "panes.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { pane?: string; chat?: string; text?: string; enter?: boolean }) : []);
/** Every reminder message that ever reached a pane, by any process. */
const digests = () => typedRows().filter((r) => r.text?.includes("[dev3 reply reminder]")).map((r) => ({ pane: r.pane ?? r.chat!, asked: [...r.text!.matchAll(/"(ask \w+)"/g)].map((m) => m[1]), notes: [...r.text!.matchAll(/private note: (.*)/g)].map((m) => m[1]) }));

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "reminder-restart-"));
	running = [];
	const dev3Home = join(root, "home", ".dev3.0");
	const project = { id: "proj-restart", name: "R", path: "/tmp/reminder-restart", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: at("08:00:00"), labels: [] };
	const task = (id: string, seq: number, extra = {}) => ({
		id, seq, projectId: project.id, title: `Task ${seq}`, description: "", status: "in-progress", baseBranch: "main", worktreePath: `/tmp/wt-${seq}`,
		branchName: null, groupId: null, variantIndex: null, agentId: null, configId: null, createdAt: at("08:00:00"), updatedAt: at("08:00:00"), notes: [], ...extra,
	});
	const dev3 = { agentId: "builtin-dev3", configId: "dev3-never-ask", accountId: "acc", accountLabel: "Test" };
	const chat = (id: string) => ({ id, configId: "dev3-never-ask", accountId: "acc", accountLabel: "Test" });
	tasksFile = join(dev3Home, "data", "tmp-reminder-restart", "tasks.json");
	mkdirSync(join(tasksFile, ".."), { recursive: true });
	writeFileSync(join(dev3Home, "projects.json"), JSON.stringify([project]));
	writeFileSync(tasksFile, JSON.stringify([task(COORD, 1, { taskType: "coordinator" }), task(WORKER, 2), task(OTHER, 3),
		task(NATIVE, 4, { taskType: "coordinator", ...dev3, harnessChats: [chat(SIDE)] }), task(MIXED, 5, { taskType: "coordinator", harnessChats: [chat(MAIN), chat(SIDE)], primaryChatId: MAIN }), task(DEV3_WORKER, 6, dev3)]));
	writeFileSync(join(root, "world.json"), JSON.stringify([
		{ ...boss, role: "main" }, { ...second, role: "agent" }, { ...worker, role: "main" }, { ...other, role: "main" },
	].map((a) => ({ ...a, proc: `${a.pane.slice(1)}@t`, session: `s${a.pane}` }))));
});
afterEach(async () => {
	await Promise.all(running.map((app) => app.kill()));
	rmSync(root, { recursive: true, force: true });
});

describe("reply reminders across a real restart", { timeout: 60_000 }, () => {
	it.each(["kill"] as const)("collects before and after a restart at :03 (%s) and sends one full digest at :05", async (how) => {
		const before = new App();
		for (const [i, time] of ["09:00:10", "09:01:20", "09:02:30"].entries()) await before.ask(time, `ask ${i}`, boss, `note ${i}`);
		for (const time of ["10:00:30", "10:01:30", "10:02:30", "10:03:00"]) await before.tick(time);
		await before.quiet();
		expect(digests()).toEqual([]);
		const saved = disk();
		const kept = reminders().map(identity);
		expect(kept.map((m) => m.at.slice(11, 16))).toEqual(["10:00", "10:01", "10:02"]);
		await before[how]();
		expect(disk()).toBe(saved);

		const after = new App();
		expect(after.child.pid).not.toBe(before.child.pid);
		await after.tick("10:03:10");
		await after.ask("09:04:00", "ask 3", boss, "note 3");
		expect(reminders().map(identity).slice(0, 3)).toEqual(kept);
		await after.tick("10:04:59");
		await after.quiet();
		expect(digests()).toEqual([]);
		await after.tick("10:05:00");
		await after.quiet();
		expect(digests()).toEqual([{ pane: "%1", asked: ["ask 0", "ask 1", "ask 2", "ask 3"], notes: ["note 0", "note 1", "note 2", "note 3"] }]);
		await after.tick("10:10:00");
		await after.quiet();
		await after.kill();
		const third = new App();
		await third.tick("12:00:00");
		await third.quiet();
		expect(digests()).toHaveLength(1);
		expect(reminders()).toEqual([]);
	});

	it("two dev3 processes that overlap during an update type a digest once", async () => {
		const before = new App();
		await before.ask("09:01:00", "ask 0");
		await before.ask("09:02:00", "ask 1");
		await before.tick("10:05:00");
		const after = new App();
		await after.tick("10:05:00");
		expect([(await before.do({ op: "held" })).held, (await after.do({ op: "held" })).held]).toEqual([1, 1]);
		await before.quiet();
		await after.quiet();
		expect(digests()).toMatchObject([{ asked: ["ask 0", "ask 1"] }]);
	});
});

describe("a crash between the start of a delivery and its confirmation", { timeout: 60_000 }, () => {
	const nextStart = async () => {
		const next = new App();
		await next.tick("10:10:00");
		await next.quiet();
		return next;
	};

	// At most once, by design: a claimed digest is never sent again, so this one moment can lose it.
	it.each([["after-enter", 1, 1]] as const)("%s: the digest reached the pane %i time(s) and is not repeated", async (step, texts, enters) => {
		const before = new App();
		await before.ask("09:01:00", "ask 0");
		await before.ask("09:02:00", "ask 1");
		const entersBefore = typedRows().filter((r) => r.enter).length;
		await before.tick("10:05:00");
		await before.crashWhileTyping(step, "[dev3 reply reminder]");
		expect(typedRows().filter((r) => r.enter)).toHaveLength(entersBefore + enters);
		expect(reminders()).toEqual([]);
		await nextStart();
		expect(digests()).toHaveLength(texts);
	});
});

