import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import LaunchLocationGate from "../LaunchLocationGate";
import { I18nProvider } from "../../i18n";
import { api } from "../../rpc";
import type { LaunchLocationIssue } from "../../../shared/types";
import type { RestartWaitState } from "../../../shared/restart-wait";
import { resetRestartWaitForTests } from "../../hooks/useRestartWait";
import { OWN_AGENT_NAME } from "../../../shared/own-agent-name";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			moveAppToApplications: vi.fn(),
			requestQuit: vi.fn(() => Promise.resolve()),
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
	vi.mocked(api.request.requestQuit).mockClear();
});

describe("LaunchLocationGate", () => {
	it("moves the app and stays in the moving state until the app quits", async () => {
		const user = userEvent.setup();
		move.mockResolvedValue({ ok: true, destination: ISSUE.destination });
		renderGate();
		await user.click(screen.getByRole("button", { name: "Move to Applications" }));
		expect(move).toHaveBeenCalledOnce();
		expect(await screen.findByRole("button", { name: "Moving…" })).toBeDisabled();
		expect(screen.getByRole("button", { name: "Quit" })).toBeDisabled();
	});

	it("waits for dev3 Agent chats before the relaunch, says so, lets the user cancel or quit", async () => {
		const user = userEvent.setup();
		move.mockResolvedValue({ ok: true, destination: ISSUE.destination, waiting: 2 });
		renderGate();
		await user.click(screen.getByRole("button", { name: "Move to Applications" }));
		pushWait({ phase: "waiting", working: 2, chats: [], other: 0, starting: 0, paused: [], turnsWait: false, automatic: false, forCommands: false, commands: 0, gaveWay: null, typing: false, drafts: 0, source: "move-to-applications", since: 1, failure: null });
		expect(screen.getByTestId("launch-location-waiting")).toHaveTextContent(`once 2 ${OWN_AGENT_NAME} chats finish`);
		expect(screen.getByRole("button", { name: "Quit" })).toBeEnabled();
		pushWait({ phase: "waiting", working: 1, chats: [], other: 0, starting: 0, paused: [], turnsWait: false, automatic: false, forCommands: false, commands: 0, gaveWay: null, typing: false, drafts: 0, source: "move-to-applications", since: 1, failure: null });
		expect(screen.getByTestId("launch-location-waiting")).toHaveTextContent(`once 1 ${OWN_AGENT_NAME} chat finishes`);
		await user.click(screen.getByTestId("launch-location-cancel-wait"));
		expect(api.request.cancelPendingRestart).toHaveBeenCalledOnce();
		expect(screen.queryByTestId("launch-location-waiting")).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Move to Applications" })).toBeEnabled();
	});

	it("unsent drafts: asks at once, inline; Keep Waiting keeps it held, Relaunch Anyway asks again and agrees", async () => {
		const user = userEvent.setup();
		move.mockResolvedValue({ ok: true, destination: ISSUE.destination, waiting: 0, drafts: 1 });
		renderGate();
		await user.click(screen.getByRole("button", { name: "Move to Applications" }));
		pushWait({ phase: "waiting", working: 0, chats: [], other: 0, starting: 0, paused: [], turnsWait: false, automatic: false, forCommands: false, commands: 0, gaveWay: null, typing: false, drafts: 1, source: "move-to-applications", since: 1, failure: null });
		expect(screen.getByTestId("launch-location-waiting")).toHaveTextContent("once the unsent text in 1 window or tab is saved");
		expect(screen.getByTestId("launch-location-discard")).toHaveTextContent("Restarting now loses it");
		await user.click(screen.getByRole("button", { name: "Keep Waiting" }));
		expect(screen.queryByTestId("launch-location-discard")).not.toBeInTheDocument();
		expect(api.request.discardDraftsAndRestart).not.toHaveBeenCalled();

		await user.click(screen.getByTestId("launch-location-relaunch-anyway"));
		await user.click(screen.getByTestId("launch-location-discard-confirm"));
		expect(api.request.discardDraftsAndRestart).toHaveBeenCalledOnce();
	});
});
