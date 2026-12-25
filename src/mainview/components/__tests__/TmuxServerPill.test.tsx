import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TmuxServerNotice } from "../../../shared/types";
import { I18nProvider } from "../../i18n";
import TmuxServerPill, {} from "../TmuxServerPill";

vi.mock("../../rpc", () => ({
	api: { request: { getTmuxServerNotice: vi.fn(), getTmuxRestartImpact: vi.fn(), restartTmuxServer: vi.fn() } },
}));
vi.mock("../../confirm", () => ({ confirm: vi.fn() }));
vi.mock("../../toast", () => ({ toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { api } from "../../rpc";
import { confirm } from "../../confirm";
import { toast } from "../../toast";

const HEALTHY: TmuxServerNotice = { versionSkew: null };
const SKEWED: TmuxServerNotice = { versionSkew: { serverVersion: "3.6a", clientVersion: "3.7" } };
const notice = vi.mocked(api.request.getTmuxServerNotice);
const pill = () => screen.queryByTestId("tmux-server-pill");

function renderPill(narrow = false) {
	render(
		<I18nProvider>
			<TmuxServerPill narrow={narrow} />
		</I18nProvider>,
	);
}

beforeEach(() => {
	vi.clearAllMocks();
	notice.mockResolvedValue(HEALTHY);
	vi.mocked(api.request.restartTmuxServer).mockResolvedValue({ ok: true, restoring: 0 });
	vi.mocked(api.request.getTmuxRestartImpact).mockResolvedValue({ taskTerminals: 0, otherSessions: 0, working: [] });
	vi.mocked(confirm).mockResolvedValue(false);
});

describe("TmuxServerPill", () => {
	it("asks first, with the reason and what a restart would cut off, and stays when the user cancels", async () => {
		notice.mockResolvedValue(SKEWED);
		vi.mocked(api.request.getTmuxRestartImpact).mockResolvedValue({
			taskTerminals: 3,
			otherSessions: 0,
			working: [{ taskId: "t1", seqLabel: "1801", title: "Coordinate the board", projectName: "dev-3.0" }],
		});
		renderPill();
		await userEvent.click(await screen.findByTestId("tmux-server-pill"));
		await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
		const options = vi.mocked(confirm).mock.lastCall![0];
		expect(options).toMatchObject({ title: "Restart all task terminals?", danger: true, focusCancel: true, cancelLabel: "Restart later" });
		expect(options.message).toMatch(/run on tmux 3.6a, but this dev-3.0 uses tmux 3.7[\s\S]*\n\nThis stops the tmux server[\s\S]*hibernated first and woken again/);
		expect(options.deferred?.gateConfirm).toBe(true);
		await expect(options.deferred?.promise).resolves.toBe(
			"3 task terminals close.\nThis agent is mid-turn and gets cut off:\n• #1801 Coordinate the board · dev-3.0",
		);
		expect(api.request.restartTmuxServer).not.toHaveBeenCalled();
		expect(pill()).not.toBeNull();
	});

	it("restarts on confirm and disappears once the check clears", async () => {
		notice.mockResolvedValueOnce(SKEWED).mockResolvedValue(HEALTHY);
		vi.mocked(confirm).mockResolvedValue(true);
		renderPill();
		await userEvent.click(await screen.findByTestId("tmux-server-pill"));
		await waitFor(() => expect(pill()).toBeNull());
		expect(api.request.restartTmuxServer).toHaveBeenCalledTimes(1);
		expect(toast.success).toHaveBeenCalledWith("Terminals restarted.", { source: "terminal" });
	});

	it("is busy while the restart runs, so a second click cannot start another one", async () => {
		notice.mockResolvedValue(SKEWED);
		vi.mocked(confirm).mockResolvedValue(true);
		let finish!: () => void;
		vi.mocked(api.request.restartTmuxServer).mockReturnValueOnce(new Promise((resolve) => {
			finish = () => resolve({ ok: true, restoring: 2 });
		}));
		renderPill();
		await userEvent.click(await screen.findByTestId("tmux-server-pill"));
		await waitFor(() => expect(pill()).toBeDisabled());
		expect(pill()).toHaveAttribute("aria-busy", "true");
		await userEvent.click(pill()!);
		expect(confirm).toHaveBeenCalledTimes(1);

		await act(async () => finish());
		await waitFor(() => expect(pill()).not.toBeDisabled());
		expect(api.request.restartTmuxServer).toHaveBeenCalledTimes(1);
	});
});
