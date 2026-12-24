import { act, render, screen, waitFor } from "@testing-library/react";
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
const push = (notice: AgentLossNotice | null) => act(() => void window.dispatchEvent(new CustomEvent("rpc:agentLossNotice", { detail: { notice } })));
const show = () => render(<I18nProvider><AgentLossBanner /></I18nProvider>);

beforeEach(() => {
	vi.clearAllMocks();
	read.mockResolvedValue(NOTICE);
	vi.mocked(api.request.resumeLostAgents).mockResolvedValue({ resuming: 10 });
	vi.mocked(api.request.dismissAgentLossNotice).mockResolvedValue(undefined);
});

describe("AgentLossBanner", () => {
	it("shows nothing when nothing happened", async () => {
		read.mockResolvedValue(null);
		show();
		await waitFor(() => expect(read).toHaveBeenCalled());
		expect(screen.queryByRole("status")).toBeNull();
	});

	it("tells a user who opens the app later how many stopped, the likely cause and which tasks", async () => {
		show();
		expect(await screen.findByRole("status")).toHaveTextContent(/10 agents stopped at once.*pkill or killall.*#100.*\+2/);
	});

	it("resumes all of them with one click", async () => {
		show();
		await userEvent.click(await screen.findByRole("button", { name: "Resume all" }));
		expect(api.request.resumeLostAgents).toHaveBeenCalledExactlyOnceWith({ id: "n1" });
	});

	it("is busy while they come back and disappears when it is over", async () => {
		show();
		await screen.findByRole("status");
		push({ ...NOTICE, resuming: true });
		expect(screen.getByRole("button", { name: "Resuming…" })).toBeDisabled();
		expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
		push(null);
		expect(screen.queryByRole("status")).toBeNull();
	});

	it("can be dismissed", async () => {
		show();
		await userEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
		expect(api.request.dismissAgentLossNotice).toHaveBeenCalledWith({ id: "n1" });
	});

	it("says so when the resume could not start", async () => {
		vi.mocked(api.request.resumeLostAgents).mockRejectedValue(new Error("offline"));
		show();
		await userEvent.click(await screen.findByRole("button", { name: "Resume all" }));
		await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("offline")));
	});
});
