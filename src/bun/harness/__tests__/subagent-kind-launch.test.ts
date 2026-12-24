import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { SubagentKind, SubagentKindList } from "../../../shared/harness-subagent-kinds";
import { keepStartedKind, kindInstructions, namedSubagent, readStartedKind } from "../subagent-kind-launch";

const kind = (more: Partial<SubagentKind> = {}): SubagentKind => ({ id: "k", name: "Reviewer", when: "Reviews.", access: "read", instructions: "Look for bugs.", choice: null, projectId: null, revision: 1, updatedAt: "", ...more });
const have = (...kinds: SubagentKind[]) => (): SubagentKindList => ({ status: "ok", kinds, unknown: [] });
const named = (name: string, list: () => SubagentKindList, before?: SubagentKind | null) => namedSubagent(name, { list, projectId: "p", before });

describe("namedSubagent", () => {
	it.each(["worker", "Scout", "VISION"])("takes the built-in %s without reading the user's list", (name) => {
		const list = vi.fn();
		expect(named(name, list)).toEqual({ ok: true, role: name.toLowerCase() });
		expect(list).not.toHaveBeenCalled();
	});

	it.each([["read", "scout"], ["images", "vision"], ["write", "worker"]] as const)("runs %s access as %s", (access, role) => {
		expect(named("reviewer", have(kind({ access })))).toMatchObject({ ok: true, role, kind: { id: "k" } });
	});

	it("never takes a close name, and lists the real ones", () => {
		const found = named("review", have(kind(), kind({ id: "x", name: "Elsewhere", projectId: "other" })));
		expect(found).toMatchObject({ ok: false, error: expect.stringContaining("worker, scout, vision, Reviewer.") });
	});

	it("keeps the built-ins working when the list cannot be read", () => {
		const damaged = (): SubagentKindList => ({ status: "damaged" });
		expect(named("scout", damaged).ok).toBe(true);
		expect(named("Reviewer", damaged)).toMatchObject({ ok: false, error: expect.stringContaining("cannot read") });
	});

	it("does not run one a newer dev3 made", () => {
		expect(named("Runner", () => ({ status: "ok", kinds: [], unknown: [{ id: "n", name: "Runner" }] }))).toMatchObject({ ok: false, error: expect.stringContaining("newer dev3") });
	});

	it("goes on after a Restart with the changed definition, by its id, else with the deleted one's copy", () => {
		const before = kind();
		expect(named("Reviewer", have(kind({ name: "Critic", revision: 2 })), before)).toMatchObject({ kind: { name: "Critic", revision: 2 } });
		expect(named("Reviewer", have(), before)).toMatchObject({ kind: before });
		expect(named("Other", have(), before).ok).toBe(false);
	});
});

it("keeps what a child started with, and reads nothing for a built-in's", () => {
	const dir = mkdtempSync(join(tmpdir(), "kind-"));
	try {
		keepStartedKind(dir, "s1", kind());
		expect(readStartedKind(dir, "s1")).toEqual(kind());
		expect(readStartedKind(dir, "s2")).toBeNull();
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

it("adds nothing for a kind without instructions", () => expect(kindInstructions(kind({ instructions: "" }))).toBeNull());
