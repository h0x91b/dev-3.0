import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { NotificationLogPage, NotificationLogRow } from "../../shared/notification-log";
import { I18nProvider } from "../i18n";
import { resetTrafficStore } from "../agent-traffic";
import { setAgentTrafficEnabledForTests } from "../agent-traffic-flag";
import { resetNotificationTrafficStore } from "../notification-traffic";
import AgentTrafficScreen from "../components/agent-traffic/AgentTrafficScreen";

vi.mock("../components/agent-traffic/TrafficOrbit", () => ({
	default: () => <div aria-label="Project traffic map" />,
}));
vi.mock("../components/agent-traffic/TrafficNodes", () => ({
	default: () => <div data-testid="traffic-nodes" />,
}));

const notificationPage: { value: NotificationLogPage } = {
	value: { rows: [], oldestDay: null, newestDay: null, retentionDays: 30, hasMore: false },
};
/** Typed with its query, so a test can assert WHICH projects the read asked for. */
const readNotificationLog = vi.fn(
	(_query: { limit?: number; projectIds?: string[] } | undefined) =>
		Promise.resolve(notificationPage.value),
);

vi.mock("../rpc", () => ({
	api: {
		request: {
			readAgentMessageLog: vi.fn(() =>
				Promise.resolve({ rows: [], oldestDay: null, retentionDays: 30, hasMore: false }),
			),
			readNotificationLog: (query: unknown) =>
				readNotificationLog(query as { limit?: number; projectIds?: string[] } | undefined),
			getGlobalSettings: vi.fn(() => Promise.resolve({})),
			saveGlobalSettings: vi.fn(() => Promise.resolve()),
			getProjects: vi.fn(() => Promise.resolve([{ id: "proj-1", name: "Project One" }])),
			getTasks: vi.fn(() => Promise.resolve([])),
		},
	},
}));

const NOW = Date.now();
const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

function notification(over: Partial<NotificationLogRow> = {}): NotificationLogRow {
	return {
		v: 1,
		at: minutesAgo(10),
		mode: "toast",
		level: "error",
		message: "the backfill died halfway through, nothing was written",
		taskId: "task-b",
		taskSeq: 22,
		taskTitle: "Worker",
		projectId: "proj-1",
		sourceTaskId: "task-a",
		sourceSeq: 11,
		sourceTitle: "Coordinator",
		outcome: "delivered",
		...over,
	};
}

function setNotifications(rows: NotificationLogRow[]) {
	notificationPage.value = {
		rows,
		oldestDay: rows.length ? "2026-09-01" : null,
		newestDay: rows.length ? "2026-09-10" : null,
		retentionDays: 30,
		hasMore: false,
	};
}

function renderScreen() {
	return render(
		<I18nProvider>
			<AgentTrafficScreen projectId="proj-1" onOpenTask={vi.fn()} />
		</I18nProvider>,
	);
}

/**
 * Put the cursor on a named step, and never assume where entry left it.
 *
 * What the screen does on arrival — park on Live, or replay the entry window — is
 * not this suite's subject and is deliberately not asserted anywhere in it: every
 * test that depends on the cursor moves it first. Otherwise these tests quietly
 * become tests of the entry default, and they break the day it changes.
 */
/**
 * The transport's own slider, named rather than taken by role alone: the time
 * ruler beside it carries sliders too, and a bare role query would pick whichever
 * came first in the DOM.
 */
function transport() {
	return screen.getByRole("slider", { name: "Message timeline" });
}
function seekToEnd() {
	const slider = transport() as HTMLInputElement;
	fireEvent.change(slider, { target: { value: slider.max } });
}

beforeEach(() => {
	vi.clearAllMocks();
	resetTrafficStore();
	resetNotificationTrafficStore();
	setNotifications([]);
	setAgentTrafficEnabledForTests(true);
});

afterEach(() => {
	setAgentTrafficEnabledForTests(false);
});

describe("notifications on the replay timeline", () => {
	it("replays an hour whose ONLY recorded event is a notification", async () => {
		setNotifications([notification()]);
		renderScreen();
		// No messages and no task movements at all: before the notification arm, this
		// window had zero steps and the transport had nothing to walk.
		const row = await screen.findByTestId("traffic-notification-row");
		expect(row.textContent).toContain("the backfill died halfway through");
		// The transport walks it: the cursor's readout names this notification.
		await waitFor(() =>
			expect(transport().getAttribute("aria-valuetext")).toContain(
				"the backfill died halfway through",
			),
		);
	});

	it("reads the archive only for the projects the user can see", async () => {
		setNotifications([notification()]);
		renderScreen();
		await screen.findByTestId("traffic-notification-row");
		expect(readNotificationLog).toHaveBeenCalled();
		for (const [query] of readNotificationLog.mock.calls)
			expect(query?.projectIds).toEqual(["proj-1"]);
	});

	it("re-reads the archive when a live notification is appended, without disturbing the running replay", async () => {
		setNotifications([notification()]);
		renderScreen();
		await screen.findByTestId("traffic-notification-row");
		const before = readNotificationLog.mock.calls.length;
		setNotifications([
			notification({ at: minutesAgo(1), message: "second one" }),
			notification(),
		]);
		window.dispatchEvent(new CustomEvent("rpc:notificationLogChanged", { detail: {} }));
		await waitFor(() =>
			expect(readNotificationLog.mock.calls.length).toBeGreaterThan(before),
		);
		// The replay walks a SNAPSHOT: an append must not stretch the timeline under
		// the cursor. Restarting takes the new snapshot, and the new row is in it.
		await userEvent.click(screen.getByText("Replay"));
		await waitFor(() => {
			seekToEnd();
			expect(screen.getAllByTestId("traffic-notification-row")).toHaveLength(2);
		});
	});
});

