import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
	within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
	AgentMessageLogPage,
	AgentMessageLogRow,
} from "../../shared/agent-message-log";
import { I18nProvider } from "../i18n";
import {
	noteTrafficArrival,
	resetTrafficSeen,
	resetTrafficStore,
} from "../agent-traffic";
import { setAgentTrafficEnabledForTests } from "../agent-traffic-flag";
import AgentTrafficIndicator from "../components/agent-traffic/AgentTrafficIndicator";
import AgentTrafficScreen, {} from "../components/agent-traffic/AgentTrafficScreen";
import { api } from "../rpc";

vi.mock("../components/agent-traffic/TrafficOrbit", () => ({
	default: () => <div aria-label="Project traffic map" />,
}));

const page: { value: AgentMessageLogPage } = {
	value: { rows: [], oldestDay: null, retentionDays: 30, hasMore: false },
};

const projectFixtures = { value: [{ id: "proj-1", name: "Project One" }] };
const additionalTasks: { value: Record<string, unknown>[] } = { value: [] };
const projectPages: { value: Record<string, AgentMessageLogPage> } = { value: {} };

const knownTaskIds: { value: string[] } = {
	value: ["task-a", "task-b", "task-c"],
};
/** Per-task extras a test needs on top of the default fixture (status, hibernated). */
const taskExtras: { value: Record<string, Record<string, unknown>> } = {
	value: {},
};

/** Stands in for the settings file: what a fresh install has is an empty object. */
const settings: { value: Record<string, unknown> } = { value: {} };

vi.mock("../rpc", () => ({
	api: {
		request: {
			readAgentMessageLog: vi.fn(({ projectId }: { projectId: string }) => Promise.resolve(projectPages.value[projectId] ?? page.value)),
			getGlobalSettings: vi.fn(() => Promise.resolve(settings.value)),
			saveGlobalSettings: vi.fn((next: Record<string, unknown>) => {
				settings.value = next;
				return Promise.resolve();
			}),
			getProjects: vi.fn(() =>
				Promise.resolve(projectFixtures.value),
			),
			sendAgentMessageNow: vi.fn(() => Promise.resolve({ spilledPath: null })),
			getTasks: vi.fn(({ projectId }: { projectId: string }) =>
				Promise.resolve(
					projectId !== "proj-1" ? additionalTasks.value.filter(task => task.projectId === projectId) : knownTaskIds.value.map((id, index) => ({
						id,
						projectId: "proj-1",
						seq: (index + 1) * 11,
						title:
							id === "task-a"
								? "Coordinator"
								: id === "task-b"
									? "Worker"
									: "Other worker",
						status: "in-progress",
						taskType: id === "task-a" ? "coordinator" : null,
						overview: "Current task overview",
						...(taskExtras.value[id] ?? {}),
					})),
				),
			),
		},
	},
}));

function row(over: Partial<AgentMessageLogRow> = {}): AgentMessageLogRow {
	return {
		v: 1,
		at: new Date().toISOString(),
		fromTaskId: "task-a",
		fromSeq: 11,
		fromTitle: "Coordinator",
		toTaskId: "task-b",
		toSeq: 22,
		toTitle: "Worker",
		toProjectId: "proj-1",
		kind: "immediate",
		body: "rebase before you push",
		bodyKind: "text",
		status: "delivered",
		...over,
	};
}

function setPage(
	rows: AgentMessageLogRow[],
	over: Partial<AgentMessageLogPage> = {},
) {
	page.value = {
		rows,
		oldestDay: rows.length ? "2026-08-01" : null,
		retentionDays: 30,
		hasMore: false,
		...over,
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	projectFixtures.value = [{ id: "proj-1", name: "Project One" }];
	additionalTasks.value = [];
	projectPages.value = {};
	resetTrafficStore();
	resetTrafficSeen();
	setPage([]);
	settings.value = {};
	knownTaskIds.value = ["task-a", "task-b", "task-c"];
	taskExtras.value = {};
	// The feature ships off; these tests describe it switched on. The off state has
	// its own suite in agent-traffic-flag.test.tsx.
	setAgentTrafficEnabledForTests(true);
});

afterEach(() => {
	setAgentTrafficEnabledForTests(false);
});

/** Put the last look an hour back so the seeded rows read as unread. */
function withUnread() {
	resetTrafficSeen();
	localStorage.setItem(
		"dev3-agent-traffic-seen",
		String(Date.now() - 60 * 60 * 1000),
	);
}

function renderIndicator() {
	return render(
		<I18nProvider>
			<AgentTrafficIndicator projectId="proj-1" onOpenLog={vi.fn()} />
		</I18nProvider>,
	);
}

describe("AgentTrafficIndicator (bar)", () => {
	it("appears with the unread count once messages land", async () => {
		withUnread();
		setPage([row(), row({ toTaskId: "task-c", toSeq: 33 })]);
		renderIndicator();
		const pill = await screen.findByTestId("agent-traffic-indicator");
		expect(pill.textContent).toContain("2");
		// Never colour-and-number only: the count needs a name a screen reader reads.
		expect(pill.getAttribute("aria-label")).toContain("2");
	});
});

function renderLog(
	onOpenTask = vi.fn(),
	projectId: string | null = "proj-1",
	focus: { taskId: string; projectId: string } | null = null,
) {
	return render(
		<I18nProvider>
			<AgentTrafficScreen projectId={projectId} focus={focus} onOpenTask={onOpenTask} />
		</I18nProvider>,
	);
}

async function choose(label: string, option: string) {
	await userEvent.click(screen.getByRole("combobox", { name: label }));
	await userEvent.click(await screen.findByRole("option", { name: option }));
}

async function messageRows(count: number) {
	const inspector = document.querySelector(".traffic-inspector");
	if (inspector?.hasAttribute("hidden"))
		await userEvent.click(screen.getByRole("button", { name: "Messages" }));
	await waitFor(() =>
		expect(screen.getAllByTestId("traffic-message-row")).toHaveLength(count),
	);
	return screen.getAllByTestId("traffic-message-row");
}

describe("AgentTrafficScreen live orbit", () => {
	it("shows persisted traffic from the last 24 hours immediately, with older history available", async () => {
		setPage([
			row({
				at: new Date(Date.now() - 5 * 86400000).toISOString(),
				subject: "Five days ago",
			}),
			row({
				at: new Date(Date.now() - 20 * 3600000).toISOString(),
				subject: "Earlier today",
			}),
		]);
		renderLog();
		// Entry lands on the trailing hour, so neither of these rows is in the
		// window yet — widening is what brings them back.
		expect(
			screen.getByRole("button", { name: "Time window: Last hour" }).textContent,
		).toContain("Last hour");
		await userEvent.click(
			screen.getByRole("button", { name: "Time window: Last hour" }),
		);
		await userEvent.click(screen.getByRole("button", { name: "Last 24 hours" }));
		expect((await messageRows(1))[0].textContent).toContain("Earlier today");
		await userEvent.click(
			screen.getByRole("button", { name: "Time window: Last 24 hours" }),
		);
		await userEvent.click(
			screen.getByRole("button", { name: "Loaded history" }),
		);
		expect(
			(await messageRows(2)).some((element) =>
				element.textContent?.includes("Five days ago"),
			),
		).toBe(true);
	});

	it("does not link an end whose task was removed", async () => {
		knownTaskIds.value = ["task-a"];
		setPage([row({ fromProjectId: "proj-1" })]);
		renderLog();
		await userEvent.click((await messageRows(1))[0]);
		const inspector = within(screen.getByRole("complementary"));
		expect(inspector.getByRole("button", { name: "Open task Coordinator" })).toBeInTheDocument();
		expect(inspector.queryByRole("button", { name: "Open task #22" })).toBeNull();
		expect(inspector.queryByRole("button", { name: "Open task Worker" })).toBeNull();
		expect(inspector.getByText(/Worker/)).toBeTruthy();
	});

	it("opens the receiver only from its explicit action, not message selection", async () => {
		setPage([row()]);
		const onOpenTask = vi.fn();
		renderLog(onOpenTask);
		await userEvent.click((await messageRows(1))[0]);
		expect(onOpenTask).not.toHaveBeenCalled();
		await userEvent.click(
			await screen.findByRole("button", { name: "Open task" }),
		);
		expect(onOpenTask).toHaveBeenCalledWith("task-b", "proj-1", { archived: false });
	});

	it("adds pushed durable traffic without reopening or losing the search", async () => {
		setPage([row({ subject: "Report baseline" })]);
		renderLog();
		await messageRows(1);
		fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Report" } });
		setPage([...page.value.rows, row({ subject: "Report arrived" })]);
		act(() => noteTrafficArrival("proj-1"));
		await messageRows(2);
		expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe(
			"Report",
		);
	});

	it("shows a load error and recovers on retry", async () => {
		vi.mocked(api.request.getProjects).mockRejectedValueOnce(
			new Error("offline"),
		);
		setPage([row({ subject: "Recovered report" })]);
		renderLog();
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Some traffic data could not be loaded",
		);
		await userEvent.click(screen.getByRole("button", { name: "Retry" }));
		expect((await messageRows(1))[0].textContent).toContain("Recovered report");
		expect(screen.queryByRole("alert")).toBeNull();
	});
});

// Two presentations, one feature. The picker chooses between them; the Settings
// toggle still decides whether any of it exists (agent-traffic-flag.test.tsx).
/**
 * Entering the screen is its own contract: Live, with the camera following, and
 * nothing playing. The screen used to replay the trailing hour by itself, which
 * took the stage before the reader had asked for anything. Replay is still there
 * — it just has to be asked for, and it still starts at the window's beginning.
 */
describe("AgentTrafficScreen entry", () => {
	/** The tests' default is reduced-motion; motion has to be asked for. */
	function allowMotion() {
		return vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
			matches: false, media: query, onchange: null, addEventListener() {}, removeEventListener() {},
			addListener() {}, removeListener() {}, dispatchEvent: () => false,
		}) as unknown as MediaQueryList);
	}

	const counter = () => document.querySelector(".traffic-event-counter")?.textContent;
	const playLabel = () => screen.getByTestId("traffic-play").getAttribute("aria-label");
	const liveActive = () =>
		screen.getByRole("button", { name: "Live" }).className.includes("is-active");
	const following = () =>
		document.querySelector(".traffic-nodes")?.getAttribute("data-follow");

	it("opens on Live with the camera following and no replay running, replays from the first event on Play, and re-enters on Live", async () => {
		const media = allowMotion();
		try {
			setPage([
				row({ at: new Date(Date.now() - 50 * 60000).toISOString(), subject: "Oldest in the hour" }),
				row({ at: new Date(Date.now() - 20 * 60000).toISOString(), subject: "Middle" }),
				row({ subject: "Newest" }),
			]);
			const first = renderLog();
			await waitFor(() => expect(counter()).toBe("3 / 3"));
			// No cursor: the readout stands on the newest event, Live is the active
			// mode, the transport is idle and the stage is following.
			expect(playLabel()).toBe("Play replay");
			expect(liveActive()).toBe(true);
			expect(following()).toBe("true");
			expect(document.querySelector(".traffic-event-subject")?.textContent).toContain("Newest");
			// A settled load with motion allowed is exactly where the old autoplay
			// fired; nothing may start it after the fact either.
			await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
			expect(playLabel()).toBe("Play replay");
			expect(liveActive()).toBe(true);

			// Replay is still there when asked for, and starts at the window's beginning.
			await userEvent.click(screen.getByTestId("traffic-play"));
			expect(counter()).toBe("1 / 3");
			expect(playLabel()).toBe("Pause replay");
			expect(liveActive()).toBe(false);
			expect(document.querySelector(".traffic-event-subject")?.textContent).toContain("Oldest in the hour");
			// And Live hands the stage back.
			await userEvent.click(screen.getByRole("button", { name: "Live" }));
			expect(counter()).toBe("3 / 3");
			expect(playLabel()).toBe("Play replay");

			// Re-entering comes back on Live, not on the last cursor.
			await userEvent.click(screen.getByTestId("traffic-play"));
			expect(counter()).toBe("1 / 3");
			first.unmount();
			renderLog();
			await waitFor(() => expect(counter()).toBe("3 / 3"));
			expect(playLabel()).toBe("Play replay");
			expect(liveActive()).toBe(true);
			expect(following()).toBe("true");
		} finally {
			media.mockRestore();
		}
	});
});

it("Focus reveals a hibernated task selected from the task list without waking it", async () => {
	taskExtras.value = { "task-c": { hibernated: true } };
	setPage([row()]);
	renderLog();
	await messageRows(1);
	expect(screen.getAllByTestId("traffic-node-card")).toHaveLength(2);
	await userEvent.click(
		within(screen.getByRole("complementary")).getByRole("button", {
			name: "Tasks",
		}),
	);
	const task = Array.from(document.querySelectorAll(".traffic-task-row")).find(
		(el) => el.textContent?.includes("#33"),
	);
	await userEvent.click(task as HTMLElement);
	await userEvent.click(screen.getByRole("button", { name: "Focus" }));
	expect(screen.getAllByTestId("traffic-node-card")).toHaveLength(3);
	expect(
		screen
			.getAllByTestId("traffic-node-card")
			.find((el) => el.classList.contains("is-parked")),
	).toBeTruthy();
	expect(
		screen.getByRole("button", { name: "Follow" }).getAttribute("aria-pressed"),
	).toBe("false");
});

describe("Replay reconstructs the board at the cursor", () => {
	const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
	const card = (seq: string) =>
		screen.getAllByTestId("traffic-node-card").find(el => el.textContent?.includes(seq))!;
	const counter = () => document.querySelector(".traffic-event-counter")!.textContent!.trim();
	const readout = () => document.querySelector(".traffic-event-subject")!.textContent!;

	/**
	 * task-b is COMPLETED right now and its movements say it only got there fifteen
	 * minutes ago. Every assertion below is about not letting the first fact leak
	 * into the earlier part of the replay.
	 *
	 * The timeline that produces, oldest first:
	 *   1 task  created           (-25)   task-b appears, Your Review
	 *   2 task  -> in-progress    (-22)
	 *   3 msg   to task-c         (-21)
	 *   4 msg   First exchange    (-20)
	 *   5 task  -> completed      (-15)   ← a step with NO message anywhere near it
	 *   6 msg   Second exchange   (-10)
	 * task-c has no movements at all, so it contributes no steps and no history.
	 *
	 * task-b is deliberately born into Your Review rather than To Do: a To Do card
	 * is not drawn at all (see `kanbanOrder`), so a fixture starting there could
	 * assert nothing about the cursor. Every case below — no future-status leak,
	 * forwards/backwards symmetry, an unknown past, and the card withheld until its
	 * recorded creation — needs a status the stage actually draws.
	 */
	function setUpHistory() {
		setPage([
			row({ at: ago(10), subject: "Second exchange", toTaskId: "task-b", toSeq: 22 }),
			row({ at: ago(20), subject: "First exchange", toTaskId: "task-b", toSeq: 22 }),
			row({ at: ago(21), subject: "Sidebar note", toTaskId: "task-c", toSeq: 33 }),
		]);
		taskExtras.value = {
			"task-b": {
				status: "completed",
				movements: [
					{ id: "m1", at: ago(25), kind: "created", to: "review-by-user", toColumnId: null },
					{ id: "m2", at: ago(22), kind: "status", from: "review-by-user", to: "in-progress", fromColumnId: null, toColumnId: null },
					{ id: "m3", at: ago(15), kind: "status", from: "in-progress", to: "completed", fromColumnId: null, toColumnId: null },
				],
			},
			"task-c": { status: "in-progress" },
		};
	}

	async function replayFromStart() {
		setUpHistory();
		renderLog();
		const play = await screen.findByRole("button", { name: "Play replay" });
		await waitFor(() => expect(play.hasAttribute("disabled")).toBe(false));
		await userEvent.click(play);
		await userEvent.click(screen.getByRole("button", { name: "Pause replay" }));
	}

	async function next(times = 1) {
		for (let i = 0; i < times; i++)
			await userEvent.click(screen.getByRole("button", { name: "Next message" }));
	}

	// One replay, walked step by step: every assertion is about not letting today's
	// completed status leak into the earlier part of the timeline.
	it("walks movements and messages forwards and back, stamping completion only at its recorded step", async () => {
		await replayFromStart();
		const state = () => card("#22").textContent!.replace(/Current task overview.*$/, "");
		// Six steps: three movements and three messages, not just the three messages.
		expect(counter()).toBe("1 / 6");
		// Never reads the current completed status back into the past.
		expect(card("#22").textContent).toContain("Your Review");
		// An unrecorded past renders as unknown, not as today's status: task-c is
		// in-progress NOW and has no movements.
		expect(card("#33").getAttribute("data-history")).toBe("unrecorded");
		expect(card("#33").textContent).toContain("Status not recorded");
		expect(card("#33").textContent).not.toContain("Agent is Working");
		// No status colour either — an unknown past is neutral, not tinted.
		expect(card("#33").getAttribute("style")).toContain("--node-status: rgb(var(--text-tertiary))");
		// Still shown: we cannot know it did not exist.
		expect(card("#33").getAttribute("data-unborn")).toBeNull();
		expect(card("#22").getAttribute("data-history")).toBeNull();

		const kinds: string[] = [readout()];
		const forward: string[] = [state()];
		await next();
		kinds.push(readout());
		forward.push(state());
		expect(card("#22").textContent).toContain("Agent is Working");
		expect(card("#22").textContent).not.toContain("Completed");
		expect(card("#22").className).not.toContain("is-completed");
		expect(card("#22").querySelector(".traffic-node-stamp")).toBeNull();
		// The same stage ring the Kanban card and the Active Tasks row carry, reading
		// the projection at the cursor — in-progress is stage 2 — not today's status.
		const rail = card("#22").querySelector(".traffic-node-rail")!;
		expect(rail.querySelector("[role='img']")!.getAttribute("aria-label")).toBe("Stage 2 of 7");
		// Silent to assistive tech: the card's own aria-label already says the status.
		expect(rail.getAttribute("aria-hidden")).toBe("true");
		// task-c has no recorded past, so there is no stage to claim: strip only.
		expect(card("#33").querySelector(".traffic-node-rail")!.children.length).toBe(0);

		for (let i = 0; i < 3; i++) { await next(); kinds.push(readout()); forward.push(state()); }
		// Step 5: stamped at the recorded completion — word plus its own icon.
		const stamped = card("#22");
		expect(stamped.className).toContain("is-completed");
		const stamp = stamped.querySelector(".traffic-node-stamp")!;
		expect(stamp.textContent).toContain("Completed");
		expect(stamp.querySelector("svg.traffic-icon")).toBeTruthy();
		expect(stamped.getAttribute("aria-label")).toContain("Completed");

		await next();
		kinds.push(readout());
		forward.push(state());
		expect(kinds.map(text =>
			text.includes("Task created") ? "created"
				: text.includes("Board move") ? "move"
					: "message",
		)).toEqual(["created", "move", "message", "message", "move", "message"]);
		// Step 5 is a movement with no message anywhere near it — the case a
		// message-indexed cursor could not express at all.
		expect(counter()).toBe("6 / 6");

		// Backwards through exactly the states it walked forwards; scrubbing back past
		// the completion unstamps the card.
		const backward: string[] = [state()];
		for (let i = 0; i < 5; i++) {
			await userEvent.click(screen.getByRole("button", { name: "Previous message" }));
			backward.push(state());
			if (i === 1) {
				expect(card("#22").className).not.toContain("is-completed");
				expect(card("#22").querySelector(".traffic-node-stamp")).toBeNull();
				expect(card("#22").textContent).toContain("Agent is Working");
			}
		}
		expect([...backward].reverse()).toEqual(forward);

		// Live drops every historical marker and shows the states as they are.
		await userEvent.click(screen.getByRole("button", { name: "Live" }));
		await waitFor(() => expect(card("#22").className).toContain("is-completed"));
		expect(card("#33").getAttribute("data-history")).toBeNull();
		expect(card("#33").textContent).toContain("Agent is Working");
		expect(
			screen.getAllByTestId("traffic-node-card").some(el => el.getAttribute("data-unborn")),
		).toBe(false);
	});
});

describe("AgentTrafficScreen project scope", () => {
	/** Two boards, one of which said nothing all window and never moved a card. */
	function setUpTwoProjects() {
		projectFixtures.value = [
			{ id: "proj-1", name: "Project One" },
			{ id: "proj-2", name: "Project Two" },
		];
		additionalTasks.value = [{
			id: "task-idle", projectId: "proj-2", seq: 91, title: "Idle worker",
			status: "in-progress", taskType: null, overview: "Nothing recorded",
		}];
		projectPages.value = {
			"proj-1": { rows: [row({ subject: "Live chatter" })], oldestDay: "2026-08-01", retentionDays: 30, hasMore: false },
			"proj-2": { rows: [], oldestDay: null, retentionDays: 30, hasMore: false },
		};
	}
	const taskStat = () => document.querySelectorAll(".traffic-stat b")[1]?.textContent;
	const scopeName = () => document.querySelector(".traffic-summary strong")?.textContent;
	const cardTitles = () => screen.getAllByTestId("traffic-node-card").map((card) => card.textContent ?? "").join(" | ");

	it("opens on the active projects without the silent board, and keeps All projects unfiltered", async () => {
		setUpTwoProjects();
		renderLog(vi.fn(), null);
		await waitFor(() => expect(scopeName()).toBe("All active projects"));
		// proj-1's three tasks only: proj-2 exists and is running, and neither is a
		// recorded event, so it does not occupy the stage.
		await waitFor(() => expect(taskStat()).toBe("3"));
		expect(cardTitles()).not.toContain("Idle worker");
		await choose("Project", "All projects");
		await waitFor(() => expect(scopeName()).toBe("All projects"));
		expect(taskStat()).toBe("4");
		await waitFor(() => expect(cardTitles()).toContain("Idle worker"));
	});
});

describe("Agent traffic inspector composer", () => {
	/** Open the Tasks tab and select one node by its seq label. */
	async function selectTask(seq: string) {
		const inspector = document.querySelector(".traffic-inspector");
		if (inspector?.hasAttribute("hidden")) {
			await userEvent.click(screen.getByRole("button", { name: "Messages" }));
		}
		await userEvent.click(screen.getByRole("button", { name: "Tasks" }));
		const rows = await screen.findAllByRole("button", { name: new RegExp(`^${seq}\\b`) });
		await userEvent.click(rows[0]);
	}
	const composer = () => screen.getByTestId("traffic-composer");
	const box = () => within(composer()).getByRole("textbox");
	const sendButton = () => screen.getByTestId("traffic-composer-send");
	const statusLine = () => screen.getByTestId("traffic-composer-status").textContent;

	it("sends the typed text to the selected task as a user message, from the button and on the modifier, keeping plain Enter a newline", async () => {
		setPage([row()]);
		renderLog();
		await selectTask("#22");
		await userEvent.type(box(), "a{Enter}b");
		expect(api.request.sendAgentMessageNow).not.toHaveBeenCalled();
		expect((box() as HTMLTextAreaElement).value).toBe("a\nb");
		await userEvent.click(sendButton());
		await waitFor(() =>
			expect(api.request.sendAgentMessageNow).toHaveBeenCalledWith({
				taskId: "task-b",
				projectId: "proj-1",
				text: "a\nb",
			}),
		);
		// The box empties and says what actually happened — typed into a pane, which
		// is not a claim that the agent read it.
		await waitFor(() => expect((box() as HTMLTextAreaElement).value).toBe(""));
		expect(statusLine()).toContain("Typed into the agent's pane");

		await userEvent.type(box(), "c");
		fireEvent.keyDown(box(), { key: "Enter", metaKey: true });
		await waitFor(() =>
			expect(api.request.sendAgentMessageNow).toHaveBeenLastCalledWith(
				expect.objectContaining({ text: "c" }),
			),
		);
	});

	it("says a send waits behind the agent's open prompt, and keeps the text and names the failure when nothing was delivered", async () => {
		vi.mocked(api.request.sendAgentMessageNow)
			.mockResolvedValueOnce({ spilledPath: null, status: "held", reason: "behind-prompt" })
			.mockRejectedValueOnce(
				new Error("Could not deliver the message — the task has no live agent session."),
			);
		setPage([row()]);
		renderLog();
		await selectTask("#22");
		await userEvent.type(box(), "rebase");
		await userEvent.click(sendButton());
		await waitFor(() => expect(statusLine()).toContain("Waits behind the agent's open prompt"));
		expect(statusLine()).not.toContain("Typed into the agent's pane");

		await waitFor(() => expect((box() as HTMLTextAreaElement).value).toBe(""));
		await userEvent.type(box(), "there?");
		await userEvent.click(sendButton());
		await waitFor(() => expect(statusLine()).toContain("Not sent"));
		expect(statusLine()).toContain("no live agent session");
		expect((box() as HTMLTextAreaElement).value).toBe("there?");
	});

	it("addresses the selected task's own project while the scope spans several", async () => {
		projectFixtures.value = [
			{ id: "proj-1", name: "Project One" },
			{ id: "proj-2", name: "Project Two" },
		];
		additionalTasks.value = [{
			id: "task-far", projectId: "proj-2", seq: 91, title: "Far worker",
			status: "in-progress", taskType: null, overview: "Nothing recorded",
		}];
		projectPages.value = {
			"proj-1": { rows: [row()], oldestDay: "2026-08-01", retentionDays: 30, hasMore: false },
			"proj-2": {
				rows: [row({ toTaskId: "task-far", toSeq: 91, toTitle: "Far worker", toProjectId: "proj-2" })],
				oldestDay: "2026-08-01", retentionDays: 30, hasMore: false,
			},
		};
		renderLog(vi.fn(), null);
		await selectTask("#91");
		await userEvent.type(box(), "ping");
		await userEvent.click(sendButton());
		await waitFor(() =>
			expect(api.request.sendAgentMessageNow).toHaveBeenCalledWith({
				taskId: "task-far",
				projectId: "proj-2",
				text: "ping",
			}),
		);
	});

	it("warns before you type when no session is running, and never starts one", async () => {
		taskExtras.value = { "task-b": { runtimeState: { runtime: "idle", updatedAt: Date.now() } } };
		setPage([row()]);
		renderLog();
		await selectTask("#22");
		expect(statusLine()).toContain("No session running");
		expect(statusLine()).toContain("Nothing is started for you");
	});

	it("keeps one draft per task across selection changes", async () => {
		taskExtras.value = {
			"task-b": { runtimeState: { runtime: "running", updatedAt: Date.now() } },
			"task-c": { runtimeState: { runtime: "running", updatedAt: Date.now() } },
		};
		setPage([row(), row({ toTaskId: "task-c", toSeq: 33, toTitle: "Other worker" })]);
		renderLog();
		await selectTask("#22");
		await userEvent.type(box(), "draft");
		await selectTask("#33");
		expect((box() as HTMLTextAreaElement).value).toBe("");
		await selectTask("#22");
		expect((box() as HTMLTextAreaElement).value).toBe("draft");
	});
});
