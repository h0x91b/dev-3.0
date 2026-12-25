/**
 * Image generation end to end, offline (`fixtures/image-gen-driver.ts`): the bundled pi in the real worker, a scripted Claude, synthetic
 * accounts and a mock Images service on 127.0.0.1. Proves dev3's side only, never OpenAI's.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { HarnessImageGenResult, HarnessImageGenView } from "../../../shared/image-gen";
import { IMAGE_SERVICE_URL, imageServiceUrl } from "../image-gen-api";
import { CONTRACT, TINY_PNG } from "./fixtures/codex-images-contract";
import { TestPrograms } from "./test-programs";

const REPO = resolve(__dirname, "../../../..");

interface Post {
	path: string;
	aborted: boolean;
	userAgent: string;
	originator: string;
	turnId: string;
	headerNames: string[];
	body: { prompt: string; background: string; model: string; quality: string; size: string; images?: string[] };
}
interface Scenario {
	scenario: string;
	posts: Post[];
	toModel: { offered: boolean; results: { text: string; images: { mediaType: string }[]; error: boolean }[] }[];
	turn?: { outcome: string };
	cards?: { isError: boolean; text: string; imageGen: HarnessImageGenResult; userAborted?: boolean }[];
	[key: string]: unknown;
}
interface Result {
	posts: number;
	settings: { ids: Record<"plus" | "free" | "apiKey" | "work" | "platform", string>; storedFresh: unknown; storedByFirst: unknown; storedOff: unknown } & Record<"fresh" | "enabled" | "signedOut", HarnessImageGenView>;
	trace: Scenario[];
	leaks: { workerMessages: number; pushes: number; modelRequests: number; files: string[] };
	checked: Record<string, number>;
	hostOnly: number[];
	generateRun: string;
	cutRequestId: (string | null)[];
	sidecar: Record<string, unknown>;
	control: { accountFile: boolean; imagesRequests: number };
	library: string[];
	worktree: string[];
}

let root: string;
let out: Result;

const programs = new TestPrograms();
const run = async (args: string[], env = process.env): Promise<void> => {
	const { code, stderr } = await programs.run("bun", args, { cwd: REPO, env });
	if (code !== 0) throw new Error(`bun ${args[0]} exited ${code}: ${stderr.slice(-2_000)}`);
};

beforeAll(async () => {
	root = mkdtempSync(join(tmpdir(), "dev3-image-gen-"));
	const home = join(root, "run", "home");
	mkdirSync(home, { recursive: true });
	await run(["scripts/build-harness-chunk.ts", join(root, "chunk")]);
	await run([resolve(__dirname, "fixtures/image-gen-driver.ts"), join(root, "chunk", "pi-sdk.js"), join(root, "run")], { ...process.env, HOME: home, DEV3_HOME: join(home, ".dev3.0"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" });
	out = JSON.parse(readFileSync(join(root, "run", "result.json"), "utf8"));
}, 600_000);

afterAll(async () => {
	await programs.stop();
	rmSync(root, { recursive: true, force: true });
});

const of = (name: string): Scenario => {
	const found = out.trace.find((entry) => entry.scenario === name);
	if (!found) throw new Error(`no scenario ${name}`);
	return found;
};
const states = (name: string) => of(name).cards?.map(({ imageGen }) => (imageGen.state === "done" ? (imageGen.replayed ? "replayed" : "done") : imageGen.reason));
const lastResults = (name: string) => of(name).toModel[of(name).toModel.length - 1].results;

describe("image generation", () => {
	it("is on by default with the first subscription that can suggested, and the first image keeps that account", () => {
		const { fresh, storedFresh, storedByFirst, ids } = out.settings;
		expect(fresh).toMatchObject({ enabled: true, explicit: false, lost: false, selectedId: ids.plus });
		expect(fresh.accounts.map(({ id, unusable, workspace }) => [id, unusable ?? workspace]).slice(1)).toEqual([[ids.free, "free-plan"], [ids.apiKey, "no-subscription"], [ids.platform, "other-sign-in"], [ids.plus, undefined], [ids.work, true]]);
		expect(storedFresh).toBeNull();
		expect(states("by-default")).toEqual(["done"]);
		expect(storedByFirst).toEqual({ enabled: true, accountId: ids.plus });
	});

	it("stays off once the user turned it off", () => {
		expect(out.settings.storedOff).toEqual({ enabled: false, accountId: out.settings.ids.plus });
		expect(of("off")).toMatchObject({ posts: [], toModel: [{ offered: false }, { offered: false }] });
	});

	it("generates from text: one request with the prompt alone, the picture back to a parent that can see it", () => {
		const { posts } = of("generate");
		expect(posts).toHaveLength(1);
		expect(posts[0]).toMatchObject({ path: "/mock/images/generations", userAgent: "dev3-imagegen", body: { prompt: "a lighthouse at dusk", background: "opaque", model: "gpt-image-2", quality: "auto", size: "auto" } });
		// dev3 under its own name, for its own turn: no other client's version or session metadata, no chat.
		expect(posts[0].headerNames).toEqual(["accept", "accept-encoding", "authorization", "chatgpt-account-id", "connection", "content-length", "content-type", "host", "originator", "user-agent", "x-codex-image-turn-id"]);
		expect(posts[0]).toMatchObject({ originator: "dev3", turnId: out.generateRun });
		expect(states("generate")).toEqual(["done"]);
		expect(lastResults("generate")[0].images).toEqual([expect.objectContaining({ mediaType: "image/png" })]);
	});

	it("sends nothing for images it may not send", () => {
		expect(of("refused-sources").posts).toEqual([]);
		const results = lastResults("refused-sources");
		expect(results).toHaveLength(9);
		expect(results.every((result) => result.error && result.images.length === 0)).toBe(true);
	});

	it("reports each failure after exactly one request", () => {
		const kinds = { "500": "failed", limit: "limit", reject: "rejected", empty: "failed", text: "failed", redirect: "failed", drop: "unknown", cut: "unknown" };
		for (const [kind, reason] of Object.entries(kinds)) {
			expect([kind, of(`failure-${kind}`).posts.length, states(`failure-${kind}`)]).toEqual([kind, 1, [reason]]);
		}
		expect(of("failure-limit").cards?.[0].imageGen).toMatchObject({ resetsAt: 1_800_000_000 });
		expect(of("failure-reject").cards?.[0].text).toContain("echo [hidden] of [hidden]");
		// An image lost halfway still leaves the id to ask the service about.
		expect(out.cutRequestId).toEqual(["req_synthetic_cut"]);
	});

	it("does not send an identical request again, but draws a new wish in the same words", () => {
		expect([of("same-turn-repeat").posts.length, states("same-turn-repeat")]).toEqual([1, ["failed", "duplicate"]]);
		expect([of("lost-then-asked-again").posts.length, states("lost-then-asked-again")]).toEqual([1, ["unknown", "duplicate"]]);
		expect([of("timeout").posts.length, states("timeout")]).toEqual([1, ["unknown", "duplicate"]]);
		expect([of("same-words-new-wish").posts.length, states("same-words-new-wish")]).toEqual([2, ["done", "done"]]);
	});

	it("survives dev3 dying mid-request: refuses the lost one, hands over the stored one, sends neither twice", () => {
		expect([of("crash-sent").died, of("crash-sent").posts.length, states("crash-sent")]).toEqual(["SIGKILL", 1, ["duplicate"]]);
		expect([of("crash-stored").died, of("crash-stored").posts.length, states("crash-stored")]).toEqual(["SIGKILL", 1, ["replayed"]]);
		expect(lastResults("crash-stored")[1].images).toHaveLength(1);
	});

	it("serves a Worker, not a Scout or somebody else's code, and waits for approval in Ask mode", () => {
		expect(of("worker").childTools).toContain("image_gen");
		expect(states("worker")).toEqual(["done"]);
		expect(of("scout").childTools).not.toContain("image_gen");
		expect(of("scout").posts).toEqual([]);
		expect(of("foreign-code")).toMatchObject({ posts: [], toModel: [{ offered: false }] });
		expect(of("ask-mode")).toMatchObject({ decisions: [{ postsBefore: 0, asked: ["image_gen"] }, { postsBefore: 1, asked: ["image_gen"] }], posts: [{ body: { prompt: "an approved lighthouse" } }] });
	});

	it("stops when the picked account is gone, with another subscription and a paid key at hand", () => {
		expect(out.settings.signedOut).toMatchObject({ lost: true, selectedId: out.settings.ids.plus });
		expect([of("account-gone").posts, states("account-gone")]).toEqual([[], ["account"]]);
	});

	it("keeps the sign-in inside the host and the originals outside the worktree", () => {
		expect(out.leaks).toEqual({ workerMessages: 0, pushes: 0, modelRequests: 0, files: [] });
		expect(out.hostOnly).toEqual([0, 0]);
		expect(out.sidecar).toMatchObject({ requestId: expect.stringMatching(/^req_synthetic_/), metadata: { note: "synthetic-metadata-mark" } });
		// The same search does find it where it belongs, over a real amount of traffic.
		expect(out.control).toEqual({ accountFile: true, imagesRequests: out.posts });
		expect(Math.min(...Object.values(out.checked))).toBeGreaterThan(50);
		expect(out.library.filter((file) => /^media\/generated\/\d{4}-\d{2}\/img-[0-9a-f]{24}\.png$/.test(file)).length).toBeGreaterThan(5);
		expect(out.worktree.filter((file) => file.startsWith("img-"))).toEqual([]);
	});
});

interface ContractResult {
	name: string;
	turnId: string;
	requests: { path: string; headers: Record<string, string>; body: unknown }[];
	result: HarnessImageGenResult;
	text: string;
	image: string | null;
	again: HarnessImageGenResult;
	journal: Record<string, unknown>;
	sidecar: { metadata: Record<string, unknown>; [key: string]: unknown } | null;
}

describe("the contract, against the Codex client's own fixtures", () => {
	let results: ContractResult[];
	const by = (name: string): ContractResult => {
		const found = results.find((result) => result.name === name);
		if (!found) throw new Error(`no case ${name}`);
		return found;
	};

	beforeAll(async () => {
		const home = join(root, "contract", "home");
		mkdirSync(home, { recursive: true });
		await run([resolve(__dirname, "fixtures/image-gen-contract-driver.ts"), join(root, "contract")], { ...process.env, HOME: home, DEV3_HOME: join(home, ".dev3.0"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" });
		results = JSON.parse(readFileSync(join(root, "contract", "contract.json"), "utf8"));
	}, 180_000);

	it("covers every case with exactly one request, also when the same call comes again after a restart", () => {
		expect(results.map(({ name, requests }) => [name, requests.length])).toEqual(CONTRACT.map(({ name }) => [name, 1]));
	});

	it("reads the first image, its generation id, background and metadata, and the image service's own request id", () => {
		const { result, image, sidecar, text } = by("generate-transparent");
		expect(image).toBe(TINY_PNG);
		expect(result).toMatchObject({ state: "done", generationId: "gen-image-123", transparentBackground: true, inputs: [], image: { width: 1, height: 1 } });
		expect(sidecar).toMatchObject({ prompt: "paint a blue whale", requestId: "req-imagegen-123", generationId: "gen-image-123", metadata: { entries: [{ name: "first", value: 1.5 }], futureKey: { nestedKey: [false, 0, null] } } });
		expect(JSON.stringify([result, text])).not.toMatch(/futureKey|req-imagegen/);
		expect(by("generate-opaque").result).toMatchObject({ transparentBackground: false });
		expect(by("background-auto").result).not.toHaveProperty("transparentBackground");
		expect(by("recorded-envelope")).toMatchObject({ result: { state: "done", transparentBackground: false }, sidecar: { requestId: "req-imagegen-123", metadata: {} } });
	});


});

describe("where a sign-in may go", () => {
	it("takes ChatGPT's one address or a numeric loopback address with a port", () => {
		expect(imageServiceUrl(IMAGE_SERVICE_URL)).toBe("https://chatgpt.com/backend-api/codex");
		expect(imageServiceUrl("http://127.0.0.1:8080/mock/")).toBe("http://127.0.0.1:8080/mock");
		for (const url of ["https://chatgpt.com/backend-api/codex/", "https://chatgpt.com.example.test/backend-api/codex", "http://chatgpt.com/backend-api/codex", "https://api.openai.com/v1", "https://127.0.0.1:8080", "http://localhost:8080", "http://192.168.0.2:80", "http://127.0.0.1", "http://127.0.0.1:1@example.test:80", "http://127.0.0.1.example.test:80"]) {
			expect(() => imageServiceUrl(url), url).toThrow("only to the ChatGPT service");
		}
	});
});
