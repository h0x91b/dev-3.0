import { describe, expect, it } from "vitest";
import { fetchWithNetworkRetry, networkFailureIn, retryOnNetworkFailure } from "../../../scripts/network-retry";

// Verbatim final lines from red Canary publish runs (run ids in comments).
const NETWORK_LINES = [
	"Error: Failed to download electrobun CLI: Download failed: 504", // 42476227243
	"Failed to download core dependencies for win-x64: Failed to download binaries: 504 Gateway Time-out", // 42580057606
	"Failed to set up custom Bun 1.3.14 for win-x64: HTTP 504: Gateway Time-out", // 42583860398
	"Failed to download core dependencies for linux-x64: The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch()", // 34686171813
	' output: [ null, "Processing: /Users/runner/work/dev-3.0/dev-3.0/build/canary-macos-x64/dev-3.0-canary.app\\nerror is Error Domain=NSURLErrorDomain Code=-1005 \\"The network connection was lost.\\"', // 42396871249
	'Error: HTTPError(statusCode: nil, error: Error Domain=NSURLErrorDomain Code=-1001 "The request timed out."', // 40661864794
	'Error: HTTPError(statusCode: nil, error: Error Domain=NSURLErrorDomain Code=-1202 "The certificate for this server is invalid."', // 51144029523
	"hdiutil: create failed - Resource busy", // 51181763073
	'  code: "ECONNRESET"', // 40669536003
	"/Users/runner/work/dev-3.0/dev-3.0/build/stable-macos-x64/dev-3.0.app/Contents/MacOS/libasar.dylib: A timestamp was expected but was not found.", // 50981346593
	"::error::uploading canary-win-x64-dev-3.0-canary.zip failed: HTTP 502: Server Error (https://api.github.com/repos/h0x91b/dev-3.0/releases/assets/709022182)", // 41814991416
	'"message":"failed to initialize pricing manager: failed to sync pricing data: failed to load pricing data from URL and no existing data available: failed to download pricing data: HTTP 503"', // 41222745880
	"failed to sync model parameters data: failed to load model parameters from URL and no existing data in database: failed to download model parameters data: Get \"https://getbifrost.ai/datasheet/model-parameters\": read: connection reset by peer", // bifrost v1.6.10 params.go wording; no captured run
];

const NOT_NETWORK_LINES = [
	"Error: HTTP status code: 403. A required agreement is missing or has expired.", // 43707156206 — needs a human
	'Cannot find an overload for "ExtractToDirectory" and the argument count: "3".', // 44875201105
	"AssertionError: expected +0 to be 6 // Object.is equality", // 32879370320
	"hdiutil: create failed - No space left on device", // 32976325705
	"/Users/runner/work/dev-3.0/dev-3.0/build/stable-macos-x64/dev-3.0.app/Contents/MacOS/launcher: code object is not signed at all", // 50981346593, without the timestamp line that caused it
	"error: The specified item could not be found in the keychain.", // a missing signing identity, not captured from a run
	"Failed to download core dependencies: 404 Not Found", // a missing release is not transient
];

describe("networkFailureIn", () => {
	it("never retries a real failure", () => {
		for (const line of NOT_NETWORK_LINES) {
			expect(networkFailureIn(`building...\n${line}\n`), line).toBeNull();
		}
	});
});

describe("retryOnNetworkFailure", () => {
	const harness = (results: Array<[number, string]>) => {
		const slept: number[] = [];
		const warnings: string[] = [];
		let calls = 0;
		const run = () =>
			retryOnNetworkFailure(
				"electrobun",
				async () => {
					const [exitCode, output] = results[Math.min(calls, results.length - 1)];
					calls += 1;
					return { exitCode, output };
				},
				{ sleep: async (ms) => void slept.push(ms), warn: (m) => void warnings.push(m) },
			);
		return { run, slept, warnings, calls: () => calls };
	};

	it("gives up after 5 attempts and says so, keeping the CLI's exit code", async () => {
		const h = harness([[7, NETWORK_LINES[1]]]);
		expect(await h.run()).toBe(7);
		expect(h.calls()).toBe(5);
		expect(h.slept).toHaveLength(4);
		expect(h.warnings[h.warnings.length - 1]).toMatch(/persisted through 5 attempts — giving up/);
	});
});

describe("fetchWithNetworkRetry", () => {
	const hooks = (answers: Array<number | Error>) => {
		const slept: number[] = [];
		let calls = 0;
		return {
			slept,
			calls: () => calls,
			opts: {
				fetchImpl: async () => {
					const next = answers[Math.min(calls++, answers.length - 1)];
					if (next instanceof Error) throw next;
					return new Response("body", { status: next });
				},
				sleep: async (ms: number) => void slept.push(ms),
				warn: () => {},
			},
		};
	};

	it("returns a 404 at once — a missing file is not transient", async () => {
		const h = hooks([404]);
		expect((await fetchWithNetworkRetry("https://x", h.opts)).status).toBe(404);
		expect(h.calls()).toBe(1);
	});
});
