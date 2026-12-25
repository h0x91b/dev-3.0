import { describe, expect, it } from "vitest";
import {
	collectNativeProcesses,
	renderNativeProcesses,
	type NativeProcessRow,
	type ProcessInventoryDeps,
} from "../doctor-processes";

const SESSION = "dev3-task-11111111-2222-3333-4444-555555555555-pane-1";

function record(overrides: Record<string, unknown> = {}): string {
	return JSON.stringify({
		schemaVersion: 1,
		sessionId: SESSION,
		paneId: `${SESSION}:0`,
		identity: { seq: "1383", paneId: "pane-1" },
		protocolVersion: 1,
		hostArtifactVersion: "1",
		runtimeVersion: "1.3.14",
		platform: "darwin",
		host: {
			pid: 501,
			executable: "/Users/me/.dev3.0/native-host-images/tag/dev3-terminal-host",
			startSignature: "501@t0",
		},
		shell: { pid: 502, command: ["/bin/zsh", "-l"], startSignature: "502@t0" },
		endpoint: { transport: "ws", address: "127.0.0.1", port: 51234 },
		ownership: { evidenceKind: "posix-start-signature" },
		cols: 80,
		rows: 24,
		createdAt: "2026-08-02T00:00:00.000Z",
		updatedAt: "2026-08-02T00:00:00.000Z",
		...overrides,
	});
}

function deps(files: Record<string, string>, alive: number[] = []): ProcessInventoryDeps {
	return {
		sessionsDir: "/sessions",
		listDirs: () => Object.keys(files),
		readFile: (path) => {
			const segments = path.split("/");
			const session = segments[segments.length - 2]!;
			const text = files[session];
			if (text === undefined) throw new Error("ENOENT");
			return text;
		},
		isAlive: (pid) => alive.includes(pid),
	};
}

describe("doctor --processes inventory", () => {
	it("reports a live session as one host row and one shell row", () => {
		const rows = collectNativeProcesses(deps({ [SESSION]: record() }, [501, 502]));
		expect(rows).toEqual<NativeProcessRow[]>([
			{
				sessionId: SESSION,
				seq: "1383",
				paneId: "pane-1",
				role: "host",
				pid: 501,
				parentPid: null,
				executable: "dev3-terminal-host",
				state: "alive",
			},
			{
				sessionId: SESSION,
				seq: "1383",
				paneId: "pane-1",
				role: "shell",
				pid: 502,
				parentPid: 501,
				executable: "zsh",
				state: "alive",
			},
		]);
	});
});

describe("doctor --processes output is safe to paste into a bug report", () => {
	const secretRecord = record({
		host: {
			pid: 501,
			executable: "/Users/arsenyp/.dev3.0/native-host-images/tag/dev3-terminal-host",
			startSignature: "501@t0",
		},
		shell: {
			pid: 502,
			command: ["/bin/zsh", "-lc", "claude --dangerously-skip-permissions 'rotate the prod secret'"],
			startSignature: "502@t0",
		},
		endpoint: { transport: "ws", address: "127.0.0.1", port: 51234 },
	});

	it("carries no path, endpoint, port, or raw command line", () => {
		const rows = collectNativeProcesses(deps({ [SESSION]: secretRecord }, [501, 502]));
		const serialised = `${JSON.stringify(rows)}\n${renderNativeProcesses(rows)}`;
		for (const leak of ["/Users/", "arsenyp", "51234", "127.0.0.1", "claude", "secret", "-lc", "@t0"]) {
			expect(serialised).not.toContain(leak);
		}
	});
});

