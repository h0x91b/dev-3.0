import { describe, expect, it, vi } from "vitest";

vi.mock("../../data", () => ({}));
vi.mock("../../preparation-runtime", () => ({ forgetTaskPreparation: vi.fn(), markTaskPreparationCancelled: vi.fn() }));
vi.mock("../../rpc-handlers/shared", () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("../executor", () => ({ executeLifecycleEffect: vi.fn(), launchLifecycleColumnAgent: vi.fn() }));

import { WorkspaceReclaimRefusedError } from "../../git";

describe("errorEvent — the compensation a failed prepareTask dispatches", () => {
	it("marks preserveWorkspace for a reclaim refusal only", async () => {
		const { errorEvent } = await import("../service");
		const effect = {
			type: "prepareTask",
			onError: "abort",
			compensatingEvent: { type: "preparationFailed", runId: "r1", error: "x" },
		} as never;
		const refused = errorEvent(effect, new WorkspaceReclaimRefusedError("dirty-dir", { path: "/wt" }));
		expect(refused).toMatchObject({ type: "preparationFailed", compensating: true, preserveWorkspace: true });
		expect(errorEvent(effect, new Error("boom"))).not.toHaveProperty("preserveWorkspace");
		expect(refused).not.toHaveProperty("preserveTerminal");
	});

	it("also keeps the terminal when the refusal found this task's session still running", async () => {
		const { errorEvent } = await import("../service");
		const effect = {
			type: "prepareTask",
			onError: "abort",
			compensatingEvent: { type: "preparationFailed", runId: "r1", error: "x" },
		} as never;
		const live = errorEvent(effect, new WorkspaceReclaimRefusedError("live-session", { path: "/wt" }));
		expect(live).toMatchObject({ preserveWorkspace: true, preserveTerminal: true });
		expect(live?.type === "preparationFailed" && live.error).toContain("did not start a second agent");
	});
});

