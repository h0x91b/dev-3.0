import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Context } from "cordis";
import type { ReactNode } from "react";
import type { BranchStatus, Project, Task } from "../../../shared/types";
import type { HarnessApproval, HarnessConversation, HarnessQuestion } from "../../../shared/harness-conversation";
import { I18nProvider } from "../../i18n";
import { ApprovalCard } from "../../harness/HarnessApproval";
import { QuestionCard, QuestionRecord } from "../../components/HarnessConversationView";
import { clearBranchStatusCache } from "../../components/task-info-panel/branchStatusCache";
import { SessionPanel } from "../session-panel";
import { _resetHarnessModels } from "../../harness/model-lists";
import { _resetUsageLive, applyUsageEvent } from "../../harness/usage-live";
import { decisionCount, resetDecisionCounts } from "../../harness/decision-count";
import type { TaskInlineDiffRequest } from "../../components/task-inline-diff";
import { markSeen, resetLastSeenForTests, useLastSeenMarker } from "../../harness/last-seen";
import type { TaskPanelPresentation } from "../registry";

const { request } = vi.hoisted(() => ({
	request: {
		getAgentRateLimits: async () => null,
		getHarnessConversation: vi.fn(),
		getBranchStatus: vi.fn(),
		getHarnessUsage: vi.fn(),
		listHarnessModels: vi.fn(),
		getWaitingCards: vi.fn(),
	},
}));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));

const APPROVAL = {
	calls: [{ toolCallId: "c1", name: "bash", argsHash: "h", gated: true, summary: "taskkill /F /IM conpty.exe", detail: null }],
	parkedAt: "now",
	expired: null,
	reviewable: true,
} as unknown as HarnessApproval;

function conversation(overrides: Partial<HarnessConversation> = {}): HarnessConversation {
	return {
		messages: [],
		truncated: false, sessionId: "session-1",
		runningRunId: null,
		runningMessage: null,
		runStarts: {},
		runStats: {},
		interrupted: false,
		newerVersion: false,
		queued: 0,
		queue: { items: [], together: true, held: false, waitsFor: null },
		questions: { open: [], settled: [] },
		approval: null,
		extensionFailure: null,
		unsentTurn: null,
		composer: {} as HarnessConversation["composer"],
		...overrides,
	};
}

function branch(paths: string[]): BranchStatus {
	return {
		diffFiles: paths.length,
		diffFileStats: paths.map((path, i) => ({ path, insertions: i + 1, deletions: i })),
	} as unknown as BranchStatus;
}

const TASK = { id: "t1", projectId: "p1", worktreePath: "/wt/t1", baseBranch: "main" } as Task;
const PROJECT = { id: "p1", defaultBaseBranch: "main", defaultCompareRef: "origin/develop" } as Project;

type PanelOptions = { presentation?: TaskPanelPresentation; withApproval?: boolean; project?: Project; cards?: ReactNode; openDiff?: (request: TaskInlineDiffRequest) => void };

function renderPanel(options: PanelOptions = {}) {
	return render(panelTree(options));
}

function panelTree({ presentation = "docked", withApproval = false, project = PROJECT, cards, openDiff }: PanelOptions = {}) {
	return (
		<I18nProvider>
			<div data-task-workspace="t1">{withApproval && <ApprovalCard approval={APPROVAL} onDecide={async () => {}} />}{cards}</div>
			<SessionPanel ctx={{} as Context} taskId="t1" task={TASK} project={project} presentation={presentation} close={() => {}} openDiff={openDiff} />
		</I18nProvider>
	);
}

beforeEach(() => {
	clearBranchStatusCache();
	resetDecisionCounts();
	_resetUsageLive();
	_resetHarnessModels();
	request.getHarnessUsage.mockReset().mockResolvedValue(null);
	request.listHarnessModels.mockReset().mockResolvedValue([]);
	request.getHarnessConversation.mockReset();
	request.getBranchStatus.mockReset();
	Element.prototype.scrollIntoView = vi.fn();
});

describe("Session panel", () => {
	it("lists what waits on the user and brings the approval card into focus without arming Run", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation({
			approval: APPROVAL,
			questions: { open: [{ id: "q1", toolCallId: "q1", question: "Which fix should I ship?", options: [] }], settled: [] },
			queued: 2,
			runningRunId: "r1",
		}));
		request.getBranchStatus.mockResolvedValue(branch(["src/a.ts"]));
		renderPanel({ withApproval: true });

		const approvalRow = await screen.findByTestId("session-approval");
		expect(approvalRow.textContent).toBe("Approve or deny taskkill /F /IM conpty.exe");
		// The command reads as code, the way the chat shows it.
		expect(approvalRow.querySelector("code")?.textContent).toBe("taskkill /F /IM conpty.exe");
		// It reads as an action, like the approval row beside it; the verb is for screen readers only.
		expect(screen.getByTestId("session-question").textContent).toBe("Answer: Which fix should I ship?");
		// The tab and the Show rail read the same count while this panel is not on screen.
		expect(decisionCount("t1")).toBe(2);
		expect(screen.getByText("Waiting on you · 2")).toBeTruthy();
		expect(screen.getByTestId("session-queued").textContent).toBe("2 messages queued");
		// The run is parked on the user, so it is not "working".
		expect(screen.queryByTestId("session-running")).toBeNull();

		fireEvent.click(screen.getByTestId("session-approval"));
		// The card itself takes focus: a stray Space or Enter now must not run the gated call.
		expect(document.activeElement).toBe(screen.getByTestId("harness-approval"));
		expect(document.activeElement?.tagName).not.toBe("BUTTON");
		// Marked so a keyboard user still gets the ring that tabindex="-1" would otherwise drop.
		expect(screen.getByTestId("harness-approval").hasAttribute("data-reveal-focus")).toBe(true);
	});

	it("does not list an expired batch as waiting: it has no Run left (review 2688 W1)", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation({ approval: { ...APPROVAL, expired: "head" } as HarnessApproval }));
		request.getBranchStatus.mockResolvedValue(branch([]));
		renderPanel({ withApproval: true });
		expect(await screen.findByTestId("session-idle")).toBeTruthy();
		expect(screen.queryByTestId("session-approval")).toBeNull();
	});

	it("brings the waiting question into focus, not an earlier answered one", async () => {
		const old: HarnessQuestion = { id: "q-old", toolCallId: "q-old", question: "Old question?", options: ["Yes", "No"] };
		const waiting: HarnessQuestion = { id: "q-new", toolCallId: "q-new", question: "Which fix should I ship?", options: ["A", "B"] };
		request.getHarnessConversation.mockResolvedValue(conversation({ questions: { open: [waiting], settled: [] } }));
		request.getBranchStatus.mockResolvedValue(branch([]));
		renderPanel({
			cards: (
				<>
					<QuestionRecord question={old} settled={{ outcome: "answered", answer: "Yes", at: null }} projectId="p1" taskId="t1" />
					<QuestionCard question={waiting} onAnswer={async () => true} projectId="p1" taskId="t1" />
				</>
			),
		});

		fireEvent.click(await screen.findByTestId("session-question"));
		const focused = document.activeElement as HTMLElement;
		expect(focused.dataset.testid).toBe("harness-question");
		expect(focused.textContent).toContain("Which fix should I ship?");
		expect(focused.textContent).not.toContain("Old question?");
	});

	describe("since you left", () => {
		function Conversation({ newest }: { newest: string }) {
			useLastSeenMarker("t1", newest);
			return null;
		}
		const fileEdit = (n: number) => ({ kind: "tool" as const, id: `e${n}`, name: "edit", args: { path: `src/f${n}.ts` }, result: { text: "", isError: false } });

		beforeEach(() => {
			localStorage.clear();
			resetLastSeenForTests();
		});

		it("opens with what the agent did since the user left, and says nothing on a first visit", async () => {
			request.getHarnessConversation.mockResolvedValue(conversation({
				messages: [
					{ id: "u0", at: "x", role: "user", text: "Fix the cleanup" },
					{ id: "a1", at: "x", role: "assistant", blocks: [fileEdit(1), { kind: "text", text: "Found the cause: the terminal still holds the folder." }] },
				],
			}));
			request.getBranchStatus.mockResolvedValue(branch([]));
			const first = renderPanel({ cards: <Conversation newest="a1" /> });
			await screen.findByTestId("session-waiting");
			expect(screen.queryByTestId("session-since")).toBeNull();
			first.unmount();
			resetLastSeenForTests();

			markSeen("t1", "u0", Date.now() - 14 * 60_000 - 5_000);
			const view = renderPanel({ cards: <Conversation newest="a1" /> });
			const since = await screen.findByTestId("session-since");
			expect(since.querySelector("h3")?.textContent).toBe("Since you left · 14 min");
			// The time away ends at arrival: staying on the page does not stretch it.
			const now = Date.now();
			vi.spyOn(Date, "now").mockReturnValue(now + 3 * 3_600_000);
			view.rerender(panelTree({ cards: <Conversation newest="a1" /> }));
			expect(screen.getByTestId("session-since").querySelector("h3")?.textContent).toBe("Since you left · 14 min");
			vi.mocked(Date.now).mockRestore();
			expect(screen.getByTestId("session-since-reply").textContent).toBe("Found the cause: the terminal still holds the folder.");
			// One reply is the row itself; a count would only repeat it.
			expect(since.textContent).not.toContain("1 reply");
			expect(screen.getByTestId("session-since-file").textContent).toBe("src/f1.ts");
			expect(screen.queryByTestId("session-since-partial")).toBeNull();
			// Nothing waits on the user, so the summary leads.
			expect(screen.getByTestId("session-panel").querySelector("section")?.dataset.testid).toBe("session-since");
		});
	});

	describe("usage", () => {
		const USAGE = { tokens: { input: 120_000, output: 12_400, cacheRead: 48_000, cacheWrite: 2_000 }, contextTokens: 72_000, model: null, costUsd: 1.84, subscription: false, replies: 3, freedTokens: 0, contextFreed: 0 };
		const CHOICE = { accountId: "acc", model: { provider: "anthropic", id: "opus" } } as unknown as HarnessConversation["composer"]["choice"];

		it("shows the context bar, tokens and cost from the composer's store, and moves with a push", async () => {
			request.getHarnessConversation.mockResolvedValue(conversation({ composer: { account: null, choice: CHOICE } }));
			request.getBranchStatus.mockResolvedValue(branch([]));
			request.getHarnessUsage.mockResolvedValue(USAGE);
			request.listHarnessModels.mockResolvedValue([{ provider: "anthropic", id: "other", contextWindow: 100_000 }, { provider: "anthropic", id: "opus", contextWindow: 200_000 }]);
			renderPanel();

			const card = await screen.findByTestId("session-usage");
			await waitFor(() => expect(card.textContent).toContain("72k of 200k · 64% left"));
			expect(card.textContent).toContain("182k");
			expect(card.textContent).toContain("$1.84");
			expect(screen.getByTestId("session-usage-bar").getAttribute("aria-valuenow")).toBe("36");
			expect(request.getHarnessUsage).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1" });

			act(() => applyUsageEvent({ kind: "turn-stats", projectId: "p1", taskId: "t1", usage: { ...USAGE, contextTokens: 190_000 } } as never));
			expect(card.textContent).toContain("190k of 200k · 5% left");
			expect(screen.getByTestId("session-usage-bar").firstElementChild?.className).toContain("bg-danger");
		});

		it("agrees with the composer on a context edit mid-turn: the same marked estimate, then the next measure", async () => {
			request.getHarnessConversation.mockResolvedValue(conversation({ composer: { account: null, choice: CHOICE } }));
			request.getBranchStatus.mockResolvedValue(branch([]));
			request.getHarnessUsage.mockResolvedValue({ ...USAGE, contextTokens: 190_000 });
			request.listHarnessModels.mockResolvedValue([{ provider: "anthropic", id: "opus", contextWindow: 200_000 }]);
			renderPanel();

			const card = await screen.findByTestId("session-usage");
			await waitFor(() => expect(card.textContent).toContain("190k of 200k · 5% left"));
			act(() => applyUsageEvent({ kind: "turn-stats", projectId: "p1", taskId: "t1", usage: { ...USAGE, contextTokens: 190_000, contextFreed: 70_000 } } as never));
			expect(card.textContent).toContain("~120k of 200k · ~40% left");
			expect(card.textContent).toContain("Estimated until the agent's next reply");
			expect(screen.getByTestId("session-usage-bar").getAttribute("aria-valuenow")).toBe("60");
			expect(screen.getByTestId("session-usage-bar").firstElementChild?.className).not.toContain("bg-danger");
			// Another task's push never moves this one.
			act(() => applyUsageEvent({ kind: "turn-stats", projectId: "p1", taskId: "t2", usage: { ...USAGE, contextTokens: 10_000 } } as never));
			expect(card.textContent).toContain("~120k of 200k · ~40% left");
			act(() => applyUsageEvent({ kind: "turn-stats", projectId: "p1", taskId: "t1", usage: { ...USAGE, contextTokens: 124_000 } } as never));
			expect(card.textContent).toContain("124k of 200k · 38% left");
			expect(card.textContent).not.toContain("Estimated");
		});
	});
});
