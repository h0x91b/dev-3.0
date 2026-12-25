import { describe, it, expect } from "vitest";
import { describeAccessPath } from "../utils/accessPath";

describe("describeAccessPath", () => {
	it("does not claim to be local when it has no hostname at all", () => {
		expect(describeAccessPath("").host).toBe("unknown");
	});

	// A custom domain, a bare LAN name, a Tailscale host: routed, but we cannot say
	// by what. Claiming "direct" would say the tunnel is out of the picture when it
	// may not be; claiming "Cloudflare" accuses a carrier that may not be involved.
	it("admits it does not know the route instead of naming Cloudflare", () => {
		expect(describeAccessPath("dev3.example.com").kind).toBe("other");
		expect(describeAccessPath("mac-studio").kind).toBe("other");
		expect(describeAccessPath("mac-studio.tail1234.ts.net").kind).toBe("other");
		expect(describeAccessPath("dev3.example.com").labelKey).toBe("connQuality.pathOther");
	});
});
