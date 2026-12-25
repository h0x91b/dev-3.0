import { beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "../../i18n";
import GoToPalette, { type GoToMode } from "../GoToPalette";
import { installGoToSourceBuiltins } from "../../go-to-sources/__tests__/install-builtins";
import type { Project, Space, Task } from "../../../shared/types";
import { setStreamerMode } from "../../streamer-mode";

const getAllProjectTasks = vi.fn();
let spacesResponse: Space[] = [];
vi.mock("../../rpc", () => ({
	api: {
		request: {
			getAgents: vi.fn(() => Promise.resolve([])),
			getSpaces: vi.fn(() => Promise.resolve({ version: 1, spaces: spacesResponse, order: spacesResponse.map((sp) => sp.id) })),
			getAllProjectTasks: (...args: unknown[]) => getAllProjectTasks(...args),
		},
	},
}));

function project(id: string, name: string): Project {
	return { id, name, path: `/tmp/${id}`, setupScript: "", devScript: "", cleanupScript: "", defaultBaseBranch: "main", createdAt: "" };
}

function task(id: string, seq: number, projectId: string, over: Partial<Task> = {}): Task {
	return { id, seq, projectId, title: `Task ${id}`, status: "in-progress", worktreePath: `/tmp/${id}`, ...over } as Task;
}

const PROJECTS: Project[] = [project("p1", "users-service"), project("p2", "auth-gateway"), project("p3", "billing")];

interface HarnessProps {
	initialMode?: GoToMode;
	tasks?: Task[];
	onSelectProject?: (id: string) => void;
	onSelectSpace?: (id: string) => void;
	onSelectTask?: (t: Task) => void;
	onClose?: () => void;
	shortcutIndexById?: Record<string, number>;
	projects?: Project[];
	currentTaskId?: string;
}

function Harness({
	initialMode = "project", tasks = [], onSelectProject = vi.fn(), onSelectSpace = vi.fn(), onSelectTask = vi.fn(), onClose = vi.fn(),
	shortcutIndexById, projects = PROJECTS, currentTaskId,
}: HarnessProps) {
	const [mode, setMode] = useState<GoToMode>(initialMode);
	getAllProjectTasks.mockResolvedValue([{ projectId: "p1", tasks: tasks.filter((t) => t.projectId === "p1"), todoCount: 0 }, { projectId: "p2", tasks: tasks.filter((t) => t.projectId === "p2"), todoCount: 0 }]);
	return (
		<I18nProvider>
			<GoToPalette
				mode={mode}
				onModeChange={setMode}
				projects={projects}
				shortcutIndexById={shortcutIndexById}
				projectById={new Map(projects.map((p) => [p.id, p]))}
				taskPorts={new Map()}
				currentTaskId={currentTaskId}
				onSelectProject={onSelectProject}
				onSelectSpace={onSelectSpace}
				onSelectTask={onSelectTask}
				onClose={onClose}
			/>
		</I18nProvider>
	);
}

beforeEach(async () => {
	await installGoToSourceBuiltins();
	document.body.innerHTML = "";
	getAllProjectTasks.mockReset();
	spacesResponse = [];
	setStreamerMode(false);
	try {
		localStorage.clear();
	} catch {
		/* ignore */
	}
});

describe("GoToPalette — project mode", () => {
	it("selects the top match on Enter and closes on Escape", async () => {
		const user = userEvent.setup();
		const onSelectProject = vi.fn();
		const onClose = vi.fn();
		render(<Harness onSelectProject={onSelectProject} onClose={onClose} />);
		await user.type(screen.getByRole("textbox"), "users");
		await user.keyboard("{Enter}");
		expect(onSelectProject).toHaveBeenCalledWith("p1");
		await user.keyboard("{Escape}");
		expect(onClose).toHaveBeenCalled();
	});
});

describe("GoToPalette — sensitive projects in streamer mode", () => {
	it("masks a locked project and its tasks and shows the lock glyph instead of a badge", async () => {
		setStreamerMode(true);
		const secret: Project = { ...project("p1", "users-service"), sensitive: true };
		render(
			<Harness
				initialMode="combined"
				projects={[secret, PROJECTS[1]]}
				shortcutIndexById={{ p1: 0, p2: 1 }}
				tasks={[task("a", 1, "p1", { title: "Secret task" }), task("b", 2, "p2", { title: "Open task" })]}
			/>,
		);
		await screen.findByText("Secret task");
		const row = (text: string) => screen.getAllByRole("option").find((el) => el.textContent?.includes(text))!;
		// The row's own title span — the project name on a task row is masked separately.
		const title = (text: string) => row(text).querySelector("span.text-fg")!;
		expect(title("users-service").classList).toContain("streamer-private");
		expect(row("users-service").querySelector('[aria-label="Sensitive project — locked while streamer mode is on"]')).toBeTruthy();
		expect(row("users-service").textContent).not.toContain("⌘1");
		expect(title("Secret task").classList).toContain("streamer-private");
		expect(row("Secret task").textContent).toContain("users-service");
		expect(row("Secret task").querySelector("span.text-fg-3.streamer-private")).toBeTruthy();
		expect(row("auth-gateway").querySelector(".streamer-private")).toBeNull();
		expect(row("Open task").querySelector(".streamer-private")).toBeNull();
	});
});

describe("GoToPalette — task mode", () => {
	it("loads cross-project tasks, newest-seq first, and opens one on Enter", async () => {
		const user = userEvent.setup();
		const onSelectTask = vi.fn();
		render(<Harness initialMode="task" tasks={[task("a", 1, "p1", { title: "Fix login" }), task("b", 7, "p2", { title: "Refactor billing" })]} onSelectTask={onSelectTask} />);
		await screen.findByText("Fix login");
		const options = screen.getAllByRole("option");
		// Higher seq (7) first with no recency recorded.
		expect(options[0].textContent).toContain("Refactor billing");
		await user.keyboard("{Enter}");
		expect(onSelectTask).toHaveBeenCalledWith(expect.objectContaining({ id: "b" }));
	});
});

