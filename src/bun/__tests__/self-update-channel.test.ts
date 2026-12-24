import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The real headless path of `dev3 update --check`: the Electrobun stub, the feed check and the planner.
 * Only the baked build info, the feed response and the host identity are fixtures.
 */
const baked = vi.hoisted(() => {
	process.env.DEV3_HEADLESS = "1";
	return { channel: "stable", version: "1.65.0", order: 2700 };
});

vi.mock("../../shared/build-info.generated", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../shared/build-info.generated")>()),
	get BUILD_CHANNEL() {
		return baked.channel;
	},
	get BUILD_VERSION() {
		return baked.version;
	},
	get BUILD_ORDER() {
		return baked.order;
	},
	BUILD_COMMIT: "b569fc51",
	UPDATES_DISABLED: false,
}));

import { buildPlan } from "../self-update";

const SHA = "ede8c5b1bf00dac2b4d1c3da88092cc1a2cda37b";
const FEED = { version: "1.68.0", hash: "2vv1ibiyg9l0e", sha: SHA, buildOrder: 2981 };
const RELEASES = "https://releases.h0x91b.com/dev-3.0";

const HOSTS = [
	{ platform: "linux", arch: "x64", feed: "linux-x64", hash: "2vv1ibiyg9l0e" },
	{ platform: "darwin", arch: "arm64", feed: "macos-arm64", hash: "gg9ji4xfxffl" },
] as const;

const original = {
	platform: Object.getOwnPropertyDescriptor(process, "platform")!,
	arch: Object.getOwnPropertyDescriptor(process, "arch")!,
	execPath: Object.getOwnPropertyDescriptor(process, "execPath")!,
};
const fetchMock = vi.fn();

function serve(manifest: Record<string, unknown>): void {
	fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => manifest });
}

beforeEach(() => {
	Object.assign(baked, { channel: "stable", version: "1.65.0", order: 2700 });
	vi.stubEnv("DEV3_CHANNEL", undefined);
	vi.stubGlobal("fetch", fetchMock);
	fetchMock.mockReset();
	Object.defineProperty(process, "execPath", { ...original.execPath, value: "/opt/dev3-fixture/dev3" });
});

afterEach(() => {
	for (const [key, descriptor] of Object.entries(original)) Object.defineProperty(process, key, descriptor);
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

describe.each(HOSTS)("a CLI tarball on $feed", ({ platform, arch, feed, hash }) => {
	beforeEach(() => {
		Object.defineProperty(process, "platform", { ...original.platform, value: platform });
		Object.defineProperty(process, "arch", { ...original.arch, value: arch });
		serve({ ...FEED, hash });
	});

	it("updates a stable build from the stable feed", async () => {
		const { plan, install } = await buildPlan("stable");
		expect(install).toBe("tarball");
		expect(plan).toEqual({
			kind: "tarball",
			version: "1.68.0",
			url: `${RELEASES}/v1.68.0/dev3-cli-${feed}.tar.gz`,
		});
		expect(fetchMock.mock.calls[0][0]).toContain(`/stable-${feed}-update.json`);
	});

	it("has nothing to do on the version the feed carries, or on a newer one", async () => {
		baked.version = "1.68.0";
		expect((await buildPlan("stable")).plan).toEqual({ kind: "up-to-date", version: "1.68.0" });
		baked.version = "1.69.0";
		expect((await buildPlan("stable")).plan).toEqual({ kind: "up-to-date", version: "1.69.0" });
	});

	it("refuses to cross from stable to canary and back, naming both channels", async () => {
		const toCanary = (await buildPlan("canary")).plan;
		expect(toCanary).toMatchObject({ kind: "refused", reason: expect.stringContaining('channel is "stable"') });
		expect(toCanary).toMatchObject({ reason: expect.stringContaining("The canary feed") });

		baked.channel = "canary";
		const toStable = (await buildPlan("stable")).plan;
		expect(toStable).toMatchObject({ kind: "refused", reason: expect.stringContaining('channel is "canary"') });
	});

	it("orders a canary build by build order", async () => {
		baked.channel = "canary";
		serve({ ...FEED, version: "1.65.0+canary.ede8c5b1" });
		expect((await buildPlan("canary")).plan).toMatchObject({
			kind: "tarball",
			url: `${RELEASES}/${SHA}/dev3-cli-${feed}.tar.gz`,
		});
		baked.order = FEED.buildOrder;
		expect((await buildPlan("canary")).plan.kind).toBe("up-to-date");
	});

	it("never lets DEV3_CHANNEL relabel a build that knows its channel", async () => {
		baked.channel = "canary";
		vi.stubEnv("DEV3_CHANNEL", "stable");
		expect((await buildPlan("stable")).plan.kind).toBe("refused");
	});

	it("refuses a build with no baked channel until DEV3_CHANNEL names it", async () => {
		baked.channel = "";
		expect((await buildPlan("stable")).plan).toMatchObject({
			kind: "refused",
			reason: expect.stringContaining('channel is "unknown"'),
		});
		vi.stubEnv("DEV3_CHANNEL", "stable");
		expect((await buildPlan("stable")).plan.kind).toBe("tarball");
	});

	it("still refuses a manifest without a bundle hash", async () => {
		serve({ version: "1.68.0", sha: SHA, buildOrder: 2981 });
		expect((await buildPlan("stable")).plan.kind).toBe("refused");
	});
});
