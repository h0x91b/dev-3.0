import { describe, expect, it } from "vitest";
import { buildBunReportTrace, parseIps, pickIpsForPid, selectHostFilesToPrune, type IpsFrame } from "../host-crash-report";

const FRAMES: Array<[number, number]> = [
	[0, 52255300], [0, 52218912], [0, 15551472], [1, 56], [0, 52839748], [0, 40784912], [0, 43359628],
	[0, 1315908], [0, 4736056], [0, 20945588], [0, 15173912], [0, 25771692], [0, 3937504], [0, 19514612],
];
const toFrames = (pairs: Array<[number, number]>): IpsFrame[] => pairs.map(([imageIndex, imageOffset]) => ({ imageIndex, imageOffset }));

function ipsText(body: Record<string, unknown>): string {
	return `${JSON.stringify({ app_name: "bun", slice_uuid: "u" })}\n${JSON.stringify(body)}`;
}

const BODY = {
	pid: 4242,
	procName: "bun",
	procLaunch: "2026-12-08 10:00:00.000 +0000",
	captureTime: "2026-12-08 11:00:00.000 +0000",
	exception: { type: "EXC_BREAKPOINT", signal: "SIGTRAP" },
	faultingThread: 1,
	threads: [
		{ frames: [{ imageOffset: 1, imageIndex: 0 }] },
		{ name: "Worker", frames: FRAMES.map(([imageIndex, imageOffset]) => ({ imageIndex, imageOffset })) },
	],
	usedImages: [{ name: "bun", uuid: "AAAA-BBBB" }, { name: "libsystem_kernel.dylib", uuid: "CCCC" }],
};

describe("buildBunReportTrace", () => {
	it("matches the trace accepted by the bun.report remap service", () => {
		const trace = buildBunReportTrace({
			version: "1.3.14", revision: "0d9b296aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", platform: "darwin", arch: "arm64", signal: "SIGTRAP", frames: toFrames(FRAMES),
		});
		expect(trace).toBe("1.3.14/M_10d9b296AAmkt1jD+hmzjD++l1d_m0i5kD+gq5tC24u2yCmkqwCujihJmrt+nBuxk+c2q/kxB+tqwHmvinlBA1");
	});
});

describe("pickIpsForPid", () => {
	it("does not match a report of a later process that reused the pid", () => {
		const reused = parseIps(ipsText({ ...BODY, procLaunch: "2026-12-09 13:06:16.1234 +0000" }))!;
		expect(pickIpsForPid([reused], 4242, Date.UTC(2026, 11, 8, 10))).toBeNull();
		expect(pickIpsForPid([reused], 4242, Date.UTC(2026, 11, 9, 13, 6, 40))).toBe(reused);
		expect(pickIpsForPid([reused], 4242, Date.UTC(2026, 11, 9, 13, 11, 16))).toBe(reused);
	});
});

describe("host log files", () => {
	it("prunes runs beyond the newest N with their sidecars and spares live pids", () => {
		const names: string[] = [];
		for (let i = 1; i <= 5; i++) {
			const base = `host-2026120${i}-100000-${100 + i}`;
			names.push(`${base}.stderr.log`);
			if (i % 2 === 1) names.push(`${base}.crash.json`);
		}
		names.push("unrelated.txt");
		const removed = selectHostFilesToPrune(names, (pid) => pid === 102, 2);
		expect(removed.sort()).toEqual([
			"host-20261201-100000-101.crash.json",
			"host-20261201-100000-101.stderr.log",
			"host-20261203-100000-103.crash.json",
			"host-20261203-100000-103.stderr.log",
		]);
	});
});
