import { expect, it } from "vitest";
import { channelMismatch } from "../../../../scripts/build-channel";
import { harnessProcessOn } from "../harness-thread";

it("runs the harness in its own process in every released build, unless the user turned it off", () => {
	expect(harnessProcessOn("", undefined)).toBe(false);
	for (const channel of ["canary", "stable"]) {
		expect(harnessProcessOn(channel, undefined)).toBe(true);
		expect(harnessProcessOn(channel, "0")).toBe(false);
	}
});

it("refuses a bundle whose channel is not the one its code was made for", () => {
	for (const args of [["build", "--env=stable"], ["build", "--channel", "prod"], ["build"]]) expect(channelMismatch("canary", args)).toBeTruthy();
	expect(channelMismatch("canary", ["build", "--env=canary"])).toBeNull();
	expect(channelMismatch("stable", ["build", "--env=stable"])).toBeNull();
});
