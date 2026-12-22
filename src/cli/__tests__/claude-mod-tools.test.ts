import { describe, expect, it } from "vitest";
import { mergeClaudeHooks } from "../../shared/agent-hooks";
import { CLAUDE_TOOL_SPECS, claudeToolsFor, claudeToolsSource } from "../../shared/claude-mod-tools";
import { parseArgs, resolveFileArgs } from "../args";
import { ALL_TOOLS, claudeModEngine } from "./fixtures/claude-tools-engine";

const PEER = { task: "seq:12", subject: "Build is green", text: "done" };
const WRITES = [["add_note", { text: "n" }], ["send_message", PEER]] as const;
const CALLS = [["read_task", {}], ...WRITES] as const;

describe("which tools a launch gets", () => {
	it("is none unless asked for, only the reading one then, and none in a foreign-code task", () => {
		expect(claudeToolsFor({})).toEqual([]);
		expect(claudeToolsFor({ pilot: false })).toEqual([]);
		expect(claudeToolsFor({ pilot: true })).toEqual(["read_task"]);
		expect(claudeToolsFor({ pilot: true, foreignCode: true })).toEqual([]);
	});

	it("adds nothing to the mod without tools", () => {
		expect(claudeToolsSource({ modName: "m", cli: "/c", dev3Home: "/h", tools: [] })).toEqual({ functions: "", hooks: "", atStart: "" });
	});

	it("registers and serves only the tools it was given, in an interactive session", async () => {
		const read = claudeModEngine({ tools: ["read_task"] });
		await read.start();
		expect(read.registered.map((spec) => spec.name)).toEqual(["read_task"]);
		expect([...read.hooks.keys()]).toEqual(["tool.run:mcp__dev3-inbox__read_task", "session.start:"]);
		const headless = claudeModEngine();
		await headless.start(false);
		expect(headless.registered).toEqual([]);
	});

	it("never hooks a permission event, so it cannot answer one", () => {
		for (const key of claudeModEngine().hooks.keys()) expect(key).toMatch(/^(tool\.run:mcp__dev3-inbox__|session\.start:)/);
		expect(Object.values(claudeToolsSource({ modName: "m", cli: "/c", dev3Home: "/h", tools: ALL_TOOLS })).join("\n")).not.toMatch(/tool\.call|consent:|asUser|PermissionRequest/);
	});
});

describe("a tool does nothing that Bash may not", () => {
	it.each(["ask", "deny", "surprise"])("refuses when the check of the Bash command says %s", async (decision) => {
		for (const [tool, input] of CALLS) {
			const engine = claudeModEngine({ check: () => decision });
			expect((await engine.call(tool, input)).deny).toContain("Nothing was done");
			expect(engine.ran).toEqual([]);
		}
	});

	it("asks about the whole command, in both spellings, and one refusal is enough", async () => {
		const engine = claudeModEngine({ check: (command) => (command.startsWith("dev3 ") ? "allow" : "deny") });
		expect((await engine.call("send_message", { ...PEER, text: "it's $HOME" })).deny).toBeDefined();
		expect(engine.checked[0]).toBe("dev3 message --task seq:12 --subject 'Build is green' 'it'\\''s $HOME'");
		expect(engine.checked[1]).toContain("dev3 message --task seq:12");
		expect(engine.ran).toEqual([]);
	});

	it.each([undefined, "", "*", "Bash", "Bash|Edit", "^B", "("])("steps back when somebody's PreToolUse hook covers Bash (matcher %s)", async (matcher) => {
		const engine = claudeModEngine({ settings: { hooks: { PreToolUse: [{ matcher, hooks: [{ type: "command", command: "/x/guard.sh" }] }] } } });
		await engine.start();
		expect(engine.registered).toEqual([]);
		for (const [tool, input] of CALLS) expect((await engine.call(tool, input)).deny).toContain("PreToolUse");
		expect(engine.ran).toEqual([]);
	});

	it("does not count dev3's own hooks or a hook on other tools", async () => {
		const own = mergeClaudeHooks({}, { fileLeases: true }) as { hooks: { PreToolUse: unknown[] } };
		const engine = claudeModEngine({ settings: { hooks: { PreToolUse: [...own.hooks.PreToolUse, { matcher: "Edit|Write", hooks: [{ type: "command", command: "/x/lint.sh" }] }] } } });
		await engine.start();
		expect(engine.registered).toHaveLength(3);
		expect((await engine.call("read_task", {})).result).toBe("ok");
	});

	it("refuses without Bash in the session and in a subagent", async () => {
		const engine = claudeModEngine({ offered: ["Read"] });
		expect((await engine.call("read_task", {})).deny).toContain("Bash is not available");
		const sub = claudeModEngine();
		expect((await sub.call("read_task", {}, { agentId: "a1" })).deny).toContain("main conversation");
		expect([...engine.ran, ...sub.ran]).toEqual([]);
	});

	it("stays in Claude's sandbox when the session has one", async () => {
		const boxed = claudeModEngine({ settings: { sandbox: { enabled: true } } });
		await boxed.call("read_task", {});
		expect(boxed.ran[0].sandbox).toBe(true);
		const open = claudeModEngine();
		await open.call("read_task", {});
		expect(open.ran[0]).not.toHaveProperty("sandbox");
	});

	it("refuses when Claude cannot say", async () => {
		const engine = claudeModEngine({ check: () => { throw new Error("no answer"); } });
		expect((await engine.call("read_task", {})).deny).toBeDefined();
		expect(engine.ran).toEqual([]);
	});
});

describe("what the CLI is given", () => {
	/** As main.ts reads it. */
	const parsed = (argv: string[], from: number) => resolveFileArgs(parseArgs(argv.slice(from)));

	it("passes free text on stdin and never in the process list", async () => {
		const engine = claudeModEngine();
		await engine.call("add_note", { text: "secret-ish\nbody" });
		await engine.call("send_message", { ...PEER, text: "@/etc/hosts" });
		expect(engine.ran.map((run) => run.stdin)).toEqual(["secret-ish\nbody", "@/etc/hosts"]);
		expect(engine.ran.flatMap((run) => run.argv).join(" ")).not.toMatch(/secret-ish|hosts/);
	});

	it.each(["@/etc/hosts", "@@x", "--task=seq:1", "-", "a 'b' \"c\" `d` $(e) $F \\g", "Готово ✅"])("keeps the subject %s as it is", async (subject) => {
		const engine = claudeModEngine();
		await engine.call("send_message", { ...PEER, subject });
		expect(parsed(engine.ran[0].argv, 2)).toMatchObject({ flags: { task: "seq:12", subject, message: "-" }, positional: [] });
	});

	it("carries the coordinator's reminder choice, and leaves it out when none was made", async () => {
		const engine = claudeModEngine();
		await engine.call("send_message", { ...PEER, remind_me_in: "never", agent: "h1", project: "p1" });
		await engine.call("send_message", PEER);
		expect(parsed(engine.ran[0].argv, 2).flags).toMatchObject({ "remind-me-in": "never", agent: "h1", project: "p1" });
		expect(engine.ran[1].argv.join(" ")).not.toContain("remind");
	});

	it("shows the app's refusal of a coordinator without that choice", async () => {
		const engine = claudeModEngine({ run: () => ({ exitCode: 3, stdout: "", stderr: "A coordinator's message to another task needs --remind-me-in <duration|never>." }) });
		expect((await engine.call("send_message", PEER)).deny).toMatch(/code 3\n.*--remind-me-in/s);
	});

	it.each([
		["send_message", { subject: "s", text: "t" }, "task is required"],
		["send_message", { ...PEER, text: "  " }, "text is required"],
		["send_message", { ...PEER, in: "30m" }, "unknown field in"],
		["send_message", { ...PEER, subject: "a\0b" }, "NUL"],
		["add_note", { text: 5 }, "text is required"],
		["read_task", { full: "yes" }, "full must be a boolean"],
	] as const)("refuses %s %j before it runs anything", async (tool, input, why) => {
		const engine = claudeModEngine();
		expect((await engine.call(tool, input)).deny).toContain(why);
		expect([...engine.checked, ...engine.ran]).toEqual([]);
	});
});

describe("nothing is sent twice", () => {
	const lost = [
		["an unconfirmed send", () => ({ exitCode: 11, stdout: "", stderr: "" })],
		["a killed child", () => ({ exitCode: null, stdout: "", stderr: "" })],
		["a timeout", () => { throw new Error("timed out"); }],
	] as const;

	it.each(lost)("after %s the same call is refused, another one is not", async (_name, run) => {
		for (const [tool, input] of WRITES) {
			const engine = claudeModEngine({ run });
			expect((await engine.call(tool, input)).deny).toContain("Do not send it again");
			expect((await engine.call(tool, input)).deny).toContain("Do not send it again");
			expect(engine.ran).toHaveLength(1);
			await engine.call(tool, { ...input, text: "other" });
			expect(engine.ran).toHaveLength(2);
		}
	});

	it("runs one of two identical calls made at once, and allows a retry after a clear failure", async () => {
		const engine = claudeModEngine({ run: async () => ({ exitCode: 1, stdout: "", stderr: "no such task" }) });
		const both = await Promise.all([engine.call("send_message", PEER), engine.call("send_message", PEER)]);
		expect(both.filter((answer) => answer.deny?.includes("no such task"))).toHaveLength(1);
		expect(engine.ran).toHaveLength(1);
		await engine.call("send_message", PEER);
		expect(engine.ran).toHaveLength(2);
	});
});

describe("what it costs the conversation", () => {
	it("keeps the offered tool under 100 tokens and all three under 500, at 3 characters a token", () => {
		const tokens = (names: readonly (keyof typeof CLAUDE_TOOL_SPECS)[]) => Math.ceil(JSON.stringify(names.map((name) => {
			const { name: short, description, inputSchema } = CLAUDE_TOOL_SPECS[name];
			return { name: `mcp__dev3-inbox__${short}`, description, input_schema: inputSchema };
		})).length / 3);
		expect(tokens(claudeToolsFor({ pilot: true }))).toBeLessThan(100);
		expect(tokens(ALL_TOOLS)).toBeLessThan(500);
	});

	it("cuts a very long answer and says so", async () => {
		const engine = claudeModEngine({ run: () => ({ exitCode: 0, stdout: "x".repeat(40_000), stderr: "" }) });
		const { result } = await engine.call("read_task", { full: true });
		expect(result!.length).toBeLessThan(30_100);
		expect(result).toContain("[cut:");
	});
});
