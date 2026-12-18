import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TmuxServerNotice } from "../../../shared/types";
import { RPC_STATUS_EVENT } from "../../diagnostics";
import { I18nProvider } from "../../i18n";
import TmuxServerPill, { TMUX_SERVER_CHECK_MS } from "../TmuxServerPill";

vi.mock("../../rpc", () => ({
	api: { request: { getTmuxServerNotice: vi.fn(), getTmuxRestartImpact: vi.fn(), restartTmuxServer: vi.fn() } },
}));
vi.mock("../../confirm", () => ({ confirm: vi.fn() }));
vi.mock("../../toast", () => ({ toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { api } from "../../rpc";
import { confirm } from "../../confirm";
import { toast } from "../../toast";

const HEALTHY: TmuxServerNotice = { predatesLaunchd: false, staleBinary: null };
const DELETED: TmuxServerNotice = { predatesLaunchd: false, staleBinary: "deleted" };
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
	it("renders nothing while the server is healthy", async () => {
		renderPill();
		await waitFor(() => expect(notice).toHaveBeenCalledTimes(1));
		expect(pill()).toBeNull();
	});

	it.each([
		[DELETED, /dev-3.0 copy was deleted or replaced/],
		[{ predatesLaunchd: false, staleBinary: "incompatible" }, /can't drive/],
		[{ predatesLaunchd: false, staleBinary: "elsewhere" }, /from another dev-3.0 copy/],
		[{ predatesLaunchd: true, staleBinary: null }, /from an earlier dev-3.0 run/],
	] as const)("names why the terminals need a restart: %o", async (state, reason) => {
		notice.mockResolvedValue(state);
		renderPill();
		expect(await screen.findByRole("button", { name: reason })).toBeInTheDocument();
	});

	it.each([false, true])("is icon-only at every width, keeping the label and reason for screen readers (narrow: %s)", async (narrow) => {
		notice.mockResolvedValue(DELETED);
		renderPill(narrow);
		expect(await screen.findByRole("button", { name: /^Restart terminals: .*deleted or replaced/ })).toHaveTextContent("");
	});

	it("asks first, with the reason and what a restart would cut off, and stays when the user cancels", async () => {
		notice.mockResolvedValue(DELETED);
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
		expect(options.message).toMatch(/deleted or replaced[\s\S]*\n\nThis stops the tmux server[\s\S]*hibernated first and woken again/);
		expect(options.deferred?.gateConfirm).toBe(true);
		await expect(options.deferred?.promise).resolves.toBe(
			"3 task terminals close.\nThis agent is mid-turn and gets cut off:\n• #1801 Coordinate the board · dev-3.0",
		);
		expect(api.request.restartTmuxServer).not.toHaveBeenCalled();
		expect(pill()).not.toBeNull();
	});

	it("restarts on confirm and disappears once the check clears", async () => {
		notice.mockResolvedValueOnce(DELETED).mockResolvedValue(HEALTHY);
		vi.mocked(confirm).mockResolvedValue(true);
		renderPill();
		await userEvent.click(await screen.findByTestId("tmux-server-pill"));
		await waitFor(() => expect(pill()).toBeNull());
		expect(api.request.restartTmuxServer).toHaveBeenCalledTimes(1);
		expect(toast.success).toHaveBeenCalledWith("Terminals restarted.", { source: "terminal" });
	});

	it("says how many agent sessions the restart is bringing back", async () => {
		notice.mockResolvedValueOnce(DELETED).mockResolvedValue(HEALTHY);
		vi.mocked(confirm).mockResolvedValue(true);
		vi.mocked(api.request.restartTmuxServer).mockResolvedValueOnce({ ok: true, restoring: 3 });
		renderPill();
		await userEvent.click(await screen.findByTestId("tmux-server-pill"));
		await waitFor(() => expect(toast.info).toHaveBeenCalledWith("Terminals restarted. Resuming 3 agent sessions in the background…", { source: "terminal" }));
		expect(toast.success).not.toHaveBeenCalled();
	});

	it("is busy while the restart runs, so a second click cannot start another one", async () => {
		notice.mockResolvedValue(DELETED);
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

	it("reports a failed restart and stays", async () => {
		notice.mockResolvedValue(DELETED);
		vi.mocked(confirm).mockResolvedValue(true);
		vi.mocked(api.request.restartTmuxServer).mockRejectedValueOnce(new Error("kill-server failed"));
		renderPill();
		await userEvent.click(await screen.findByTestId("tmux-server-pill"));
		await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("kill-server failed"), { source: "terminal" }));
		expect(pill()).not.toBeNull();
	});

	it("skips timer checks while the tab is hidden and checks again when it is shown", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		let hidden = true;
		const hiddenSpy = vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
		try {
			renderPill();
			await waitFor(() => expect(notice).toHaveBeenCalledTimes(1));
			notice.mockResolvedValue(DELETED);
			await act(async () => vi.advanceTimersByTime(TMUX_SERVER_CHECK_MS * 2));
			expect(notice).toHaveBeenCalledTimes(1);
			expect(pill()).toBeNull();

			hidden = false;
			act(() => {
				document.dispatchEvent(new Event("visibilitychange"));
			});
			expect(await screen.findByTestId("tmux-server-pill")).toBeInTheDocument();
			expect(notice).toHaveBeenCalledTimes(2);
		} finally {
			hiddenSpy.mockRestore();
			vi.useRealTimers();
		}
	});

	// A remote tab stays open for days; an update can replace the app long after it mounted.
	it("re-checks on a timer and after the transport reconnects", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		try {
			renderPill();
			await waitFor(() => expect(notice).toHaveBeenCalledTimes(1));
			notice.mockResolvedValue(DELETED);
			await act(async () => vi.advanceTimersByTime(TMUX_SERVER_CHECK_MS));
			expect(await screen.findByTestId("tmux-server-pill")).toBeInTheDocument();

			notice.mockResolvedValue(HEALTHY);
			act(() => {
				window.dispatchEvent(new CustomEvent(RPC_STATUS_EVENT, { detail: { state: "reconnecting" } }));
			});
			expect(notice).toHaveBeenCalledTimes(2);
			act(() => {
				window.dispatchEvent(new CustomEvent(RPC_STATUS_EVENT, { detail: { state: "connected" } }));
			});
			await waitFor(() => expect(pill()).toBeNull());
			expect(notice).toHaveBeenCalledTimes(3);
		} finally {
			vi.useRealTimers();
		}
	});
});
