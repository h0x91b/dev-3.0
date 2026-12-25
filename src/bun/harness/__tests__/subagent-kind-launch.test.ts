import { describe, expect, it } from "vitest";
import type { SubagentKind, SubagentKindList } from "../../../shared/harness-subagent-kinds";
import { namedSubagent } from "../subagent-kind-launch";

const kind = (more: Partial<SubagentKind> = {}): SubagentKind => ({ id: "k", name: "Reviewer", when: "Reviews.", access: "read", instructions: "Look for bugs.", choice: null, projectId: null, revision: 1, updatedAt: "", ...more });
const have = (...kinds: SubagentKind[]) => (): SubagentKindList => ({ status: "ok", kinds, unknown: [] });
const named = (name: string, list: () => SubagentKindList, before?: SubagentKind | null) => namedSubagent(name, { list, projectId: "p", before });

describe("namedSubagent", () => {
	it.each([["read", "scout"], ["images", "vision"], ["write", "worker"]] as const)("runs %s access as %s", (access, role) => {
		expect(named("reviewer", have(kind({ access })))).toMatchObject({ ok: true, role, kind: { id: "k" } });
	});

	it("does not run one a newer dev3 made", () => {
		expect(named("Runner", () => ({ status: "ok", kinds: [], unknown: [{ id: "n", name: "Runner" }] }))).toMatchObject({ ok: false, error: expect.stringContaining("newer dev3") });
	});
});

