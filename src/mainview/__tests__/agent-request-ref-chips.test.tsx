import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmHost, confirm } from "../confirm";
import { I18nProvider } from "../i18n";
import TaskDialogSubjectCard from "../components/TaskDialogSubjectCard";
import ApprovalReasonNote from "../components/ApprovalReasonNote";
import { clearTaskPrRefPreviewCache } from "../task-ref-preview";

const previewTaskPrRef = vi.fn();
const resolveTaskPrRef = vi.fn();
vi.mock("../rpc", () => ({
	api: { request: new Proxy({}, {
		get: (_target, name) => {
			if (name === "previewTaskPrRef") return (...args: unknown[]) => previewTaskPrRef(...args);
			if (name === "resolveTaskPrRef") return (...args: unknown[]) => resolveTaskPrRef(...args);
			return () => new Promise(() => {});
		},
	}) },
	isElectrobun: false,
}));
vi.mock("../toast", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));

const PR_PREVIEW = {
	kind: "pr",
	target: { kind: "pr", number: 2750, projectId: "p-1", projectName: "x", url: "https://github.com/o/r/pull/2750" },
	badge: { number: 2750, url: "https://github.com/o/r/pull/2750", prTitle: "Live token estimate", ciStatus: "success", mergeState: { mergeable: null, status: null, state: "MERGED" }, checks: [] },
};

const wrap = (node: React.ReactNode) => render(<I18nProvider>{node}</I18nProvider>);
const chip = (uri: string) => document.querySelector<HTMLElement>(`[data-task-ref='${uri}']`);

beforeEach(() => {
	previewTaskPrRef.mockReset();
	resolveTaskPrRef.mockReset();
	clearTaskPrRefPreviewCache();
});

describe("agent request dialog text", () => {
	it("renders the subject card overview's references as chips", () => {
		wrap(<TaskDialogSubjectCard title="Show live progress" seqLabel="3035" projectId="p-1" body="Done: <pr:2750>, <pr:2751> merged; follow-up in <seq:12>." />);
		expect(chip("pr:2750")?.tagName).toBe("BUTTON");
		expect(chip("pr:2751")).not.toBeNull();
		expect(chip("seq:12")).not.toBeNull();
		expect(screen.queryByText(/<pr:2750>/)).toBeNull();
	});

	it("leaves an overview without references as the same plain text", () => {
		const { container } = wrap(<TaskDialogSubjectCard title="T" body={"Plain overview #42\nsecond line"} />);
		expect(container.querySelector("[data-task-ref]")).toBeNull();
		expect(container.textContent).toContain("Plain overview #42\nsecond line");
	});

	it("renders an agent's reason references as chips, still never as markup", () => {
		wrap(<ApprovalReasonNote reason={{ text: "<img src=x> <pr:7> merged, see <seq:4>" }} projectId="p-1" />);
		expect(chip("pr:7")).not.toBeNull();
		expect(chip("seq:4")).not.toBeNull();
		expect(screen.getByTestId("approval-reason").querySelector("img")).toBeNull();
	});

	it("resolves a bare reason reference on the asking agent's board", async () => {
		resolveTaskPrRef.mockResolvedValue(null);
		wrap(<ApprovalReasonNote reason={{ text: "after <seq:4>" }} projectId="target" requesterProjectId="asker" />);
		fireEvent.click(chip("seq:4")!);
		await waitFor(() => expect(resolveTaskPrRef).toHaveBeenCalledWith({ ref: "seq:4", contextProjectId: "asker" }));
	});

	it("opens the PR status popover on hover", async () => {
		previewTaskPrRef.mockResolvedValue(PR_PREVIEW);
		wrap(<TaskDialogSubjectCard title="T" projectId="p-1" body="Done: <pr:2750>" />);
		fireEvent.mouseEnter(chip("pr:2750")!.closest("span")!);
		const popover = await screen.findByTestId("pr-status-popover");
		await waitFor(() => expect(popover.textContent).toContain("Live token estimate"));
		expect(previewTaskPrRef).toHaveBeenCalledWith({ ref: "pr:2750", contextProjectId: "p-1" });
	});
});

describe("references inside an open agent confirm", () => {
	afterEach(() => vi.useRealTimers());

	function openCompletionAsk() {
		let result!: Promise<boolean>;
		act(() => {
			result = confirm({
				title: "Agent requests completion",
				message: "Approving will destroy the worktree.",
				confirmLabel: "Complete task",
				cancelLabel: "Keep session",
				tone: "danger",
				agentInitiated: true,
				info: { title: "Show live progress", seqLabel: "3035", projectId: "p-1", body: "Done: <pr:2750> merged" },
			});
		});
		return result;
	}

	it("a chip click neither approves nor declines", async () => {
		resolveTaskPrRef.mockResolvedValue({ kind: "pr", number: 2750, projectId: "p-1", projectName: "x", url: "https://github.com/o/r/pull/2750" });
		vi.spyOn(window, "open").mockReturnValue(null);
		wrap(<ConfirmHost />);
		const result = openCompletionAsk();
		const settled = vi.fn();
		void result.then(settled);
		await screen.findByText("Agent requests completion");
		fireEvent.click(chip("pr:2750")!);
		await waitFor(() => expect(resolveTaskPrRef).toHaveBeenCalled());
		expect(screen.getByText("Agent requests completion")).toBeInTheDocument();
		expect(settled).not.toHaveBeenCalled();
	});

	it("Escape closes an open hover popover first and leaves the dialog unanswered", async () => {
		previewTaskPrRef.mockResolvedValue(PR_PREVIEW);
		wrap(<ConfirmHost />);
		const result = openCompletionAsk();
		const settled = vi.fn();
		void result.then(settled);
		await screen.findByText("Agent requests completion");
		// The dialog's quiet window for unsolicited asks: a pointer press inside arms it at once.
		fireEvent.pointerDown(chip("pr:2750")!);
		fireEvent.mouseEnter(chip("pr:2750")!.closest("span")!);
		await screen.findByTestId("pr-status-popover");
		fireEvent.keyDown(window, { key: "Escape", code: "Escape" });
		await waitFor(() => expect(screen.queryByTestId("pr-status-popover")).toBeNull());
		expect(screen.getByText("Agent requests completion")).toBeInTheDocument();
		expect(settled).not.toHaveBeenCalled();
		// With no popover open, Escape answers the dialog as before.
		fireEvent.keyDown(window, { key: "Escape", code: "Escape" });
		await expect(result).resolves.toBe(false);
	});
});
