import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "../../i18n";
import { TaskRefText, splitTaskText } from "../TaskRefText";
import { TaskDescriptionMarkdown } from "../pr-review/markdown";
import { clearTextPathCache } from "../../text-path-links";
import { OPEN_FILE_PREVIEW_EVENT } from "../../terminal-path-open";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";

const rpc = vi.hoisted(() => ({ electrobun: false }));
const resolveTerminalPaths = vi.fn();
vi.mock("../../rpc", () => ({
	api: { request: {
		resolveTerminalPaths: (...args: unknown[]) => resolveTerminalPaths(...args),
		getGlobalSettings: async () => ({ terminalPathOpenMode: "preview" }),
	} },
	get isElectrobun() { return rpc.electrobun; },
}));
vi.mock("../../toast", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));
vi.mock("@streamdown/mermaid", () => ({
	createMermaidPlugin: () => ({ name: "mermaid", type: "diagram", language: "mermaid", getMermaid: () => ({ initialize: vi.fn(), render: vi.fn() }) }),
}));

installImmediateIntersectionObserver();

const ON_DISK: Record<string, { path: string; kind: "file" | "directory" }> = {
	"todo/brief.md": { path: "/repo/todo/brief.md", kind: "file" },
	"src/app.ts": { path: "/repo/src/app.ts", kind: "file" },
	"/home/me/notes/plan.md": { path: "/home/me/notes/plan.md", kind: "file" },
	"docs/api/": { path: "/repo/docs/api", kind: "directory" },
	"path:a1c9fe4e/todo/x.md": { path: "/other/todo/x.md", kind: "file" },
	"C:\\Users\\me\\plan.md": { path: "C:\\Users\\me\\plan.md", kind: "file" },
	"C:/Users/me/plan.md": { path: "C:\\Users\\me\\plan.md", kind: "file" },
	"src/__init__.py": { path: "/repo/src/__init__.py", kind: "file" },
	"C:\\Users\\me\\.claude\\x.md": { path: "C:\\Users\\me\\.claude\\x.md", kind: "file" },
	"src\\_gen\\a.ts": { path: "C:\\repo\\src\\_gen\\a.ts", kind: "file" },
	"src/my_file.py": { path: "/repo/src/my_file.py", kind: "file" },
	"build\\_a\\_b": { path: "C:\\repo\\build\\_a\\_b", kind: "file" },
	"snake_case_name.py": { path: "/repo/snake_case_name.py", kind: "file" },
	"__init__.py": { path: "/repo/__init__.py", kind: "file" },
};

const wrap = (node: React.ReactNode) => render(<I18nProvider>{node}</I18nProvider>);

beforeEach(() => {
	clearTextPathCache();
	rpc.electrobun = false;
	resolveTerminalPaths.mockReset();
	resolveTerminalPaths.mockImplementation(async ({ paths }: { paths: string[] }) => ({
		resolved: Object.fromEntries(paths.map((path) => [path, ON_DISK[path] ?? null])),
	}));
});

describe("splitTaskText", () => {
	it("cuts out refs first, then path candidates, and leaves URLs as prose", () => {
		const parts = splitTaskText("see seq:3, todo/brief.md and https://x.dev/a/b");
		expect(parts).toEqual([
			"see ",
			{ kind: "ref", ref: { kind: "task", number: 3 }, key: 4 },
			", ",
			{ kind: "path", raw: "todo/brief.md", path: "todo/brief.md", line: undefined, key: 11 },
			" and https://x.dev/a/b",
		]);
	});
});

describe("TaskRefText path links", () => {
	it("links only the paths that exist, in one RPC scoped to the task", async () => {
		wrap(<TaskRefText text="read todo/brief.md, not todo/missing.md" contextProjectId="p1" taskId="t1" />);
		await screen.findByRole("button", { name: /todo\/brief\.md/ });
		expect(screen.queryByRole("button", { name: /missing/ })).toBeNull();
		expect(resolveTerminalPaths).toHaveBeenCalledTimes(1);
		expect(resolveTerminalPaths).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", paths: ["todo/brief.md", "todo/missing.md"] });
	});

	it("opens the in-app preview at the written line", async () => {
		const opened = vi.fn();
		window.addEventListener(OPEN_FILE_PREVIEW_EVENT, opened as EventListener);
		wrap(<TaskRefText text="bug in src/app.ts:7" contextProjectId="p1" taskId="t1" />);
		fireEvent.click(await screen.findByRole("button", { name: /src\/app\.ts:7/ }));
		await waitFor(() => expect(opened).toHaveBeenCalled());
		expect((opened.mock.calls[0][0] as CustomEvent).detail).toEqual({ path: "/repo/src/app.ts", line: 7, taskId: "t1" });
		window.removeEventListener(OPEN_FILE_PREVIEW_EVENT, opened as EventListener);
	});
});

describe("TaskDescriptionMarkdown path links", () => {
	it("links bare paths, whole-path code spans and relative markdown links", async () => {
		wrap(<TaskDescriptionMarkdown body={"Brief: todo/brief.md. Code: `src/app.ts:3`. [The plan](/home/me/notes/plan.md). Gone: `nope/x.md`."} projectId="p1" taskId="t1" />);
		const brief = await screen.findByRole("button", { name: /todo\/brief\.md/ });
		expect(brief.textContent).toBe("todo/brief.md");
		const code = await screen.findByRole("button", { name: /src\/app\.ts:3/ });
		expect(code.querySelector("code")?.textContent).toBe("src/app.ts:3");
		const plan = await screen.findByRole("button", { name: /plan\.md/ });
		expect(plan.textContent).toBe("The plan");
		expect(screen.getByText("nope/x.md").closest("button")).toBeNull();
		expect(resolveTerminalPaths.mock.calls.flatMap(([arg]) => arg.paths)).toEqual(
			expect.arrayContaining(["todo/brief.md", "src/app.ts", "/home/me/notes/plan.md", "nope/x.md"]),
		);
	});

	it("links Windows drive paths with either separator", async () => {
		wrap(<TaskDescriptionMarkdown body={"Plan: C:\\Users\\me\\plan.md or C:/Users/me/plan.md"} projectId="p1" taskId="t1" />);
		await waitFor(() => expect(screen.getAllByRole("button", { name: /plan\.md/ })).toHaveLength(2));
	});
});
