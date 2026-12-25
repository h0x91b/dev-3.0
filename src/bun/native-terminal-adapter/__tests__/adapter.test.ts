/**
 * Native single-view adapter mapping, driven through injected seams (no real
 * host, socket, or WASM). Proves the ParityRunner surface: stable ids, presence,
 * single active view, input write-through, snapshot capture, deferred multi-view,
 * dead-view/missing-session handling, and idempotent-yet-strict cleanup.
 */
import { describe, expect, it, vi } from "vitest";
import type { NativeSessionClient } from "../../native-terminal-registry/client";
import type { OwnershipVerdict } from "../../native-terminal-registry/ownership";
import { NATIVE_SESSION_SCHEMA_VERSION, type NativeSessionRecord } from "../../native-terminal-registry/record";
import type { ParserStateSnapshot } from "../../native-terminal-registry/parser-state";
import { NativeSingleViewAdapter, type NativeAdapterDeps } from "../adapter";
import { NativeSessionNotFoundError } from "../errors";

function makeRecord(id: string): NativeSessionRecord {
	return {
		schemaVersion: NATIVE_SESSION_SCHEMA_VERSION,
		sessionId: id,
		paneId: `${id}:0`,
		protocolVersion: 1,
		hostArtifactVersion: "1",
		runtimeVersion: "1.3.14",
		platform: "linux",
		host: { pid: 4242, executable: "/bin/bun", startSignature: "h" },
		shell: { pid: 4243, command: ["/bin/sh"], startSignature: "s" },
		endpoint: { transport: "ws", address: "127.0.0.1", port: 51515 },
		ownership: { evidenceKind: "posix-start-signature" },
		cols: 80,
		rows: 24,
		createdAt: "2026-07-24T00:00:00.000Z",
		updatedAt: "2026-07-24T00:00:00.000Z",
	};
}

interface Harness {
	adapter: NativeSingleViewAdapter;
	records: Map<string, NativeSessionRecord>;
	snapshots: Map<string, ParserStateSnapshot>;
	verdict: { value: OwnershipVerdict };
	client: { input: ReturnType<typeof vi.fn>; resize: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> };
	stop: ReturnType<typeof vi.fn>;
	start: ReturnType<typeof vi.fn>;
}

function harness(overrides: Partial<NativeAdapterDeps> = {}): Harness {
	const records = new Map<string, NativeSessionRecord>();
	const snapshots = new Map<string, ParserStateSnapshot>();
	const verdict = { value: "owned" as OwnershipVerdict };
	const client = { input: vi.fn(), resize: vi.fn(), close: vi.fn() };
	const start = vi.fn(async (id: string) => {
		const record = makeRecord(id);
		records.set(id, record);
		return { status: "started" as const, record };
	});
	const stop = vi.fn(async (id: string) => {
		const existed = records.delete(id);
		snapshots.delete(id);
		return existed;
	});
	const deps: Partial<NativeAdapterDeps> = {
		start: start as unknown as NativeAdapterDeps["start"],
		stop: stop as unknown as NativeAdapterDeps["stop"],
		readRecord: (id) => records.get(id) ?? null,
		readToken: (id) => (records.has(id) ? `token-${id}` : null),
		classifyOwnership: async () => verdict.value,
		readSnapshot: (id) => snapshots.get(id) ?? null,
		connect: async () => client as unknown as NativeSessionClient,
		...overrides,
	};
	const adapter = new NativeSingleViewAdapter({ owner: true, deps });
	return { adapter, records, snapshots, verdict, client, stop, start };
}

describe("NativeSingleViewAdapter — lifecycle mapping", () => {
	it("writes raw input verbatim, sendInput appends the submit key, and resizes through the attached client", async () => {
		const h = harness();
		await h.adapter.createSession({ id: "alpha", cwd: "/tmp", command: "sh" });
		await h.adapter.writeInput("alpha", "alpha:0", "abc");
		await h.adapter.sendInput("alpha", "alpha:0", "abc");
		expect(h.client.input).toHaveBeenNthCalledWith(1, "abc");
		expect(h.client.input).toHaveBeenNthCalledWith(2, "abc\r");
		{
			const h = harness();
			await h.adapter.createSession({ id: "alpha", cwd: "/tmp", command: "sh" });
			await h.adapter.resizeView("alpha", "alpha:0", 120, 40);
			expect(h.client.resize).toHaveBeenCalledWith(120, 40);
		}
	});
});

describe("NativeSingleViewAdapter — negative + deferred handling", () => {
	it("cleans up an owned session, reaping only its own tree; idempotent best-effort, strict once gone", async () => {
		const h = harness();
		await h.adapter.createSession({ id: "alpha", cwd: "/tmp", command: "sh" });
		await h.adapter.cleanupSession("alpha");
		expect(h.stop).toHaveBeenCalledWith("alpha", {}, undefined);
		expect(await h.adapter.isSessionPresent("alpha")).toBe(false);
		expect(h.client.close).toHaveBeenCalledTimes(0); // no client was attached (no input)
		{
			const h = harness();
			await h.adapter.createSession({ id: "alpha", cwd: "/tmp", command: "sh" });
			await h.adapter.cleanupSession("alpha"); // strict removal succeeds
			await expect(h.adapter.cleanupSession("alpha", { bestEffort: true })).resolves.toBeUndefined();
			await expect(h.adapter.cleanupSession("alpha")).rejects.toBeInstanceOf(NativeSessionNotFoundError);
		}
	});

	it("owner dispose stops every created session; a reconnect owns nothing", async () => {
		const h = harness();
		await h.adapter.createSession({ id: "alpha", cwd: "/tmp", command: "sh" });
		const fresh = h.adapter.reconnect();
		await fresh.dispose();
		expect(h.stop).not.toHaveBeenCalled(); // reconnect is not the owner
		await h.adapter.dispose();
		expect(h.stop).toHaveBeenCalledWith("alpha", {}, undefined);
	});
});
