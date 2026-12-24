/**
 * Image generation end to end, offline (`fixtures/image-gen-driver.ts`): the bundled pi in the real worker, a scripted Claude, synthetic
 * accounts and a mock Images service on 127.0.0.1. Proves dev3's side only, never OpenAI's.
 */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { HarnessImageGenResult, HarnessImageGenView } from "../../../shared/image-gen";
import { createHarnessAccountDir, harnessAccountDir, registerHarnessAccount } from "../accounts";
import { freshImageGenSignIn, imageGenAccounts, imageGenSignIn } from "../image-gen-accounts";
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
	settings: { ids: Record<"plus" | "free" | "apiKey" | "work" | "platform", string>; storedFresh: unknown; storedByFirst: unknown; storedOff: unknown; freeRefused: string; apiKeyRefused: string; platformRefused: string } & Record<"fresh" | "nobody" | "enabled" | "signedOut" | "afterRestart", HarnessImageGenView>;
	trace: Scenario[];
	leaks: { workerMessages: number; pushes: number; modelRequests: number; files: string[] };
	checked: Record<string, number>;
	hostOnly: number[];
	lifecycle: Record<string, string[]>;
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

	it("is not offered without an account that can, and nothing fails", () => {
		expect(out.settings.nobody).toMatchObject({ enabled: true, selectedId: null, lost: false });
		expect(of("no-account")).toMatchObject({ turn: { outcome: "settled" }, posts: [], toModel: [{ offered: false }, { offered: false }] });
	});

	it("stays off once the user turned it off", () => {
		expect(out.settings.storedOff).toEqual({ enabled: false, accountId: out.settings.ids.plus });
		expect(of("off")).toMatchObject({ posts: [], toModel: [{ offered: false }, { offered: false }] });
	});

	it("refuses a Free plan, an API key and an API sign-in, and keeps the pick across a restart", () => {
		expect([out.settings.freeRefused, out.settings.apiKeyRefused, out.settings.platformRefused]).toEqual(Array(3).fill("Pick a ChatGPT subscription that can generate images first"));
		expect(out.settings.afterRestart).toMatchObject({ enabled: true, explicit: true, lost: false, selectedId: out.settings.ids.plus });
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

	it("tells a text-only parent about the image without sending it pixels", () => {
		expect(states("text-only-parent")).toEqual(["done"]);
		expect(lastResults("text-only-parent")[0]).toMatchObject({ images: [], text: expect.stringMatching(/^Image img-/) });
	});

	it("edits 1 to 5 named images: files, an attachment or an earlier result", () => {
		expect(["edit-one", "edit-five", "edit-attachment"].map((name) => of(name).posts.map(({ path, body }) => [path, body.images?.length]))).toEqual([[["/mock/images/edits", 1]], [["/mock/images/edits", 5]], [["/mock/images/edits", 1]]]);
		expect(of("edit-generated").posts.map(({ path }) => path)).toEqual(["/mock/images/generations", "/mock/images/edits"]);
	});

	it("draws on a transparent background when asked, and sends nothing for an answer that is not a boolean", () => {
		expect(of("transparent").posts.map(({ body }) => body.background)).toEqual(["transparent"]);
		expect(of("transparent").cards?.[0].imageGen).toMatchObject({ state: "done", transparentBackground: true });
		expect(of("invalid-background").posts).toEqual([]);
		expect(lastResults("invalid-background").map(({ error, text }) => [error, text.includes("expected a boolean")])).toEqual(Array(3).fill([true, true]));
	});

	it("starts and ends each call once, whether it worked or not", () => {
		for (const [name, events] of Object.entries(out.lifecycle)) {
			const id = events[0].split(" ")[1];
			expect([name, events]).toEqual([name, [`tool-started ${id}`, `tool-ended ${id}`]]);
		}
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

	it("hangs up when the user stops the call or the turn", () => {
		for (const [name, outcome] of [["abort-call", "settled"], ["stop-turn", "aborted"]]) {
			expect(of(name)).toMatchObject({ outcome, journal: ["cancelled"], posts: [{ aborted: true }] });
			expect(states(name)).toEqual(["cancelled"]);
		}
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
	const TINY_SHA = createHash("sha256").update(Buffer.from(TINY_PNG, "base64")).digest("hex");
	const fixed = { model: "gpt-image-2", quality: "auto", size: "auto" };

	beforeAll(async () => {
		const home = join(root, "contract", "home");
		mkdirSync(home, { recursive: true });
		await run([resolve(__dirname, "fixtures/image-gen-contract-driver.ts"), join(root, "contract")], { ...process.env, HOME: home, DEV3_HOME: join(home, ".dev3.0"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" });
		results = JSON.parse(readFileSync(join(root, "contract", "contract.json"), "utf8"));
	}, 180_000);

	it("covers every case with exactly one request, also when the same call comes again after a restart", () => {
		expect(results.map(({ name, requests }) => [name, requests.length])).toEqual(CONTRACT.map(({ name }) => [name, 1]));
	});

	it.each([["transparent", "transparent"], ["opaque", "opaque"], ["omitted", "opaque"]])("serializes generation and edit: %s background", (asked, background) => {
		expect(by(`generate-${asked}`).requests[0]).toMatchObject({ path: "/mock/images/generations" });
		expect(by(`generate-${asked}`).requests[0].body).toEqual({ prompt: "paint a blue whale", background, ...fixed });
		expect(by(`edit-${asked}`).requests[0]).toMatchObject({ path: "/mock/images/edits" });
		expect(by(`edit-${asked}`).requests[0].body).toEqual({ prompt: "add a red hat", images: [{ image_url: `data:image/png;base64,${TINY_PNG}` }], background, ...fixed });
	});

	it("names the account that pays and the turn, and nobody else's client", () => {
		for (const { turnId, requests: [{ headers }] } of results) {
			expect(headers).toMatchObject({ authorization: "Bearer access-chatgpt", "chatgpt-account-id": "account-123", "x-codex-image-turn-id": turnId, originator: "dev3", "user-agent": "dev3-imagegen" });
			for (const name of ["x-codex-turn-metadata", "version", "session_id"]) expect(headers).not.toHaveProperty(name);
		}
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

	it("says when a workspace paid, and only then", () => {
		expect(results.filter(({ result }) => result.state === "done" && result.workspace).map(({ name }) => name)).toEqual(["generate-opaque"]);
	});

	it("records the exact bytes of each source, on success alone", () => {
		expect(by("edit-omitted").result).toMatchObject({ inputs: [{ name: "attached.png", sha256: TINY_SHA }], generationId: "gen-transparent" });
		expect(by("failure-edit").result).not.toHaveProperty("inputs");
	});

	it("drops metadata it cannot keep and never the image", () => {
		for (const name of ["list", "null", "scalar", "empty", "oversized", "depth-24", "depth-120", "depth-512"]) expect([name, by(`metadata-${name}`).result.state, by(`metadata-${name}`).sidecar?.metadata]).toEqual([name, "done", {}]);
		expect(by("metadata-depth-23").sidecar?.metadata).toHaveProperty("nested");
		expect(by("no-data").result).toEqual({ state: "failed", reason: "failed", sent: true, account: "Synthetic", accountId: "synthetic" });
	});

	it("tells an image limit from any other, with its reset time", () => {
		expect(by("limit-image_gen").result).toMatchObject({ reason: "limit", limitId: "image_gen", resetsAt: 1_786_150_800 });
		expect(by("limit-imagegen_premium").result).toMatchObject({ reason: "limit", limitId: "imagegen_premium", resetsAt: 1_786_154_400 });
		expect(by("limit-without-reset").result).toEqual({ state: "failed", reason: "limit", limitId: "imagegen_premium", sent: true, account: "Synthetic", accountId: "synthetic" });
		expect(by("limit-other")).toMatchObject({ result: { reason: "failed" }, text: expect.stringContaining("plan limit reached") });
		expect(by("limit-other").result).not.toHaveProperty("limitId");
	});

	it("reports a failed call with the service's words and keeps its request id", () => {
		for (const name of ["failure-generate", "failure-edit"]) expect(by(name)).toMatchObject({ result: { state: "failed", reason: "failed" }, text: expect.stringContaining("image backend failed"), journal: { requestId: "req-imagegen-failed-123" } });
	});

	it("says the same after a restart", () => {
		for (const { name, result, again } of results) {
			if (result.state === "done") expect([name, again]).toEqual([name, { ...result, replayed: true }]);
			else expect(again).toMatchObject({ state: "failed", reason: "duplicate", sent: false, ...(result.limitId ? { limitId: result.limitId } : {}), ...(result.resetsAt ? { resetsAt: result.resetsAt } : {}) });
		}
	});
});

describe("who can generate", () => {
	const NOW = 1_800_000_000_000;
	const later = NOW + 86_400_000;
	const token = (claims: object) => `x.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": claims })).toString("base64url")}.y`;
	const access = (plan?: string, more: object = {}) => token({ chatgpt_account_id: "acc-1", ...(plan ? { chatgpt_plan_type: plan } : {}), ...more });
	const codex = (credential: object) => ({ "openai-codex": { type: "oauth", access: access("plus"), refresh: "r", expires: later, ...credential } });
	const accounts = () => join(root, "standing");
	const store = (auth: unknown) => {
		rmSync(accounts(), { recursive: true, force: true });
		const id = createHarnessAccountDir(accounts());
		writeFileSync(join(harnessAccountDir(accounts(), id), "auth.json"), JSON.stringify(auth));
		registerHarnessAccount(id, "One", accounts());
		return id;
	};
	const standing = (auth: unknown) => {
		const id = store(auth);
		const [{ unusable, workspace }] = imageGenAccounts(accounts(), NOW);
		return [unusable ?? (workspace ? "workspace" : "personal"), imageGenSignIn(accounts(), id, NOW) !== null];
	};

	it("marks an account that cannot, says why, and gives no sign-in for it", () => {
		expect(standing({ openai: { type: "api_key", key: "sk-synthetic" } })).toEqual(["no-subscription", false]);
		expect(standing({ openai: { type: "oauth", access: access("pro"), expires: later } })).toEqual(["other-sign-in", false]);
		expect(standing(codex({ access: token({ chatgpt_plan_type: "plus" }) }))).toEqual(["other-sign-in", false]);
		expect(standing(codex({ access: token({ chatgpt_plan_type: "plus", chatgpt_account_id: "acc\r\nx: y" }) }))).toEqual(["other-sign-in", false]);
		expect(standing(codex({ access: access("free") }))).toEqual(["free-plan", false]);
		expect(standing(codex({ access: access("enterprise", { chatgpt_account_is_fedramp: true }) }))).toEqual(["government", false]);
		expect(standing(codex({ expires: 1, refresh: undefined }))).toEqual(["signed-out", false]);
	});

	it("tells a personal plan from a workspace that may be billed", () => {
		for (const plan of ["go", "plus", "pro"]) expect([plan, ...standing(codex({ access: access(plan) }))]).toEqual([plan, "personal", true]);
		for (const plan of ["team", "business", "edu", "enterprise_cbp_usage_based", "a_plan_of_tomorrow"]) expect([plan, ...standing(codex({ access: access(plan) }))]).toEqual([plan, "workspace", true]);
	});

	it("renews a sign-in only when it is about to run out, and sends with nothing expired", async () => {
		let renewals = 0;
		const fresh = (auth: unknown, renewed?: unknown) => {
			const id = store(auth);
			return freshImageGenSignIn(accounts(), id, async () => {
				renewals++;
				if (!renewed) throw new Error("offline");
				writeFileSync(join(harnessAccountDir(accounts(), id), "auth.json"), JSON.stringify(renewed));
			}, NOW);
		};
		expect(await fresh(codex({}))).toEqual({ token: access("plus"), accountId: "acc-1" });
		expect(renewals).toBe(0);
		expect(await fresh(codex({ expires: NOW + 60_000 }), codex({ access: access("pro") }))).toEqual({ token: access("pro"), accountId: "acc-1" });
		expect(await fresh(codex({ expires: NOW - 1 }))).toBeNull();
		expect(renewals).toBe(2);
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
