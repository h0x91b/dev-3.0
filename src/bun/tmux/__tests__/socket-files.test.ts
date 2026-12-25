import { describe, expect, it } from "vitest";
import { SWEEP_MIN_AGE_MS, type SocketLiveness, selectSweepableSockets } from "../socket-files";

const NOW = 1_800_000_000_000;
const OLD = NOW - SWEEP_MIN_AGE_MS - 1;
const US = 501;

function facts(
	name: string,
	over: { uid?: number; mtimeMs?: number; isSocket?: boolean; liveness?: SocketLiveness } = {},
) {
	return {
		name,
		uid: over.uid ?? US,
		mtimeMs: over.mtimeMs ?? OLD,
		isSocket: over.isSocket ?? true,
		liveness: over.liveness ?? ("dead" as SocketLiveness),
	};
}

function sweep(files: ReturnType<typeof facts>[]) {
	return selectSweepableSockets({ files, ourUid: US, nowMs: NOW });
}

describe("selectSweepableSockets", () => {
	// The guard this whole module exists to keep. Break the liveness check in
	// selectSweepableSockets and this is the test that goes red.
	it("KEEPS a socket that something is still listening on", () => {
		const decision = sweep([facts("dev3-live-test-99"), facts("dev3-seam-100", { liveness: "listening" })]);
		expect(decision.remove).toEqual(["dev3-live-test-99"]);
		expect(decision.kept).toBe(1);
	});

	it("KEEPS a socket whose liveness could not be established — unknown is not dead", () => {
		expect(sweep([facts("dev3-seam-100", { liveness: "unknown" })]).remove).toEqual([]);
	});

	it("keeps the app's own default socket while its server is live", () => {
		expect(sweep([facts("dev3", { liveness: "listening" })]).remove).toEqual([]);
	});

	it("never touches a non-dev3 socket, another user's, a non-socket, or a fresh one whose server may still be binding", () => {
		expect(sweep([facts("default"), facts("claude-swarm"), facts("mysocket")]).remove).toEqual([]);
		expect(sweep([facts("dev3-seam-1", { uid: 502 })]).remove).toEqual([]);
		expect(sweep([facts("dev3-seam-1", { isSocket: false })]).remove).toEqual([]);
		expect(sweep([facts("dev3-seam-1", { mtimeMs: NOW - 1_000 })]).remove).toEqual([]);
	});
});
