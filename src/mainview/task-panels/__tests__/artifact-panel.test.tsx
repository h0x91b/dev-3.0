import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import type { SharedArtifact } from "../../../shared/types";
import { I18nProvider } from "../../i18n";
import TaskDock from "../TaskDock";
import TaskPanelInstances from "../TaskPanelInstances";
import { getTaskDock } from "../dock-store";
import {
	ARTIFACT_PANEL_ID,
	closeArtifactViewer,
	isArtifactViewerShowing,
	setArtifactPopupPreference,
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
});
