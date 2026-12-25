import { describe, it, expect } from "vitest";
import { CLI_ENDPOINT_VERSION, CLI_LOOPBACK_HOST, parseCliEndpointRecord, serializeCliEndpointRecord, type CliEndpointRecord } from "../../shared/cli-endpoint";

function record(overrides: Partial<CliEndpointRecord> = {}): CliEndpointRecord {
	return {
		v: CLI_ENDPOINT_VERSION,
		pid: 4242,
		host: CLI_LOOPBACK_HOST,
		port: 51515,
		token: "a".repeat(64),
		hostTaskId: null,
		startedAt: "2026-07-25T10:00:00.000Z",
		...overrides,
	};
}

describe("parseCliEndpointRecord", () => {
	it("round-trips a valid record, keeps a launching task id and normalizes an empty one to null", () => {
		expect(parseCliEndpointRecord(serializeCliEndpointRecord(record()))).toEqual(record());
		expect(parseCliEndpointRecord(serializeCliEndpointRecord(record({ hostTaskId: "task-1" })))?.hostTaskId).toBe("task-1");
		expect(parseCliEndpointRecord(JSON.stringify({ ...record(), hostTaskId: "" }))?.hostTaskId).toBeNull();
	});

	it("rejects a non-loopback host so a tampered record cannot redirect the CLI", () => {
		expect(parseCliEndpointRecord(JSON.stringify(record({ host: "0.0.0.0" })))).toBeNull();
		expect(parseCliEndpointRecord(JSON.stringify(record({ host: "192.168.1.10" })))).toBeNull();
		expect(parseCliEndpointRecord(JSON.stringify(record({ host: "localhost" })))).toBeNull();
	});
});
