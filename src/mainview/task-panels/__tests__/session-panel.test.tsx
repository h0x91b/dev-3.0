import { CONTEXT_BUDGET_EVENT } from "../../harness/useHarnessConversation";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Context } from "cordis";
import type { ReactNode } from "react";
import type { BranchStatus, Project, Task } from "../../../shared/types";
import type { HarnessApproval, HarnessConversation, HarnessQuestion } from "../../../shared/harness-conversation";
import type { WaitingCard } from "../../../shared/waiting-cards";
import { registerCardReveal } from "../../harness/waiting-cards";
import { I18nProvider } from "../../i18n";
import { ApprovalCard } from "../../harness/HarnessApproval";
import { QuestionCard, QuestionRecord } from "../../components/HarnessConversationView";
import { branchStatusCacheKey, clearBranchStatusCache, writeCachedBranchStatus } from "../../components/task-info-panel/branchStatusCache";
import { SESSION_MAX_FILES, SessionPanel } from "../session-panel";
import { _resetHarnessModels, loadHarnessModels } from "../../harness/model-lists";
import { _resetUsageLive, applyUsageEvent } from "../../harness/usage-live";
import { decisionCount, resetDecisionCounts } from "../../harness/decision-count";
import type { TaskInlineDiffRequest } from "../../components/task-inline-diff";
import { APPROVAL_DECISION, DecisionDock, questionDecision } from "../../harness/DecisionDock";
import { markSeen, resetLastSeenForTests, useLastSeenMarker } from "../../harness/last-seen";
import type { TaskPanelPresentation } from "../registry";
import { _resetHarnessChatSelectionForTests, focusHarnessChat, useDev3TaskTerminal } from "../../harness/chat-selection";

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
	it("counts the question about an API key among what waits, and names it", async () => {
		const payment = { accountId: "acc-1", provider: "anthropic", label: "Work", wasSubscription: true as const };
		request.getHarnessConversation.mockResolvedValue(conversation({ composer: { payment } as HarnessConversation["composer"] }));
		renderPanel();
		expect((await screen.findByTestId("session-payment")).textContent).toBe("Use an API key for this chat?");
		await waitFor(() => expect(decisionCount("t1")).toBe(1));
	});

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

	it("names the subagent that asks, as the card and the board do (review 2674 D3)", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation({ approval: { ...APPROVAL, subagent: { id: "call_1", label: "scan logs" } }, runningRunId: "r1" }));
		request.getBranchStatus.mockResolvedValue(branch([]));
		renderPanel({ withApproval: true });
		expect((await screen.findByTestId("session-approval")).textContent).toBe("Subagent “scan logs” asks: approve or deny taskkill /F /IM conpty.exe");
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

	it("brings a dev3 task's conversation in front of its joined terminal before focusing the card", async () => {
		const joined = { ...TASK, agentId: "builtin-dev3", status: "in-progress", sessionState: { panes: [{ paneId: "%5", main: false }] } } as unknown as Task;
		function BehindTerminal({ children }: { children: ReactNode }) {
			const { selected } = useDev3TaskTerminal(joined);
			return <div data-testid="behind-terminal" inert={selected}>{children}</div>;
		}
		const waiting: HarnessQuestion = { id: "q-new", toolCallId: "q-new", question: "Which fix should I ship?", options: ["A", "B"] };
		request.getHarnessConversation.mockResolvedValue(conversation({ questions: { open: [waiting], settled: [] } }));
		request.getBranchStatus.mockResolvedValue(branch([]));
		_resetHarnessChatSelectionForTests();
		focusHarnessChat("t1", null);
		renderPanel({ cards: <BehindTerminal><QuestionCard question={waiting} onAnswer={async () => true} projectId="p1" taskId="t1" /></BehindTerminal> });

		const row = await screen.findByTestId("session-question");
		const covered = screen.getByTestId("behind-terminal");
		const card = screen.getByTestId("harness-question");
		expect(covered).toHaveAttribute("inert");
		let coveredAtFocus: boolean | undefined;
		card.addEventListener("focus", () => { coveredAtFocus = covered.hasAttribute("inert"); });
		fireEvent.click(row);
		expect(document.activeElement).toBe(card);
		expect(coveredAtFocus).toBe(false);
		sessionStorage.clear();
		_resetHarnessChatSelectionForTests();
	});

	it("lists the chat's waiting cards around its question, counts them, and takes the reader to one", async () => {
		const card = (kind: "permission" | "offer", seq: number): WaitingCard => ({ kind, key: `${kind}:${seq}`, cardId: `c${seq}`, entryId: "e", since: "", ask: "command", task: { projectId: "p1", taskId: `t${seq}`, seq, variantIndex: null, title: `Task ${seq}` } }) as WaitingCard;
		request.getWaitingCards.mockImplementation(async ({ kind }: { kind: "permission" | "offer" }) => [card(kind, kind === "permission" ? 7 : 8)]);
		request.getHarnessConversation.mockResolvedValue(conversation({ questions: { open: [{ id: "q", toolCallId: "q", question: "Which fix?", options: [] }], settled: [] } }));
		request.getBranchStatus.mockResolvedValue(branch([]));
		const reveal = vi.fn();
		const stop = registerCardReveal("t1", reveal);
		renderPanel();
		await waitFor(() => expect(screen.getAllByTestId("session-waiting-card")).toHaveLength(2));
		const section = screen.getByTestId("session-waiting");
		expect([...section.querySelectorAll("button")].map((row) => row.textContent)).toEqual(["#7 asks for permission · Task 7", "Answer: Which fix?", "Message to #8 not sent · Task 8"]);
		expect(within(section).getByRole("heading")).toHaveTextContent("Waiting on you · 3");
		await waitFor(() => expect(decisionCount("t1")).toBe(3));
		fireEvent.click(screen.getAllByTestId("session-waiting-card")[1]);
		expect(reveal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ key: "offer:8" }));
		stop();
		request.getWaitingCards.mockReset();
	});

	it("opens a reference in the waiting question apart from the row", async () => {
		const waiting: HarnessQuestion = { id: "q-ref", toolCallId: "q-ref", question: "Merge <pr:7>?", options: [] };
		request.getHarnessConversation.mockResolvedValue(conversation({ questions: { open: [waiting], settled: [] } }));
		request.getBranchStatus.mockResolvedValue(branch([]));
		renderPanel();
		const row = await screen.findByRole("button", { name: "Answer: Merge pr:7?" });
		expect(row.querySelector("button")).toBeNull();
		expect(row.parentElement?.querySelector('[data-task-ref="pr:7"]')).not.toBeNull();
	});

	it("fronts the waiting question's tab in the decision dock and focuses its card", async () => {
		const waiting: HarnessQuestion = { id: "q-new", toolCallId: "q-new", question: "Which fix should I ship?", options: ["A", "B"] };
		request.getHarnessConversation.mockResolvedValue(conversation({ questions: { open: [waiting], settled: [] } }));
		request.getBranchStatus.mockResolvedValue(branch([]));
		const decisions = [
			{ key: APPROVAL_DECISION, label: "Run the calls?", card: <ApprovalCard approval={APPROVAL as HarnessApproval} onDecide={async () => {}} /> },
			{ key: questionDecision("q-new"), label: "Which fix?", card: <QuestionCard question={waiting} onAnswer={async () => true} projectId="p1" taskId="t1" /> },
		];
		renderPanel({ cards: <DecisionDock taskId="t1" decisions={decisions} onEmpty={() => {}} /> });
		expect(screen.getByRole("tab", { name: "Run the calls?" }).getAttribute("aria-selected")).toBe("true");

		fireEvent.click(await screen.findByTestId("session-question"));
		expect(screen.getByRole("tab", { name: "Which fix?" }).getAttribute("aria-selected")).toBe("true");
		const focused = document.activeElement as HTMLElement;
		expect(focused.dataset.testid).toBe("harness-question");
		expect(focused.textContent).toContain("Which fix should I ship?");
		expect(focused.hasAttribute("data-reveal-focus")).toBe(true);
	});

	it("takes the waiting card when a provider reused the waiting question's call id", async () => {
		const old: HarnessQuestion = { id: "q-old", toolCallId: "call_0", question: "Old question?", options: ["Yes", "No"] };
		const waiting: HarnessQuestion = { id: "q-new", toolCallId: "call_0", question: "Which fix should I ship?", options: ["A", "B"] };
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
		expect((document.activeElement as HTMLElement).textContent).toContain("Which fix should I ship?");
	});

	it("leaves focus alone when the waiting question has no card on screen", async () => {
		const old: HarnessQuestion = { id: "q-old", toolCallId: "q-old", question: "Old question?", options: ["Yes", "No"] };
		request.getHarnessConversation.mockResolvedValue(conversation({ questions: { open: [{ id: "q-new", toolCallId: "q-new", question: "Which fix should I ship?", options: [] }], settled: [] } }));
		request.getBranchStatus.mockResolvedValue(branch([]));
		renderPanel({ cards: <QuestionRecord question={old} settled={{ outcome: "answered", answer: "Yes", at: null }} projectId="p1" taskId="t1" /> });

		const row = await screen.findByTestId("session-question");
		row.focus();
		fireEvent.click(row);
		expect(document.activeElement).toBe(row);
		expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
	});

	it("says the agent is working while a turn runs and nothing waits", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation({ runningRunId: "r1" }));
		request.getBranchStatus.mockResolvedValue(branch([]));
		renderPanel();

		expect(await screen.findByTestId("session-running")).toBeTruthy();
		expect(screen.queryByTestId("session-idle")).toBeNull();
	});

	it("shows what the task header last read, without a request of its own", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation());
		const paths = Array.from({ length: SESSION_MAX_FILES + 3 }, (_, i) => `src/deep/folder/file-${i}.ts`);
		writeCachedBranchStatus(branchStatusCacheKey("t1", "origin/release"), branch(paths));
		renderPanel();

		expect(await screen.findByTestId("session-idle")).toBeTruthy();
		expect(screen.getAllByTestId("session-file")).toHaveLength(SESSION_MAX_FILES);
		expect(screen.getByText("+3 more files")).toBeTruthy();
		expect(screen.getByText(`Files changed · ${SESSION_MAX_FILES + 3}`)).toBeTruthy();
		// The file name is its own element, so a short row cuts the folder, never the name.
		expect(screen.getByText("file-0.ts")).toBeTruthy();
		expect(screen.getAllByText("src/deep/folder/")).toHaveLength(SESSION_MAX_FILES);
		expect(request.getBranchStatus).not.toHaveBeenCalled();

		// A later header poll shows up here as it lands.
		writeCachedBranchStatus(branchStatusCacheKey("t1", "origin/release"), branch(["only.ts"]));
		await waitFor(() => expect(screen.getAllByTestId("session-file")).toHaveLength(1));
	});

	it("with nothing read yet, asks once against the header's compare ref", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation());
		request.getBranchStatus.mockResolvedValue(branch(["a.ts"]));
		renderPanel();

		await waitFor(() => expect(screen.getAllByTestId("session-file")).toHaveLength(1));
		expect(request.getBranchStatus).toHaveBeenCalledTimes(1);
		expect(request.getBranchStatus).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", compareRef: "origin/develop" });
	});

	it("offers Retry when the branch cannot be read", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation());
		request.getBranchStatus.mockRejectedValueOnce(new Error("git failed")).mockResolvedValueOnce(branch([]));
		renderPanel();

		fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
		expect(await screen.findByText("No changes on this branch yet")).toBeTruthy();
	});

	it("leaves out Files changed for a task with no repo to read", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation());
		renderPanel({ project: { ...PROJECT, kind: "virtual" } as Project });

		expect(await screen.findByTestId("session-idle")).toBeTruthy();
		expect(screen.queryByTestId("session-files")).toBeNull();
		expect(request.getBranchStatus).not.toHaveBeenCalled();
	});

	describe("since you left", () => {
		function Conversation({ newest }: { newest: string }) {
			useLastSeenMarker("t1", newest);
			return null;
		}
		const fileEdit = (n: number) => ({ kind: "tool" as const, id: `e${n}`, name: "edit", args: { path: `src/f${n}.ts` }, result: { text: "", isError: false } });
		const spawn = (n: number) => ({ kind: "tool" as const, id: `s${n}`, name: "subagent", args: { label: `scan ${n}` } });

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

		it("names five files and five subagents, counts the rest, and puts a pending decision above it", async () => {
			const many = [1, 2, 3, 4, 5, 6, 7];
			request.getHarnessConversation.mockResolvedValue(conversation({
				approval: APPROVAL,
				truncated: true,
				messages: [{ id: "a1", at: "x", role: "assistant", blocks: [...many.map(fileEdit), ...many.map(spawn), { kind: "text", text: "Done." }] }],
			}));
			request.getBranchStatus.mockResolvedValue(branch([]));
			markSeen("t1", "scrolled-out", Date.now() - 60_000);
			renderPanel({ cards: <Conversation newest="a1" /> });

			const since = await screen.findByTestId("session-since");
			expect(screen.getAllByTestId("session-since-file")).toHaveLength(5);
			expect(screen.getAllByTestId("session-since-subagent")).toHaveLength(5);
			expect(since.textContent).toContain("+2 more files");
			expect(since.textContent).toContain("+2 more subagents");
			expect(screen.getByTestId("session-since-partial")).toBeTruthy();
			const order = [...screen.getByTestId("session-panel").querySelectorAll("section")].map((section) => section.dataset.testid);
			expect(order.indexOf("session-waiting")).toBeLessThan(order.indexOf("session-since"));
		});
	});

	it("counts the replies and gives a since-you-left file the branch's +/−", async () => {
		const reply = (id: string, text: string) => ({ id, at: "x", role: "assistant" as const, blocks: [{ kind: "text" as const, text }] });
		request.getHarnessConversation.mockResolvedValue(conversation({
			messages: [
				{ id: "u0", at: "x", role: "user", text: "Fix it" },
				reply("a1", "Looking."),
				{ id: "a2", at: "x", role: "assistant", blocks: [{ kind: "tool", id: "e1", name: "edit", args: { path: "src/b.ts" }, result: { text: "", isError: false } }, { kind: "text", text: "Fixed." }] },
			],
		}));
		request.getBranchStatus.mockResolvedValue(branch(["src/a.ts", "src/b.ts"]));
		localStorage.clear();
		resetLastSeenForTests();
		markSeen("t1", "u0", Date.now() - 60_000);
		function Seen() {
			useLastSeenMarker("t1", "a2");
			return null;
		}
		renderPanel({ cards: <Seen /> });

		const since = await screen.findByTestId("session-since");
		expect(since.textContent).toContain("2 replies");
		await waitFor(() => expect(since.textContent).toContain("+2 −1"));
	});

	it("opens a changed file in the branch diff, against the panel's compare ref", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation());
		request.getBranchStatus.mockResolvedValue(branch(["src/a.ts"]));
		const openDiff = vi.fn();
		renderPanel({ openDiff });

		const row = await screen.findByTestId("session-file");
		expect(row.tagName).toBe("BUTTON");
		expect(row.getAttribute("aria-label")).toBe("Open the diff of src/a.ts (+1 −0)");
		expect(row.getAttribute("title")).toBe("src/a.ts");
		fireEvent.click(row);
		expect(openDiff).toHaveBeenCalledWith({ mode: "branch", pinMode: true, compareRef: "origin/develop", compareLabel: "origin/develop", focusFile: "src/a.ts" });
	});

	it("lists files as plain rows when no diff can open", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation());
		request.getBranchStatus.mockResolvedValue(branch(["src/a.ts"]));
		renderPanel();

		expect((await screen.findByTestId("session-file")).tagName).toBe("DIV");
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

		it("measures GPT-6.3 Astra on ChatGPT against its compaction point, as the composer does", async () => {
			request.getHarnessConversation.mockResolvedValue(conversation({ composer: { account: null, choice: CHOICE } }));
			request.getBranchStatus.mockResolvedValue(branch([]));
			request.getHarnessUsage.mockResolvedValue({ ...USAGE, contextTokens: 189_000 });
			request.listHarnessModels.mockResolvedValue([{ provider: "anthropic", id: "opus", contextWindow: 600_000, chatgptAstra: true, limits: { window: 600_000, cleanupAt: 350_000, compactAt: 400_000 } }]);
			renderPanel();

			const card = await screen.findByTestId("session-usage");
			await waitFor(() => expect(card.textContent).toContain("189k of 400k · 53% until compaction at 400k"));
			expect(screen.getByTestId("session-usage-bar").getAttribute("aria-valuenow")).toBe("47");
			act(() => applyUsageEvent({ kind: "turn-stats", projectId: "p1", taskId: "t1", usage: { ...USAGE, contextTokens: 410_000 } } as never));
			expect(card.textContent).toContain("410k of 400k · 0% until compaction at 400k");
			expect(screen.getByTestId("session-usage-bar").getAttribute("aria-valuenow")).toBe("100");
		});

		it("moves to the user's own token limits at once, with no turn run", async () => {
			const context = { standard: { target: 160_000, cleanup: 350_000, compact: 400_000, ceiling: 600_000 }, most: 600_000, mostFrom: "dev3", pi: { off: false, reserve: null } };
			request.getHarnessConversation.mockResolvedValue(conversation({ composer: { account: null, choice: CHOICE, contextBudgets: { shared: null, chat: null } } }));
			request.getBranchStatus.mockResolvedValue(branch([]));
			request.getHarnessUsage.mockResolvedValue({ ...USAGE, contextTokens: 150_000, limits: { window: 600_000, cleanupAt: 350_000, compactAt: 400_000 } });
			request.listHarnessModels.mockResolvedValue([{ provider: "anthropic", id: "opus", contextWindow: 600_000, context, limits: { window: 600_000, cleanupAt: 350_000, compactAt: 400_000 } }]);
			renderPanel();

			const card = await screen.findByTestId("session-usage");
			await waitFor(() => expect(card.textContent).toContain("150k of 400k"));
			const shared = { target: 100_000, cleanup: 200_000, compact: 300_000, ceiling: 600_000 };
			act(() => void window.dispatchEvent(new CustomEvent(CONTEXT_BUDGET_EVENT, { detail: { taskId: "another", budgets: { shared, chat: null } } })));
			expect(card.textContent).toContain("150k of 300k · 50% until compaction at 300k");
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

		it("drops the cost row on a subscription with nothing priced, and says the partial sum when some replies were", async () => {
			request.getHarnessConversation.mockResolvedValue(conversation({ composer: { account: null, choice: CHOICE } }));
			request.getBranchStatus.mockResolvedValue(branch([]));
			request.getHarnessUsage.mockResolvedValue({ ...USAGE, costUsd: null, subscription: true });
			renderPanel();

			const card = await screen.findByTestId("session-usage");
			expect(card.textContent).toContain("182k");
			expect(card.textContent).not.toContain("Cost");
			expect(card.textContent).not.toContain("subscription");

			act(() => applyUsageEvent({ kind: "turn-stats", projectId: "p1", taskId: "t1", usage: { ...USAGE, costUsd: 0.4, subscription: true } } as never));
			expect(card.textContent).toContain("$0.40, not counting replies on your subscription");
		});

		it("shares the composer's model list: no second read, and a fresh list moves the window", async () => {
			request.listHarnessModels.mockResolvedValueOnce([{ provider: "anthropic", id: "opus", contextWindow: 200_000 }]);
			await loadHarnessModels("acc");
			request.getHarnessConversation.mockResolvedValue(conversation({ composer: { account: null, choice: CHOICE } }));
			request.getBranchStatus.mockResolvedValue(branch([]));
			request.getHarnessUsage.mockResolvedValue(USAGE);
			renderPanel();

			const card = await screen.findByTestId("session-usage");
			expect(card.textContent).toContain("72k of 200k · 64% left");
			expect(request.listHarnessModels).toHaveBeenCalledTimes(1);

			request.listHarnessModels.mockResolvedValueOnce([{ provider: "anthropic", id: "opus", contextWindow: 1_000_000 }]);
			await act(() => loadHarnessModels("acc"));
			expect(card.textContent).toContain("72k of 1.0M · 93% left");
		});

		it("stays out until a reply spent anything", async () => {
			request.getHarnessConversation.mockResolvedValue(conversation({ composer: { account: null, choice: CHOICE } }));
			request.getBranchStatus.mockResolvedValue(branch([]));
			request.getHarnessUsage.mockResolvedValue({ ...USAGE, replies: 0, contextTokens: null });
			renderPanel();

			await screen.findByTestId("session-files");
			await waitFor(() => expect(request.getHarnessUsage).toHaveBeenCalled());
			expect(screen.queryByTestId("session-usage")).toBeNull();
		});

		it("says a failed read with nothing to show, and reads again on Retry", async () => {
			request.getHarnessConversation.mockResolvedValue(conversation({ composer: { account: null, choice: CHOICE } }));
			request.getBranchStatus.mockResolvedValue(branch([]));
			request.getHarnessUsage.mockRejectedValueOnce(new Error("no session file")).mockResolvedValueOnce(USAGE);
			renderPanel();

			const card = await screen.findByTestId("session-usage");
			fireEvent.click(within(card).getByRole("button", { name: "Retry" }));
			await waitFor(() => expect(card.textContent).toContain("$1.84"));
		});
	});

	it("loads nothing while it is not the tab on screen", () => {
		renderPanel({ presentation: "inactive" });
		expect(screen.queryByTestId("session-panel")).toBeNull();
		expect(request.getHarnessConversation).not.toHaveBeenCalled();
		expect(request.getBranchStatus).not.toHaveBeenCalled();
	});
});
