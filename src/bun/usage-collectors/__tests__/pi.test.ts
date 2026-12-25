import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { newUsageState } from "../../rpc-handlers/agent-usage-parse";
import { collectPiUsage, piSessionRoots } from "../pi";

let home: string;
const at = Date.parse("2026-10-25T12:00:00Z");
const usage = (input: number, output: number, extra: Record<string, unknown> = {}) => ({
	input, output, cacheRead: 0, cacheWrite: 0, totalTokens: input + output,
	cost: { input: 9, output: 9, cacheRead: 0, cacheWrite: 0, total: 18 }, ...extra,
});
const assistant = (id: string, model: string, u: unknown, extra: Record<string, unknown> = {}) => ({
	type: "message", id, parentId: null, timestamp: new Date(at).toISOString(),
	message: { role: "assistant", content: [{ type: "text", text: "private answer" }], provider: "anthropic", api: "anthropic-messages", model, usage: u, timestamp: at, ...extra },
});
const header = (id: string) => ({ type: "session", version: 3, id, timestamp: new Date(at).toISOString(), cwd: "/private/repo" });

function write(path: string, rows: unknown[], tail = ""): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, rows.map((row) => JSON.stringify(row)).join("\n") + "\n" + tail);
}
const sessions = (root = join(home, ".pi", "agent")) => join(root, "sessions", "--private-repo--");

beforeEach(() => { home = mkdtempSync(join(tmpdir(), "dev3-pi-usage-")); });
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("collectPiUsage (pi)", () => {
	it("counts a forked or branch-extracted copy of a response once", () => {
		const shared = assistant("e1", "claude-sonnet-4-6", usage(100, 10));
		write(join(sessions(), "original.jsonl"), [header("s1"), shared]);
		write(join(sessions(), "fork.jsonl"), [{ ...header("s2"), parentSession: "original.jsonl" }, { ...shared, parentId: "x" },
			assistant("e2", "claude-sonnet-4-6", usage(5, 5))]);
		const state = newUsageState();
		collectPiUsage(state, "pi", piSessionRoots("pi", home, []));
		expect(state.records.size).toBe(2);
	});
});

describe("collectPiUsage (omp)", () => {
	const ompSessions = (root = join(home, ".omp", "agent")) => join(root, "sessions", "--private-repo--");

	it("deduplicates a copied response across the default, XDG and account stores", () => {
		const xdg = join(home, "xdg");
		const account = join(home, "accounts", "omp", "one");
		const row = assistant("e1", "gpt-5.4", usage(1, 1));
		write(join(ompSessions(), "a.jsonl"), [row]);
		write(join(xdg, "omp", "sessions", "--private-repo--", "a.jsonl"), [row]);
		write(join(ompSessions(account), "b.jsonl"), [row, assistant("e2", "gpt-5.4", usage(2, 2))]);
		const state = newUsageState();
		collectPiUsage(state, "omp", piSessionRoots("omp", home, [account], { XDG_DATA_HOME: xdg }));
		expect(state.records.size).toBe(2);
	});
});
