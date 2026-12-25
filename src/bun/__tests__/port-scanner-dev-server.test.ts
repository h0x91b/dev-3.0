import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Project, Task } from "../../shared/types";

vi.mock("../spawn", () => ({ spawn: vi.fn(), spawnSync: vi.fn() }));
vi.mock("../logger", () => ({
	createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock("../repo-config", () => ({ resolveOperationalProjectConfig: vi.fn() }));
vi.mock("../port-pool", () => ({ getPortAssignments: vi.fn(() => [] as number[]) }));

import { buildDevServerSummary } from "../port-scanner";
import { resolveOperationalProjectConfig } from "../repo-config";
import { getPortAssignments } from "../port-pool";

const project = { id: "p1", path: "/repo" } as Project;
const task = { id: "aaaabbbb-1111-2222-3333-444455556666", worktreePath: "/wt" } as Task;
/** The dev server's own tmux session, as `list-panes -a` reports it. */
function devPaneMap(panePid: number) {
	return new Map<string, number[]>([[`dev3-dev-${task.id.slice(0, 8)}`, [panePid]]]);
}
const tree = new Map<number, number[]>();
const lsof = "p100\ncnode\nn*:5173\np100\ncnode\nn*:9229\n";

function withDevScript(devScript: string) {
	(resolveOperationalProjectConfig as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ devScript });
}

beforeEach(() => {
	vi.clearAllMocks();
	(getPortAssignments as unknown as ReturnType<typeof vi.fn>).mockReturnValue([]);
	// Each case gets a fresh task id: `hasDevScript` is TTL-cached per task.
	task.id = `${Math.random().toString(16).slice(2, 10)}-1111-2222-3333-444455556666`;
});

describe("buildDevServerSummary", () => {
	it("lists the running server's ports ascending, or none yet — the card reads that as starting", async () => {
		withDevScript("bun run dev");
		const listening = await buildDevServerSummary(project, task, "dev3", lsof, tree, devPaneMap(100));
		expect(listening).toMatchObject({ hasDevScript: true, running: true, ports: [5173, 9229] });
		const starting = await buildDevServerSummary(project, task, "dev3", lsof, tree, devPaneMap(999));
		expect(starting).toMatchObject({ running: true, ports: [] });
	});
});

