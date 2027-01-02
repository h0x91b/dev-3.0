import { describe, expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";

interface Step { outcome: string; lastText: string | null; tools: string[]; named: boolean }
type Out = Record<"none" | "read" | "closed" | "reopened" | "gated", Step> & { worker: boolean; scout: boolean; reviewer: string[]; calls: unknown[] };

const output = scenariosInMemory(["read-terminal"]);

describe("dev3 Agent reads its task's terminal", () => {
	const out = () => output<Out>("read-terminal");

	it("adds not one word to the context while the task has no terminal", () => {
		expect(out().none.tools).not.toContain("read_terminal");
		expect(out().none.named).toBe(false);
		expect(out().closed.tools).not.toContain("read_terminal");
	});

	it("reads through the host, and has the tool back once a terminal opens again", () => {
		expect(out().read.lastText).toBe("terminal got: 3 tests passed");
		expect(out().reopened.tools).toContain("read_terminal");
		expect(out().reopened.lastText).toMatch(/^terminal got: Not read: no tab 9$/m);
		expect(out().calls).toEqual([{ tab: "2", lines: 5 }, { tab: "9" }, { lines: 5 }]);
	});

	it("lets the reviewer run checks without edit, write or terminal access", () => {
		expect(out().reviewer).toEqual(expect.arrayContaining(["read", "bash"]));
		for (const name of ["edit", "write", "read_terminal"]) expect(out().reviewer).not.toContain(name);
	});

	it("waits for no approval, and is a worker's tool but never a scout's", () => {
		expect(out().gated).toMatchObject({ outcome: "settled", lastText: "terminal got: 3 tests passed" });
		expect([out().worker, out().scout]).toEqual([true, false]);
	});
});
