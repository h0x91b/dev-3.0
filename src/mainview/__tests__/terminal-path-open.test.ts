import { describe, it, expect, vi, beforeEach } from "vitest";
import { activateOsc8Uri, activateDeepLinkUri } from "../terminal-path-open";
import { api } from "../rpc";
import { toast } from "../toast";

vi.mock("../rpc", () => ({
	isElectrobun: false,
	api: {
		request: {
			resolveTerminalPaths: vi.fn(),
			resolveDeepLinkNav: vi.fn(),
			resolveTaskPrRef: vi.fn(),
			getGlobalSettings: vi.fn(),
			openTerminalPath: vi.fn(),
		},
	},
}));

vi.mock("../toast", () => ({
	toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

const resolveTerminalPaths = api.request.resolveTerminalPaths as unknown as ReturnType<typeof vi.fn>;
const t = ((key: string, vars?: Record<string, string>) =>
	`${key}:${JSON.stringify(vars ?? {})}`) as unknown as Parameters<typeof activateOsc8Uri>[1]["t"];

describe("task and PR references", () => {
	const resolveTaskPrRef = api.request.resolveTaskPrRef as unknown as ReturnType<typeof vi.fn>;

	it("resolves a printed <seq:N> on the terminal's own project and opens the task", async () => {
		resolveTaskPrRef.mockResolvedValueOnce({ kind: "task", taskId: "t-3", projectId: "proj-1", projectName: "p", seq: 3, title: "x", status: "in-progress" });
		const opened = new Promise<unknown>((resolve) =>
			window.addEventListener("rpc:openDeepLink", (e) => resolve((e as CustomEvent).detail), { once: true }));
		await activateDeepLinkUri("<seq:3>", { t, taskId: "task-1", projectId: "proj-1" });
		expect(resolveTaskPrRef).toHaveBeenCalledWith({ ref: "<seq:3>", contextProjectId: "proj-1" });
		expect(await opened).toEqual({ kind: "task", taskId: "t-3", projectId: "proj-1" });
	});
});

describe("activateOsc8Uri", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("says so when the backend refuses the path, and opens nothing", async () => {
		resolveTerminalPaths.mockResolvedValue({ resolved: { "/etc/passwd": null } });
		const open = vi.spyOn(window, "open").mockReturnValue(null);
		await activateOsc8Uri("file:///etc/passwd", { t });
		expect(open).not.toHaveBeenCalled();
		expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("terminal.fileLinkNotFound"), expect.anything());
		open.mockRestore();
	});

	it("never hands a file URI to window.open when it cannot become a path", async () => {
		const open = vi.spyOn(window, "open").mockReturnValue(null);
		await activateOsc8Uri("file:///tmp/%zz", { t });
		expect(open).not.toHaveBeenCalled();
		expect(resolveTerminalPaths).not.toHaveBeenCalled();
		expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("terminal.fileLinkUnreadable"), expect.anything());
		open.mockRestore();
	});
});

const resolveDeepLinkNav = api.request.resolveDeepLinkNav as unknown as ReturnType<typeof vi.fn>;

function navigated(): Promise<unknown> {
	return new Promise((resolve) => {
		window.addEventListener("rpc:openDeepLink", (event) => resolve((event as CustomEvent).detail), { once: true });
	});
}

describe("activateDeepLinkUri", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("navigates in-app to the project the task was found in, never through window.open", async () => {
		const nav = { kind: "task", taskId: "a21540d6-4890-426f-81c1-41cfc460715e", projectId: "proj-9" };
		resolveDeepLinkNav.mockResolvedValue(nav);
		const open = vi.spyOn(window, "open").mockReturnValue(null);
		const detail = navigated();
		await activateDeepLinkUri("dev3://task/a21540d6-4890-426f-81c1-41cfc460715e", { t, taskId: "task-1" });
		expect(resolveDeepLinkNav).toHaveBeenCalledWith({ url: "dev3://task/a21540d6-4890-426f-81c1-41cfc460715e" });
		expect(await detail).toEqual(nav);
		expect(open).not.toHaveBeenCalled();
		open.mockRestore();
	});
});

