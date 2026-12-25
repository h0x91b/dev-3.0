import { afterEach, describe, expect, it, vi } from "vitest";

// The identity layer is where a bare pid must be refused. Without these cases a mutation
// that trusts record.host.pid alone would make Windows appear to work — comparing recycled
// pids — with every other test still green.
vi.mock("../native-terminal-registry/record", () => ({ inspectRecordFile: vi.fn() }));

import { nativeBoundIdentityOf } from "../native-pane-identity";

const SESSION = "dev3-task-ef0ea197-pane-1";

function record(over: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		sessionId: SESSION,
		host: { pid: 10, startSignature: "host-sig" },
		shell: { pid: 11, startSignature: "shell-sig" },
		...over,
	};
}

afterEach(() => vi.clearAllMocks());

describe("a record proves identity only with BOTH start signatures", () => {
	it("refuses a record missing either signature, with a non-integer pid, or no session id, because a pid alone is handed to a successor", () => {
		const cases: Array<[string, Record<string, unknown>]> = [
			["an empty host signature", { host: { pid: 10, startSignature: "" } }],
			["an empty shell signature", { shell: { pid: 11, startSignature: "" } }],
			["a missing host signature", { host: { pid: 10 } }],
			["a non-integer pid", { host: { pid: 1.5, startSignature: "host-sig" } }],
			["no session id", { sessionId: "" }],
		];
		for (const [name, over] of cases) expect(nativeBoundIdentityOf(record(over)), name).toBeNull();
	});
});

