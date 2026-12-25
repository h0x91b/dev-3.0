/**
 * Every public download URL must come from RELEASE_BASE_URL. A build that bakes a different host
 * into its bundle keeps polling that host for as long as it stays installed, so a stray copy is
 * not cosmetic — it is the reason the S3 bucket can never stop being public.
 */

import { describe, expect, it } from "vitest";
import { RELEASE_BASE_URL } from "../../shared/release-feed";

describe("release feed URL", () => {
	it("is the CloudFront hostname, not the bucket", () => {
		expect(RELEASE_BASE_URL).toBe("https://releases.h0x91b.com/dev-3.0");
	});
});
