import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { expandLocalAlias, localHostError } from "../commands/local";
import { parseArgs } from "../args";
import { buildExecStartArgs } from "../commands/remote-service";

vi.mock("../../bun/headless-entry", () => ({}));

describe("localHostError", () => {
	const check = (argv: string[]) => localHostError(expandLocalAlias(argv));

	it("refuses a bind beyond this machine", () => {
		for (const argv of [
			["local", "--host", "0.0.0.0"],
			["local", "restart", "--host", "0.0.0.0"],
			["local", "install-service", "--host=0.0.0.0"],
			["local", "--host", "1.2.3.4"],
		]) {
			expect(check(argv), argv.join(" ")).toContain("this machine only");
		}
	});
});

describe("dev3 local install-service", () => {
	let stderrSpy: ReturnType<typeof vi.spyOn>;
	beforeEach(() => {
		stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
	});
	afterEach(() => stderrSpy.mockRestore());

	it("writes a loopback-only, tunnel-less unit", () => {
		const execArgs = buildExecStartArgs(parseArgs(expandLocalAlias(["local", "install-service", "--port", "8090"]).slice(2)));
		expect(execArgs).toEqual(["remote", "start", "--no-detach", "--port", "8090", "--host", "127.0.0.1", "--no-tunnel"]);
	});
});

