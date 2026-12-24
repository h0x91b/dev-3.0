import { describe, it, expect, vi, beforeEach } from "vitest";
import { startAutoClock } from "../../../../test-auto-clock";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { I18nProvider } from "../../i18n";
import { TaskRefScopeContext, TaskRefText, splitTaskText } from "../TaskRefText";
import { CommentMarkdown, TaskDescriptionMarkdown } from "../pr-review/markdown";
import { clearTaskPrRefPreviewCache } from "../../task-ref-preview";

const resolveTaskPrRef = vi.fn();
const previewTaskPrRef = vi.fn();
const previewGitHubRef = vi.fn();
vi.mock("../../rpc", () => ({
	api: { request: {
		resolveTaskPrRef: (...args: unknown[]) => resolveTaskPrRef(...args),
		previewTaskPrRef: (...args: unknown[]) => previewTaskPrRef(...args),
		previewGitHubRef: (...args: unknown[]) => previewGitHubRef(...args),
		readImageBase64: () => new Promise(() => {}),
	} },
	isElectrobun: false,
}));
vi.mock("../../toast", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));

const wrap = (node: React.ReactNode) => render(<I18nProvider>{node}</I18nProvider>);

describe("splitTaskText", () => {
	it("keeps the prose and cuts out each reference", () => {
		const parts = splitTaskText("ask <seq:12> about <pr:7>.");
		expect(parts).toEqual([
			"ask ",
			{ kind: "ref", ref: { kind: "task", number: 12 }, key: 4 },
			" about ",
			{ kind: "ref", ref: { kind: "pr", number: 7 }, key: 19 },
			".",
		]);
	});
});

describe("TaskRefText", () => {
	beforeEach(() => {
		resolveTaskPrRef.mockReset();
	});

	it("leaves text without references untouched", () => {
		const { container } = wrap(<TaskRefText text="nothing #115 here" />);
		expect(container.textContent).toBe("nothing #115 here");
		expect(container.querySelector("button")).toBeNull();
	});

	it("opens a task on its own board, resolving a bare ref on the text's project", async () => {
		resolveTaskPrRef.mockResolvedValue({ kind: "task", taskId: "t-9", projectId: "p-2", projectName: "x", seq: 9, title: "T", status: "in-progress" });
		const opened = vi.fn();
		window.addEventListener("rpc:openDeepLink", opened as EventListener);
		wrap(<TaskRefText text="see <seq:9>" contextProjectId="p-1" />);
		fireEvent.click(screen.getByRole("button", { name: /<seq:9>/ }));
		await waitFor(() => expect(opened).toHaveBeenCalled());
		expect(resolveTaskPrRef).toHaveBeenCalledWith({ ref: "seq:9", contextProjectId: "p-1" });
		expect((opened.mock.calls[0][0] as CustomEvent).detail).toEqual({ kind: "task", taskId: "t-9", projectId: "p-2" });
		window.removeEventListener("rpc:openDeepLink", opened as EventListener);
	});

	it("opens a task that is not running as its board card, not an empty task view (#2347)", async () => {
		startAutoClock();
		const opened = vi.fn();
		window.addEventListener("rpc:openDeepLink", opened as EventListener);
		for (const status of ["todo", "completed", "cancelled"] as const) {
			opened.mockClear();
			resolveTaskPrRef.mockResolvedValue({ kind: "task", taskId: "t-9", projectId: "p-2", projectName: "x", seq: 9, title: "T", status });
			const { unmount } = wrap(<TaskRefText text="filed <seq:9>" contextProjectId="p-1" />);
			fireEvent.click(screen.getByRole("button", { name: /<seq:9>/ }));
			await waitFor(() => expect(opened).toHaveBeenCalled());
			expect((opened.mock.calls[0][0] as CustomEvent).detail).toEqual({ kind: "task", taskId: "t-9", projectId: "p-2", archived: true });
			unmount();
		}
		window.removeEventListener("rpc:openDeepLink", opened as EventListener);
	});

	it("opens a PR on GitHub", async () => {
		resolveTaskPrRef.mockResolvedValue({ kind: "pr", number: 7, projectId: "p-1", projectName: "x", url: "https://github.com/o/r/pull/7" });
		const open = vi.spyOn(window, "open").mockReturnValue(null);
		wrap(<TaskRefText text="<pr:7> merged" contextProjectId="p-1" />);
		fireEvent.click(screen.getByRole("button", { name: /<pr:7>/ }));
		await waitFor(() => expect(open).toHaveBeenCalledWith("https://github.com/o/r/pull/7", "_blank", "noopener,noreferrer"));
		open.mockRestore();
	});
});

describe("references inside markdown", () => {
	it("survives the sanitizer as a link and resolves on the scope's project", async () => {
		resolveTaskPrRef.mockResolvedValue(null);
		const { container } = wrap(
			<TaskRefScopeContext.Provider value={{ projectId: "p-5" }}>
				<CommentMarkdown body={"done in <seq:115> and [the PR](pr:a1c9fe4e/7)"} />
			</TaskRefScopeContext.Provider>,
		);
		expect(container.textContent).not.toContain("[blocked]");
		const links = container.querySelectorAll("[data-task-ref]");
		expect([...links].map((l) => l.getAttribute("data-task-ref"))).toEqual(["seq:115", "pr:a1c9fe4e/7"]);
		expect(links[1].textContent).toBe("the PR");
		fireEvent.click(links[0]);
		await waitFor(() => expect(resolveTaskPrRef).toHaveBeenCalledWith({ ref: "seq:115", contextProjectId: "p-5" }));
	});

	it("does not turn a reference scheme into an image source", () => {
		const { container } = wrap(<CommentMarkdown body={"![x](seq:1)"} />);
		expect(container.querySelector("img[src^='seq:']")).toBeNull();
	});
});

describe("hover previews", () => {
	beforeEach(() => {
		previewTaskPrRef.mockReset();
		clearTaskPrRefPreviewCache();
	});

	it("previews a task on hover: title, status, overview, notes and artifacts", async () => {
		startAutoClock();
		previewTaskPrRef.mockResolvedValue({
			kind: "task",
			target: { kind: "task", taskId: "t-9", projectId: "p-1", projectName: "x", seq: 9, title: "Fix auth race", status: "in-progress" },
			task: { id: "t-9", seq: 9, status: "in-progress", priority: "P1", agentId: null, prNumber: 31, prUrl: "https://github.com/o/r/pull/31" },
			labels: [{ id: "l1", name: "frontend", color: "#ef4444" }],
			customColumn: null,
			overview: "Lock landed, verifying.",
			notes: [{ id: "n1", content: "Root cause is the token refresh, see <seq:5>.", createdAt: "" }],
			images: [],
			imageCount: 0,
			artifacts: [{ id: "a1", title: "Race report" }],
			artifactCount: 3,
		});
		wrap(<TaskRefText text="see <seq:9>" contextProjectId="p-1" />);
		fireEvent.mouseEnter(screen.getByRole("button", { name: /<seq:9>/ }).parentElement!);
		const card = await screen.findByTestId("task-ref-preview");
		expect(previewTaskPrRef).toHaveBeenCalledWith({ ref: "seq:9", contextProjectId: "p-1" });
		expect(card.textContent).toContain("Fix auth race");
		// Dressed as its kanban card: priority, #seq, the read-only rail, labels, PR badge.
		expect(card.textContent).toContain("P1");
		expect(card.textContent).toContain("#9");
		expect(card.querySelector("[data-testid='task-card-rail'] button")).toBeNull();
		expect(card.textContent).toContain("frontend");
		expect(card.textContent).toContain("#31");
		expect(card.textContent).toContain("Lock landed, verifying.");
		expect(card.textContent).toContain("Root cause is the token refresh, see seq:5.");
		// A ref inside the card is a plain link: a nested card would close this one on the way in.
		const nested = card.querySelector("[data-task-ref='seq:5']")!;
		expect(nested.tagName).toBe("BUTTON");
		expect(nested.parentElement?.tagName).toBe("LI");
		expect(card.textContent).toContain("Race report");
		expect(card.textContent).toContain("+2 more");
		// Same project as the text: no project line to repeat it.
		expect(screen.queryByText("x")).toBeNull();
		const opened = vi.fn();
		window.addEventListener("rpc:openDeepLink", opened as EventListener);
		fireEvent.click(screen.getByTestId("task-ref-preview-open"));
		expect((opened.mock.calls[0][0] as CustomEvent).detail).toEqual({ kind: "task", taskId: "t-9", projectId: "p-1" });
		window.removeEventListener("rpc:openDeepLink", opened as EventListener);
	});

	it("says PAUSED on the rail of a hibernated in-progress task", async () => {
		startAutoClock();
		vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
		vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
			{ height: 200, width: 20, top: 0, left: 0, right: 20, bottom: 200, x: 0, y: 0, toJSON: () => ({}) } as DOMRect,
		);
		try {
			previewTaskPrRef.mockResolvedValue({
				kind: "task",
				target: { kind: "task", taskId: "t-h", projectId: "p-1", projectName: "x", seq: 14, title: "Parked work", status: "in-progress" },
				task: { id: "t-h", seq: 14, status: "in-progress", hibernated: true, agentId: null },
				labels: [], customColumn: null, overview: null, notes: [], images: [], imageCount: 0, artifacts: [], artifactCount: 0,
			});
			wrap(<TaskRefText text="see <seq:14>" contextProjectId="p-1" />);
			fireEvent.mouseEnter(screen.getByRole("button", { name: /<seq:14>/ }).parentElement!);
			const card = await screen.findByTestId("task-ref-preview");
			expect(card.querySelector("[data-testid='task-card-rail-word']")).toHaveTextContent("PAUSED");
		} finally {
			vi.restoreAllMocks();
			vi.unstubAllGlobals();
		}
	});

	it("gives a coordinator's preview the board's role band", async () => {
		startAutoClock();
		previewTaskPrRef.mockResolvedValue({
			kind: "task",
			target: { kind: "task", taskId: "t-c", projectId: "p-1", projectName: "x", seq: 12, title: "Coordinate", status: "in-progress" },
			task: { id: "t-c", seq: 12, status: "in-progress", taskType: "coordinator", agentId: null },
			labels: [], customColumn: null, overview: null, notes: [], images: [], imageCount: 0, artifacts: [], artifactCount: 0,
		});
		wrap(<TaskRefText text="ask <seq:12>" contextProjectId="p-1" />);
		fireEvent.mouseEnter(screen.getByRole("button", { name: /<seq:12>/ }).parentElement!);
		const card = await screen.findByTestId("task-ref-preview");
		expect(card.querySelector("[data-testid='task-role-band'][data-role='coordinator']")).not.toBeNull();
	});

	it("says so when the reference resolves to nothing", async () => {
		startAutoClock();
		previewTaskPrRef.mockResolvedValue(null);
		wrap(<TaskRefText text="<seq:404>" contextProjectId="p-1" />);
		fireEvent.mouseEnter(screen.getByRole("button", { name: /<seq:404>/ }).parentElement!);
		expect(await screen.findByText("No such task or PR on that board.")).toBeTruthy();
	});

	it("opens the PR status popover on hover and loads it lazily", async () => {
		previewTaskPrRef.mockResolvedValue({
			kind: "pr",
			target: { kind: "pr", number: 7, projectId: "p-1", projectName: "x", url: "https://github.com/o/r/pull/7" },
			badge: { number: 7, url: "https://github.com/o/r/pull/7", prTitle: "Add the lock", ciStatus: "success", mergeState: { mergeable: "MERGEABLE", status: "CLEAN", state: "OPEN" }, checks: [] },
		});
		wrap(<TaskRefText text="<pr:7> is up" contextProjectId="p-1" />);
		expect(previewTaskPrRef).not.toHaveBeenCalled();
		fireEvent.mouseEnter(screen.getByRole("button", { name: /<pr:7>/ }).closest("span")!);
		const popover = await screen.findByTestId("pr-status-popover");
		await waitFor(() => expect(popover.textContent).toContain("Add the lock"));
		expect(previewTaskPrRef).toHaveBeenCalledWith({ ref: "pr:7", contextProjectId: "p-1" });
	});
});

describe("PrRefSummary", () => {
	it("opens the PR on GitHub in a new tab", async () => {
		const { PrRefSummary } = await import("../TaskRefPreviewCard");
		wrap(<PrRefSummary preview={{
			kind: "pr",
			target: { kind: "pr", number: 2191, projectId: "p-1", projectName: "x", url: "https://github.com/o/r/pull/2191" },
			badge: { number: 2191, url: "https://github.com/o/r/pull/2191", prTitle: "Run cleanup", mergeState: { mergeable: null, status: null, state: "MERGED" }, ciStatus: "success" },
		}} />);
		const open = screen.getByTestId("pr-ref-summary-open");
		expect(open.getAttribute("href")).toBe("https://github.com/o/r/pull/2191");
		expect(open.getAttribute("target")).toBe("_blank");
		expect(open.getAttribute("rel")).toContain("noopener");
	});
	it("names the author and the last commit's age, with the exact time on hover", async () => {
		const { PrRefSummary } = await import("../TaskRefPreviewCard");
		const lastCommitAt = new Date(Date.now() - 2 * 3_600_000 - 60_000).toISOString();
		wrap(<PrRefSummary preview={{
			kind: "pr",
			target: { kind: "pr", number: 9, projectId: "p-1", projectName: "x", url: "https://github.com/o/r/pull/9" },
			badge: { number: 9, url: "https://github.com/o/r/pull/9", prTitle: "Fork fix", authorLogin: "outside-dev", lastCommitAt },
		}} />);
		const author = screen.getByTestId("pr-byline-author");
		expect(author.textContent).toBe("outside-dev");
		expect(author.getAttribute("href")).toBe("https://github.com/outside-dev");
		expect(author.getAttribute("target")).toBe("_blank");
		expect(author.closest("[data-testid=pr-byline]")).toBeNull();
		const commit = screen.getByTestId("pr-byline-commit");
		expect(commit.textContent).toBe("last commit 2 hours ago");
		expect(commit.getAttribute("datetime")).toBe(lastCommitAt);
		expect(commit.getAttribute("title")).toMatch(/^Last commit /);
	});

	it("drops the byline when GitHub sent neither field (an older cache)", async () => {
		const { PrRefSummary } = await import("../TaskRefPreviewCard");
		wrap(<PrRefSummary preview={{
			kind: "pr",
			target: { kind: "pr", number: 9, projectId: "p-1", projectName: "x", url: "https://github.com/o/r/pull/9" },
			badge: { number: 9, url: "https://github.com/o/r/pull/9", prTitle: "Old cache" },
		}} />);
		expect(screen.queryByTestId("pr-byline")).toBeNull();
	});
});

describe("GitHub mentions", () => {
	beforeEach(() => {
		previewGitHubRef.mockReset();
		resolveTaskPrRef.mockReset();
		clearTaskPrRefPreviewCache();
	});

	it("cuts owner/repo#N out next to task refs, and leaves a bare #N", () => {
		expect(splitTaskText("<seq:3> fixes o/r#12, not #12", false)).toEqual([
			{ kind: "ref", ref: { kind: "task", number: 3 }, key: 0 },
			" fixes ",
			{ kind: "github", github: { owner: "o", repo: "r", number: 12 }, raw: "o/r#12", key: 14 },
			", not #12",
		]);
	});

	it("is a real link to the issues URL, opened without asking the backend", () => {
		wrap(<TaskRefText text="see h0x91b/dev-3.0#2451" />);
		const link = screen.getByRole("link", { name: /h0x91b\/dev-3.0#2451/ });
		expect(link.getAttribute("href")).toBe("https://github.com/h0x91b/dev-3.0/issues/2451");
		expect(link.getAttribute("target")).toBe("_blank");
		expect(link.getAttribute("rel")).toBe("noopener noreferrer");
		expect(link.className).toContain("task-ref-gh");
		// The glyph is CSS, so the text a copy carries is the plain token.
		expect(link.textContent).toBe("h0x91b/dev-3.0#2451");
		fireEvent.click(link);
		expect(resolveTaskPrRef).not.toHaveBeenCalled();
		expect(previewGitHubRef).not.toHaveBeenCalled();
	});

	it("previews an issue on hover, read as the text's project", async () => {
		startAutoClock();
		previewGitHubRef.mockResolvedValue({ status: "ok", via: "home", item: { kind: "issue", state: "closed", notPlanned: true, title: "Old idea", url: "https://github.com/o/r/issues/5", author: "ann", labels: ["ux"], comments: 1 } });
		wrap(<TaskRefText text="see o/r#5" contextProjectId="p-1" />);
		fireEvent.mouseEnter(screen.getByRole("link", { name: /o\/r#5/ }).parentElement!);
		const card = await screen.findByTestId("github-ref-summary");
		expect(previewGitHubRef).toHaveBeenCalledWith({ ref: "o/r#5", contextProjectId: "p-1" });
		expect(card.textContent).toContain("Old idea");
		expect(card.textContent).toContain("Not planned");
		expect(card.textContent).toContain("Read as home");
		expect(card.querySelectorAll(".streamer-private").length).toBeGreaterThanOrEqual(2);
		expect(card.textContent).toContain("@ann");
		expect(card.textContent).toContain("1 comment");
		expect(screen.getByTestId("github-ref-summary-open").getAttribute("href")).toBe("https://github.com/o/r/issues/5");
	});

	it("says why there is no preview and still offers GitHub", async () => {
		startAutoClock();
		previewGitHubRef.mockResolvedValue({ status: "not-visible", accounts: ["work", "home"] });
		wrap(<TaskRefText text="o/secret#1" />);
		fireEvent.mouseEnter(screen.getByRole("link", { name: /o\/secret#1/ }).parentElement!);
		const card = await screen.findByTestId("github-ref-summary");
		expect(card.textContent).toContain("No signed-in GitHub account can see this");
		expect(card.querySelector(".streamer-private")?.textContent).toBe("work, home");
		expect(screen.getByTestId("github-ref-summary-open").getAttribute("href")).toBe("https://github.com/o/secret/issues/1");
	});

	it("names the one account asked, not every signed-in one, when only one was asked", async () => {
		startAutoClock();
		previewGitHubRef.mockResolvedValue({ status: "not-visible", accounts: ["home"] });
		wrap(<TaskRefText text="o/secret#2" />);
		fireEvent.mouseEnter(screen.getByRole("link", { name: /o\/secret#2/ }).parentElement!);
		const card = await screen.findByTestId("github-ref-summary");
		expect(card.textContent).toContain("The GitHub account asked cannot see this");
		expect(card.textContent).toContain("Account asked:");
		expect(card.textContent).not.toContain("No signed-in GitHub account");
	});

	it("chips a mention in a task description, but not a relative link in a comment", () => {
		const { container } = wrap(<TaskDescriptionMarkdown body={"Raised in o/r#7, see `o/r#8` and [the crash](o/r#9)"} projectId="p-1" taskId="t-1" />);
		const chips = [...container.querySelectorAll("[data-github-ref]")];
		// A hand-written link keeps being the author's link; only the bare mention is chipped.
		expect(chips.map((n) => n.getAttribute("data-github-ref"))).toEqual(["o/r#7"]);
		expect(container.textContent).toContain("the crash");
		const comment = wrap(<CommentMarkdown body={"[docs](a/b#1)"} />);
		expect(comment.container.querySelector("[data-github-ref]")).toBeNull();
	});

	it("marks a chip rendered without its preview so a card's hover preview does not yield to it", () => {
		const { container } = wrap(<><TaskRefText text="o/r#1" /><TaskRefText text="o/r#2" preview={false} /></>);
		const chips = [...container.querySelectorAll("[data-github-ref]")];
		expect(chips.map((n) => n.getAttribute("data-task-ref-preview"))).toEqual([null, "off"]);
	});
});
