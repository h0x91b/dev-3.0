/**
 * The same dev3 action as a Claude tool and as a Bash command, through the real CLI to a stand-in app: the app must get
 * the same request. The Bash side is the best case, a perfectly quoted command; no model chooses anything here.
 */
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ClaudeTool } from "../../shared/claude-mod-tools";
import type { CliRequest } from "../../shared/types";
import { type ProcessAnswer, claudeModEngine } from "./fixtures/claude-tools-engine";

const TASK_ID = "aabbccdd-1111-4222-8333-444444444444";
const PROJECT_ID = "11112222-3333-4444-8555-666666666666";
const MAIN = resolve(__dirname, "../main.ts");
const COORDINATOR_ERROR = "A coordinator's message to another task needs --remind-me-in <duration|never>. Nothing was sent or scheduled.";

let home: string;
let worktree: string;
let bin: string;
let socketPath: string;
let server: Server;
let received: CliRequest[] = [];

/** Refuses or hangs up when the text asks for it, so failures can be compared too. */
function reply(request: CliRequest): object | null {
	const params = request.params as { text?: string; content?: string; subject?: string };
	const body = params.text ?? params.content ?? "";
	if (body.includes("HANG UP")) return null;
	if (body.includes("NO SUCH TASK")) return { ok: false, error: "Task not found" };
	if (params.subject === "coordinator") return { ok: false, error: COORDINATOR_ERROR };
	if (request.method === "note.add") return { ok: true, data: { id: TASK_ID, notes: [{ id: "99999999-0000", content: body }] } };
	if (request.method === "task.show") return { ok: true, data: { id: TASK_ID, seq: 7, title: "Sample task", status: "in-progress", overview: "An overview", description: "Line one\nLine two" } };
	return { ok: true, data: { taskId: TASK_ID, status: "held", messageId: "m-1" } };
}

beforeAll(async () => {
	home = realpathSync(mkdtempSync(join(process.env.DEV3_TEST_ROOT!, "claude-tools-")));
	worktree = join(home, "worktrees/sample-project/aabbccdd/worktree");
	bin = join(home, "bin");
	for (const dir of [worktree, bin, join(home, "data/sample-project")]) mkdirSync(dir, { recursive: true });
	writeFileSync(join(home, "projects.json"), JSON.stringify([{ id: PROJECT_ID, name: "sample", path: "/sample/project" }]));
	writeFileSync(join(home, "data/sample-project/tasks.json"), JSON.stringify([{ id: TASK_ID, seq: 7, title: "Sample task", status: "in-progress", worktreePath: worktree }]));
	writeFileSync(join(bin, "dev3"), `#!/bin/sh\nexec bun ${JSON.stringify(MAIN)} "$@"\n`);
	chmodSync(join(bin, "dev3"), 0o755);

	const sockets = process.env.DEV3_TEST_SOCKET_ROOT!;
	mkdirSync(sockets, { recursive: true });
	socketPath = join(sockets, "tools.sock");
	server = createServer((connection) => {
		let buffer = "";
		connection.on("error", () => {});
		connection.on("data", (chunk) => {
			buffer += chunk.toString();
			if (!buffer.includes("\n")) return;
			const request = JSON.parse(buffer.slice(0, buffer.indexOf("\n"))) as CliRequest;
			received.push(request);
			const answer = reply(request);
			if (answer) connection.end(`${JSON.stringify({ id: request.id, ...answer })}\n`);
			else connection.destroy();
		});
	});
	await new Promise<void>((done) => server.listen(socketPath, done));
});

afterAll(() => {
	server.close();
	rmSync(home, { recursive: true, force: true });
	rmSync(socketPath, { force: true });
});

function execute(argv: string[], options: { env?: Record<string, string>; stdin?: string } = {}): Promise<ProcessAnswer> {
	return new Promise((done, fail) => {
		const child = spawn(argv[0], argv.slice(1), {
			cwd: worktree,
			env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, DEV3_HOME: home, DEV3_CLI_SOCKET: socketPath, DEV3_TASK_ID: TASK_ID, DEV3_AGENT_PROOF: "synthetic-proof", ...options.env },
		});
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
		child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
		child.on("error", fail).on("close", (exitCode) => done({ exitCode, stdout, stderr }));
		child.stdin.on("error", () => {}).end(options.stdin ?? "");
	});
}

/** One POSIX word. Written apart from the tool's own quoting, which is under test. */
const word = (value: string) => `'${value.split("'").join(`'"'"'`)}'`;

const PEER = { task: "seq:12", subject: "Build is green" };
const message = (input: Record<string, string>) => `dev3 message --json --task ${input.task}${input.remind_me_in ? ` --remind-me-in ${input.remind_me_in}` : ""} --subject ${word(input.subject)} ${word(input.text)}`;
const note = (input: { text: string }) => `dev3 note add ${word(input.text)}`;
type Case = [name: string, tool: ClaudeTool, input: Record<string, string | boolean>, bash: string];
const send = (name: string, extra: Record<string, string>): Case => [name, "send_message", { ...PEER, ...extra }, message({ ...PEER, ...extra } as never)];
const add = (name: string, text: string): Case => [name, "add_note", { text }, note({ text })];

const CASES: Case[] = [
	["read, short", "read_task", {}, "dev3 current --brief"],
	["read, full", "read_task", { full: true }, "dev3 current"],
	add("note, plain", "Root cause found"),
	add("note, Unicode", "Причина найдена: café, 日本語, 👩‍💻"),
	add("note, apostrophes", "it's the app's lock"),
	add("note, double quotes", 'set "retry" to "3"'),
	add("note, backticks and dollars", "run `date` with $HOME and $(whoami)"),
	add("note, multiline", "first\n\n- second\n\tthird"),
	add("note, backslashes", "C:\\temp\\new \\n stays"),
	add("note, 20 KB", "0123456789".repeat(2_000)),
	add("note, refused by the app", "NO SUCH TASK"),
	send("message, plain", { text: "done" }),
	send("message, Unicode", { text: "Готово ✅ 完了", subject: "Сборка зелёная" }),
	send("message, both quotes", { text: `she said "it's fine"` }),
	send("message, shell syntax", { text: "a && b; c | d > e `f` $(g) ${H} !x *" }),
	send("message, multiline", { text: "one\ntwo\n\nthree 'four'\n" }),
	send("message, heredoc marker", { text: "cat <<'EOF'\nbody\nEOF\nafter" }),
	send("message, reminder", { text: "please check", remind_me_in: "1h" }),
	send("message, no reminder wanted", { text: "for your information", remind_me_in: "never" }),
	send("message, bad reminder", { text: "x", remind_me_in: "soon" }),
	send("message, coordinator without a choice", { text: "x", subject: "coordinator" }),
	send("message, subject too long", { text: "x", subject: "s".repeat(81) }),
	send("message, over the limit", { text: "x".repeat(80_001) }),
	send("message, unknown task", { text: "NO SUCH TASK" }),
	send("message, answer lost", { text: "HANG UP" }),
];

/** What the app got, without what differs between any two processes. */
const seen = () => received.map(({ method, params }) => ({ method, params: { ...(params as object), sourcePid: undefined } }));

// Unix sockets and /bin/bash: the CLI's Windows transport has its own suites.
describe.skipIf(process.platform === "win32")("a dev3 tool and the same Bash command", () => {
	it("covers at least 20 pairs", () => expect(CASES.length).toBeGreaterThanOrEqual(20));

	it.each(CASES)("%s", async (_name, tool, input, bash) => {
		received = [];
		const shell = await execute(["/bin/bash", "-c", bash]);
		const viaBash = seen();
		received = [];
		let ran: ProcessAnswer | undefined;
		const engine = claudeModEngine({ cli: join(bin, "dev3"), dev3Home: home, run: async ({ argv, env, stdin }) => (ran = await execute(argv, { env, stdin })) });
		const answer = await engine.call(tool, input);

		expect(seen()).toEqual(viaBash);
		expect(ran!.exitCode).toBe(shell.exitCode);
		expect(ran!.stdout).toBe(shell.stdout);
		expect(answer.deny === undefined).toBe(shell.exitCode === 0);
		if (viaBash.length > 0 && tool !== "read_task") expect(viaBash[0].params).toMatchObject({ sourceTaskId: TASK_ID });
		if (tool === "send_message" && viaBash.length > 0) expect(viaBash[0].params).toMatchObject({ sourceDev3Proof: "synthetic-proof" });
	});

	it.each([["@/etc/hosts"], ["@@name"], ["-"], ["--json"]])("keeps the text %s, which the CLI alone reads as something else", async (text) => {
		received = [];
		const engine = claudeModEngine({ cli: join(bin, "dev3"), dev3Home: home, run: ({ argv, env, stdin }) => execute(argv, { env, stdin }) });
		expect((await engine.call("add_note", { text })).result).toContain("Added note");
		expect(received.map(({ params }) => (params as { content: string }).content)).toEqual([text]);
	});
});
