import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n";
import { setSensitiveProjectIds } from "../../sensitive-projects";
import { setStreamerMode } from "../../streamer-mode";
import UsageSessionsStrip from "../UsageSessionsStrip";
import { NOW, session, warmFor } from "./session-test-fixtures";

function renderStrip(sessions: Parameters<typeof UsageSessionsStrip>[0]["sessions"], onOpenAll?: () => void) {
	return render(
		<I18nProvider>
			<UsageSessionsStrip sessions={sessions} onOpenAll={onOpenAll} />
		</I18nProvider>,
	);
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(NOW);
});

afterEach(() => {
	vi.useRealTimers();
	setStreamerMode(false);
	setSensitiveProjectIds([], true);
});

describe("UsageSessionsStrip", () => {
	it("renders nothing without sessions", () => {
		const { container } = renderStrip([]);
		expect(container.firstChild).toBeNull();
	});

	it("summarizes every session but lists only those needing attention, at most three", () => {
		const sessions = [
			...Array.from({ length: 40 }, (_, i) => session(`calm${i}`, { costUsd: 0.5 })),
			session("a", { taskTitle: "Expiring cache", awaitingUser: true, cache: warmFor(2 * 60_000) }),
			session("b", { taskTitle: "Full context", contextPercent: 91 }),
			session("c", { taskTitle: "Fuller context", contextPercent: 96 }),
			session("d", { taskTitle: "Also full", contextPercent: 88 }),
		];
		renderStrip(sessions);
		expect(screen.getByText(/44 sessions/)).toBeTruthy();
		expect(screen.getByText(/\$20\.00/)).toBeTruthy();
		expect(screen.getAllByRole("listitem")).toHaveLength(3);
		expect(screen.getByText("Expiring cache")).toBeTruthy();
		expect(screen.getByText("cache expires in 2m")).toBeTruthy();
		expect(screen.getByText("Fuller context")).toBeTruthy();
		expect(screen.queryByText("Also full")).toBeNull();
	});

	it("does not blur task titles - the board shows them unblurred", () => {
		renderStrip([session("a", { taskTitle: "Visible title", contextPercent: 90 })]);
		expect(screen.getByText("Visible title").className).not.toContain("streamer-private");
	});

	it("masks a sensitive project's task title in streamer mode", () => {
		setStreamerMode(true);
		setSensitiveProjectIds(["p2"], true);
		renderStrip([
			session("a", { taskTitle: "Open task", contextPercent: 90 }),
			session("b", { taskTitle: "Secret task", contextPercent: 95, projectId: "p2" }),
		]);
		// The title is a link inside its row's cell; the cell carries the mask and the tooltip.
		const secret = screen.getByText("Secret task").closest(".truncate")!;
		expect(secret.className).toContain("streamer-private");
		expect(secret.getAttribute("title")).toBeNull();
		expect(screen.getByText("Open task").closest(".truncate")!.className).not.toContain("streamer-private");
	});

	it("links each listed task's title as well as its number", () => {
		renderStrip([session("a", { taskTitle: "Full context", contextPercent: 91, taskSeq: 7 })]);
		const title = screen.getByRole("button", { name: "Open task Full context" });
		expect(title).toHaveAttribute("data-task-seq-link", "7");
		expect(screen.getByRole("button", { name: "Open task #7" })).toBeInTheDocument();
	});

	it("lets a cache go cold while the panel stays open, with no push", () => {
		renderStrip([session("a", { taskTitle: "Waiting task", awaitingUser: true, cache: warmFor(10_000) })]);
		expect(screen.getByText("Waiting task")).toBeTruthy();
		act(() => {
			vi.advanceTimersByTime(30_000);
		});
		expect(screen.queryByText("Waiting task")).toBeNull();
	});

	it("shows the All sessions link only when there is somewhere to go", () => {
		const onOpenAll = vi.fn();
		const view = renderStrip([session("a")]);
		expect(screen.queryByRole("button", { name: "All sessions" })).toBeNull();
		view.unmount();
		renderStrip([session("a")], onOpenAll);
		act(() => screen.getByRole("button", { name: "All sessions" }).click());
		expect(onOpenAll).toHaveBeenCalledTimes(1);
	});
});
