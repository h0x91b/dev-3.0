import { afterEach, expect, it, vi } from "vitest";

vi.mock("../socket-client", () => ({ sendRequest: vi.fn() }));
import { handleTask } from "../commands/task";
import { sendRequest } from "../socket-client";

const TASK_ID = "aaaaaaaa-1111-2222-3333-444444444444";

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

it("a dev3 Agent chat asks for completion without waiting; a terminal agent never offers to", async () => {
	vi.spyOn(process.stderr, "write").mockReturnValue(true);
	const out = vi.spyOn(process.stdout, "write").mockReturnValue(true);
	vi.mocked(sendRequest).mockResolvedValue({ id: "t", ok: true, data: { pending: true } });
	const move = () => handleTask("move", { positional: [], flags: { status: "completed" } }, "/s", { projectId: "p1", taskId: TASK_ID, socketPath: "/s" });
	vi.stubEnv("DEV3_CHAT_ID", "");
	vi.stubEnv("DEV3_TASK_ID", TASK_ID);
	vi.stubEnv("DEV3_AGENT_PROOF", "a".repeat(64));
	await move();
	expect(vi.mocked(sendRequest).mock.calls[0][2]).toMatchObject({ detach: true, sourceDev3Proof: "a".repeat(64) });
	expect(String(out.mock.calls[0][0])).toContain("Do not wait");

	vi.stubEnv("DEV3_AGENT_PROOF", "");
	vi.mocked(sendRequest).mockResolvedValue({ id: "t", ok: true, data: { approved: true } });
	await move();
	expect(vi.mocked(sendRequest).mock.calls[1][2]).not.toHaveProperty("detach");
});
