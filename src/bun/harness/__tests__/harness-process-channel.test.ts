import { expect, it } from "vitest";
import { channelMismatch } from "../../../../scripts/build-channel";
import { harnessProcessOn } from "../harness-thread";

it("runs the harness in its own process in Canary builds alone, and a stable bundle cannot carry Canary's code", () => {
	for (const channel of ["stable", "prod", "dev", ""]) expect(harnessProcessOn(channel, undefined)).toBe(false);
	expect(harnessProcessOn("canary", undefined)).toBe(true);
	expect(harnessProcessOn("canary", "0")).toBe(false);
	expect(harnessProcessOn("stable", "1")).toBe(true);
	for (const args of [["build", "--env=stable"], ["build", "--channel", "prod"], ["build"]]) expect(channelMismatch("canary", args)).toBeTruthy();
	expect(channelMismatch("canary", ["build", "--env=canary"])).toBeNull();
	expect(channelMismatch("stable", ["build", "--env=stable"])).toBeNull();
});
