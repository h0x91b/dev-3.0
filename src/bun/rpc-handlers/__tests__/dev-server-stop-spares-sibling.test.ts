/** Stopping one dev server while another of the same task is just starting, with the real process and port scanner. */
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ spawn: vi.fn(), listSessions: vi.fn(), listPanes: vi.fn(), terminatePidsVerified: vi.fn(async (_pids: number[]) => []) }));

vi.mock("../../spawn", () => ({ spawn: mocks.spawn, spawnSync: vi.fn() }));
vi.mock("../../port-scanner", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../port-scanner")>()),
	// Waits in real time for a port the sibling keeps.
	waitForPortsFree: vi.fn(async () => []),
}));
vi.mock("../../pty-server", () => ({}));
vi.mock("../../agents", () => ({}));
vi.mock("../../resource-monitor", () => ({}));
vi.mock("../settings-config", () => ({}));
vi.mock("../../port-pool", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../port-pool")>()),
	getPortAssignments: () => [4001, 4002, 4003],
}));
vi.mock("../../process-reaper", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../process-reaper")>()),
	terminatePidsVerified: mocks.terminatePidsVerified,
}));
vi.mock("../../tmux", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../tmux")>()),
	tmux: { listSessions: mocks.listSessions, listPanes: mocks.listPanes, killSession: vi.fn(), killPane: vi.fn() },
}));
vi.mock("../../main-half-layout", () => ({ reapplyMainHalfLayout: vi.fn(), withMainHalfLayout: vi.fn(), appendTargetFor: vi.fn() }));

import { clearProcessInfoCache, collectProcessInfo } from "../../port-scanner";
import { killDevServerSession } from "../tmux-pty/dev-servers";

const TASK = { id: "abcdef12-0000-0000-0000-000000000001", projectId: "p", terminalBackend: "tmux" } as any;
const API = { session: "dev3-dev-abcdef12-api", pane: 100, server: 101, port: 4001 };
const WEB = { session: "dev3-dev-abcdef12-web", pane: 200, server: 201, port: 4002 };
/** Double-forked out of a server: held by init, still on a pool port. */
const ORPHAN = { server: 300, port: 4003 };

let webUp: boolean;
let psWorks: boolean;
let stopped: boolean;
/** Runs once, right after the stop's first look at the system. */
let afterFirstProbe: () => void;

function probe<T>(answer: T): T {
	const act = afterFirstProbe;
	afterFirstProbe = () => {};
	act();
	return answer;
}
const servers = () => [...(stopped ? [] : [API]), ...(webUp ? [WEB] : [])];

beforeEach(() => {
	vi.clearAllMocks();
	clearProcessInfoCache();
	webUp = false;
	psWorks = true;
	stopped = false;
	afterFirstProbe = () => {};
	mocks.terminatePidsVerified.mockImplementation(async () => {
		stopped = true;
		return [];
	});
	mocks.listSessions.mockImplementation(async () => probe(servers().map((server) => ({ name: server.session }))));
	mocks.listPanes.mockImplementation(async (_format: unknown, { target }: { target: string }) =>
		probe(servers().filter((server) => server.session === target).map((server) => ({ panePid: server.pane, paneId: "%1", startCommand: "" }))));
	mocks.spawn.mockImplementation((cmd: string[]) => {
		let out = "";
		if (cmd[0] === "ps") {
			out = servers().map((s) => `${s.pane} 1 0 0.0 bash\n${s.server} ${s.pane} 0 0.0 node\n`).join("") + `${ORPHAN.server} 1 0 0.0 node\n`;
		} else if (cmd.includes("-i")) {
			out = [...servers(), ...(stopped ? [] : [ORPHAN])].map((s) => `p${s.server}\ncnode\nn*:${s.port}\n`).join("");
		} else if (cmd.includes("cwd")) {
			out = "p1\nn/repo/wt\n";
		}
		const exitCode = cmd[0] === "ps" && !psWorks ? 1 : 0;
		return probe({ stdout: new Response(out).body, stderr: new Response("").body, exited: Promise.resolve(exitCode), pid: 1, exitCode, kill: vi.fn() });
	});
});

const reaped = () => mocks.terminatePidsVerified.mock.calls.flatMap(([pids]) => pids).sort();
const stopApi = () => killDevServerSession(TASK, "dev3", "/repo/wt", undefined, ["api"]);

it("reaps the stopped server and a real orphan, never a sibling that is just starting", async () => {
	// The shared process table was read a moment before web spawned its child.
	await collectProcessInfo();
	webUp = true;
	await stopApi();
	expect(reaped(), "started just before the stop").toEqual([API.pane, API.server, ORPHAN.server]);

	mocks.terminatePidsVerified.mockClear();
	clearProcessInfoCache();
	webUp = false;
	stopped = false;
	afterFirstProbe = () => { webUp = true; };
	await stopApi();
	expect(reaped(), "started during the stop").toEqual([API.pane, API.server, ORPHAN.server]);

	mocks.terminatePidsVerified.mockClear();
	clearProcessInfoCache();
	stopped = false;
	psWorks = false;
	await stopApi();
	expect(reaped(), "process table unreadable").not.toContain(WEB.server);
});
