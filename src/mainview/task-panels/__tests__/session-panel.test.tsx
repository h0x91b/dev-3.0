import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Context } from "cordis";
import type { ReactNode } from "react";
import type { BranchStatus, Project, Task } from "../../../shared/types";
import type { HarnessApproval, HarnessConversation, HarnessQuestion } from "../../../shared/harness-conversation";
import { I18nProvider } from "../../i18n";
import { ApprovalCard } from "../../harness/HarnessApproval";
import { QuestionCard } from "../../components/HarnessConversationView";
import { branchStatusCacheKey, clearBranchStatusCache, writeCachedBranchStatus } from "../../components/task-info-panel/branchStatusCache";
import { SESSION_MAX_FILES, SessionPanel } from "../session-panel";
import { markSeen, resetLastSeenForTests, useLastSeenMarker } from "../../harness/last-seen";
import type { TaskPanelPresentation } from "../registry";

const { request } = vi.hoisted(() => ({
	request: {
		getHarnessConversation: vi.fn(),
		getBranchStatus: vi.fn(),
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
		truncated: false,
		runningRunId: null,
		runningMessage: null,
		interrupted: false,
		newerVersion: false,
		queued: 0,
		question: null,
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

function renderPanel({ presentation = "docked", withApproval = false, project = PROJECT, cards }: { presentation?: TaskPanelPresentation; withApproval?: boolean; project?: Project; cards?: ReactNode } = {}) {
	return render(
		<I18nProvider>
			<div data-task-workspace="t1">{withApproval && <ApprovalCard approval={APPROVAL} onDecide={async () => {}} />}{cards}</div>
			<SessionPanel ctx={{} as Context} taskId="t1" task={TASK} project={project} presentation={presentation} close={() => {}} />
		</I18nProvider>,
	);
}

beforeEach(() => {
	clearBranchStatusCache();
	request.getHarnessConversation.mockReset();
	request.getBranchStatus.mockReset();
	Element.prototype.scrollIntoView = vi.fn();
});

describe("Session panel", () => {
	it("lists what waits on the user and brings the approval card into focus without arming Run", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation({
			approval: APPROVAL,
			question: { toolCallId: "q1", question: "Which fix should I ship?", options: [] } as unknown as HarnessConversation["question"],
			queued: 2,
			runningRunId: "r1",
		}));
		request.getBranchStatus.mockResolvedValue(branch(["src/a.ts"]));
		renderPanel({ withApproval: true });

		expect(await screen.findByText("Approve or deny taskkill /F /IM conpty.exe")).toBeTruthy();
		expect(screen.getByText("Answer: Which fix should I ship?")).toBeTruthy();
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

	it("names the subagent that asks, as the card and the board do (review 2674 D3)", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation({ approval: { ...APPROVAL, subagent: { id: "call_1", label: "scan logs" } }, runningRunId: "r1" }));
		request.getBranchStatus.mockResolvedValue(branch([]));
		renderPanel({ withApproval: true });
		expect(await screen.findByText("Subagent “scan logs” asks: approve or deny taskkill /F /IM conpty.exe")).toBeTruthy();
	});

	it("brings the waiting question into focus, not an earlier answered one", async () => {
		const old: HarnessQuestion = { toolCallId: "q-old", question: "Old question?", options: ["Yes", "No"] };
		const waiting: HarnessQuestion = { toolCallId: "q-new", question: "Which fix should I ship?", options: ["A", "B"] };
		request.getHarnessConversation.mockResolvedValue(conversation({ question: waiting }));
		request.getBranchStatus.mockResolvedValue(branch([]));
		renderPanel({
			cards: (
				<>
					<QuestionCard question={old} answer="Yes" projectId="p1" taskId="t1" />
					<QuestionCard question={waiting} onAnswer={async () => {}} projectId="p1" taskId="t1" />
				</>
			),
		});

		fireEvent.click(await screen.findByTestId("session-question"));
		const focused = document.activeElement as HTMLElement;
		expect(focused.dataset.testid).toBe("harness-question");
		expect(focused.textContent).toContain("Which fix should I ship?");
		expect(focused.textContent).not.toContain("Old question?");
	});

	it("takes the newest card when a provider reused the waiting question's call id", async () => {
		const old: HarnessQuestion = { toolCallId: "call_0", question: "Old question?", options: ["Yes", "No"] };
		const waiting: HarnessQuestion = { toolCallId: "call_0", question: "Which fix should I ship?", options: ["A", "B"] };
		request.getHarnessConversation.mockResolvedValue(conversation({ question: waiting }));
		request.getBranchStatus.mockResolvedValue(branch([]));
		renderPanel({
			cards: (
				<>
					<QuestionCard question={old} answer="Yes" projectId="p1" taskId="t1" />
					<QuestionCard question={waiting} onAnswer={async () => {}} projectId="p1" taskId="t1" />
				</>
			),
		});

		fireEvent.click(await screen.findByTestId("session-question"));
		expect((document.activeElement as HTMLElement).textContent).toContain("Which fix should I ship?");
	});

	it("leaves focus alone when the waiting question has no card on screen", async () => {
		const old: HarnessQuestion = { toolCallId: "q-old", question: "Old question?", options: ["Yes", "No"] };
		request.getHarnessConversation.mockResolvedValue(conversation({ question: { toolCallId: "q-new", question: "Which fix should I ship?", options: [] } }));
		request.getBranchStatus.mockResolvedValue(branch([]));
		renderPanel({ cards: <QuestionCard question={old} answer="Yes" projectId="p1" taskId="t1" /> });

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

	it("opens with what the agent did since the user left, and says nothing on a first visit", async () => {
		function Conversation() {
			useLastSeenMarker("t1");
			return null;
		}
		localStorage.clear();
		resetLastSeenForTests();
		const left = new Date(Date.now() - 14 * 60_000);
		const after = new Date(left.getTime() + 60_000).toISOString();
		request.getHarnessConversation.mockResolvedValue(conversation({
			messages: [
				{ id: "a1", at: after, role: "assistant", blocks: [
					{ kind: "tool", id: "e1", name: "edit", args: { path: "src/worktree-cleanup.ts" }, result: { text: "", isError: false } },
					{ kind: "text", text: "Found the cause: the terminal still holds the folder." },
				] },
			],
		}));
		request.getBranchStatus.mockResolvedValue(branch([]));
		const first = renderPanel({ cards: <Conversation /> });
		await screen.findByTestId("session-waiting");
		expect(screen.queryByTestId("session-since")).toBeNull();
		first.unmount();

		markSeen("t1", left);
		renderPanel({ cards: <Conversation /> });
		const since = await screen.findByTestId("session-since");
		expect(since.querySelector("h3")?.textContent).toBe("Since you left · 14 min");
		expect(screen.getByTestId("session-since-reply").textContent).toBe("Found the cause: the terminal still holds the folder.");
		expect(since.textContent).toContain("1 reply · 1 file changed");
		expect(screen.getByTestId("session-since-file").textContent).toBe("src/worktree-cleanup.ts");
	});

	it("loads nothing while it is not the tab on screen", () => {
		renderPanel({ presentation: "inactive" });
		expect(screen.queryByTestId("session-panel")).toBeNull();
		expect(request.getHarnessConversation).not.toHaveBeenCalled();
		expect(request.getBranchStatus).not.toHaveBeenCalled();
	});
});
