import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import LaunchLocationGate from "../LaunchLocationGate";
import { I18nProvider } from "../../i18n";
import { api } from "../../rpc";
import type { LaunchLocationIssue } from "../../../shared/types";
import type { RestartWaitState } from "../../../shared/restart-wait";
import { resetRestartWaitForTests } from "../../hooks/useRestartWait";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			moveAppToApplications: vi.fn(),
			quitApp: vi.fn(() => Promise.resolve()),
			getRestartWait: vi.fn(() => Promise.resolve({ phase: "idle", working: 0, source: null, since: null, failure: null })),
			cancelPendingRestart: vi.fn(() => Promise.resolve({ cancelled: true })),
			discardDraftsAndRestart: vi.fn(() => Promise.resolve({ agreed: true })),
		},
	},
}));

const move = vi.mocked(api.request.moveAppToApplications);

const ISSUE: NonNullable<LaunchLocationIssue> = {
	kind: "translocated",
	bundlePath: "/private/var/folders/x/AppTranslocation/1/d/dev-3.0.app",
	volumePath: "/Volumes/dev-3.0",
	destination: "/Applications/dev-3.0.app",
	reason: "read-only",
};

function renderGate(issue = ISSUE) {
	render(
		<I18nProvider>
			<LaunchLocationGate issue={issue} />
		</I18nProvider>,
	);
}

const pushWait = (state: RestartWaitState) => act(() => { window.dispatchEvent(new CustomEvent("rpc:restartWaitChanged", { detail: state })); });

beforeEach(() => {
	resetRestartWaitForTests();
	move.mockReset();
	vi.mocked(api.request.quitApp).mockClear();
});

describe("LaunchLocationGate", () => {
	it("explains the installer case and names the destination", () => {
		renderGate();
		expect(screen.getByRole("alertdialog", { name: "Move dev-3.0 to Applications" })).toBeInTheDocument();
		expect(screen.getByText("/Applications/dev-3.0.app")).toBeInTheDocument();
	});

	it("uses the read-only wording for a read-only folder", () => {
		renderGate({ ...ISSUE, kind: "read-only", volumePath: null });
		expect(screen.getByText("dev-3.0 can't update from this folder")).toBeInTheDocument();
	});

	it("cannot be dismissed with Escape or a backdrop click", async () => {
		const user = userEvent.setup();
		renderGate();
		await user.keyboard("{Escape}");
		await user.click(screen.getByTestId("launch-location-gate"));
		expect(screen.getByRole("alertdialog")).toBeInTheDocument();
	});

	it("moves the app and stays in the moving state until the app quits", async () => {
		const user = userEvent.setup();
		move.mockResolvedValue({ ok: true, destination: ISSUE.destination });
		renderGate();
		await user.click(screen.getByRole("button", { name: "Move to Applications" }));
		expect(move).toHaveBeenCalledOnce();
		expect(await screen.findByRole("button", { name: "Moving…" })).toBeDisabled();
		expect(screen.getByRole("button", { name: "Quit" })).toBeDisabled();
	});

	it("shows the error, manual steps and a retry when the move fails", async () => {
		const user = userEvent.setup();
		move.mockResolvedValue({ ok: false, error: "Copying dev3 failed: disk full" });
		renderGate();
		await user.click(screen.getByRole("button", { name: "Move to Applications" }));
		expect(await screen.findByText("Couldn't move dev-3.0: Copying dev3 failed: disk full")).toBeInTheDocument();
		expect(screen.getByText(/drag it into Applications in Finder/)).toBeInTheDocument();
		move.mockResolvedValue({ ok: true, destination: ISSUE.destination });
		await user.click(screen.getByRole("button", { name: "Try again" }));
		expect(move).toHaveBeenCalledTimes(2);
	});

	it("quits on Quit", async () => {
		const user = userEvent.setup();
		renderGate();
		await user.click(screen.getByRole("button", { name: "Quit" }));
		expect(api.request.quitApp).toHaveBeenCalledOnce();
	});

	it("waits for dev3 Agent chats before the relaunch, says so, lets the user cancel or quit", async () => {
		const user = userEvent.setup();
		move.mockResolvedValue({ ok: true, destination: ISSUE.destination, waiting: 2 });
		renderGate();
		await user.click(screen.getByRole("button", { name: "Move to Applications" }));
		pushWait({ phase: "waiting", working: 2, chats: [], other: 0, typing: false, drafts: 0, source: "move-to-applications", since: 1, failure: null });
		expect(screen.getByTestId("launch-location-waiting")).toHaveTextContent("once 2 dev3 Agent chats finish");
		expect(screen.getByRole("button", { name: "Quit" })).toBeEnabled();
		pushWait({ phase: "waiting", working: 1, chats: [], other: 0, typing: false, drafts: 0, source: "move-to-applications", since: 1, failure: null });
		expect(screen.getByTestId("launch-location-waiting")).toHaveTextContent("once 1 dev3 Agent chat finishes");
		await user.click(screen.getByTestId("launch-location-cancel-wait"));
		expect(api.request.cancelPendingRestart).toHaveBeenCalledOnce();
		expect(screen.queryByTestId("launch-location-waiting")).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Move to Applications" })).toBeEnabled();
	});

	it("says when the chats are done and it waits for typing to stop, cancel still there", async () => {
		const user = userEvent.setup();
		move.mockResolvedValue({ ok: true, destination: ISSUE.destination, waiting: 1 });
		renderGate();
		await user.click(screen.getByRole("button", { name: "Move to Applications" }));
		pushWait({ phase: "waiting", working: 0, chats: [], other: 0, typing: true, drafts: 0, source: "move-to-applications", since: 1, failure: null });
		expect(screen.getByTestId("launch-location-waiting")).toHaveTextContent("once nobody has typed for 30 seconds");
		expect(screen.getByTestId("launch-location-cancel-wait")).toBeEnabled();
	});

	it("a relaunch held only by typing or drafts (nothing working) still shows the wait, never a stuck Moving", async () => {
		const user = userEvent.setup();
		move.mockResolvedValue({ ok: true, destination: ISSUE.destination, waiting: 0 });
		renderGate();
		await user.click(screen.getByRole("button", { name: "Move to Applications" }));
		pushWait({ phase: "waiting", working: 0, chats: [], other: 0, typing: true, drafts: 0, source: "move-to-applications", since: 1, failure: null });
		expect(screen.getByTestId("launch-location-waiting")).toHaveTextContent("once nobody has typed for 30 seconds");
		expect(screen.getByTestId("launch-location-cancel-wait")).toBeEnabled();
	});

	it("unsent drafts: asks at once, inline; Keep Waiting keeps it held, Relaunch Anyway asks again and agrees", async () => {
		const user = userEvent.setup();
		move.mockResolvedValue({ ok: true, destination: ISSUE.destination, waiting: 0, drafts: 1 });
		renderGate();
		await user.click(screen.getByRole("button", { name: "Move to Applications" }));
		pushWait({ phase: "waiting", working: 0, chats: [], other: 0, typing: false, drafts: 1, source: "move-to-applications", since: 1, failure: null });
		expect(screen.getByTestId("launch-location-waiting")).toHaveTextContent("once unsent chat text in 1 window or tab is sent or cleared");
		expect(screen.getByTestId("launch-location-discard")).toHaveTextContent("Restarting now loses it");
		await user.click(screen.getByRole("button", { name: "Keep Waiting" }));
		expect(screen.queryByTestId("launch-location-discard")).not.toBeInTheDocument();
		expect(api.request.discardDraftsAndRestart).not.toHaveBeenCalled();

		await user.click(screen.getByTestId("launch-location-relaunch-anyway"));
		await user.click(screen.getByTestId("launch-location-discard-confirm"));
		expect(api.request.discardDraftsAndRestart).toHaveBeenCalledOnce();
	});

	it("goes to the relaunch once the wait is over", async () => {
		const user = userEvent.setup();
		move.mockResolvedValue({ ok: true, destination: ISSUE.destination, waiting: 1 });
		renderGate();
		await user.click(screen.getByRole("button", { name: "Move to Applications" }));
		pushWait({ phase: "restarting", working: 0, chats: [], other: 0, typing: false, drafts: 0, source: "move-to-applications", since: 1, failure: null });
		expect(screen.queryByTestId("launch-location-waiting")).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: /Moving/ })).toBeDisabled();
	});
});
