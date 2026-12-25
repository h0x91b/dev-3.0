import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import type { Context } from "cordis";
import type { SharedArtifact } from "../../../shared/types";
import { I18nProvider } from "../../i18n";
import { getAppRoot } from "../../plugins/root";
import TaskDock from "../TaskDock";
import TaskPanelInstances from "../TaskPanelInstances";
import { activateTaskPanel, getTaskDock, openTaskPanel } from "../dock-store";
import {
	ARTIFACT_PANEL_ID,
	closeArtifactViewer,
	isArtifactViewerShowing,
	setArtifactPopupPreference,
	setDev3ArtifactsDocked,
	showArtifactViewer,
} from "../artifact-panel";
import { installTaskPanelBuiltins } from "./install-builtins";

const crash = vi.hoisted(() => ({ on: false }));

vi.mock("../../components/TaskArtifactViewer", async (importOriginal) => {
	const Real = (await importOriginal<typeof import("../../components/TaskArtifactViewer")>()).default;
	return {
		default: (props: ComponentProps<typeof Real>) => {
			if (crash.on) throw new Error("viewer boom");
			return <Real {...props} />;
		},
	};
});

vi.mock("../../rpc", () => ({
	api: { request: { saveGlobalSettings: vi.fn(), readArtifactContent: vi.fn(), getTaskReview: vi.fn(() => Promise.resolve(null)) } },
}));

import { api } from "../../rpc";
import { syncGlobalSettingsCache } from "../../global-settings-cache";
import { DEFAULT_GLOBAL_SETTINGS } from "../../components/global-settings/utils";

const artifacts: SharedArtifact[] = [{ id: "a1", kind: "html", title: "Report", name: "a1.html", storedPath: "/wt/a1.html", originalPath: "/tmp/a1.html", bytes: 1, createdAt: 1, assets: [] }];

function Screen({ taskId }: { taskId: string | null }) {
	return (
		<I18nProvider>
			<TaskPanelInstances tasks={[]} />
			{taskId && <div data-task-workspace={taskId}><textarea data-testid="harness-composer-input" /></div>}
			{taskId && <div className="flex"><TaskDock taskId={taskId} covered={false} canDock /></div>}
		</I18nProvider>
	);
}

function viewer() {
	return screen.getByTestId("artifact-viewer");
}

beforeEach(async () => {
	crash.on = false;
	localStorage.clear();
	vi.mocked(api.request.readArtifactContent).mockReset().mockResolvedValue({ html: "<p>hi</p>", assets: [], downloadKind: "html" });
	await installTaskPanelBuiltins();
});

describe("artifact panel", () => {
	it("re-hosts the same viewer when the popup preference flips, without reloading it", async () => {
		render(<Screen taskId="t1" />);
		act(() => showArtifactViewer({ taskId: "t1", artifacts, index: 0 }));
		await waitFor(() => expect(viewer()).toHaveAttribute("data-presentation", "docked"));
		await waitFor(() => expect(api.request.readArtifactContent).toHaveBeenCalledTimes(1));

		act(() => setArtifactPopupPreference(true));
		expect(viewer()).toHaveAttribute("data-presentation", "popup");
		expect(screen.queryByTestId("task-dock")).toBeNull();
		expect(getTaskDock("t1").floating).toEqual([ARTIFACT_PANEL_ID]);

		act(() => setArtifactPopupPreference(false));
		expect(viewer()).toHaveAttribute("data-presentation", "docked");
		expect(screen.getAllByTestId("artifact-viewer")).toHaveLength(1);
		expect(api.request.readArtifactContent).toHaveBeenCalledTimes(1);
	});

	describe("in a dev3 Agent task", () => {
		beforeEach(() => {
			syncGlobalSettingsCache(DEFAULT_GLOBAL_SETTINGS);
			vi.mocked(api.request.saveGlobalSettings).mockReset().mockResolvedValue(undefined as never);
		});

		const show = () => act(() => showArtifactViewer({ taskId: "t1", artifacts, index: 0, dev3Agent: true }));

		it("opens as a popup though the terminal setting says panel, and gives the keyboard and the draft back on Escape", async () => {
			render(<Screen taskId="t1" />);
			const composer = screen.getByTestId<HTMLTextAreaElement>("harness-composer-input");
			fireEvent.change(composer, { target: { value: "half a thought" } });
			vi.spyOn(composer, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
			composer.focus();
			composer.setSelectionRange(4, 4);

			show();
			expect(viewer()).toHaveAttribute("data-presentation", "popup");
			await waitFor(() => expect(viewer()).toHaveFocus());

			fireEvent.keyDown(document.activeElement!, { key: "Escape" });
			expect(screen.queryByTestId("artifact-viewer")).toBeNull();
			await waitFor(() => expect(composer).toHaveFocus());
			expect([composer.value, composer.selectionStart]).toEqual(["half a thought", 4]);
		});

		it("moves to the side panel and back with its own button, and remembers the choice", async () => {
			render(<Screen taskId="t1" />);
			show();
			fireEvent.click(screen.getByRole("button", { name: "Move to side panel" }));
			expect(viewer()).toHaveAttribute("data-presentation", "docked");
			expect(api.request.saveGlobalSettings).toHaveBeenLastCalledWith(expect.objectContaining({ dockDev3AgentArtifacts: true }));
			// Focus in the chat would close the drawer the panel is on a laptop.
			await waitFor(() => expect(screen.getByRole("button", { name: "Open as popup" })).toHaveFocus());

			act(() => closeArtifactViewer());
			show();
			expect(viewer()).toHaveAttribute("data-presentation", "docked");

			fireEvent.click(screen.getByRole("button", { name: "Open as popup" }));
			expect(viewer()).toHaveAttribute("data-presentation", "popup");
			expect(api.request.saveGlobalSettings).toHaveBeenLastCalledWith(expect.objectContaining({ dockDev3AgentArtifacts: false }));
		});

		it("waits hidden while another task is on screen, and comes back with its own", () => {
			const { rerender } = render(<Screen taskId="t1" />);
			show();
			rerender(<Screen taskId="t2" />);
			expect(viewer()).toHaveAttribute("data-presentation", "offscreen");
			expect(isArtifactViewerShowing("t1")).toBe(false);
			rerender(<Screen taskId="t1" />);
			expect(viewer()).toHaveAttribute("data-presentation", "popup");
		});

		it("updates the open popup in place when a new version arrives", () => {
			render(<Screen taskId="t1" />);
			show();
			const card = viewer();
			act(() => showArtifactViewer((previous) => ({ ...previous!, artifacts: [{ ...artifacts[0], title: "Report v2" }] })));
			expect(viewer()).toBe(card);
			expect(screen.getByText("Report v2")).toBeInTheDocument();
		});
	});

	it("leaves a terminal agent's viewer in the panel, with no move button, whatever dev3 Agent tasks do", () => {
		render(<Screen taskId="t1" />);
		act(() => setDev3ArtifactsDocked(true));
		act(() => showArtifactViewer({ taskId: "t1", artifacts, index: 0 }));
		expect(viewer()).toHaveAttribute("data-presentation", "docked");
		act(() => setDev3ArtifactsDocked(false));
		expect(viewer()).toHaveAttribute("data-presentation", "docked");
		expect(screen.queryByTestId("artifact-viewer-move")).toBeNull();
	});

	it("keeps a paneless viewer a popup that takes no tab, on or off its task", () => {
		const { rerender } = render(<Screen taskId="t1" />);
		act(() => showArtifactViewer({ taskId: "t1", artifacts, index: 0, paneless: true }));
		expect(viewer()).toHaveAttribute("data-presentation", "popup");
		expect(screen.queryByTestId("task-dock")).toBeNull();
		rerender(<Screen taskId="t2" />);
		expect(viewer()).toHaveAttribute("data-presentation", "popup");
		expect(isArtifactViewerShowing("t1")).toBe(true);
	});

	it("brings a republished artifact to the front of the dock", async () => {
		getAppRoot().plugin({
			name: "notes",
			inject: ["taskPanels"],
			apply(ctx: Context) {
				ctx.taskPanels.register({ id: "ext:notes", title: () => "notes", component: () => <div data-testid="notes" /> });
			},
		});
		for (let tick = 0; tick < 50 && !getAppRoot().taskPanels.get("ext:notes"); tick++) await Promise.resolve();
		render(<Screen taskId="t1" />);
		act(() => showArtifactViewer({ taskId: "t1", artifacts, index: 0 }));
		act(() => {
			openTaskPanel("t1", "ext:notes");
			activateTaskPanel("t1", "ext:notes");
		});
		expect(viewer()).toHaveAttribute("data-presentation", "offscreen");

		act(() => showArtifactViewer((previous) => ({ ...previous!, artifacts: [...artifacts, { ...artifacts[0], id: "a2" }], index: 1 })));
		expect(getTaskDock("t1").active).toBe(ARTIFACT_PANEL_ID);
		expect(viewer()).toHaveAttribute("data-presentation", "docked");
	});

	it("is one viewer app-wide: another task's artifact closes the first tab, Close closes its own", () => {
		render(<Screen taskId="t1" />);
		act(() => showArtifactViewer({ taskId: "t1", artifacts, index: 0 }));
		expect(getTaskDock("t1").open).toEqual([ARTIFACT_PANEL_ID]);
		act(() => showArtifactViewer({ taskId: "t2", artifacts, index: 0 }));
		expect(getTaskDock("t1").open).toEqual([]);
		expect(getTaskDock("t2").open).toEqual([ARTIFACT_PANEL_ID]);
		expect(isArtifactViewerShowing("t2")).toBe(false);
		expect(viewer()).toHaveAttribute("data-presentation", "offscreen");

		act(() => closeArtifactViewer());
		expect(getTaskDock("t2").open).toEqual([]);
		expect(screen.queryByTestId("artifact-viewer")).toBeNull();
	});

	it("keeps the same iframe when the artifact tab goes behind another tab and comes back", async () => {
		getAppRoot().plugin({
			name: "notes",
			inject: ["taskPanels"],
			apply(ctx: Context) {
				ctx.taskPanels.register({ id: "ext:notes", title: () => "notes", component: () => <div data-testid="notes" /> });
			},
		});
		for (let tick = 0; tick < 50 && !getAppRoot().taskPanels.get("ext:notes"); tick++) await Promise.resolve();
		render(<Screen taskId="t1" />);
		act(() => showArtifactViewer({ taskId: "t1", artifacts, index: 0 }));
		const frame = await waitFor(() => {
			const found = viewer().querySelector("iframe");
			expect(found).not.toBeNull();
			return found!;
		});
		act(() => {
			openTaskPanel("t1", "ext:notes");
		});
		expect(viewer()).toHaveAttribute("data-presentation", "offscreen");
		expect(viewer()).not.toHaveAttribute("role", "dialog");
		act(() => activateTaskPanel("t1", ARTIFACT_PANEL_ID));
		expect(viewer()).toHaveAttribute("data-presentation", "docked");
		expect(viewer().querySelector("iframe")).toBe(frame);
	});

	it("lets a crashed viewer be closed, and gives it a fresh try on the next show", () => {
		const spy = vi.spyOn(console, "error").mockImplementation(() => {});
		render(<Screen taskId="t1" />);
		crash.on = true;
		act(() => showArtifactViewer({ taskId: "t1", artifacts, index: 0 }));
		expect(screen.getByTestId("task-panel-crashed")).toBeInTheDocument();

		crash.on = false;
		fireEvent.click(screen.getByRole("button", { name: "Close" }));
		expect(getTaskDock("t1").open).toEqual([]);
		expect(isArtifactViewerShowing("t1")).toBe(false);

		crash.on = true;
		act(() => showArtifactViewer({ taskId: "t1", artifacts, index: 0 }));
		expect(screen.getByTestId("task-panel-crashed")).toBeInTheDocument();
		crash.on = false;
		act(() => showArtifactViewer((previous) => ({ ...previous!, index: 0 })));
		expect(screen.queryByTestId("task-panel-crashed")).toBeNull();
		expect(viewer()).toHaveAttribute("data-presentation", "docked");
		spy.mockRestore();
	});

	it("puts a crashed popup viewer's notice over the page, where it can be seen", () => {
		const spy = vi.spyOn(console, "error").mockImplementation(() => {});
		render(<Screen taskId={null} />);
		crash.on = true;
		act(() => showArtifactViewer({ taskId: "t1", artifacts, index: 0, paneless: true }));
		const notice = screen.getByTestId("task-panel-crashed");
		expect(notice.closest("[hidden]")).toBeNull();
		fireEvent.click(within(notice).getByRole("button", { name: "Close" }));
		expect(isArtifactViewerShowing("t1")).toBe(false);
		spy.mockRestore();
	});
});
