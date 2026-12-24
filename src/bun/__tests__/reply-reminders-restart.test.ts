import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
// A dev3 Agent coordinator with a second chat, and a terminal coordinator whose primary is a chat.
const NATIVE = "d0000000-0000-4000-8000-0000000000d1";
const MIXED = "e0000000-0000-4000-8000-0000000000e1";
const DEV3_WORKER = "f0000000-0000-4000-8000-0000000000f1";
const SIDE = "11111111-1111-4111-8111-111111111111";
const MAIN = "22222222-2222-4222-8222-222222222222";
const native = { task: NATIVE, chat: "own" };
const nativeSide = { task: NATIVE, chat: SIDE };
const mixedMain = { task: MIXED, chat: MAIN };
const mixedSide = { task: MIXED, chat: SIDE };
const dev3Worker = { task: DEV3_WORKER, chat: "own" };
/** Each chat, the address its reminders are answered to, and the conversation its own messages land in. */
const chats = [
	{ from: native, reply: ["seq:4"], key: NATIVE },
	{ from: nativeSide, reply: ["seq:4", "--agent", `dev3-${SIDE}`], key: `${NATIVE}_chat_${SIDE}` },
	{ from: mixedSide, reply: ["seq:5", "--agent", `dev3-${SIDE}`], key: `${MIXED}_chat_${SIDE}` },
	{ from: mixedMain, reply: ["seq:5"], key: `${MIXED}_chat_${MAIN}` },
];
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
const idOf = (subject: string) => reminders().find((m) => m.replyReminder!.subject === subject)!.id;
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

describe("reminders set in dev3 Agent chats, across a real restart", { timeout: 60_000 }, () => {
	const boot = (app: App) => app.do({ op: "boot", chats: [...chats.map((c) => c.from), dev3Worker] });
	/** One reminder of every chat per time given, `ask 0a` being chat 0's first. */
	const askAll = async (app: App, times: string[], letters = "abc") => {
		for (const [n, time] of times.entries()) for (const [i, c] of chats.entries()) await app.ask(time, `ask ${i}${letters[n]}`, c.from, `note ${i}${letters[n]}`);
	};
	const perChat = (letters: string) => chats.map(({ key }, i) => ({ pane: key, asked: [...letters].map((l) => `ask ${i}${l}`), notes: [...letters].map((l) => `note ${i}${l}`) }));

	it.each(["quit", "kill"] as const)("each chat gets its own full digest once after a restart at :03 (%s)", async (how) => {
		const before = new App();
		await askAll(before, ["09:00:10", "09:02:30"]);
		for (const time of ["10:00:30", "10:03:00"]) await before.tick(time);
		await before.quiet();
		expect(digests()).toEqual([]);
		const saved = disk();
		const kept = reminders().map(identity);
		expect(kept).toHaveLength(8);
		await before[how]();
		expect(disk()).toBe(saved);

		const after = new App();
		await boot(after);
		await after.tick("10:03:10");
		await askAll(after, ["09:04:00"], "c");
		expect(reminders().map(identity)).toEqual(expect.arrayContaining(kept));
		await after.tick("10:04:59");
		await after.quiet();
		expect(digests()).toEqual([]);
		await after.tick("10:05:00");
		await after.quiet();
		expect(digests().sort((a, b) => a.pane.localeCompare(b.pane))).toEqual(perChat("abc"));
		await after.kill();
		const third = new App();
		await boot(third);
		await third.tick("10:10:00");
		await third.quiet();
		expect(digests()).toHaveLength(4);
		expect(reminders()).toEqual([]);
	});

	it("each chat gets one digest at once when the mark passed while dev3 was down, and none after another restart", async () => {
		const before = new App();
		await askAll(before, ["09:01:00", "09:02:00"]);
		await before.kill();
		for (const time of ["10:07:13", "10:07:20"]) {
			const next = new App();
			await boot(next);
			await next.tick(time);
			await next.quiet();
			await next.kill();
			expect(digests().sort((a, b) => a.pane.localeCompare(b.pane))).toEqual(perChat("ab"));
		}
		expect(reminders()).toEqual([]);
	});

	it.each([["terminal", "seq:2", worker], ["dev3 Agent", "seq:6", dev3Worker]] as const)("respects --cancel and a %s worker's --resolve from both sides of the restart", async (_who, to, by) => {
		const before = new App();
		for (const l of "abcde") for (const [i, c] of chats.entries()) await before.ask("09:01:00", `ask ${i}${l}`, c.from, undefined, to);
		const settle = async (app: App, cancelled: string, resolved: string) => {
			for (const [i, c] of chats.entries()) {
				expect(await app.cli(c.from, ["--cancel", idOf(`ask ${i}${cancelled}`)])).toMatchObject({ code: 0, err: "" });
				const [address, ...agent] = c.reply;
				expect(await app.cli(by, ["--task", address!, ...agent, "--subject", "done", "--resolve", idOf(`ask ${i}${resolved}`), `result ${i}${resolved}`])).toMatchObject({ code: 0, err: "" });
			}
			await app.quiet();
		};
		await before.do({ op: "clock", at: at("10:01:00") });
		await settle(before, "a", "b");
		await before.kill();
		const after = new App();
		await boot(after);
		await after.do({ op: "clock", at: at("10:03:00") });
		await settle(after, "c", "d");
		await after.tick("10:05:00");
		await after.quiet();
		expect(digests().sort((a, b) => a.pane.localeCompare(b.pane))).toMatchObject(chats.map(({ key }, i) => ({ pane: key, asked: [`ask ${i}e`] })));
		// Every final reply reached the chat that asked, once.
		for (const [i, { key }] of chats.entries()) for (const l of "bd") expect(typedRows().filter((r) => r.text?.includes(`result ${i}${l}`)).map((r) => r.chat)).toEqual([key]);
	});

	// A filed digest is safe on disk; one claimed and not yet filed is lost, never repeated.
	it.each([["before-file", 0], ["after-file", 1]] as const)("a crash %s: the chat gets the digest %i time(s)", async (step, times) => {
		const before = new App();
		await before.ask("09:01:00", "ask 0", native);
		await before.do({ op: "clock", at: at("10:05:00") });
		await before.do({ op: "cut", how: "crash", at: step, text: "[dev3 reply reminder]" });
		await expect(before.do({ op: "tick" })).rejects.toThrow("SIGKILL");
		expect(reminders()).toEqual([]);
		for (const time of ["10:05:30", "10:10:00"]) {
			const next = new App();
			await boot(next);
			await next.tick(time);
			await next.quiet();
			await next.kill();
			expect(digests()).toHaveLength(times);
		}
	});
});

describe("a planned restart asked for in the middle of a delivery", { timeout: 60_000 }, () => {
	const nextStart = async () => {
		const next = new App();
		await next.do({ op: "boot", chats: [native] });
		await next.tick("10:10:00");
		await next.quiet();
	};
	const typedWhole = (text: string) => {
		const rows = typedRows();
		const i = rows.findIndex((r) => r.text?.includes(text));
		return i >= 0 && rows[i]!.pane === rows[i + 1]?.pane && rows[i + 1]?.enter === true;
	};

	it.each(["before-text", "after-text", "after-enter"] as const)("%s: a terminal agent still gets the whole digest, once", async (step) => {
		const before = new App();
		await before.ask("09:01:00", "ask 0");
		await before.tick("10:05:00");
		await before.updateDuring([{ op: "quiet" }], step, "[dev3 reply reminder]");
		await nextStart();
		expect(digests()).toMatchObject([{ pane: "%1", asked: ["ask 0"] }]);
		expect(typedWhole("[dev3 reply reminder]")).toBe(true);
	});

	it.each(["before-file", "after-file"] as const)("%s: a dev3 Agent chat still gets the digest, once", async (step) => {
		const before = new App();
		await before.ask("09:01:00", "ask 0", native);
		await before.do({ op: "clock", at: at("10:05:00") });
		await before.updateDuring([{ op: "tick" }], step, "[dev3 reply reminder]");
		await nextStart();
		expect(digests()).toMatchObject([{ pane: NATIVE, asked: ["ask 0"] }]);
	});

	it.each(["before-text", "after-text", "after-enter"] as const)("%s: a final reply lands whole and ends its reminder", async (step) => {
		const before = new App();
		await before.ask("09:01:00", "ask 0");
		await before.do({ op: "clock", at: at("10:03:00") });
		await before.resolveReminder(idOf("ask 0"));
		await before.updateDuring([{ op: "quiet" }], step, "the result");
		expect(typedWhole("the result")).toBe(true);
		expect(reminders()).toEqual([]);
		await nextStart();
		expect(digests()).toEqual([]);
	});

	it.each([["terminal", boss, "%1"], ["dev3 Agent", native, NATIVE]] as const)("a restart already under way starts no digest to a %s: the next start sends it", async (_who, from, pane) => {
		const before = new App();
		await before.ask("09:01:00", "ask 0", from);
		await before.do({ op: "installing" });
		await before.tick("10:05:00");
		await before.quiet();
		expect(digests()).toEqual([]);
		expect(reminders()).toHaveLength(1);
		await before.kill();
		await nextStart();
		expect(digests()).toMatchObject([{ pane, asked: ["ask 0"] }]);
	});

	it("does not wait for a digest that only waits for a quiet pane: the next start sends it once", async () => {
		const before = new App();
		await before.ask("09:01:00", "ask 0");
		await before.tick("10:05:00");
		expect((await before.do({ op: "held" })).held).toBe(1);
		await before.updateNow();
		expect(digests()).toEqual([]);
		expect(reminders()).toHaveLength(1);
		await nextStart();
		await nextStart();
		expect(digests()).toMatchObject([{ asked: ["ask 0"] }]);
	});

	it("cancelling the restart frees it from a pane that stopped answering, and the digest still lands once", async () => {
		const app = new App();
		await app.ask("09:01:00", "ask 0");
		await app.ask("09:01:10", "ask 1", other);
		await app.ask("09:06:00", "ask 2");
		await app.tick("10:05:00");
		await app.do({ op: "cut", how: "stall", at: "before-text", text: "ask 0" });
		await app.do({ op: "flush" });
		await vi.waitFor(() => expect([reminders().length, digests().length]).toEqual([1, 1]), 5_000);
		expect(await app.do({ op: "restart" })).toMatchObject({ gate: { phase: "waiting" } });
		expect(await app.do({ op: "cancel-restart" })).toMatchObject({ cancelled: true, gate: { phase: "idle" } });
		await app.tick("10:05:30");
		expect(digests()).toMatchObject([{ pane: "%3", asked: ["ask 1"] }]);
		await app.do({ op: "pane-answers" });
		await app.quiet();
		// The cancelled restart does not come back once the pane answers.
		await app.tick("10:10:00");
		await app.quiet();
		expect(digests()).toMatchObject([{ pane: "%3", asked: ["ask 1"] }, { pane: "%1", asked: ["ask 0"] }, { pane: "%1", asked: ["ask 2"] }]);
		expect(typedRows().filter((r) => r.pane === "%1").map((r) => !!r.enter)).toEqual([false, true, false, true]);
		await app.updateNow();
		await nextStart();
		expect(digests()).toHaveLength(3);
	});

	it.each([
		["a terminal, due during the install", boss, "%1", false],
		["a terminal, already waiting for quiet", boss, "%1", true],
		["a dev3 Agent chat", native, NATIVE, false],
	] as const)("an update that fails gives the digest back, once: %s", async (_case, from, pane, heldBefore) => {
		const app = new App();
		await app.ask("09:01:00", "ask 0", from);
		await app.ask("09:31:00", "ask 1");
		if (heldBefore) await app.tick("10:05:00");
		expect(await app.do({ op: "installing" })).toMatchObject({ gate: { phase: "restarting" } });
		if (!heldBefore) await app.tick("10:05:00");
		// A final reply sent meanwhile still lands and ends its reminder.
		await app.resolveReminder(idOf("ask 1"));
		await app.quiet();
		expect(digests()).toEqual([]);
		expect(typedWhole("the result")).toBe(true);
		expect(reminders().map((m) => m.replyReminder!.subject)).toEqual(["ask 0"]);
		expect(await app.do({ op: "cancel-restart" })).toMatchObject({ cancelled: false });

		expect(await app.do({ op: "install-fails" })).toMatchObject({ gate: { phase: "idle" } });
		await app.tick("10:05:30");
		await app.quiet();
		expect(digests()).toMatchObject([{ pane, asked: ["ask 0"] }]);
		await app.tick("10:10:00");
		await app.quiet();
		await app.kill();
		await nextStart();
		expect(digests()).toHaveLength(1);
		expect(reminders()).toEqual([]);
	});
});
