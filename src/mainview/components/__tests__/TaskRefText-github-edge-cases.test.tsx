import { describe, it, expect, vi, beforeEach } from "vitest";
import { startAutoClock } from "../../../../test-auto-clock";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { I18nProvider } from "../../i18n";
import { TaskRefText, splitTaskText } from "../TaskRefText";
import { CommentMarkdown, TaskDescriptionMarkdown } from "../pr-review/markdown";
import { clearTaskPrRefPreviewCache, loadTaskPrRefPreview } from "../../task-ref-preview";

// Independent QA for owner/repo#N chips: clicks, hover card states, markdown scoping, cache keys.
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
const chips = (root: ParentNode) => [...root.querySelectorAll("[data-github-ref]")].map((n) => n.getAttribute("data-github-ref"));
const item = (over: object = {}) => ({ kind: "issue", state: "open", notPlanned: false, title: "T", url: "https://github.com/o/r/issues/5", author: "ann", labels: [], comments: 0, ...over });

async function hoverCard(name: RegExp) {
	fireEvent.mouseEnter(screen.getByRole("link", { name }).parentElement!);
	return screen.findByTestId("github-ref-summary");
}

beforeEach(() => {
	previewGitHubRef.mockReset();
	previewTaskPrRef.mockReset();
	resolveTaskPrRef.mockReset();
	clearTaskPrRefPreviewCache();
});

describe("GitHub chip: click", () => {
	it("does not trigger a clickable parent row", () => {
		const rowClick = vi.fn();
		wrap(<div role="row" onClick={rowClick}><TaskRefText text="see o/r#5" /></div>);
		fireEvent.click(screen.getByRole("link", { name: /o\/r#5/ }));
		expect(rowClick).not.toHaveBeenCalled();
	});

	it("shows a leading-zero mention as written and links the normalised number", () => {
		const { container } = wrap(<TaskRefText text="see o/r#007" />);
		expect(screen.getByRole("link", { name: /o\/r#007/ }).getAttribute("href")).toBe("https://github.com/o/r/issues/7");
		expect(container.querySelector("[data-github-ref]")?.textContent).toBe("o/r#007");
		expect(chips(container)).toEqual(["o/r#7"]);
	});

	it("keeps every character of the surrounding text", () => {
		// A task chip shows `seq:1` without brackets; the GitHub parts must survive verbatim.
		const { container } = wrap(<TaskRefText text="a <seq:1>o/r#2, (x/y#3) z" />);
		expect(container.textContent).toBe("a seq:1o/r#2, (x/y#3) z");
		expect(chips(container)).toEqual(["o/r#2", "x/y#3"]);
	});
});

describe("GitHub chip: splitTaskText", () => {
	it("cuts a GitHub mention glued to a task ref without losing either", () => {
		expect(splitTaskText("<seq:1>o/r#2")).toEqual([
			{ kind: "ref", ref: { kind: "task", number: 1 }, key: 0 },
			{ kind: "github", github: { owner: "o", repo: "r", number: 2 }, raw: "o/r#2", key: 7 },
		]);
	});
});

describe("GitHub hover card states", () => {
	it("shows a merged PR", async () => {
		startAutoClock();
		previewGitHubRef.mockResolvedValue({ status: "ok", item: item({ kind: "pr", state: "merged", title: "Ship it", comments: 3 }) });
		wrap(<TaskRefText text="o/r#5" />);
		const card = await hoverCard(/o\/r#5/);
		expect(card.textContent).toContain("Pull request");
		expect(card.textContent).toContain("Ship it");
		expect(card.textContent).toContain("3 comments");
		expect(card.textContent).not.toContain("Read as");
	});

	it("shows a draft PR with a state label", async () => {
		startAutoClock();
		previewGitHubRef.mockResolvedValue({ status: "ok", item: item({ kind: "pr", state: "draft" }) });
		wrap(<TaskRefText text="o/r#5" />);
		const card = await hoverCard(/o\/r#5/);
		expect(card.textContent).toMatch(/draft/i);
	});

	it("shows a completed closed issue differently from a not-planned one", async () => {
		startAutoClock();
		previewGitHubRef.mockResolvedValue({ status: "ok", item: item({ state: "closed" }) });
		wrap(<TaskRefText text="o/r#5" />);
		const card = await hoverCard(/o\/r#5/);
		expect(card.textContent).toContain("Closed");
		expect(card.textContent).not.toContain("Not planned");
	});

	it("shows labels and falls back to the issues URL when GitHub sends no html_url", async () => {
		startAutoClock();
		previewGitHubRef.mockResolvedValue({ status: "ok", item: item({ url: "", labels: ["bug", "p1"], author: null }) });
		wrap(<TaskRefText text="o/r#5" />);
		const card = await hoverCard(/o\/r#5/);
		expect(card.textContent).toContain("bug");
		expect(card.textContent).toContain("p1");
		expect(card.textContent).not.toContain("@");
		expect(screen.getByTestId("github-ref-summary-open").getAttribute("href")).toBe("https://github.com/o/r/issues/5");
	});

	it("tells the user to sign in to gh and keeps Open on GitHub", async () => {
		startAutoClock();
		previewGitHubRef.mockResolvedValue({ status: "no-gh" });
		wrap(<TaskRefText text="o/r#5" />);
		const card = await hoverCard(/o\/r#5/);
		expect(card.textContent).toContain("Sign in to the GitHub CLI");
		expect(screen.getByTestId("github-ref-summary-open").getAttribute("href")).toBe("https://github.com/o/r/issues/5");
	});

	it("shows the gh error text", async () => {
		startAutoClock();
		previewGitHubRef.mockResolvedValue({ status: "error", message: "API rate limit exceeded" });
		wrap(<TaskRefText text="o/r#5" />);
		const card = await hoverCard(/o\/r#5/);
		expect(card.textContent).toContain("API rate limit exceeded");
	});

	it("names the pinned login when the board's pinned account is not signed in to gh", async () => {
		startAutoClock();
		previewGitHubRef.mockResolvedValue({ status: "pinned-unavailable", login: "former" });
		wrap(<TaskRefText text="o/r#5" />);
		const card = await hoverCard(/o\/r#5/);
		expect(card.textContent).toContain("former");
		expect(screen.getByTestId("github-ref-summary-open").getAttribute("href")).toBe("https://github.com/o/r/issues/5");
	});

	it("does not show the task 'not found' text when the RPC itself fails", async () => {
		startAutoClock();
		previewGitHubRef.mockRejectedValue(new Error("rpc down"));
		wrap(<TaskRefText text="o/r#5" />);
		fireEvent.mouseEnter(screen.getByRole("link", { name: /o\/r#5/ }).parentElement!);
		await waitFor(() => expect(previewGitHubRef).toHaveBeenCalled());
		await new Promise((r) => setTimeout(r, 50));
		expect(document.body.textContent).not.toMatch(/task not found|no such task/i);
	});
});

describe("preview cache keying", () => {
	it("serves a repeated GitHub hover from cache, keyed by project", async () => {
		previewGitHubRef.mockResolvedValue({ status: "no-gh" });
		await loadTaskPrRefPreview("o/r#5", "p-1");
		await loadTaskPrRefPreview("o/r#5", "p-1");
		await loadTaskPrRefPreview("o/r#5", "p-2");
		expect(previewGitHubRef).toHaveBeenCalledTimes(2);
		expect(previewTaskPrRef).not.toHaveBeenCalled();
	});

	it("routes seq and GitHub refs to their own RPCs without sharing an entry", async () => {
		previewGitHubRef.mockResolvedValue({ status: "no-gh" });
		previewTaskPrRef.mockResolvedValue(null);
		const gh = await loadTaskPrRefPreview("o/r#5", "p-1");
		await loadTaskPrRefPreview("seq:5", "p-1");
		expect(gh).toEqual({ kind: "github", ref: "o/r#5", result: { status: "no-gh" } });
		expect(previewTaskPrRef).toHaveBeenCalledWith({ ref: "seq:5", contextProjectId: "p-1" });
		expect(previewGitHubRef).toHaveBeenCalledTimes(1);
	});

	it("maps a null backend answer to a null preview", async () => {
		previewGitHubRef.mockResolvedValue(null);
		expect(await loadTaskPrRefPreview("o/r#5")).toBeNull();
	});
});

describe("GitHub mentions in markdown", () => {
	const desc = (body: string) => wrap(<TaskDescriptionMarkdown body={body} projectId="p-1" taskId="t-1" />).container;

	it("chips prose mentions, including inside emphasis and list items", () => {
		expect(chips(desc("**o/r#1** and\n\n- item o/r#2\n\n> quote o/r#3"))).toEqual(["o/r#1", "o/r#2", "o/r#3"]);
	});

	it("shows a prose mention as written, leading zeros included", () => {
		const root = desc("see o/r#0001 now");
		expect(root.querySelector("[data-github-ref]")?.textContent).toBe("o/r#0001");
		expect(chips(root)).toEqual(["o/r#1"]);
	});

	it("leaves fenced code, inline code and link labels alone", () => {
		const root = desc("```\no/r#1\n```\n\n`o/r#2` [o/r#3](https://example.com)");
		expect(chips(root)).toEqual([]);
		expect(root.textContent).toContain("o/r#3");
	});

	it("leaves autolinks and bare URLs that contain a mention alone", () => {
		expect(chips(desc("<https://github.com/o/r#1> https://example.com/?ref=o/r#2 https://example.com/x/o/r#3"))).toEqual([]);
	});

	it("leaves a hand-written link with its own label as the author's link", () => {
		const root = desc("see [the crash bug](o/r#4) and [setup step](docs/README.md#2)");
		expect(chips(root)).toEqual([]);
		expect(root.textContent).toContain("the crash bug");
		expect(root.textContent).toContain("setup step");
	});

	it("does not chip plain-text mentions in a PR comment", () => {
		const { container } = wrap(<CommentMarkdown body={"fixed in o/r#1, see [x](o/r#2)"} />);
		expect(chips(container)).toEqual([]);
		expect(container.textContent).toContain("o/r#1");
	});

	it("chips a mention next to a bare seq ref in the same text node", () => {
		const root = desc("seq:3 then o/r#4");
		expect(chips(root)).toEqual(["o/r#4"]);
		expect(root.textContent).toContain("seq:3");
	});
});
