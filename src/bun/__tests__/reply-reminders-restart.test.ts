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
const OLD_REV = process.env.DEV3_TEST_OLD_REV ?? "";
const COORD = "a0000000-0000-4000-8000-0000000000aa";
const WORKER = "b0000000-0000-4000-8000-0000000000b1";
const OTHER = "c0000000-0000-4000-8000-0000000000c1";
const boss = { task: COORD, pane: "%1" };
const second = { task: COORD, pane: "%8" };
const worker = { task: WORKER, pane: "%2" };
const other = { task: OTHER, pane: "%3" };
const at = (time: string) => `2026-12-22T${time}Z`;

let root: string;
let tasksFile: string;
let running: App[];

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
	async ask(time: string, subject: string, from = boss, note?: string): Promise<void> {
		await this.do({ op: "clock", at: at(time) });
		const sent = await this.do({ op: "cli", from, argv: ["--task", "seq:2", "--subject", subject, "--remind-me-in", "1h", ...(note ? ["--remind-me-text", note] : []), "please"] });
		expect(sent).toMatchObject({ code: 0 });
		await this.quiet();
	}
	cli = (from: { task: string; pane: string }, argv: string[]) => this.do({ op: "cli", from, argv });
	resolveReminder = (id: string) => this.cli(worker, ["--task", "seq:1", "--subject", "done", "--resolve", id, "the result"]);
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
	/** Go quiet and die at the given step of typing the text that contains `text`. */
	async crashWhileTyping(step: "before-text" | "after-text" | "after-enter", text: string): Promise<void> {
		await this.do({ op: "crash", at: step, text });
		await expect(this.quiet()).rejects.toThrow("SIGKILL");
		await this.exited;
	}
}

const disk = () => readFileSync(tasksFile, "utf8");
const reminders = () => (JSON.parse(disk()) as Task[]).flatMap((t) => t.scheduledMessages ?? []).filter((m) => m.replyReminder);
const idOf = (subject: string) => reminders().find((m) => m.replyReminder!.subject === subject)!.id;
/** What must survive: which reminder, when, set by whom, waiting for whom, with which note. */
const identity = (m: ScheduledMessage) => ({ id: m.id, at: m.at, author: m.author, recipient: m.replyReminder!.recipient, sentAt: m.replyReminder!.sentAt, subject: m.replyReminder!.subject, note: m.replyReminder!.note });
const typedRows = () => (existsSync(join(root, "panes.jsonl")) ? readFileSync(join(root, "panes.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { pane: string; text?: string; enter?: boolean }) : []);
/** Every reminder message that ever reached a pane, by any process. */
const digests = () => typedRows().filter((r) => r.text?.includes("[dev3 reply reminder]")).map((r) => ({ pane: r.pane, asked: [...r.text!.matchAll(/"(ask \w+)"/g)].map((m) => m[1]), notes: [...r.text!.matchAll(/private note: (.*)/g)].map((m) => m[1]) }));

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "reminder-restart-"));
	running = [];
	const dev3Home = join(root, "home", ".dev3.0");
	const project = { id: "proj-restart", name: "R", path: "/tmp/reminder-restart", setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: at("08:00:00"), labels: [] };
	const task = (id: string, seq: number, extra = {}) => ({
		id, seq, projectId: project.id, title: `Task ${seq}`, description: "", status: "in-progress", baseBranch: "main", worktreePath: `/tmp/wt-${seq}`,
		branchName: null, groupId: null, variantIndex: null, agentId: null, configId: null, createdAt: at("08:00:00"), updatedAt: at("08:00:00"), notes: [], ...extra,
	});
	tasksFile = join(dev3Home, "data", "tmp-reminder-restart", "tasks.json");
	mkdirSync(join(tasksFile, ".."), { recursive: true });
	writeFileSync(join(dev3Home, "projects.json"), JSON.stringify([project]));
	writeFileSync(tasksFile, JSON.stringify([task(COORD, 1, { taskType: "coordinator" }), task(WORKER, 2), task(OTHER, 3)]));
	writeFileSync(join(root, "world.json"), JSON.stringify([
		{ ...boss, role: "main" }, { ...second, role: "agent" }, { ...worker, role: "main" }, { ...other, role: "main" },
	].map((a) => ({ ...a, proc: `${a.pane.slice(1)}@t`, session: `s${a.pane}` }))));
});
afterEach(async () => {
	await Promise.all(running.map((app) => app.kill()));
	rmSync(root, { recursive: true, force: true });
});

describe("reply reminders across a real restart", { timeout: 60_000 }, () => {
	it.each(["quit", "kill"] as const)("collects before and after a restart at :03 (%s) and sends one full digest at :05", async (how) => {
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

	it("takes over what the previous version stored: same ids and deadlines, one digest, and --resolve works on it", async () => {
		const old = new App(OLD_REV);
		for (const [i, time] of ["09:00:10", "09:01:20", "09:02:30"].entries()) await old.ask(time, `ask ${i}`, boss, `note ${i}`);
		await old.quit();
		if (!OLD_REV) {
			// What that version wrote and this one does not: its wording, and the mark of an ordinary reply.
			const tasks = JSON.parse(disk()) as Task[];
			for (const m of tasks[0]!.scheduledMessages!) Object.assign(m, { text: `[dev3 reply reminder] No message back from <seq:2> in 1h.`, replyReminder: { ...m.replyReminder!, answeredBy: "gone" } });
			writeFileSync(tasksFile, JSON.stringify(tasks));
		}
		const kept = reminders().map(identity);
		expect(kept).toHaveLength(3);
		const app = new App();
		await app.tick("10:03:00");
		expect(reminders().map(identity)).toEqual(kept);
		expect((await app.resolveReminder(idOf("ask 1"))).err).toBe("");
		await app.quiet();
		await app.tick("10:05:00");
		await app.quiet();
		expect(digests()).toEqual([{ pane: "%1", asked: ["ask 0", "ask 2"], notes: ["note 0", "note 2"] }]);
		expect(reminders()).toEqual([]);
	});

	it("sends one digest at once when the mark passed while dev3 was down, and a second restart sends nothing", async () => {
		const before = new App(OLD_REV);
		await before.ask("09:01:00", "ask 0");
		await before.ask("09:02:00", "ask 1");
		await before.ask("09:21:00", "ask 2");
		await before.kill();
		const late = new App();
		await late.tick("10:07:13");
		await late.quiet();
		expect(digests()).toMatchObject([{ asked: ["ask 0", "ask 1"] }]);
		await late.kill();
		const again = new App();
		await again.tick("10:07:20");
		await again.quiet();
		expect(digests()).toHaveLength(1);
		expect(reminders().map((m) => m.replyReminder!.subject)).toEqual(["ask 2"]);
		await again.tick("10:25:00");
		await again.quiet();
		expect(digests()).toMatchObject([{ asked: ["ask 0", "ask 1"] }, { asked: ["ask 2"] }]);
	});

	it("respects --resolve and --cancel from before and from after the restart, and loses nothing over several restarts", async () => {
		const before = new App();
		for (const [i, time] of ["09:00:10", "09:00:20", "09:00:30", "09:00:40", "09:00:50"].entries()) await before.ask(time, `ask ${i}`);
		await before.do({ op: "clock", at: at("10:01:00") });
		expect((await before.cli(boss, ["--cancel", idOf("ask 0")])).code).toBe(0);
		await before.resolveReminder(idOf("ask 1"));
		await before.quiet();
		await before.kill();
		const saved = disk();
		for (let i = 0; i < 2; i++) {
			const between = new App();
			await between.tick("10:02:00");
			await between.kill();
			expect(disk()).toBe(saved);
		}
		const after = new App();
		await after.do({ op: "clock", at: at("10:03:00") });
		await after.cli(boss, ["--cancel", idOf("ask 2")]);
		await after.resolveReminder(idOf("ask 3"));
		await after.quiet();
		await after.tick("10:05:00");
		await after.quiet();
		expect(digests()).toMatchObject([{ asked: ["ask 4"] }]);
	});

	it("keeps a digest that waited for a busy pane, and mixes no agents", async () => {
		const before = new App();
		await before.ask("09:01:00", "ask 0", boss, "main's");
		await before.ask("09:01:10", "ask 1", second, "second's");
		await before.ask("09:01:20", "ask 2", other, "other's");
		await before.ask("09:01:30", "ask 3", boss, "main's too");
		await before.tick("10:05:00");
		expect((await before.do({ op: "held" })).held).toBe(3);
		expect(reminders()).toHaveLength(4);
		await before.kill();
		expect(digests()).toEqual([]);

		const after = new App();
		await after.tick("10:06:00");
		await after.quiet();
		expect(digests().sort((a, b) => a.pane.localeCompare(b.pane))).toEqual([
			{ pane: "%1", asked: ["ask 0", "ask 3"], notes: ["main's", "main's too"] },
			{ pane: "%3", asked: ["ask 2"], notes: ["other's"] },
			{ pane: "%8", asked: ["ask 1"], notes: ["second's"] },
		]);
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
	it.each([["before-text", 0, 0], ["after-text", 1, 0], ["after-enter", 1, 1]] as const)("%s: the digest reached the pane %i time(s) and is not repeated", async (step, texts, enters) => {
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

	it.each(["before-text", "after-text", "after-enter"] as const)("%s: an unconfirmed final reply ends nothing, the reminder still comes, and sending it again works", async (step) => {
		const before = new App();
		await before.ask("09:01:00", "ask 0");
		await before.ask("09:31:00", "ask 1");
		const id = idOf("ask 1");
		await before.do({ op: "clock", at: at("10:03:00") });
		expect((await before.resolveReminder(idOf("ask 0"))).out).toContain("is resolved when this message lands");
		await before.resolveReminder(id);
		await before.crashWhileTyping(step, "the result");
		expect(reminders()).toHaveLength(2);
		const next = await nextStart();
		expect(digests()).toMatchObject([{ asked: ["ask 0"] }]);
		expect((await next.resolveReminder(id)).err).toBe("");
		await next.quiet();
		expect(reminders()).toEqual([]);
		await next.tick("11:00:00");
		await next.quiet();
		expect(digests()).toHaveLength(1);
	});
});
