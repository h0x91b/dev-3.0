import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentLossNotice } from "../../../shared/agent-loss";
import { I18nProvider } from "../../i18n";
import AgentLossBanner from "../AgentLossBanner";

vi.mock("../../rpc", () => ({
	api: { request: { getAgentLossNotice: vi.fn(), resumeLostAgents: vi.fn(), dismissAgentLossNotice: vi.fn() } },
}));
vi.mock("../../toast", () => ({ toast: { error: vi.fn() } }));

import { api } from "../../rpc";
import { toast } from "../../toast";

const NOTICE: AgentLossNotice = {
	id: "n1", cause: "signal", resuming: false,
	agents: Array.from({ length: 10 }, (_, i) => ({ taskId: `t${i}`, projectId: "p", seqLabel: String(100 + i) })),
};
const read = vi.mocked(api.request.getAgentLossNotice);
const show = () => render(<I18nProvider><AgentLossBanner /></I18nProvider>);

beforeEach(() => {
	vi.clearAllMocks();
	read.mockResolvedValue(NOTICE);
	vi.mocked(api.request.resumeLostAgents).mockResolvedValue({ resuming: 10 });
	vi.mocked(api.request.dismissAgentLossNotice).mockResolvedValue(undefined);
});

describe("AgentLossBanner", () => {
	it("resumes all of them with one click", async () => {
		show();
		await userEvent.click(await screen.findByRole("button", { name: "Resume all" }));
		expect(api.request.resumeLostAgents).toHaveBeenCalledExactlyOnceWith({ id: "n1" });
	});

	it("says so when the resume could not start", async () => {
		vi.mocked(api.request.resumeLostAgents).mockRejectedValue(new Error("offline"));
		show();
		await userEvent.click(await screen.findByRole("button", { name: "Resume all" }));
		await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("offline")));
	});
});
