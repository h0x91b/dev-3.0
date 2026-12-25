import { describe, expect, it } from "vitest";
import { EXTENSION_DEV_ANSWERS, isExtensionDevRpc } from "../rpc-policy";

describe("what a dev page may ask for", () => {
	it("never both runs and fakes a method", () => {
		for (const method of Object.keys(EXTENSION_DEV_ANSWERS)) expect(isExtensionDevRpc(method), method).toBe(false);
	});
});

