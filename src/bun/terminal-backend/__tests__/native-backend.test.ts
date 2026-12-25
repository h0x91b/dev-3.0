/**
 * Native-backend specifics the shared conformance suite cannot express:
 * coordinator-backed multi-view split, focus, the error mapping, and
 * the isolation invariant (no NativeSingleViewAdapter in scope).
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NativeTerminalBackend } from "../native-backend";
import { NATIVE_SESSION_TEXT_CAPTURE_CAPABILITY } from "../../native-terminal-registry/record";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createSplitTree, serializeSplitTree } from "../../../shared/split-tree";
import { join } from "node:path";
import { coordinatorRecordFile } from "../../native-terminal-multipane/paths";
import { FakeCoordinatorWorld } from "./fake-coordinator-world";

const SESSION = "task-native";
const CWD = "/tmp/dev3-native";

function harness() {
	const world = new FakeCoordinatorWorld();
	return { world, backend: new NativeTerminalBackend({ deps: world.deps() }) };
}

describe("NativeTerminalBackend", () => {
	let world: FakeCoordinatorWorld | null = null;

	afterEach(() => {
		world?.cleanup();
		world = null;
	});

	it("treats a record owned by another instance as absent", async () => {
		const h = harness();
		world = h.world;
		await h.backend.openSession({ id: SESSION, cwd: CWD });
		// Kill all panes so the coordinator record appears dead.
		for (const pane of h.world.registry.panes.keys()) {
			h.world.registry.kill(pane);
		}
		await expect(h.backend.describeSession(SESSION)).resolves.toBeNull();
	});
});

// ── Read-only capture ──────────────────────────────────────────────

describe("NativeTerminalBackend read-only capture", () => {
	let world: FakeCoordinatorWorld | null = null;

	afterEach(() => {
		world?.cleanup();
		world = null;
	});

	/** The pane's own registry session id — how the fake keys its panes. */
	function paneOf(w: FakeCoordinatorWorld, viewId: string) {
		const pane = w.registry.panes.get(`${SESSION}-${viewId}`);
		if (!pane) throw new Error(`fake pane ${viewId} missing`);
		return pane;
	}

	it("does not compare equal after pid reuse, because start signatures ride along", async () => {
		const w = new FakeCoordinatorWorld();
		world = w;
		const backend = new NativeTerminalBackend({ deps: w.deps() });
		const created = await backend.openSession({ id: SESSION, cwd: CWD });
		const view = created.views[0].id;
		const first = await backend.captureView(SESSION, view);

		// A brand-new shell that happens to land on the SAME pid — pids alone would
		// call this the same pane, which is exactly the mistake to prevent.
		const pane = paneOf(w, view);
		pane.record.shell.startSignature = "shell-restarted";
		const second = await backend.captureView(SESSION, view);

		expect(first.identity.incarnation.known && second.identity.incarnation.known).toBe(true);
		if (!first.identity.incarnation.known || !second.identity.incarnation.known) return;
		expect(second.identity.incarnation.value).not.toBe(first.identity.incarnation.value);
	});

	it("reports a pane replaced mid-capture instead of returning its successor's screen", async () => {
		const w = new FakeCoordinatorWorld();
		world = w;
		// The swap has to be armed BEFORE the backend copies its deps, then triggered
		// only once the pane exists: a pane replaced exactly while its snapshot is read.
		const inspect = w.registry.inspectPaneParserState!.bind(w.registry);
		let armed = false;
		w.registry.inspectPaneParserState = (sessionId) => {
			const result = inspect(sessionId);
			if (armed) {
				const pane = w.registry.panes.get(sessionId);
				if (pane) pane.record.shell.pid += 1;
			}
			return result;
		};
		const backend = new NativeTerminalBackend({ deps: w.deps() });
		const created = await backend.openSession({ id: SESSION, cwd: CWD });
		const view = created.views[0].id;
		armed = true;

		const capture = await backend.captureView(SESSION, view);
		expect(capture.availability).toBe("replaced");
		if (capture.availability === "captured") throw new Error("must not carry content");
		expect(capture.reason).toContain("incarnation changed");
	});
});

// ── The compact plain-text capture surface ─────────────────

describe("NativeTerminalBackend capture over the compact surface", () => {
	let world: FakeCoordinatorWorld | null = null;

	afterEach(() => {
		world?.cleanup();
		world = null;
	});

	/**
	 * A pane whose host advertises the cheap plain-text surface. `patch` runs
	 * BEFORE the backend copies its deps — a later reassignment would be invisible.
	 */
	async function textSurfaceHarness(patch?: (registry: FakeCoordinatorWorld["registry"]) => void) {
		const w = new FakeCoordinatorWorld();
		world = w;
		patch?.(w.registry);
		const backend = new NativeTerminalBackend({ deps: w.deps() });
		const created = await backend.openSession({ id: SESSION, cwd: CWD });
		const view = created.views[0].id;
		const pane = w.registry.panes.get(`${SESSION}-${view}`);
		if (!pane) throw new Error("fake pane missing");
		pane.record.capabilities = { capture: [NATIVE_SESSION_TEXT_CAPTURE_CAPABILITY] };
		return { w, backend, view, pane };
	}

	it("refuses a record written by a different incarnation of the pane", async () => {
		// The rows on disk came from the shell that ran BEFORE this one.
		const { backend, view, pane } = await textSurfaceHarness((registry) => {
			const inner = registry.inspectPaneCaptureRecord!.bind(registry);
			registry.inspectPaneCaptureRecord = (sessionId, digest) => {
				const inspection = inner(sessionId, digest);
				if (inspection.kind !== "present") return inspection;
				const record = inspection.record;
				return {
					kind: "present",
					record: { ...record, producer: { ...record.producer, shellStartSignature: "s-previous-life" } },
				};
			};
		});
		await backend.writePane(SESSION, view, "stale-writer\r");

		const capture = await backend.captureView(SESSION, view);
		expect(capture.availability).toBe("replaced");
		if (capture.availability === "captured") throw new Error("must not carry content");
		expect(capture.reason).toContain("different incarnation");
		expect(pane.record.shell.startSignature).not.toBe("s-previous-life");
	});
});

// ── Capturing must be purely observational ───────────────────────────────────

describe("NativeTerminalBackend capture mutates nothing", () => {
	let world: FakeCoordinatorWorld | null = null;

	afterEach(() => {
		world?.cleanup();
		world = null;
	});

	/** Bytes and mtime of the coordinator record, so a rewrite cannot hide. */
	function coordinatorState(coordinatorId: string): { bytes: string; mtimeMs: number } {
		const file = coordinatorRecordFile(coordinatorId);
		return { bytes: readFileSync(file, "utf8"), mtimeMs: statSync(file).mtimeMs };
	}

	it("starts and stops nothing, and leaves the coordinator record byte-identical", async () => {
		const h = harness();
		world = h.world;
		const created = await h.backend.openSession({ id: SESSION, cwd: CWD });
		const second = await h.backend.splitView(SESSION, created.views[0].id, { cwd: CWD });
		const before = coordinatorState(SESSION);
		h.world.registry.startCalls.length = 0;
		h.world.registry.stopCalls.length = 0;

		// Twice, because the identity bracket reads the pane set on both sides.
		await h.backend.captureView(SESSION, created.views[0].id, { historyLines: 20 });
		await h.backend.captureView(SESSION, second.id);

		expect(h.world.registry.startCalls).toEqual([]);
		expect(h.world.registry.stopCalls).toEqual([]);
		expect(coordinatorState(SESSION)).toEqual(before);
	});

	it("does not reconcile a DEAD pane out of the session, it reports it", async () => {
		const h = harness();
		world = h.world;
		const created = await h.backend.openSession({ id: SESSION, cwd: CWD });
		const second = await h.backend.splitView(SESSION, created.views[0].id, { cwd: CWD });
		// Kill one pane behind the backend's back: recovery would stop it and rewrite
		// the record; a capture may do neither.
		h.world.killViewProcess(SESSION, second.id);
		const before = coordinatorState(SESSION);
		h.world.registry.startCalls.length = 0;
		h.world.registry.stopCalls.length = 0;

		const dead = await h.backend.captureView(SESSION, second.id);
		const alive = await h.backend.captureView(SESSION, created.views[0].id);

		expect(h.world.registry.stopCalls).toEqual([]);
		expect(h.world.registry.startCalls).toEqual([]);
		expect(coordinatorState(SESSION)).toEqual(before);
		// The dead pane is still addressable and reported as dead, not as absent.
		expect(dead.liveness).toBe("dead");
		expect(alive.availability).not.toBe("session-absent");
	});
});

describe("inspectPane classifies both processes, passively", () => {
	const COORD = "dev3-task-11111111-2222-3333-4444-55555555aaaa";
	const PANE_SESSION = `${COORD}-pane-1`;
	let root = "";

	/** A coordinator record plus a session record, written straight to an isolated root. */
	function seed(opts: { recordSessionId?: string } = {}): void {
		mkdirSync(join(root, "multipane", COORD), { recursive: true });
		writeFileSync(
			join(root, "multipane", COORD, "coordinator.json"),
			JSON.stringify({
				schemaVersion: 1,
				coordinatorId: COORD,
				epoch: "e1",
				updatedAt: new Date(0).toISOString(),
				layout: serializeSplitTree(createSplitTree()),
				panes: [{ paneId: "pane-1", sessionId: PANE_SESSION }],
			}),
		);
		mkdirSync(join(root, "sessions", PANE_SESSION), { recursive: true });
		writeFileSync(
			join(root, "sessions", PANE_SESSION, "record.json"),
			JSON.stringify({
				schemaVersion: 1,
				sessionId: opts.recordSessionId ?? PANE_SESSION,
				paneId: "pane-1",
				protocolVersion: 1,
				hostArtifactVersion: "1",
				runtimeVersion: "1.0.0",
				platform: process.platform,
				host: { pid: 4242, executable: "/host", startSignature: "host-sig" },
				shell: { pid: 4243, command: ["sh"], startSignature: "shell-sig" },
				endpoint: { transport: "ws", address: "127.0.0.1", port: 1234 },
				ownership: { evidenceKind: "posix-start-signature" },
				cols: 80,
				rows: 24,
				createdAt: new Date(0).toISOString(),
				updatedAt: new Date(0).toISOString(),
			}),
		);
	}

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "dev3-inspect-pane-"));
		process.env.DEV3_NATIVE_SESSIONS_DIR = join(root, "sessions");
		process.env.DEV3_NATIVE_MULTIPANE_DIR = join(root, "multipane");
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	/** Probes that answer without touching a real process. */
	function probes(over: { alive?: boolean; hostSig?: string; shellSig?: string } = {}) {
		return {
			isAlive: () => over.alive ?? true,
			readSignature: (pid: number) => (pid === 4242 ? (over.hostSig ?? "host-sig") : (over.shellSig ?? "shell-sig")),
			isInJob: async () => true,
		};
	}

	it("reports an owned pane when both processes verify, and refuses a record whose sessionId is not this pane's", async () => {
		seed();
		const seen = await new NativeTerminalBackend().inspectPane(COORD, "pane-1", probes());
		expect(seen, JSON.stringify(seen)).toMatchObject({ kind: "observed", ownership: "owned" });

		// A record copied from another session describes processes this pane does not own.
		seed({ recordSessionId: "dev3-task-somebody-else-pane-1" });
		const foreign = await new NativeTerminalBackend().inspectPane(COORD, "pane-1", probes());
		expect(foreign).toMatchObject({ kind: "foreign-record", recordSessionId: "dev3-task-somebody-else-pane-1" });
	});
});

