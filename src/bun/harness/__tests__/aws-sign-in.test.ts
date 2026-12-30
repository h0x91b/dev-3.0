import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readAwsSignInOutput } from "../../../shared/aws-sign-in";
import { type AwsSignInDeps, AwsSignIns } from "../aws-sign-in";

const CONFIG = `
[profile bedrock]
sso_session = corp
[profile "role"] ; quoted, as the AWS CLI accepts it
source_profile = bedrock
role_arn = arn:aws:iam::111111111111:role/x
[profile other]
sso_session = elsewhere
[profile static]
region = us-west-2
[sso-session corp]
sso_start_url = https://corp.invalid/start
`;
const DEVICE = "Browser will not be automatically opened.\nPlease visit the following URL:\n\nhttps://corp.invalid/device\n\nThen enter the code:\n\nABCD-EFGH\n\nAlternatively:\nhttps://corp.invalid/device?user_code=ABCD-EFGH\n";

let home: string;
beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "dev3-aws-sign-in-"));
	mkdirSync(join(home, ".aws"));
	writeFileSync(join(home, ".aws", "config"), CONFIG);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** Accounts are named after their profile. Each started `aws` prints what it is told and ends when the test says so. */
function signIns(over: Partial<AwsSignInDeps> = {}) {
	const started: { command: string[]; print: (text: string) => void; end: (exit: number) => void; killed: boolean }[] = [];
	const resumed: string[] = [];
	const host = new AwsSignIns({
		profile: (accountId) => ({ name: accountId }),
		findCli: async () => "/bin/aws",
		spawn: (command) => {
			let out!: ReadableStreamDefaultController<Uint8Array>;
			const stdout = new ReadableStream<Uint8Array>({ start: (controller) => void (out = controller) });
			const stderr = new ReadableStream<Uint8Array>({ start: (controller) => controller.close() });
			let exit!: (code: number) => void;
			const exited = new Promise<number>((resolve) => (exit = resolve));
			const run = { command, killed: false, print: (text: string) => out.enqueue(new TextEncoder().encode(text)), end: (code: number) => (out.close(), exit(code)) };
			started.push(run);
			return { stdout, stderr, exited, kill: () => ((run.killed = true), run.end(143)) };
		},
		resume: async ({ taskId }) => resumed.push(taskId) > 0,
		changed: () => {},
		hasBrowser: () => true,
		userIdleSeconds: async () => 3,
		home,
		...over,
	});
	return { host, started, resumed };
}
const chat = (taskId: string) => ({ projectId: "p1", taskId, runId: `run-${taskId}` });

describe("signing in to AWS for chats whose session ended", () => {
	it("opens one sign-in for every chat on the session, and lets only those go on once it succeeds", async () => {
		const { host, started, resumed } = signIns();
		await host.sessionEnded(chat("a"), "bedrock", false);
		await host.sessionEnded(chat("b"), "role", false);
		await host.sessionEnded(chat("c"), "other", false);
		expect(started.map(({ command }) => command)).toEqual([["/bin/aws", "sso", "login", "--profile", "bedrock"], ["/bin/aws", "sso", "login", "--profile", "other"]]);
		started[0].end(0);
		await vi.waitFor(() => expect(resumed).toEqual(["a", "b"]));
		expect(host.state("bedrock", "run-a")).toBeNull();
		expect(host.state("other", "run-c")).toMatchObject({ phase: "running" });
	});

	it("keeps siblings and the parent waiting independently, and resumes only the right session after cancel and device sign-in", async () => {
		const resumed: string[] = [];
		const { host, started } = signIns({ resume: async (target) => { resumed.push(target.subagent ? target.runId : `chat:${target.runId}`); return true; } });
		const parent = chat("same-task");
		const child = { ...parent, runId: "child-one", subagent: true as const };
		const sibling = { ...child, runId: "child-two" };
		await host.sessionEnded(parent, "other", false);
		await host.sessionEnded(child, "role", false);
		expect(started[1].command).toEqual(["/bin/aws", "sso", "login", "--profile", "bedrock"]);
		host.cancel("role");
		await host.sessionEnded(sibling, "bedrock", false);
		expect(started).toHaveLength(2);
		expect(started[1].killed).toBe(true);
		await host.start(child, "role", false);
		expect(started[2].command).toEqual(["/bin/aws", "sso", "login", "--profile", "bedrock", "--no-browser", "--use-device-code"]);
		started[2].print(DEVICE);
		await vi.waitFor(() => expect(host.state("bedrock", child.runId)).toMatchObject({ onHost: false, code: "ABCD-EFGH" }));
		started[2].end(0);
		await vi.waitFor(() => expect(resumed).toEqual(["child-one", "child-two"]));
		expect([host.justSignedIn("role"), host.justSignedIn("other")]).toEqual([true, false]);
		started[0].end(0);
		await vi.waitFor(() => expect(resumed).toEqual(["child-one", "child-two", `chat:${parent.runId}`]));
	});

	it("ends a sign-in once the last one waiting for it was stopped, and not before", async () => {
		const { host, started } = signIns();
		const one = { ...chat("a"), runId: "one", subagent: true as const };
		const two = { ...one, runId: "two" };
		await host.sessionEnded(one, "bedrock", false);
		await host.sessionEnded(two, "role", false);
		host.forget(one);
		expect(started[0].killed).toBe(false);
		host.forget(two);
		expect(started[0].killed).toBe(true);
	});

	it("tells an ended subagent that a sign-in worked, and never keeps a later one open for it", async () => {
		const { host, started, resumed } = signIns();
		const ended = { ...chat("a"), runId: "ended", subagent: true as const };
		const live = { ...ended, runId: "live" };
		const state = () => host.state("bedrock", ended.runId, endedAt);
		const endedAt = Date.now();
		await host.start(ended, "bedrock", true, true);
		started[0].end(1);
		await vi.waitFor(() => expect(state()).toEqual({ phase: "failed", error: "failed" }));
		await host.start(live, "bedrock", true);
		host.forget(live);
		expect(started[1].killed).toBe(true);
		// Its own running sign-in stays when somebody else's wait ends.
		await host.start(ended, "bedrock", true, true);
		await host.start(live, "bedrock", true);
		host.forget(live);
		expect(started[2].killed).toBe(false);
		started[2].end(0);
		await vi.waitFor(() => expect(state()).toEqual({ phase: "signed-in" }));
		expect(host.state("bedrock", ended.runId, Date.now() + 1)).toBeNull();
		expect(resumed).toEqual([]);
		// The session ran out again hours later, with nobody there to open a page for.
		const later = vi.spyOn(Date, "now").mockReturnValue(endedAt + 8 * 3_600_000);
		await host.sessionEnded(live, "bedrock", true);
		later.mockRestore();
		expect(state()).toBeNull();
		// A subagent that went on after a sign-in and failed at once is no late failure either.
		await host.start(live, "bedrock", true);
		started[3].end(0);
		await vi.waitFor(() => expect(state()).toEqual({ phase: "signed-in" }));
		await host.sessionEnded(live, "bedrock", true);
		expect(state()).toBeNull();
	});

	it("opens no window by itself for a chat that failed again, for nobody at the computer, or where dev3 has no browser", async () => {
		const { host, started } = signIns();
		await host.sessionEnded(chat("a"), "bedrock", true);
		const away = signIns({ userIdleSeconds: async () => 3_600 });
		await away.host.sessionEnded(chat("a"), "bedrock", false);
		const headless = signIns({ hasBrowser: () => false });
		await headless.host.sessionEnded(chat("a"), "bedrock", false);
		expect([started, away.started, headless.started]).toEqual([[], [], []]);
	});

	it("gives another device a link and a code, also with an AWS CLI that knows no device flag", async () => {
		const { host, started, resumed } = signIns();
		await host.start(chat("a"), "bedrock", false);
		expect(started[0].command.slice(-2)).toEqual(["--no-browser", "--use-device-code"]);
		started[0].print("Unknown options: --use-device-code\n");
		started[0].end(252);
		await vi.waitFor(() => expect(started).toHaveLength(2));
		expect(started[1].command.slice(-1)).toEqual(["--no-browser"]);
		started[1].print(DEVICE);
		await vi.waitFor(() => expect(host.state("bedrock", "run-a")).toEqual({ phase: "running", onHost: false, url: "https://corp.invalid/device?user_code=ABCD-EFGH", code: "ABCD-EFGH" }));
		started[1].end(0);
		await vi.waitFor(() => expect(resumed).toEqual(["a"]));
	});

	it("sends nothing after a cancel, a failure or a sign-in nobody finished", async () => {
		const { host, started, resumed } = signIns({ limitMs: 20 });
		await host.start(chat("a"), "bedrock", true);
		host.cancel("bedrock");
		expect(started[0].killed).toBe(true);
		expect(host.state("bedrock", "run-a")).toBeNull();
		await host.start(chat("a"), "bedrock", true);
		started[1].end(1);
		await vi.waitFor(() => expect(host.state("bedrock", "run-a")).toEqual({ phase: "failed", error: "failed" }));
		await host.start(chat("a"), "bedrock", true);
		await vi.waitFor(() => expect(host.state("bedrock", "run-a")).toEqual({ phase: "failed", error: "timeout" }));
		expect(started[2].killed).toBe(true);
		await host.start(chat("a"), "static", true);
		expect(host.state("static", "run-a")).toEqual({ phase: "failed", error: "no-sso-profile" });
		expect(started).toHaveLength(3);
		expect(resumed).toEqual([]);
	});

	it("starts no second attempt after a cancel, and opens none by itself for the next chat", async () => {
		const { host, started } = signIns();
		await host.start(chat("a"), "bedrock", false);
		started[0].print("Unknown options: --use-device-code\n");
		host.cancel("bedrock");
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(started).toHaveLength(1);
		await host.sessionEnded(chat("b"), "bedrock", false);
		expect(started).toHaveLength(1);
		await host.start(chat("b"), "bedrock", true);
		expect(started).toHaveLength(2);
	});

	it("opens one page, not one per chat, when the sign-in it opened by itself fails or times out, until a click", async () => {
		for (const [error, limitMs] of [["failed", undefined], ["timeout", 20]] as const) {
			const { host, started } = signIns({ limitMs });
			await host.sessionEnded(chat("a"), "bedrock", false);
			if (error === "failed") started[0].end(1);
			await vi.waitFor(() => expect(host.state("bedrock", "run-a")).toEqual({ phase: "failed", error }));
			for (const next of ["b", "c", "a"]) await host.sessionEnded(chat(next), "role", false);
			expect(started).toHaveLength(1);
			// The reply it was for keeps the reason; no sign-in failed for the others.
			expect([host.state("bedrock", "run-a"), host.state("role", "run-b")]).toEqual([{ phase: "failed", error }, null]);
			await host.start(chat("b"), "bedrock", true);
			expect(started).toHaveLength(2);
		}
	});

	it("goes on when the command ended though the browser it opened still holds its output", async () => {
		const { host, resumed } = signIns({ spawn: () => ({ stdout: new ReadableStream(), stderr: new ReadableStream(), exited: Promise.resolve(0), kill: () => {} }) });
		await host.start(chat("a"), "bedrock", true);
		await vi.waitFor(() => expect(resumed).toEqual(["a"]), { timeout: 3_000 });
	});

	it("opens nothing after a cancel that came while it checked for the user, and forgets an old failure", async () => {
		let answer!: (seconds: number) => void;
		const { host, started } = signIns({ userIdleSeconds: () => new Promise((resolve) => (answer = resolve)) });
		await host.start(chat("a"), "bedrock", true);
		const next = host.sessionEnded(chat("b"), "bedrock", false);
		host.cancel("bedrock");
		answer(3);
		await next;
		expect(started).toHaveLength(1);
		await host.start(chat("a"), "bedrock", true);
		started[1].end(1);
		await vi.waitFor(() => expect(host.state("bedrock", "run-a")).toMatchObject({ phase: "failed" }));
		await host.sessionEnded({ ...chat("a"), runId: "run-a2" }, "bedrock", true);
		expect(host.state("bedrock", "run-a2")).toBeNull();
	});

	it("offers only the sign-in's own link, not one named in another notice", () => {
		expect(readAwsSignInOutput(`${DEVICE}InsecureRequestWarning, see: https://example.org/usage.html\n`).url).toBe("https://corp.invalid/device?user_code=ABCD-EFGH");
	});
});
