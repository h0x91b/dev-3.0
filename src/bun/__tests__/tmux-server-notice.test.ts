import { describe, expect, it, vi } from "vitest";
import type { TmuxServerNotice } from "../../shared/types";
import { TMUX_SERVER_NOTICE_TTL_MS, createTmuxServerNotice } from "../tmux-server-notice";

const HEALTHY: TmuxServerNotice = { predatesLaunchd: false, staleBinary: null };
const DELETED: TmuxServerNotice = { predatesLaunchd: false, staleBinary: "deleted" };

function setup(initial: TmuxServerNotice = HEALTHY) {
	let clock = 1_000;
	let state = initial;
	const read = vi.fn(() => state);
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
	it("serves every caller within the TTL from one probe, and probes again after it", () => {
		const { notice, read, advance } = setup(DELETED);
		expect(notice.get()).toEqual(DELETED);
		advance(TMUX_SERVER_NOTICE_TTL_MS - 1);
		expect(notice.get()).toEqual(DELETED);
		expect(read).toHaveBeenCalledTimes(1);
		advance(1);
		notice.get();
		expect(read).toHaveBeenCalledTimes(2);
	});

	it("reads fresh right after invalidate, so a restart clears the pill at once", () => {
		const { notice, read, set } = setup(DELETED);
		notice.get();
		set(HEALTHY);
		notice.invalidate();
		expect(notice.get()).toEqual(HEALTHY);
		expect(read).toHaveBeenCalledTimes(2);
	});

	it("warns once per change of state, not once per poll", () => {
		const { notice, warn, advance, set } = setup(DELETED);
		for (let i = 0; i < 3; i++) {
			notice.get();
			advance(TMUX_SERVER_NOTICE_TTL_MS);
		}
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn).toHaveBeenLastCalledWith(expect.stringContaining("outside this app bundle"), { staleBinary: "deleted" });

		set(HEALTHY);
		notice.get();
		advance(TMUX_SERVER_NOTICE_TTL_MS);
		set({ predatesLaunchd: true, staleBinary: null });
		notice.get();
		expect(warn).toHaveBeenCalledTimes(2);
		expect(warn).toHaveBeenLastCalledWith(expect.stringContaining("predates the launchd start"));
	});

	it("stays quiet while the server is healthy", () => {
		const { notice, warn } = setup();
		notice.get();
		expect(warn).not.toHaveBeenCalled();
	});
});
