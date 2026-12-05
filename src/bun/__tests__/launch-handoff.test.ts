import { describe, it, expect, vi, afterEach } from "vitest";
import {
	LAUNCH_ACTIVATE_METHOD,
	consumeRunningPeerNotice,
	decideLaunchActivation,
	handOffToRunningInstance,
	handleLaunchActivate,
	setLaunchActivationHost,
	setRunningPeerNotice,
	shouldTryLaunchHandoff,
	type PeerRequest,
} from "../launch-handoff";
import electrobunConfig from "../../../electrobun.config";

const BUNDLE = "/opt/dev3/Resources/app/views";
const BUILD = "1.65.2+30fdc305a";

describe("shouldTryLaunchHandoff", () => {
	it("hands off only an ordinary Linux or macOS desktop launch - never Windows, a task-pane guest or a dev launch", () => {
		const cases: Array<[name: string, platform: NodeJS.Platform, env: Record<string, string>, expected: boolean]> = [
			["ordinary Linux launch", "linux", {}, true],
			["ordinary macOS launch", "darwin", {}, true],
			["macOS guest instance", "darwin", { DEV3_TASK_ID: "task-uuid" }, false],
			["macOS dev launch", "darwin", { DEV3_FRESH_START: "1" }, false],
			["win32 left as it was", "win32", {}, false],
			["guest instance from a task pane", "linux", { DEV3_TASK_ID: "task-uuid" }, false],
			["dev launch", "linux", { DEV3_FRESH_START: "1" }, false],
		];
		for (const [name, platform, env, expected] of cases) {
			expect(shouldTryLaunchHandoff({ platform, env }), name).toBe(expected);
		}
	});
});

describe("decideLaunchActivation", () => {
	const base = { platform: "linux" as NodeJS.Platform, bundle: BUNDLE, ownBundle: BUNDLE, build: BUILD, ownBuild: BUILD, hostTaskId: null as string | null, windowCount: 0 };

	it("reopens a window when the last one was closed, and raises an existing one instead of adding one", () => {
		expect(decideLaunchActivation(base)).toEqual({ activated: true, open: true });
		expect(decideLaunchActivation({ ...base, windowCount: 2 })).toEqual({ activated: true, open: false });
	});

	it("declines another install (a dev build or another channel), a guest-of-a-task instance, and Windows", () => {
		const cases: Array<[Partial<Parameters<typeof decideLaunchActivation>[0]>, string]> = [
			[{ bundle: "/home/me/dev-3.0/build/views" }, "other-install"],
			[{ hostTaskId: "task-uuid" }, "guest-instance"],
			[{ devLaunch: true, bundle: "/home/me/dev-3.0/build/views" }, "dev-instance"],
			[{ platform: "win32" }, "platform"],
		];
		for (const [over, reason] of cases) {
			expect(decideLaunchActivation({ ...base, ...over }), reason).toMatchObject({ activated: false, reason });
		}
	});

	it("on macOS takes over only for the same build, because a replaced bundle keeps its path", () => {
		const mac = { ...base, platform: "darwin" as NodeJS.Platform };
		expect(decideLaunchActivation(mac)).toEqual({ activated: true, open: true });
		expect(decideLaunchActivation({ ...mac, build: "1.66.0+abc" })).toEqual({ activated: false, reason: "other-build", build: BUILD });
		expect(decideLaunchActivation({ ...mac, bundle: "/Applications/Other.app/views" })).toMatchObject({ activated: false, reason: "other-install", build: BUILD });
	});

	it("on Linux still ignores the build, as #2039 shipped", () => {
		expect(decideLaunchActivation({ ...base, build: "1.66.0+abc" })).toEqual({ activated: true, open: true });
	});
});

describe("handleLaunchActivate", () => {
	afterEach(() => setLaunchActivationHost(null));

	it("declines on an instance with no window host (headless remote)", () => {
		expect(handleLaunchActivate({ bundle: BUNDLE })).toEqual({ activated: false, reason: "no-window-host" });
	});

	it("passes the newcomer's bundle to the installed host, and declines a request that names none", () => {
		const host = vi.fn(() => ({ activated: true }));
		setLaunchActivationHost(host);
		expect(handleLaunchActivate({ bundle: BUNDLE, build: BUILD })).toEqual({ activated: true });
		expect(host).toHaveBeenCalledWith(BUNDLE, BUILD);
		expect(handleLaunchActivate({})).toEqual({ activated: false, reason: "no-bundle" });
	});
});

describe("handOffToRunningInstance", () => {
	const reply = (data: unknown): ReturnType<PeerRequest> => Promise.resolve({ id: "x", ok: true, data });

	it("stops at the first peer that takes over", async () => {
		const request = vi.fn<PeerRequest>()
			.mockImplementationOnce(() => reply({ activated: false, reason: "other-install" }))
			.mockImplementationOnce(() => reply({ activated: true }));
		const peers = () => ["/s/1.sock", "/s/2.sock", "/s/3.sock"];
		await expect(handOffToRunningInstance({ peers, request, bundle: BUNDLE, build: BUILD })).resolves.toMatchObject({ takenOverBy: "/s/2.sock" });
		expect(request).toHaveBeenCalledTimes(2);
		expect(request.mock.calls[0][1]).toMatchObject({ method: LAUNCH_ACTIVATE_METHOD, params: { bundle: BUNDLE, build: BUILD } });
	});

	it("launches normally when nothing is running, ignoring loopback endpoint records", async () => {
		const request = vi.fn<PeerRequest>(() => reply({ activated: true }));
		await expect(handOffToRunningInstance({ peers: () => [], request, bundle: BUNDLE, build: BUILD })).resolves.toEqual({ takenOverBy: null, conflicts: [] });
		await expect(handOffToRunningInstance({ peers: () => ["/s/9.endpoint.json"], request, bundle: BUNDLE, build: BUILD })).resolves.toEqual({ takenOverBy: null, conflicts: [] });
		expect(request).not.toHaveBeenCalled();
	});

	it("launches normally next to an older instance that does not know the method, reporting it", async () => {
		const request = vi.fn<PeerRequest>(() => Promise.resolve({ id: "x", ok: false, error: `Unknown method: ${LAUNCH_ACTIVATE_METHOD}` }));
		await expect(handOffToRunningInstance({ peers: () => ["/s/1.sock"], request, bundle: BUNDLE, build: BUILD })).resolves.toEqual({ takenOverBy: null, conflicts: [{ pid: 1, reason: "older-build" }] });
	});

	it("launches normally when a peer hangs, errors or answers garbage", async () => {
		const request = vi.fn<PeerRequest>()
			.mockImplementationOnce(() => Promise.resolve(null))
			.mockImplementationOnce(() => Promise.reject(new Error("ECONNREFUSED")))
			.mockImplementationOnce(() => reply("not an object"));
		const peers = () => ["/s/1.sock", "/s/2.sock", "/s/3.sock"];
		await expect(handOffToRunningInstance({ peers, request, bundle: BUNDLE, build: BUILD })).resolves.toEqual({ takenOverBy: null, conflicts: [] });
		expect(request).toHaveBeenCalledTimes(3);
	});

	it("reports another install, build or older build by pid, and nothing for guests or silent peers", async () => {
		const request = vi.fn<PeerRequest>()
			.mockImplementationOnce(() => reply({ activated: false, reason: "other-build", build: "1.64.0+old" }))
			.mockImplementationOnce(() => reply({ activated: false, reason: "other-install", build: BUILD }))
			.mockImplementationOnce(() => reply({ activated: false, reason: "guest-instance" }))
			.mockImplementationOnce(() => reply({ activated: false, reason: "dev-instance" }))
			.mockImplementationOnce(() => reply({ activated: false, reason: "platform" }))
			.mockImplementationOnce(() => Promise.resolve({ id: "x", ok: false, error: `Unknown method: ${LAUNCH_ACTIVATE_METHOD}` }))
			.mockImplementationOnce(() => Promise.resolve(null));
		const peers = () => ["/s/51327.sock", "/s/600.sock", "/s/601.sock", "/s/605.sock", "/s/602.sock", "/s/604.sock", "/s/603.sock"];
		await expect(handOffToRunningInstance({ peers, request, bundle: BUNDLE, build: BUILD })).resolves.toEqual({
			takenOverBy: null,
			conflicts: [
				{ pid: 51327, reason: "other-build", build: "1.64.0+old" },
				{ pid: 600, reason: "other-install", build: BUILD },
				{ pid: 602, reason: "older-build" },
				{ pid: 604, reason: "older-build" },
			],
		});
	});
});

describe("running peer notice", () => {
	it("is read once", () => {
		setRunningPeerNotice([{ pid: 7, reason: "other-build", build: "x" }]);
		expect(consumeRunningPeerNotice()).toEqual([{ pid: 7, reason: "other-build", build: "x" }]);
		expect(consumeRunningPeerNotice()).toEqual([]);
	});
});

describe("last-window semantics", () => {
	it("still keeps the backend alive after the last window closes", () => {
		// The handoff relies on it: remote access, the tunnel and native-backend
		// terminals must survive a closed window on every platform.
		expect(electrobunConfig.runtime.exitOnLastWindowClosed).toBe(false);
	});
});
