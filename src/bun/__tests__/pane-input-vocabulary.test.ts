import { describe, expect, it } from "vitest";

// The neutral half of the pane-input seam: the closed key set, the request guards, and
// the canonical rendering the ledger compares byte for byte. Backend encodings live in
// the adapters and are covered by their own tests.
import { canonicalPaneIncarnation, describePaneIncarnation, isPaneInputRetryableAsNewDelivery, paneInputCanonicalProgram, samePaneIncarnation, validatePaneInputProgram, type PaneIncarnation, type PaneInputProgram, type PaneInputStage } from "../../shared/pane-input";

const TASK_ID = "ef0ea197-8cac-4134-99dc-1566191ccca7";

const NATIVE: PaneIncarnation = {
	backend: "native",
	taskId: TASK_ID,
	paneId: "pane-2",
	sessionId: "dev3-task-ef0ea197-pane-2",
	host: { pid: 4242, startSignature: "host-sig" },
	shell: { pid: 4243, startSignature: "shell-sig" },
};

const TMUX: PaneIncarnation = {
	backend: "tmux",
	taskId: TASK_ID,
	paneId: "%3",
	sessionName: "dev3-task-ef0ea197",
	serverToken: "srv-token-1",
};

function program(stages: PaneInputStage[], overrides: Partial<PaneInputProgram> = {}): PaneInputProgram {
	return { deliveryId: "d1", attempt: 1, incarnation: NATIVE, stages, ...overrides };
}

/** "Type this, wait, submit" as two stages — the shape callers build by hand. */
function submitStages(text: string, submitDelayMs: number): PaneInputStage[] {
	return [
		{ steps: [{ kind: "text", text }] },
		{ delayBeforeMs: submitDelayMs, steps: [{ kind: "key", key: "enter" }] },
	];
}

describe("validation runs before anything is executed", () => {
	it("requires a native incarnation to pin both processes, pid AND signature", () => {
		const steps: PaneInputStage[] = [{ steps: [{ kind: "text", text: "a" }] }];
		const withHost = (host: unknown): PaneInputProgram =>
			program(steps, { incarnation: { ...NATIVE, host } as PaneIncarnation });
		expect(validatePaneInputProgram(withHost({ pid: 0, startSignature: "s" }))).toBe(
			"a native incarnation must pin the host pid",
		);
		expect(validatePaneInputProgram(withHost({ pid: 5, startSignature: "" }))).toBe(
			"a native incarnation must pin the host start signature",
		);
		expect(
			validatePaneInputProgram(
				program(steps, { incarnation: { ...NATIVE, shell: { pid: 5, startSignature: "" } } as PaneIncarnation }),
			),
		).toBe("a native incarnation must pin the shell start signature");
	});
});

describe("retrying means a NEW delivery id, and only sometimes", () => {
	it("marks exactly the causes proven to precede dispatch", () => {
		for (const reason of ["owner-unknown", "read-only", "owner-unreachable", "executor-saturated", "held-by-caller"] as const) {
			expect(isPaneInputRetryableAsNewDelivery(reason), reason).toBe(true);
		}
		// Post-dispatch causes, caller bugs and dead panes are never retryable.
		for (const reason of [
			"lease-lost",
			"unacknowledged",
			"deadline-exceeded",
			"backend-failure",
			"owner-process-replaced",
			"invalid-input",
			"pane-absent",
			"pane-dead",
			"incarnation-changed",
			"duplicate-mismatch",
		] as const) {
			expect(isPaneInputRetryableAsNewDelivery(reason), reason).toBe(false);
		}
	});
});

describe("the canonical rendering is unambiguous", () => {
	it("is identical for programs that type the same thing, and differs on text, delay and incarnation", () => {
		expect(paneInputCanonicalProgram(program(submitStages("deploy", 800)))).toBe(
			paneInputCanonicalProgram(program(submitStages("deploy", 800), { deliveryId: "other" })),
		);
		const canonical = paneInputCanonicalProgram(program([{ steps: [{ kind: "text", text: "deploy" }] }]));
		expect(paneInputCanonicalProgram(program([{ steps: [{ kind: "text", text: "deploy " }] }]))).not.toBe(canonical);
		expect(paneInputCanonicalProgram(program(submitStages("x", 800)))).not.toBe(
			paneInputCanonicalProgram(program(submitStages("x", 900))),
		);
		expect(
			paneInputCanonicalProgram(
				program([{ steps: [{ kind: "text", text: "deploy" }] }], {
					incarnation: { ...NATIVE, host: { pid: 9999, startSignature: "host-sig" } },
				}),
			),
		).not.toBe(canonical);
	});
});

describe("an incarnation is a structural identity", () => {
	it("separates incarnations that differ in any single field, start signature and server token included", () => {
		const successor: PaneIncarnation = { ...NATIVE, host: { pid: 4242, startSignature: "recycled" } };
		expect(samePaneIncarnation(NATIVE, successor)).toBe(false);
		expect(canonicalPaneIncarnation(NATIVE)).not.toBe(canonicalPaneIncarnation(successor));
		expect(samePaneIncarnation(TMUX, { ...TMUX, serverToken: "srv-token-2" })).toBe(false);

		expect(samePaneIncarnation(NATIVE, NATIVE)).toBe(true);
		expect(samePaneIncarnation(NATIVE, { ...NATIVE, sessionId: "other" })).toBe(false);
		expect(samePaneIncarnation(NATIVE, { ...NATIVE, paneId: "pane-3" })).toBe(false);
		expect(samePaneIncarnation(NATIVE, { ...NATIVE, shell: { pid: 1, startSignature: "shell-sig" } })).toBe(false);
		expect(samePaneIncarnation(NATIVE, TMUX)).toBe(false);
		expect(samePaneIncarnation(TMUX, { ...TMUX, sessionName: "dev3-task-other" })).toBe(false);
		// ...and names each in one readable line, per backend.
		expect(describePaneIncarnation(NATIVE)).toContain("host 4242/host-sig");
		expect(describePaneIncarnation(TMUX)).toContain("server srv-token-1");
	});
});

