import { describe, expect, it } from "vitest";
import {
	buildBunReportTrace, buildCrashSummary, containsBunPanic, extractStderrTail, hostLogBase, parseHostFileName, parseHostHeaderBun, parseIps,
	parseProcLaunch, pickIpsForPid, selectHostFilesToPrune, vlq, type IpsFrame,
} from "../host-crash-report";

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

describe("vlq", () => {
	it("encodes signed values", () => {
		expect(vlq(0)).toBe("A");
		expect(vlq(1)).toBe("C");
		expect(vlq(-1)).toBe("D");
		expect(vlq(16)).toBe("gB");
	});

	it("stays correct above 2^31", () => {
		expect(vlq(2 ** 31)).toBe("ggggggE");
	});
});

describe("buildBunReportTrace", () => {
	it("matches the trace accepted by the bun.report remap service", () => {
		const trace = buildBunReportTrace({
			version: "1.3.14", revision: "0d9b296aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", platform: "darwin", arch: "arm64", signal: "SIGTRAP", frames: toFrames(FRAMES),
		});
		expect(trace).toBe("1.3.14/M_10d9b296AAmkt1jD+hmzjD++l1d_m0i5kD+gq5tC24u2yCmkqwCujihJmrt+nBuxk+c2q/kxB+tqwHmvinlBA1");
	});

	it("adds a zero fault address after a memory-fault signal", () => {
		const trace = buildBunReportTrace({ version: "1.3.14", revision: "0d9b296", platform: "linux", arch: "x64", signal: "SIGSEGV", frames: [] });
		expect(trace).toBe("1.3.14/l_10d9b296AAA2AA");
	});

	it("returns null without a Bun version or a full revision", () => {
		const input = { platform: "darwin", arch: "arm64", signal: null, frames: [] };
		expect(buildBunReportTrace({ ...input, version: "", revision: "0d9b296" })).toBeNull();
		expect(buildBunReportTrace({ ...input, version: "1.3.14", revision: "" })).toBeNull();
		expect(buildBunReportTrace({ ...input, version: "1.3.14", revision: "0d9b2" })).toBeNull();
	});

	it("returns null for an unsupported platform", () => {
		expect(buildBunReportTrace({ version: "1", revision: "abcdefg", platform: "win32", arch: "x64", signal: null, frames: [] })).toBeNull();
	});
});

describe("parseIps", () => {
	it("reads the body after the header line", () => {
		const ips = parseIps(ipsText(BODY))!;
		expect(ips.pid).toBe(4242);
		expect(ips.signal).toBe("SIGTRAP");
		expect(ips.threads[1].name).toBe("Worker");
		expect(ips.threads[1].frames).toHaveLength(14);
		expect(ips.images[0]).toEqual({ name: "bun", uuid: "AAAA-BBBB" });
	});

	it("rejects malformed input", () => {
		expect(parseIps("no newline")).toBeNull();
		expect(parseIps("{}\nnot json")).toBeNull();
		expect(parseIps(ipsText({ procName: "bun" }))).toBeNull();
	});

	it.each([
		["threads is null", { threads: null }],
		["a thread is null", { threads: [null] }],
		["frames is null", { threads: [{ name: "Worker", frames: null }] }],
		["a frame is junk", { threads: [{ frames: [null, 5, { imageOffset: "x" }] }] }],
		["usedImages is not an array", { usedImages: "bun" }],
		["an image is null", { usedImages: [null] }],
		["faultingThread is out of range", { faultingThread: 99 }],
		["faultingThread is negative", { faultingThread: -1 }],
	])("does not throw when %s", (_label, patch) => {
		const ips = parseIps(ipsText({ ...BODY, ...patch }));
		expect(ips).not.toBeNull();
		expect(() => buildCrashSummary(4242, ips, "", { version: "1.3.14", revision: "0d9b296", platform: "darwin", arch: "arm64" })).not.toThrow();
	});
});

describe("pickIpsForPid", () => {
	it("matches by pid and prefers the latest capture", () => {
		const a = parseIps(ipsText({ ...BODY, captureTime: "2026-12-08 11:00:00" }))!;
		const b = parseIps(ipsText({ ...BODY, captureTime: "2026-12-08 12:00:00" }))!;
		const other = parseIps(ipsText({ ...BODY, pid: 1 }))!;
		const created = Date.UTC(2026, 11, 8, 10);
		expect(pickIpsForPid([a, other, b], 4242, created)).toBe(b);
		expect(pickIpsForPid([other], 4242, created)).toBeNull();
	});

	it("does not match a report of a later process that reused the pid", () => {
		const reused = parseIps(ipsText({ ...BODY, procLaunch: "2026-12-09 13:06:16.1234 +0000" }))!;
		expect(pickIpsForPid([reused], 4242, Date.UTC(2026, 11, 8, 10))).toBeNull();
		expect(pickIpsForPid([reused], 4242, Date.UTC(2026, 11, 9, 13, 6, 40))).toBe(reused);
		expect(pickIpsForPid([reused], 4242, Date.UTC(2026, 11, 9, 13, 11, 16))).toBe(reused);
	});

	it("accepts a report whose launch time is missing or unreadable", () => {
		const missing = parseIps(ipsText({ ...BODY, procLaunch: undefined }))!;
		const junk = parseIps(ipsText({ ...BODY, procLaunch: "yesterday" }))!;
		expect(pickIpsForPid([missing], 4242, 0)).toBe(missing);
		expect(pickIpsForPid([junk], 4242, 0)).toBe(junk);
	});
});

describe("extractStderrTail", () => {
	it("keeps the last lines and drops trailing blanks", () => {
		const text = Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n") + "\n\n";
		const tail = extractStderrTail(text, 3);
		expect(tail).toBe("line 97\nline 98\nline 99");
	});

	it("strips ANSI colour codes, and a panic is still found in the stripped tail", () => {
		const tail = extractStderrTail("\x1b[2m12:00:00.000\x1b[0m \x1b[31mWARN \x1b[0m [x] hi\n\x1b[1mpanic(main thread): boom\x1b[0m\n");
		expect(tail).toBe("12:00:00.000 WARN  [x] hi\npanic(main thread): boom");
		expect(containsBunPanic(tail)).toBe(true);
	});

	it("caps the size", () => {
		expect(extractStderrTail("x".repeat(20000), 40, 100)).toHaveLength(100);
	});
});

describe("containsBunPanic", () => {
	it("spots Bun crash output", () => {
		expect(containsBunPanic("panic(Worker): boom")).toBe(true);
		expect(containsBunPanic("oh no: Bun has crashed")).toBe(true);
		expect(containsBunPanic("https://bun.report/1.3.14/M_1")).toBe(true);
		expect(containsBunPanic("warning: nothing")).toBe(false);
	});

	it("matches the multi-line crash block with an indented link", () => {
		const block = "====\nBun v1.3.14\npanic(main thread): boom\noh no: Bun has crashed. This indicates a bug in Bun.\n\n https://bun.report/1.3.14/M_1\n";
		expect(containsBunPanic(`log line\n${block}`)).toBe(true);
	});

	it("ignores the host's own logger echo of a crash summary", () => {
		const summary = JSON.stringify({ stderrTail: "panic(main thread): boom\nhttps://bun.report/1.3.14/M_1", bunReportUrl: "https://bun.report/1.3.14/M_1" });
		const echo = `\x1b[2m12:00:00.000\x1b[0m \x1b[31mERROR\x1b[0m \x1b[2m[host-crash]\x1b[0m Previous dev3 run crashed \x1b[2m${summary}\x1b[0m`;
		expect(containsBunPanic(`header\n${echo}\n`)).toBe(false);
	});
});

describe("parseHostHeaderBun", () => {
	it("reads the Bun version and revision from the header line", () => {
		expect(parseHostHeaderBun("2026-12-09T08:05:03.000Z pid=55 app=1.0.0+abc@t bun=1.3.13 revision=aaaaaaa\nmore")).toEqual({ version: "1.3.13", revision: "aaaaaaa" });
		expect(parseHostHeaderBun("2026-12-10T20:00:00.000Z pid=55 app=1.31.0+f199f7a@Wed, 9 Dec 2026 · W50 · 13:09:36 bun=1.3.14 revision=0d9b296af\n")).toEqual({ version: "1.3.14", revision: "0d9b296af" });
		expect(parseHostHeaderBun("2026-12-10T20:00:00.000Z pid=55 app=x\nlater bun=1.3.14 revision=0d9b296af")).toBeNull();
	});

	it("returns null for a missing header or an unknown field", () => {
		expect(parseHostHeaderBun("")).toBeNull();
		expect(parseHostHeaderBun("panic(main thread): boom")).toBeNull();
		expect(parseHostHeaderBun("2026-12-09T08:05:03.000Z pid=55 app=x bun=? revision=?")).toBeNull();
		expect(parseHostHeaderBun("2026-12-09T08:05:03.000Z pid=55 app=x bun=1.3.13 revision=?")).toBeNull();
	});
});

describe("parseProcLaunch", () => {
	it("reads the .ips launch time with its zone offset", () => {
		expect(parseProcLaunch("2026-12-07 22:29:22.5565 +0300")).toBe(Date.UTC(2026, 11, 7, 19, 29, 22, 556));
		expect(parseProcLaunch("2026-12-07 22:29:22 -0130")).toBe(Date.UTC(2026, 11, 7, 23, 59, 22));
	});

	it("returns null for anything else", () => {
		expect(parseProcLaunch(null)).toBeNull();
		expect(parseProcLaunch("")).toBeNull();
		expect(parseProcLaunch("2026-12-07")).toBeNull();
	});
});

describe("buildCrashSummary", () => {
	const bun = { version: "1.3.14", revision: "0d9b296", platform: "darwin", arch: "arm64" };

	it("summarises the faulting thread", () => {
		const summary = buildCrashSummary(4242, parseIps(ipsText(BODY)), "tail", bun);
		expect(summary.faultingThread).toBe(1);
		expect(summary.faultingThreadName).toBe("Worker");
		expect(summary.frames).toHaveLength(12);
		expect(summary.frames[0]).toBe(`bun+0x${(52255300).toString(16)}`);
		expect(summary.frames[3]).toBe("libsystem_kernel.dylib+0x38");
		expect(summary.bunReportUrl).toBe("https://bun.report/1.3.14/M_10d9b296AAmkt1jD+hmzjD++l1d_m0i5kD+gq5tC24u2yCmkqwCujihJmrt+nBuxk+c2q/kxB+tqwHmvinlBA1");
		expect(summary.binaryUuid).toBe("AAAA-BBBB");
	});

	it("works from a stderr panic alone", () => {
		const summary = buildCrashSummary(7, null, "panic(Worker)", bun);
		expect(summary.frames).toEqual([]);
		expect(summary.bunReportUrl).toBeNull();
		expect(summary.stderrTail).toBe("panic(Worker)");
	});
});

describe("host log files", () => {
	it("names a file by UTC time and pid and parses it back", () => {
		const base = hostLogBase(new Date("2026-12-09T08:05:03Z"), 321);
		expect(base).toBe("host-20261209-080503-321");
		expect(parseHostFileName(`${base}.stderr.log`)).toEqual({
			base, pid: 321, createdAtMs: Date.UTC(2026, 11, 9, 8, 5, 3), kind: "stderr",
		});
		expect(parseHostFileName(`${base}.crash.json`)?.kind).toBe("sidecar");
		expect(parseHostFileName("2026-12-09.log")).toBeNull();
		expect(parseHostFileName("host-x.stderr.log")).toBeNull();
	});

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

	it("passes the run's creation time to the liveness check", () => {
		const seen: Array<[number, number]> = [];
		selectHostFilesToPrune(["host-20261201-100000-101.stderr.log", "host-20261202-100000-102.stderr.log"], (pid, createdAtMs) => {
			seen.push([pid, createdAtMs]);
			return false;
		}, 1);
		expect(seen).toEqual([[101, Date.UTC(2026, 11, 1, 10)]]);
	});
});
