import { describe, expect, it } from "vitest";
import { buildSkewMatrix, evaluateHelloAtVersion, versionedHello } from "../version-skew";

describe("version-skew hello boundary", () => {
	it("rejects an incompatible client with one explicit version-mismatch stamped at the host version", () => {
		const v1HostV2Client = evaluateHelloAtVersion(versionedHello(2, "alpha", 11), "alpha", 1);
		expect(v1HostV2Client).toEqual({
			ok: false,
			error: { v: 1, type: "error", code: "version-mismatch", id: 11, message: "host speaks protocol v1" },
		});

		const v2HostV1Client = evaluateHelloAtVersion(versionedHello(1, "alpha", 12), "alpha", 2);
		expect(v2HostV1Client).toEqual({
			ok: false,
			error: { v: 2, type: "error", code: "version-mismatch", id: 12, message: "host speaks protocol v2" },
		});
	});
});

describe("version/session verdict matrix", () => {
	it("builds a matrix that always preserves the live session, whatever the verdict", () => {
		const rows = buildSkewMatrix([1, 2], [1, 2]);
		expect(rows).toHaveLength(4);
		expect(rows.every((row) => row.sessionPreserved === true)).toBe(true);
		const mismatch = rows.find((row) => row.hostVersion === 1 && row.clientVersion === 2);
		expect(mismatch).toMatchObject({ verdict: "version-mismatch", rejection: "version-mismatch" });
		const compatible = rows.find((row) => row.hostVersion === 2 && row.clientVersion === 2);
		expect(compatible).toMatchObject({ verdict: "compatible", rejection: null });
	});
});
