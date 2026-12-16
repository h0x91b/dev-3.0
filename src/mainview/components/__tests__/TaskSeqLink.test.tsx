import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n";

vi.mock("../../rpc", () => ({ api: { request: { resolveTaskPrRef: vi.fn(), previewTaskPrRef: vi.fn() } }, isElectrobun: true }));
vi.mock("../../toast", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));

import { api } from "../../rpc";
import { toast } from "../../toast";
import { plainTaskLinks, renderTaskLinks, TaskSeqLink, taskLinkSlot } from "../TaskSeqLink";
import OpenDependenciesNote from "../OpenDependenciesNote";

function captureDeepLinks() {
	const seen: unknown[] = [];
	const listener = (event: Event) => seen.push((event as CustomEvent).detail);
	window.addEventListener("rpc:openDeepLink", listener);
	return { seen, stop: () => window.removeEventListener("rpc:openDeepLink", listener) };
}

afterEach(() => vi.clearAllMocks());

describe("renderTaskLinks", () => {
	it("folds the copy's own # into the link and keeps the rest as text", () => {
		const text = `Task #${taskLinkSlot("from", "7-2")} asks about #${taskLinkSlot("target", "12")}.`;
		render(<I18nProvider><p>{renderTaskLinks(text, { from: { seq: 7, projectId: "p1" } })}</p></I18nProvider>);
		expect(screen.getByText(/asks about/).textContent).toBe("Task #7-2 asks about #12.");
		expect(screen.getByRole("button", { name: "Open task #7-2" })).toHaveTextContent("#7-2");
		// No spec for the target: it stays its number, never a placeholder.
		expect(screen.queryByRole("button", { name: "Open task #12" })).not.toBeInTheDocument();
	});

	it("reads back as the plain sentence", () => {
		expect(plainTaskLinks(`Task #${taskLinkSlot("from", "1")} on ${taskLinkSlot("x", "9")}`)).toBe("Task #1 on 9");
	});

	it("never turns delimiters inside free text, such as a task title, into a link", () => {
		const forged = "\uE000from:999\uE001";
		const text = `Task #${taskLinkSlot("from", "7")} "${forged}" asks`;
		render(<I18nProvider><p>{renderTaskLinks(text, { from: { seq: 7, projectId: "p1" } })}</p></I18nProvider>);
		expect(screen.getAllByRole("button")).toHaveLength(1);
		expect(screen.getByRole("button", { name: "Open task #7" })).toBeInTheDocument();
	});
});

describe("TaskSeqLink", () => {
	it("opens the exact variant on its board, with that variant's own status", async () => {
		// The group's first member is completed; the running variant must open as a live task, not an archived one.
		vi.mocked(api.request.resolveTaskPrRef).mockResolvedValue({ kind: "task", taskId: "t43-1", projectId: "p2", projectName: "auto-merchant", seq: 43, title: "Review", status: "in-progress" });
		const links = captureDeepLinks();
		const row = vi.fn();
		render(<I18nProvider><div onClick={row}><TaskSeqLink seq={43} projectId="p2" taskId="t43-1" label="#43-1" /></div></I18nProvider>);
		await userEvent.click(screen.getByRole("button", { name: "Open task #43-1" }));
		expect(api.request.resolveTaskPrRef).toHaveBeenCalledWith({ ref: "seq:43", contextProjectId: "p2", taskId: "t43-1" });
		await waitFor(() => expect(links.seen).toHaveLength(1));
		expect(links.seen[0]).toMatchObject({ kind: "task", taskId: "t43-1", projectId: "p2" });
		expect(links.seen[0]).not.toHaveProperty("archived", true);
		// The surrounding row or card does not also handle the click.
		expect(row).not.toHaveBeenCalled();
		links.stop();
	});

	it("says so when the task is gone", async () => {
		vi.mocked(api.request.resolveTaskPrRef).mockResolvedValue(null);
		render(<I18nProvider><TaskSeqLink seq={5} projectId="p1" /></I18nProvider>);
		await userEvent.click(screen.getByRole("button", { name: "Open task #5" }));
		await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("#5"), expect.anything()));
	});

	it("runs the caller's open instead, for a dialog that parks its ask first", async () => {
		const onOpen = vi.fn();
		render(<I18nProvider><TaskSeqLink seq={1} projectId="p1" onOpen={onOpen} hint="Waits on the bar" /></I18nProvider>);
		const link = screen.getByRole("button", { name: "Open task #1" });
		expect(link).toHaveAttribute("title", "Waits on the bar");
		await userEvent.click(link);
		expect(onOpen).toHaveBeenCalledTimes(1);
		expect(api.request.resolveTaskPrRef).not.toHaveBeenCalled();
	});
});

describe("OpenDependenciesNote", () => {
	it("links every open dependency on the dialog's board", () => {
		render(<I18nProvider><OpenDependenciesNote seqs={[3, 8]} projectId="p1" /></I18nProvider>);
		expect(screen.getByTestId("open-dependencies-note").textContent).toContain("#3, #8");
		expect(screen.getByRole("button", { name: "Open task #3" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Open task #8" })).toBeInTheDocument();
	});
});
