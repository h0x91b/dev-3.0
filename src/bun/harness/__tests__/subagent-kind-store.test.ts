import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type SubagentKind, type SubagentKindInput } from "../../../shared/harness-subagent-kinds";
import { addKindProposal, readKindProposals, settleKindProposal } from "../subagent-kind-proposals";
import { readSubagentKinds, removeSubagentKind, saveSubagentKind } from "../subagent-kind-store";

let dir: string;
let file: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "kinds-"));
	file = join(dir, "kinds.json");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const input = (name = "Reviewer", more: Partial<SubagentKindInput> = {}): SubagentKindInput => ({ name, when: "Reviews a change.", access: "read", instructions: "Look for bugs.", choice: null, projectId: null, ...more });
const add = async (name?: string, more?: Partial<SubagentKindInput>): Promise<SubagentKind> => {
	const saved = await saveSubagentKind(input(name, more), {}, file);
	if (!saved.ok) throw new Error(JSON.stringify(saved));
	return saved.kind;
};
const names = () => {
	const list = readSubagentKinds(file);
	return list.status === "ok" ? list.kinds.map((kind) => kind.name) : list.status;
};
const stored = () => JSON.parse(readFileSync(file, "utf8"));

describe("the user's own subagents", () => {
	it("does not overwrite what another window saved meanwhile", async () => {
		const { id, revision } = await add();
		await saveSubagentKind(input("First"), { edit: { id, revision } }, file);
		expect(await saveSubagentKind(input("Second"), { edit: { id, revision } }, file)).toMatchObject({ ok: false, reason: "changed", kind: { name: "First" } });
		expect(names()).toEqual(["First"]);
	});

	it("loses nothing when two are saved at once, and gives one name once", async () => {
		await Promise.all([add("One"), add("Two")]);
		const same = await Promise.all([saveSubagentKind(input("Test writer"), {}, file), saveSubagentKind(input("test-writer"), {}, file)]);
		expect(same.filter((saved) => saved.ok)).toHaveLength(1);
		expect(names()).toHaveLength(3);
	});

	it.each(["{", '{"kinds":[{"name":"no id"}]}'])("never writes over a file it cannot read: %s", async (text) => {
		writeFileSync(file, text);
		expect(readSubagentKinds(file)).toEqual({ status: "damaged" });
		expect(await saveSubagentKind(input(), {}, file)).toEqual({ ok: false, reason: "damaged" });
		expect(await removeSubagentKind("x", file)).toEqual({ ok: false, reason: "damaged" });
		expect(readFileSync(file, "utf8")).toBe(text);
	});

	it("keeps what a newer dev3 wrote, and never offers it as one it can start", async () => {
		const newer = { id: "n", name: "Runner", access: "shell", extra: { a: 1 } };
		writeFileSync(file, JSON.stringify({ version: 9, kinds: [newer] }));
		expect(readSubagentKinds(file)).toEqual({ status: "ok", kinds: [], unknown: [{ id: "n", name: "Runner" }] });
		const { id, revision } = await add();
		expect(stored()).toMatchObject({ version: 9, kinds: [newer, { id }] });
		writeFileSync(file, JSON.stringify({ kinds: stored().kinds.map((kind: object) => ({ ...kind, later: true })) }));
		await saveSubagentKind(input("Critic"), { edit: { id, revision } }, file);
		expect(stored().kinds[1]).toMatchObject({ name: "Critic", later: true });
	});
});

describe("a proposed subagent", () => {
	it("waits on disk and is saved once, however often the user clicks", async () => {
		const proposal = await addKindProposal(dir, input());
		if (!proposal) throw new Error("not shown");
		const click = () => settleKindProposal(dir, proposal.id, ({ input: shown }) => saveSubagentKind(shown, {}, file));
		const results = await Promise.all([click(), click()]);
		expect(results.filter(Boolean)).toHaveLength(1);
		expect(names()).toEqual(["Reviewer"]);
		expect(readKindProposals(dir)).toEqual([]);
		expect(existsSync(join(dir, "subagent-proposals.json"))).toBe(false);
	});
});
