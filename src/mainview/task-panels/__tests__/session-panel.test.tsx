import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Context } from "cordis";
import type { BranchStatus, Task } from "../../../shared/types";
import type { HarnessConversation } from "../../../shared/harness-conversation";
import { I18nProvider } from "../../i18n";
import { SESSION_MAX_FILES, SessionPanel } from "../session-panel";
import type { TaskPanelPresentation } from "../registry";

const { request } = vi.hoisted(() => ({
	request: {
		getHarnessConversation: vi.fn(),
		getBranchStatus: vi.fn(),
	},
}));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));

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

const TASK = { id: "t1", projectId: "p1" } as Task;

function renderPanel(presentation: TaskPanelPresentation = "docked") {
	return render(
		<I18nProvider>
			<div data-task-workspace="t1">
				<section data-testid="harness-approval"><button type="button">Deny</button></section>
			</div>
			<SessionPanel ctx={{} as Context} taskId="t1" task={TASK} presentation={presentation} close={() => {}} />
		</I18nProvider>,
	);
}

beforeEach(() => {
	localStorage.clear();
	request.getHarnessConversation.mockReset();
	request.getBranchStatus.mockReset();
	Element.prototype.scrollIntoView = vi.fn();
});

describe("Session panel", () => {
	it("lists what waits on the user and brings the approval card into focus", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation({
			approval: { calls: [{ toolCallId: "c1", name: "bash", argsHash: "h", gated: true, summary: "taskkill /F /IM conpty.exe", detail: null }], parkedAt: "now", expired: null, reviewable: true },
			question: { toolCallId: "q1", question: "Which fix should I ship?", options: [] },
			queued: 2,
			runningRunId: "r1",
		}));
		request.getBranchStatus.mockResolvedValue(branch(["src/a.ts"]));
		renderPanel();

		expect(await screen.findByText("Approve or deny taskkill /F /IM conpty.exe")).toBeTruthy();
		expect(screen.getByText("Answer: Which fix should I ship?")).toBeTruthy();
		expect(screen.getByText("Waiting on you · 2")).toBeTruthy();
		expect(screen.getByTestId("session-queued").textContent).toBe("2 messages queued");
		// The run is parked on the user, so it is not "working".
		expect(screen.queryByTestId("session-running")).toBeNull();

		fireEvent.click(screen.getByTestId("session-approval"));
		expect(document.activeElement?.textContent).toBe("Deny");
	});

	it("says nothing waits when the agent is idle, and caps the file list with a count of the rest", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation());
		const paths = Array.from({ length: SESSION_MAX_FILES + 3 }, (_, i) => `src/file-${i}.ts`);
		request.getBranchStatus.mockResolvedValue(branch(paths));
		renderPanel();

		expect(await screen.findByTestId("session-idle")).toBeTruthy();
		await waitFor(() => expect(screen.getAllByTestId("session-file")).toHaveLength(SESSION_MAX_FILES));
		expect(screen.getByText("+3 more files")).toBeTruthy();
		expect(screen.getByText(`Files changed · ${SESSION_MAX_FILES + 3}`)).toBeTruthy();
	});

	it("says the agent is working while a turn runs and nothing waits", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation({ runningRunId: "r1" }));
		request.getBranchStatus.mockResolvedValue(branch([]));
		renderPanel();

		expect(await screen.findByTestId("session-running")).toBeTruthy();
		expect(screen.queryByTestId("session-idle")).toBeNull();
	});

	it("offers Retry when the branch cannot be read", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation());
		request.getBranchStatus.mockRejectedValueOnce(new Error("git failed")).mockResolvedValueOnce(branch([]));
		renderPanel();

		fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
		expect(await screen.findByText("No changes on this branch yet")).toBeTruthy();
	});

	it("loads nothing while it is not the tab on screen", () => {
		renderPanel("inactive");
		expect(screen.queryByTestId("session-panel")).toBeNull();
		expect(request.getHarnessConversation).not.toHaveBeenCalled();
		expect(request.getBranchStatus).not.toHaveBeenCalled();
	});
});
