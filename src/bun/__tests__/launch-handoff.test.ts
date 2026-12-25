import { describe, it, expect, vi } from "vitest";
import { decideLaunchActivation, handOffToRunningInstance, shouldTryLaunchHandoff, type PeerRequest } from "../launch-handoff";

const BUNDLE = "/opt/dev3/Resources/app/views";
const BUILD = "1.65.2+30fdc305a";
const reply = (data: unknown): ReturnType<PeerRequest> => Promise.resolve({ id: "x", ok: true, data });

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
});

describe("handOffToRunningInstance", () => {
	it("launches normally when nothing is running, ignoring loopback endpoint records", async () => {
		const request = vi.fn<PeerRequest>(() => reply({ activated: true }));
		await expect(handOffToRunningInstance({ peers: () => [], request, bundle: BUNDLE, build: BUILD })).resolves.toEqual({ takenOverBy: null, conflicts: [] });
		await expect(handOffToRunningInstance({ peers: () => ["/s/9.endpoint.json"], request, bundle: BUNDLE, build: BUILD })).resolves.toEqual({ takenOverBy: null, conflicts: [] });
		expect(request).not.toHaveBeenCalled();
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
});

