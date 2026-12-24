import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { handleAutomations } from "../commands/automations";
import type { ParsedArgs } from "../args";
import type { CliResponse } from "../../shared/types";

vi.mock("../socket-client", () => ({
	sendRequest: vi.fn(),
}));

vi.mock("../stdin", () => ({
	readStdin: vi.fn(),
}));

import { sendRequest } from "../socket-client";
import { readStdin } from "../stdin";

const mockSend = vi.mocked(sendRequest);
const mockReadStdin = vi.mocked(readStdin);
const SOCKET = "/tmp/test.sock";

function okResp(data: unknown): CliResponse {
	return { id: "test-id", ok: true, data };
}

function args(positional: string[] = [], flags: Record<string, string> = {}): ParsedArgs {
	return { positional, flags };
}

const AUTOMATION = {
	id: "automation-1111-2222-3333-444444444444",
	name: "Release digest",
	enabled: true,
	nextRunAt: null,
};

let stdoutSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
	mockSend.mockReset();
	mockReadStdin.mockReset();
});

afterEach(() => {
	stdoutSpy.mockRestore();
});

describe("automation prompt stdin", () => {
	it("reads --prompt - when creating an automation", async () => {
		const prompt = '# Release\n\nKeep **Markdown** and "quotes" intact.';
		mockReadStdin.mockResolvedValue(prompt);
		mockSend.mockResolvedValue(okResp(AUTOMATION));

		await handleAutomations(
			"create",
			args([], {
				project: "proj-001",
				name: "Release digest",
				prompt: "-",
				rrule: "FREQ=DAILY",
			}),
			SOCKET,
			null,
		);

		expect(mockReadStdin).toHaveBeenCalledOnce();
		expect(mockSend).toHaveBeenCalledWith(
			SOCKET,
			"automations.create",
			expect.objectContaining({
				projectId: "proj-001",
				name: "Release digest",
				prompt,
				rrule: "FREQ=DAILY",
			}),
		);
	});

	it("reads --prompt - when updating an automation", async () => {
		const prompt = "Run the release checklist.\n\n- Verify the build.";
		mockReadStdin.mockResolvedValue(prompt);
		mockSend.mockResolvedValue(okResp(AUTOMATION));

		await handleAutomations(
			"update",
			args(["automation-1111"], { project: "proj-001", prompt: "-" }),
			SOCKET,
			null,
		);

		expect(mockReadStdin).toHaveBeenCalledOnce();
		expect(mockSend).toHaveBeenCalledWith(SOCKET, "automations.update", {
			projectId: "proj-001",
			automationId: "automation-1111",
			prompt,
		});
	});
});

describe("automation self-completion", () => {
	it("sends --self-completion on when creating an automation", async () => {
		mockSend.mockResolvedValue(okResp(AUTOMATION));

		await handleAutomations(
			"create",
			args([], { project: "proj-001", name: "Nightly", prompt: "Run it", rrule: "FREQ=DAILY", "self-completion": "on" }),
			SOCKET,
			null,
		);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "automations.create", expect.objectContaining({ selfCompletion: true }));
	});

	it("sends --self-completion off when updating an automation", async () => {
		mockSend.mockResolvedValue(okResp(AUTOMATION));

		await handleAutomations("update", args(["automation-1111"], { project: "proj-001", "self-completion": "off" }), SOCKET, null);

		expect(mockSend).toHaveBeenCalledWith(SOCKET, "automations.update", {
			projectId: "proj-001",
			automationId: "automation-1111",
			selfCompletion: false,
		});
	});
});

describe("automation history", () => {
	const run = { id: "r", scheduledFor: "2026-12-24T09:00:00.000Z", firedAt: "2026-12-24T09:00:10.000Z", status: "created", taskId: "task-9000-1" };
	async function shown(automation: object): Promise<string> {
		mockSend.mockResolvedValue(okResp({ ...AUTOMATION, agentId: null, configId: null, prompt: "p", runs: [], ...automation }));
		await handleAutomations("show", args(["automation-1"], { project: "proj-001" }), SOCKET, null);
		return stdoutSpy.mock.calls.map(([text]: unknown[]) => String(text)).join("");
	}

	it("says a dev3 Agent run failed, and why", async () => {
		expect(await shown({ runs: [{ ...run, outcome: { state: "failed", detail: "boom" } }] })).toContain("created task task-900, FAILED: boom");
	});
	it("says why a run did not start", async () => {
		expect(await shown({ runs: [{ ...run, status: "blocked", firedAt: null, taskId: undefined, repeats: 2, block: { reason: "signed-out" } }] })).toContain("not started (2 times in a row): Its dev3 account is signed out.");
	});
	it("tells the old default from the real one", async () => {
		expect(await shown({})).toContain("(terminal default agent)");
		expect(await shown({ defaultAgent: "launch" })).toContain("(your default agent)");
	});
});
