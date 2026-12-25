import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { I18nProvider } from "../../i18n";
import { TaskRefText } from "../TaskRefText";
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

	it("keeps every character of the surrounding text", () => {
		// A task chip shows `seq:1` without brackets; the GitHub parts must survive verbatim.
		const { container } = wrap(<TaskRefText text="a <seq:1>o/r#2, (x/y#3) z" />);
		expect(container.textContent).toBe("a seq:1o/r#2, (x/y#3) z");
		expect(chips(container)).toEqual(["o/r#2", "x/y#3"]);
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
});

