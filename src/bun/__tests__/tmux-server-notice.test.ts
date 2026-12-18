import { describe, expect, it, vi } from "vitest";
import type { TmuxServerNotice } from "../../shared/types";
import { TMUX_SERVER_NOTICE_TTL_MS, createTmuxServerNotice } from "../tmux-server-notice";

const HEALTHY: TmuxServerNotice = { versionSkew: null };
const SKEWED: TmuxServerNotice = { versionSkew: { serverVersion: "3.6a", clientVersion: "3.7" } };

function setup(initial: TmuxServerNotice = HEALTHY) {
	let clock = 1_000;
	let state = initial;
	const read = vi.fn(async () => state);
	const warn = vi.fn();
	const notice = createTmuxServerNotice({ read, now: () => clock, warn });
	return {
		notice,
		read,
		warn,
		advance: (ms: number) => {
			clock += ms;
		},
		set: (next: TmuxServerNotice) => {
			state = next;
		},
	};
}

describe("createTmuxServerNotice", () => {
	it("serves every caller within the TTL from one probe, and probes again after it", async () => {
		const { notice, read, advance } = setup(SKEWED);
		const [a, b] = await Promise.all([notice.get(), notice.get()]);
		expect([a, b]).toEqual([SKEWED, SKEWED]);
		advance(TMUX_SERVER_NOTICE_TTL_MS - 1);
		expect(await notice.get()).toEqual(SKEWED);
		expect(read).toHaveBeenCalledTimes(1);
		advance(1);
		await notice.get();
		expect(read).toHaveBeenCalledTimes(2);
	});

	it("reads fresh right after invalidate, so a restart clears the pill at once", async () => {
		const { notice, read, set } = setup(SKEWED);
		await notice.get();
		set(HEALTHY);
		notice.invalidate();
		expect(await notice.get()).toEqual(HEALTHY);
		expect(read).toHaveBeenCalledTimes(2);
	});

	it("warns once per change of state, not once per poll", async () => {
		const { notice, warn, advance, set } = setup(SKEWED);
		for (let i = 0; i < 3; i++) {
			await notice.get();
			advance(TMUX_SERVER_NOTICE_TTL_MS);
		}
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn).toHaveBeenLastCalledWith(expect.stringContaining("another tmux version"), SKEWED.versionSkew);
		set(HEALTHY);
		await notice.get();
		expect(warn).toHaveBeenCalledTimes(1);
	});

	it("answers quiet when the reading fails, never a false alarm", async () => {
		const notice = createTmuxServerNotice({ read: () => Promise.reject(new Error("boom")), now: () => 0, warn: vi.fn() });
		expect(await notice.get()).toEqual(HEALTHY);
	});
});
